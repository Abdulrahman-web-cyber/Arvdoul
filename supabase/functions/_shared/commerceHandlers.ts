// supabase/functions/_shared/commerceHandlers.ts
//
// Authoritative Advertising Center & Gift/Tip/Boost monetization handlers
// executed inside `commerce-gateway`.
//
// Preserves exact client/server contracts from `advertising.js`, `monetization.js`,
// `creatorFinance.js`, and `src/shared/levelConfig.cjs` while backing state in
// Supabase PostgreSQL (`ad_accounts`, `ad_campaigns`, `ad_delivery_events`,
// `ad_billing_ledger`, `arvdoul_apply_ledger_entry`) and syncing Firestore
// content projections when `FIREBASE_SERVICE_ACCOUNT_JSON` is configured.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
  parseTimestampMs,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import { awardXpSafeInternal } from './progressionHandlers.ts';
import { creditCreatorCashEarnings, SYSTEM_REVENUE_UID } from './creatorEarnings.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';
import { assertPostVisibleForGift, assertRecipientGiftPolicy } from './giftPolicyServer.ts';
import { buildFirestoreAllocationSpendWrites } from './stripeAndMonetization.ts';

// Every value-moving handler writes a Firestore projection (balance, content
// stats, creator records). Without Admin credentials those writes cannot be
// authenticated, so the PostgreSQL ledger and the Firestore read model diverge.
// Fail closed instead of accepting a payment that the product cannot show.
function requireFirebaseAdminForMoney(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Financial services are not fully configured (FIREBASE_SERVICE_ACCOUNT_JSON is missing).',
    );
  }
}

// Keep synchronized with src/shared/levelConfig.cjs
export const GIFT_VALUES: Record<string, number> = {
  rose: 5,
  heart: 10,
  star: 25,
  crown: 50,
  diamond: 100,
  rocket: 500,
  galaxy: 1000,
};

export const BOOST_DAILY_RATE_COINS = 10;
export const MAX_COIN_OPERATION = 10_000;
export const CREATOR_SHARE_RATE = 0.8;
const LIVE_TIP_MIN = 1;
const LIVE_TIP_MAX = 1000;

const VALID_PROMOTION_KINDS = new Set(['post', 'profile', 'website', 'product', 'event', 'spark_video']);
const VALID_CLIENT_OBJECTIVES = new Set(['reach', 'impressions', 'engagement', 'profile_visits', 'clicks', 'conversions']);
const VALID_PLACEMENTS = new Set(['home', 'sparks', 'explore', 'search', 'messages']);
const BLOCKED_PRIVATE_PLACEMENTS = new Set(['dm', 'chat', 'direct_messages', 'close_friends', 'private_thread']);
const VALID_BUDGET_TYPES = new Set(['daily', 'lifetime']);
const ADVERTISER_MUTABLE_STATUSES = new Set(['draft', 'active', 'paused', 'completed', 'cancelled', 'ended']);
const MIN_AD_IMPRESSION_CENTS = 3;
const MIN_AD_CLICK_CENTS = 15;
const MIN_AD_BID_CAP_CENTS = 50;

// Must stay byte-identical to hashString() in src/utils/CountersManager.js.
function hashString(str: string): string {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function shardedCounterTransform(docPath: string, field: string, amount: number): Record<string, unknown> {
  const shardIndex = Math.floor(Math.random() * 10);
  return {
    transform: {
      document: fullFirestoreDocResourceName(`counter_shards/${hashString(docPath)}__${field}__${shardIndex}`),
      fieldTransforms: [{ fieldPath: 'value', increment: { integerValue: String(amount) } }],
    },
  };
}

function cleanText(val: unknown, maxLen = 200): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function safeKey(raw: unknown, prefix = 'key'): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${prefix}_${crypto.randomUUID()}`;
}

/**
 * Apply a money side effect exactly once. The deterministic marker document is
 * the idempotency key: if it exists the side effect already committed, and a
 * retry must not increment the same stats twice. If the first attempt crashed
 * before this commit, the marker is absent and the retry repairs it.
 */
async function applyMoneySideEffectsOnce(
  markerPath: string,
  writes: Array<Record<string, unknown>>,
): Promise<boolean> {
  const existing = await firestoreGetDoc(markerPath, { useAdmin: true }).catch(() => null);
  if (existing) return false;
  try {
    await firestoreCommitWrites(writes);
    return true;
  } catch (err) {
    if (isFirestoreConflictError(err)) {
      const recheck = await firestoreGetDoc(markerPath, { useAdmin: true }).catch(() => null);
      if (recheck) return false;
    }
    throw err;
  }
}


function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  const ms = parseTimestampMs(val);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function getDateKey(date = new Date()): string {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function assertSafeAdUrl(raw: unknown, fieldName: string, required = false): string {
  const cleaned = cleanText(raw, 1000);
  if (!cleaned) {
    if (required) throw new GatewayHttpError(400, 'functions/invalid-argument', `${fieldName} is required.`);
    return '';
  }
  if (/[\r\n\t\0]/.test(cleaned) || Array.from(cleaned).some((ch) => ch.charCodeAt(0) < 32)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `${fieldName} contains invalid control characters.`);
  }
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return cleaned;
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `${fieldName} must be a valid http(s) URL or internal path.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `${fieldName} must use http or https.`);
  }
  if (parsed.username || parsed.password) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `${fieldName} must not contain embedded credentials.`);
  }
  return parsed.href;
}

export function mapClientObjectiveToDb(objective: string): 'awareness' | 'traffic' | 'engagement' | 'conversion' | 'post_boost' {
  switch (String(objective || '').toLowerCase()) {
    case 'clicks':
    case 'profile_visits':
    case 'traffic':
      return 'traffic';
    case 'engagement':
      return 'engagement';
    case 'conversions':
    case 'conversion':
      return 'conversion';
    case 'post_boost':
      return 'post_boost';
    default:
      return 'awareness';
  }
}

export function serializeAdAccount(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return null;
  const currency = String(row.currency || 'USD_CENTS').toUpperCase() === 'COIN' ? 'COIN' : 'USD';
  const balanceCents = Math.max(0, Number(row.balance_minor ?? 0));
  const totalDepositedCents = Math.max(0, Number(row.total_deposited_minor ?? 0));
  const lifetimeSpendCents = Math.max(0, Number(row.total_spent_minor ?? 0));
  const refundedCents = Math.max(0, Number(row.total_refunded_minor ?? 0));
  return {
    id: String(row.id || row.owner_uid || ''),
    ownerId: String(row.owner_uid || ''),
    businessName: typeof row.business_name === 'string' ? row.business_name : null,
    verificationStatus: String(row.verification_status || 'unverified'),
    currency,
    balanceCents,
    totalDepositedCents,
    lifetimeSpendCents,
    reservedCents: 0,
    refundedCents,
    status: String(row.status || 'active'),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

export function serializeAdCampaign(row: Record<string, unknown>): Record<string, unknown> {
  const creative = (row.creative && typeof row.creative === 'object' ? row.creative : {}) as Record<string, unknown>;
  const targeting = (row.targeting && typeof row.targeting === 'object' ? row.targeting : {}) as Record<string, unknown>;
  const status = String(row.status || 'draft');
  const reviewStatus = typeof creative.reviewStatus === 'string'
    ? creative.reviewStatus
    : status === 'active' || status === 'approved' || status === 'completed' || status === 'paused'
      ? 'approved'
      : status === 'rejected'
        ? 'rejected'
        : status === 'pending_review'
          ? 'pending_review'
          : 'not_submitted';
  const budgetType = creative.budgetType === 'lifetime' ? 'lifetime' : 'daily';
  const budgetDailyCents = Number(row.budget_daily_minor || 0);
  const budgetTotalCents = Number(row.budget_total_minor || 0);
  const impressions = Number(row.impressions || 0);
  const clicks = Number(row.clicks || 0);
  const conversions = Number(row.conversions || 0);
  const spendCents = Number(row.spent_minor || 0);

  return {
    id: String(row.id || ''),
    campaignId: String(row.id || ''),
    advertiserId: String(row.owner_uid || ''),
    partnerCreatorId: typeof creative.partnerCreatorId === 'string' ? creative.partnerCreatorId : null,
    adAuthorizationId: typeof creative.adAuthorizationId === 'string' ? creative.adAuthorizationId : null,
    sourcePostId: typeof creative.sourcePostId === 'string' ? creative.sourcePostId : null,
    preservesOriginalPost: Boolean(creative.sourcePostId),
    promotionKind: typeof creative.promotionKind === 'string' ? creative.promotionKind : 'post',
    objective: typeof creative.clientObjective === 'string' ? creative.clientObjective : String(row.objective || 'reach'),
    title: String(row.name || 'Untitled Campaign'),
    budgetType,
    budgetCents: budgetType === 'daily' && budgetDailyCents > 0 ? budgetDailyCents : budgetTotalCents,
    budgetTotalCents,
    budgetDailyCents,
    spentCents: spendCents,
    bidCapCents: Number(row.bid_cpm_minor || 150),
    dailyFrequencyCap: Number(creative.dailyFrequencyCap || 3),
    currency: 'USD',
    durationDays: Number(creative.durationDays || 7),
    placements: Array.isArray(creative.placements) ? creative.placements : ['home'],
    targeting,
    headline: typeof creative.headline === 'string' ? creative.headline : String(row.name || ''),
    body: typeof creative.body === 'string' ? creative.body : '',
    mediaUrl: typeof creative.mediaUrl === 'string' ? creative.mediaUrl : '',
    destinationUrl: typeof creative.destinationUrl === 'string' ? creative.destinationUrl : '',
    ctaLabel: typeof creative.ctaLabel === 'string' ? creative.ctaLabel : 'Learn More',
    disclosureType: typeof creative.disclosureType === 'string' ? creative.disclosureType : 'sponsored_ad',
    complianceNotes: typeof creative.complianceNotes === 'string' ? creative.complianceNotes : '',
    sourcePostSnapshot: creative.sourcePostSnapshot || null,
    status,
    reviewStatus,
    reviewNotes: typeof row.moderation_notes === 'string' ? row.moderation_notes : '',
    metrics: {
      impressions,
      reach: impressions,
      clicks,
      conversions,
      spendCents,
    },
    startDate: row.starts_at || null,
    endDate: row.ends_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

export function serializeBillingEntry(row: Record<string, unknown>): Record<string, unknown> {
  const meta = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>;
  const entryType = String(row.entry_type || 'spend');
  return {
    id: String(row.id || ''),
    type: entryType === 'dispute_hold' ? 'dispute' : entryType,
    amountCents: Number(row.amount_minor || 0),
    currency: String(row.currency || 'USD_CENTS') === 'COIN' ? 'COIN' : 'USD',
    campaignId: row.campaign_id ? String(row.campaign_id) : null,
    paymentReference: typeof row.external_ref === 'string' ? row.external_ref : (typeof meta.paymentReference === 'string' ? meta.paymentReference : null),
    eventType: typeof meta.eventType === 'string' ? meta.eventType : null,
    balanceAfterCents: typeof meta.balanceAfterCents === 'number' ? meta.balanceAfterCents : null,
    status: String(row.status || 'settled'),
    createdAt: row.created_at || null,
  };
}

export function serializeDispute(row: Record<string, unknown>): Record<string, unknown> {
  const meta = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>;
  const rawStatus = String(meta.disputeStatus || row.status || 'open');
  const status = rawStatus === 'disputed' ? 'open' : rawStatus;
  return {
    id: String(row.id || ''),
    advertiserId: typeof meta.advertiserId === 'string' ? meta.advertiserId : '',
    campaignId: row.campaign_id ? String(row.campaign_id) : null,
    reason: typeof meta.reason === 'string' ? meta.reason : '',
    requestedAmountCents: Number(row.amount_minor || meta.requestedAmountCents || 0),
    status,
    resolutionNotes: typeof meta.resolutionNotes === 'string' ? meta.resolutionNotes : '',
    resolvedBy: typeof meta.resolvedBy === 'string' ? meta.resolvedBy : null,
    resolvedAt: typeof meta.resolvedAt === 'string' ? meta.resolvedAt : null,
    createdAt: row.created_at || null,
  };
}

async function ensureAdAccountRow(
  supabase: SupabaseClient,
  uid: string,
  businessName?: string | null,
): Promise<Record<string, unknown>> {
  const { data: existing } = await supabase
    .from('ad_accounts')
    .select('*')
    .eq('owner_uid', uid)
    .maybeSingle();
  if (existing) return existing as Record<string, unknown>;

  const { data: created, error } = await supabase
    .from('ad_accounts')
    .insert({
      owner_uid: uid,
      business_name: typeof businessName === 'string' ? businessName.slice(0, 120) : null,
    })
    .select('*')
    .single();
  if (error || !created) {
    throw new GatewayHttpError(500, 'functions/internal', error?.message || 'Could not initialize ad account.');
  }
  return created as Record<string, unknown>;
}

async function writeAdAuditLog(adminUid: string, action: string, targetId: string, details: Record<string, unknown>, targetType: string) {
  if (!getFirebaseAdminAvailability().configured) return;
  const logId = `audit_${crypto.randomUUID()}`;
  await firestorePatchDoc(
    `moderation_logs/${logId}`,
    {
      adminId: adminUid,
      action,
      targetId,
      targetType,
      details,
      createdAt: new Date(),
    },
    { useAdmin: true },
  ).catch(() => null);
}

// ---------------------------------------------------------------------------
// Advertising Center Handlers
// ---------------------------------------------------------------------------

export async function handleGetOrCreateAdAccount(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_acc:${caller.uid}`, 60, 60, true);
  const row = await ensureAdAccountRow(supabase, caller.uid, typeof body.businessName === 'string' ? body.businessName : null);
  const account = serializeAdAccount(row);
  return { success: true, account, adAccount: account };
}

export async function handleCreateAdCampaign(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_create:${caller.uid}`, 20, 60, true);

  const promotionKind = VALID_PROMOTION_KINDS.has(String(body.promotionKind)) ? String(body.promotionKind) : 'post';
  const clientObjective = VALID_CLIENT_OBJECTIVES.has(String(body.objective)) ? String(body.objective) : 'reach';
  const budgetType = VALID_BUDGET_TYPES.has(String(body.budgetType)) ? String(body.budgetType) : 'daily';
  const budgetCents = Number(body.budgetCents);
  if (!Number.isInteger(budgetCents) || budgetCents < 100 || budgetCents > 50_000_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'budgetCents must be an integer >= 100.');
  }

  const placementsRaw = Array.isArray(body.placements) ? body.placements : ['home'];
  if (placementsRaw.some((p) => BLOCKED_PRIVATE_PLACEMENTS.has(String(p || '').toLowerCase()))) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Private messaging and close-friends surfaces cannot be targeted by ads.');
  }
  const placements = [...new Set(placementsRaw.map((p) => String(p)).filter((p) => VALID_PLACEMENTS.has(p)))];
  if (placements.length === 0) placements.push('home');

  const sourcePostId = typeof body.sourcePostId === 'string' && body.sourcePostId.trim() ? body.sourcePostId.trim() : null;
  let partnerCreatorId: string | null = null;
  let adAuthorizationId: string | null = null;
  let sourcePostSnapshot: Record<string, unknown> | null = null;

  if (sourcePostId) {
    const postDoc = await firestoreGetDoc(`posts/${sourcePostId}`, { callerToken: caller.token });
    if (!postDoc || postDoc.isDeleted === true) {
      throw new GatewayHttpError(404, 'functions/not-found', 'Source post not found or deleted.');
    }
    sourcePostSnapshot = {
      type: postDoc.type || 'text',
      contentPreview: cleanText(postDoc.content, 280),
      thumbnailUrl: postDoc.thumbnailUrl || postDoc.mediaUrl || null,
      authorId: postDoc.authorId || null,
      authorName: postDoc.authorName || null,
    };
    const postAuthor = String(postDoc.authorId || '');
    if (postAuthor && postAuthor !== caller.uid) {
      const authCode = cleanText(body.adAuthorizationCode, 64);
      if (!authCode) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Promoting another creator’s post requires an active ad authorization code.');
      }
      // A non-empty string is not consent. Resolve the authorization the same
      // way the Firebase callable does: post + code + active, scoped to this
      // partner, and not expired.
      const authRows = await firestoreRunQuery('', {
        from: [{ collectionId: 'ad_authorizations' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'postId' }, op: 'EQUAL', value: { stringValue: sourcePostId } } },
              { fieldFilter: { field: { fieldPath: 'authCode' }, op: 'EQUAL', value: { stringValue: authCode } } },
              { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'active' } } },
            ],
          },
        },
        limit: 1,
      }, { callerToken: caller.token });
      const auth = authRows[0];
      if (!auth) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Promoting another creator’s post requires an active ad authorization code.');
      }
      if (auth.partnerId && String(auth.partnerId) !== caller.uid) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'This authorization code is scoped to another partner.');
      }
      const expiresMs = parseTimestampMs(auth.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs > 0 && expiresMs <= Date.now()) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', 'Ad authorization has expired.');
      }
      partnerCreatorId = postAuthor;
      adAuthorizationId = String(auth.__id || authCode);
    }
  }

  const title = cleanText(body.title || 'Untitled Campaign', 120) || 'Untitled Campaign';
  const durationDays = Math.max(1, Math.min(Number(body.durationDays) || 7, 90));
  const startsAt = toIsoOrNull(body.startDate) || new Date().toISOString();
  const endsAt = toIsoOrNull(body.endDate) || new Date(Date.parse(startsAt) + durationDays * 86_400_000).toISOString();

  const rawTargeting = (body.targeting && typeof body.targeting === 'object' ? body.targeting : {}) as Record<string, unknown>;
  const targeting = {
    locations: Array.isArray(rawTargeting.locations)
      ? rawTargeting.locations.slice(0, 20).map((s) => cleanText(s, 80)).filter(Boolean)
      : ['Global'],
    ageMin: Math.max(13, Math.min(Number(rawTargeting.ageMin) || 18, 65)),
    ageMax: Math.max(18, Math.min(Number(rawTargeting.ageMax) || 65, 99)),
    interests: Array.isArray(rawTargeting.interests)
      ? rawTargeting.interests.slice(0, 20).map((s) => cleanText(s, 60)).filter(Boolean)
      : [],
    keywords: Array.isArray(rawTargeting.keywords)
      ? [...new Set(rawTargeting.keywords.slice(0, 25).map((s) => cleanText(s, 40).toLowerCase()).filter(Boolean))]
      : [],
    languages: Array.isArray(rawTargeting.languages)
      ? rawTargeting.languages.slice(0, 10).map((s) => cleanText(s, 20)).filter(Boolean)
      : ['en'],
  };

  const destinationUrl = assertSafeAdUrl(body.destinationUrl, 'destinationUrl');
  const mediaUrl = assertSafeAdUrl(body.mediaUrl || sourcePostSnapshot?.thumbnailUrl || '', 'mediaUrl');
  const submitNow = body.submitForReview === true;
  const bidCapCents = Number.isInteger(Number(body.bidCapCents))
    ? Math.min(Math.max(MIN_AD_BID_CAP_CENTS, Number(body.bidCapCents)), 100_000)
    : 150;
  const dailyFrequencyCap = Math.max(1, Math.min(Number(body.dailyFrequencyCap) || 3, 20));
  const complianceNotes = cleanText(body.complianceNotes || '', 500);
  const ctaLabel = cleanText(body.ctaLabel || 'Learn More', 48) || 'Learn More';

  const accountRow = await ensureAdAccountRow(supabase, caller.uid);
  const totalBudgetCents = budgetType === 'daily' ? budgetCents * durationDays : budgetCents;
  const dailyBudgetCents = budgetType === 'daily' ? budgetCents : Math.max(100, Math.round(budgetCents / durationDays));

  const creative = {
    promotionKind,
    clientObjective,
    budgetType,
    durationDays,
    dailyFrequencyCap,
    placements,
    sourcePostId,
    partnerCreatorId,
    adAuthorizationId,
    sourcePostSnapshot,
    headline: cleanText(body.headline || title, 160),
    body: cleanText(body.body || sourcePostSnapshot?.contentPreview || '', 1000),
    ctaLabel,
    destinationUrl,
    mediaUrl,
    disclosureType: body.disclosureType === 'paid_partnership'
      ? 'paid_partnership'
      : body.disclosureType === 'own_promotion'
        ? 'own_promotion'
        : 'sponsored_ad',
    complianceNotes,
    reviewStatus: submitNow ? 'pending_review' : 'not_submitted',
  };

  const { data: inserted, error } = await supabase
    .from('ad_campaigns')
    .insert({
      ad_account_id: accountRow.id,
      owner_uid: caller.uid,
      name: title,
      objective: mapClientObjectiveToDb(clientObjective),
      status: submitNow ? 'pending_review' : 'draft',
      budget_total_minor: totalBudgetCents,
      budget_daily_minor: dailyBudgetCents,
      bid_cpm_minor: bidCapCents,
      targeting,
      creative,
      starts_at: startsAt,
      ends_at: endsAt,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    throw new GatewayHttpError(500, 'functions/internal', error?.message || 'Failed to create ad campaign.');
  }

  if (sourcePostId && getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `posts/${sourcePostId}`,
      {
        adCampaignId: inserted.id,
        adReviewStatus: submitNow ? 'pending_review' : 'none',
        updatedAt: new Date(),
      },
      { useAdmin: true, fieldPaths: ['adCampaignId', 'adReviewStatus', 'updatedAt'] },
    ).catch(() => null);
  }

  return {
    success: true,
    campaignId: inserted.id,
    status: inserted.status,
    reviewStatus: creative.reviewStatus,
    campaign: serializeAdCampaign(inserted as Record<string, unknown>),
  };
}

export async function handleUpdateAdCampaign(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_upd:${caller.uid}`, 30, 60, true);
  const campaignId = String(body.campaignId || '').trim();
  const updates = (body.updates && typeof body.updates === 'object' ? body.updates : {}) as Record<string, unknown>;
  if (!campaignId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'campaignId is required.');

  const { data: existing, error } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('id', campaignId)
    .maybeSingle();
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
  if (!existing) throw new GatewayHttpError(404, 'functions/not-found', 'Campaign not found.');
  if (existing.owner_uid !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the campaign owner can update it.');
  }

  const prevCreative = (existing.creative && typeof existing.creative === 'object' ? existing.creative : {}) as Record<string, unknown>;
  const nextCreative: Record<string, unknown> = { ...prevCreative };
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if (typeof updates.title === 'string' && updates.title.trim()) {
    patch.name = cleanText(updates.title, 120);
  }
  if (VALID_CLIENT_OBJECTIVES.has(String(updates.objective))) {
    const obj = String(updates.objective);
    nextCreative.clientObjective = obj;
    patch.objective = mapClientObjectiveToDb(obj);
  }
  if (VALID_BUDGET_TYPES.has(String(updates.budgetType))) {
    nextCreative.budgetType = String(updates.budgetType);
  }
  if (updates.bidCapCents !== undefined) {
    const nextBid = Number(updates.bidCapCents);
    if (!Number.isInteger(nextBid) || nextBid < MIN_AD_BID_CAP_CENTS || nextBid > 100_000) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'bidCapCents must be an integer between 50 and 100000.');
    }
    patch.bid_cpm_minor = nextBid;
  }
  if (updates.dailyFrequencyCap !== undefined) {
    const nextFrequency = Number(updates.dailyFrequencyCap);
    if (!Number.isInteger(nextFrequency) || nextFrequency < 1 || nextFrequency > 20) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'dailyFrequencyCap must be an integer between 1 and 20.');
    }
    nextCreative.dailyFrequencyCap = nextFrequency;
  }
  if (updates.budgetCents !== undefined) {
    const nextBudget = Number(updates.budgetCents);
    if (!Number.isInteger(nextBudget) || nextBudget < 100 || nextBudget > 50_000_000) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'budgetCents must be an integer >= 100.');
    }
    const durationDays = Math.max(1, Number(nextCreative.durationDays || 7));
    const bt = nextCreative.budgetType === 'lifetime' ? 'lifetime' : 'daily';
    const nextTotal = bt === 'daily' ? nextBudget * durationDays : nextBudget;
    // `budgetCents` is a daily figure for a daily campaign. Comparing it
    // directly against lifetime spend rejected a valid daily budget whenever
    // total spend exceeded one day's amount.
    if (nextTotal < Number(existing.spent_minor || 0)) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Campaign budget cannot be reduced below amount already spent.');
    }
    patch.budget_total_minor = nextTotal;
    patch.budget_daily_minor = bt === 'daily' ? nextBudget : Math.max(100, Math.round(nextBudget / durationDays));
  }
  if (Array.isArray(updates.placements)) {
    if (updates.placements.some((p) => BLOCKED_PRIVATE_PLACEMENTS.has(String(p || '').toLowerCase()))) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Private messaging and close-friends surfaces cannot be targeted by ads.');
    }
    const cleanPlacements = [...new Set(updates.placements.map((p) => String(p)).filter((p) => VALID_PLACEMENTS.has(p)))];
    if (cleanPlacements.length > 0) nextCreative.placements = cleanPlacements;
  }
  if (updates.targeting && typeof updates.targeting === 'object') {
    const nextTgt = { ...(existing.targeting as Record<string, unknown> || {}), ...(updates.targeting as Record<string, unknown>) };
    if (Array.isArray(nextTgt.keywords)) {
      nextTgt.keywords = [...new Set(nextTgt.keywords.slice(0, 25).map((s) => cleanText(s, 40).toLowerCase()).filter(Boolean))];
    }
    patch.targeting = nextTgt;
  }

  let creativeChanged = false;
  for (const field of ['headline', 'body', 'ctaLabel', 'destinationUrl', 'mediaUrl'] as const) {
    if (typeof updates[field] === 'string') {
      const val = field === 'destinationUrl' || field === 'mediaUrl'
        ? assertSafeAdUrl(updates[field], field)
        : cleanText(updates[field], field === 'body' ? 1000 : 160);
      if (val !== prevCreative[field]) creativeChanged = true;
      nextCreative[field] = val;
    }
  }
  if (creativeChanged && (existing.status === 'active' || prevCreative.reviewStatus === 'approved')) {
    patch.status = 'paused';
    nextCreative.reviewStatus = 'pending_review';
  }
  patch.creative = nextCreative;

  const { data: updated, error: updErr } = await supabase
    .from('ad_campaigns')
    .update(patch)
    .eq('id', campaignId)
    .select('*')
    .single();
  if (updErr || !updated) throw new GatewayHttpError(500, 'functions/internal', updErr?.message || 'Failed to update campaign.');

  return { success: true, campaignId, campaign: serializeAdCampaign(updated as Record<string, unknown>) };
}

export async function handleSetAdCampaignStatus(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_status:${caller.uid}`, 30, 60, true);
  const campaignId = String(body.campaignId || '').trim();
  const rawStatus = String(body.status || '').trim().toLowerCase();
  const mappedStatus = rawStatus === 'ended' ? 'completed' : rawStatus;
  if (!campaignId || !ADVERTISER_MUTABLE_STATUSES.has(rawStatus)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid campaignId and advertiser-mutable status are required.');
  }

  const [{ data: campaign }, { data: account }] = await Promise.all([
    supabase.from('ad_campaigns').select('*').eq('id', campaignId).maybeSingle(),
    supabase.from('ad_accounts').select('*').eq('owner_uid', caller.uid).maybeSingle(),
  ]);
  if (!campaign) throw new GatewayHttpError(404, 'functions/not-found', 'Campaign not found.');
  if (campaign.owner_uid !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the advertiser can change campaign status.');
  }

  const creative = (campaign.creative && typeof campaign.creative === 'object' ? campaign.creative : {}) as Record<string, unknown>;
  if (mappedStatus === 'active') {
    const reviewStatus = String(creative.reviewStatus || '');
    if (campaign.status === 'rejected' || reviewStatus !== 'approved') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Campaign must pass ad review before activation.');
    }
    if (String(account?.status || '') === 'suspended' || String(account?.status || '') === 'restricted') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This ad account is restricted and cannot activate delivery.');
    }
    const balanceCents = Math.max(0, Number(account?.balance_minor || 0));
    if (balanceCents < 100) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Available unreserved ad account balance is insufficient to activate delivery.');
    }
  }

  const { error: updErr } = await supabase
    .from('ad_campaigns')
    .update({ status: mappedStatus, updated_at: new Date().toISOString() })
    .eq('id', campaignId);
  if (updErr) throw new GatewayHttpError(500, 'functions/internal', updErr.message);

  return { success: true, campaignId, status: rawStatus === 'ended' ? 'ended' : mappedStatus };
}

export async function handleSubmitAdCampaignForReview(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_submit:${caller.uid}`, 20, 60, true);
  const campaignId = String(body.campaignId || '').trim();
  const complianceNotes = cleanText(body.complianceNotes || '', 500);
  if (!campaignId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'campaignId is required.');

  const { data: campaign } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('id', campaignId)
    .maybeSingle();
  if (!campaign) throw new GatewayHttpError(404, 'functions/not-found', 'Campaign not found.');
  if (campaign.owner_uid !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the campaign owner can submit for review.');
  }

  const prevCreative = (campaign.creative && typeof campaign.creative === 'object' ? campaign.creative : {}) as Record<string, unknown>;
  const nextCreative = {
    ...prevCreative,
    complianceNotes: complianceNotes || prevCreative.complianceNotes || '',
    reviewStatus: 'pending_review',
  };

  const { error } = await supabase
    .from('ad_campaigns')
    .update({
      status: 'pending_review',
      creative: nextCreative,
      moderation_notes: complianceNotes || campaign.moderation_notes || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', campaignId);
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);

  const sourcePostId = typeof prevCreative.sourcePostId === 'string' ? prevCreative.sourcePostId : null;
  if (sourcePostId && getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `posts/${sourcePostId}`,
      { adReviewStatus: 'pending_review', updatedAt: new Date() },
      { useAdmin: true, fieldPaths: ['adReviewStatus', 'updatedAt'] },
    ).catch(() => null);
  }

  return { success: true, campaignId, reviewId: `rev_${campaignId}`, status: 'pending_review' };
}

export async function handleListAdCampaigns(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_list:${caller.uid}`, 60, 60, true);
  const limitNum = Math.min(Math.max(1, Number(body.limit || 50)), 100);
  const { data, error } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('owner_uid', caller.uid)
    .order('created_at', { ascending: false })
    .limit(limitNum);
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
  return {
    success: true,
    campaigns: (data || []).map((row) => serializeAdCampaign(row as Record<string, unknown>)),
  };
}

export async function handleGetEligibleFeedAds(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_feed:${caller.uid}`, 60, 60, true);
  const placement = VALID_PLACEMENTS.has(String(body.placement)) ? String(body.placement) : 'home';
  const limitNum = Math.min(Math.max(1, Number(body.limit || 5)), 15);
  const searchQuery = placement === 'search' ? cleanText(body.query || '', 160).toLowerCase() : '';
  const searchTokens = searchQuery.split(/[^a-z0-9#]+/).filter((t) => t.length >= 2).slice(0, 8);
  const nowMs = Date.now();

  const { data, error } = await supabase
    .from('ad_campaigns')
    .select('id, owner_uid, name, creative, targeting, objective, bid_cpm_minor, spent_minor, budget_total_minor, starts_at, ends_at')
    .eq('status', 'active')
    .order('bid_cpm_minor', { ascending: false })
    .limit(50);
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);

  const candidates = (data || []).filter((c) => {
    if (!c || c.owner_uid === caller.uid) return false;
    if (Number(c.spent_minor || 0) >= Number(c.budget_total_minor || 0)) return false;
    if (c.starts_at && Date.parse(String(c.starts_at)) > nowMs) return false;
    if (c.ends_at && Date.parse(String(c.ends_at)) < nowMs) return false;
    const creative = (c.creative && typeof c.creative === 'object' ? c.creative : {}) as Record<string, unknown>;
    const placements = Array.isArray(creative.placements) ? creative.placements : ['home'];
    if (!placements.includes(placement)) return false;
    return true;
  });

  if (candidates.length === 0) return { success: true, ads: [] };

  const ownerUids = [...new Set(candidates.map((c) => String(c.owner_uid)))];
  const { data: accounts } = await supabase
    .from('ad_accounts')
    .select('owner_uid, business_name, balance_minor, status')
    .in('owner_uid', ownerUids);
  const accountByOwner = new Map<string, Record<string, unknown>>(
    (accounts || []).map((a) => [String(a.owner_uid), a as Record<string, unknown>]),
  );

  // One bounded block query in each direction, not one pair check per owner.
  const blockedOwners = new Set<string>();
  const chunks: string[][] = [];
  for (let i = 0; i < ownerUids.length; i += 30) chunks.push(ownerUids.slice(i, i + 30));
  const blockQueries = chunks.flatMap((chunk) => [
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
            { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'IN', value: { arrayValue: { values: chunk.map((id) => ({ stringValue: id })) } } } },
          ],
        },
      },
      limit: Math.max(1, chunk.length),
    }, { useAdmin: true }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
            { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'IN', value: { arrayValue: { values: chunk.map((id) => ({ stringValue: id })) } } } },
          ],
        },
      },
      limit: Math.max(1, chunk.length),
    }, { useAdmin: true }),
  ]);
  const blockRows = await Promise.all(blockQueries).catch(() => null);
  if (!blockRows) return { success: true, ads: [] };
  for (const row of blockRows.flat()) {
    const other = String(row.blockerId === caller.uid ? row.blockedId : row.blockerId);
    if (other) blockedOwners.add(other);
  }

  // A creator-sponsored ad may reference a post; its snapshot must not leak a
  // private/expired/deleted post. Verify every referenced post in one batch.
  const sourceIds = [...new Set(candidates
    .map((c) => String(((c.creative || {}) as Record<string, unknown>).sourcePostId || ''))
    .filter(Boolean))];
  const sourcePosts = sourceIds.length
    ? await firestoreBatchGetDocs(sourceIds.map((id) => `posts/${id}`), { useAdmin: true }).catch(() => null)
    : {};
  if (sourcePosts === null) return { success: true, ads: [] };

  const eligibleOwners = [...new Set(candidates
    .filter((row) => {
      const acc = accountByOwner.get(String(row.owner_uid));
      return Boolean(acc && acc.status !== 'suspended' && acc.status !== 'restricted'
        && Number(acc.balance_minor || 0) >= MIN_AD_IMPRESSION_CENTS);
    })
    .map((row) => String(row.owner_uid)))];
  let userProfiles: Record<string, Record<string, unknown> | null> = {};
  if (eligibleOwners.length > 0) {
    // Only hydrate advertisers that can actually be served. Fetching profiles
    // for all 50 candidates was one rule-authorized read per owner before the
    // loop trimmed the list to `limitNum`.
    userProfiles = await firestoreBatchGetDocs(
      eligibleOwners.slice(0, Math.max(limitNum * 2, 10)).map((id) => `users/${id}`),
      { useAdmin: true },
    ).catch(() => ({}));
  }

  const ads: Array<Record<string, unknown>> = [];
  for (const row of candidates) {
    const ownerId = String(row.owner_uid);
    if (blockedOwners.has(ownerId)) continue;
    const acc = accountByOwner.get(ownerId);
    if (!acc || acc.status === 'suspended' || acc.status === 'restricted' || Number(acc.balance_minor || 0) < MIN_AD_IMPRESSION_CENTS) continue;

    const creative = (row.creative && typeof row.creative === 'object' ? row.creative : {}) as Record<string, unknown>;
    const sourcePostId = typeof creative.sourcePostId === 'string' ? creative.sourcePostId : null;
    if (sourcePostId) {
      const sourcePost = sourcePosts[`posts/${sourcePostId}`] as Record<string, unknown> | null;
      const expiresMs = sourcePost?.expiresAt ? parseTimestampMs(sourcePost.expiresAt) : NaN;
      const unreadable = !sourcePost
        || sourcePost.isDeleted === true
        || (sourcePost.status && sourcePost.status !== 'published')
        || (sourcePost.visibility && sourcePost.visibility !== 'public')
        || sourcePost.authorIsPrivate === true
        || (Number.isFinite(expiresMs) && expiresMs <= nowMs);
      if (unreadable) continue;
    }
    const targeting = (row.targeting && typeof row.targeting === 'object' ? row.targeting : {}) as Record<string, unknown>;
    const headline = String(creative.headline || row.name || 'Sponsored');
    const bodyText = String(creative.body || '');
    const campKeywords = Array.isArray(targeting.keywords) ? targeting.keywords.map((k) => String(k || '').toLowerCase()) : [];

    if (placement === 'search' && searchTokens.length > 0 && campKeywords.length > 0) {
      const haystack = `${headline} ${bodyText} ${campKeywords.join(' ')}`.toLowerCase();
      if (!searchTokens.some((tok) => haystack.includes(tok))) continue;
    }

    const advUser = userProfiles[`users/${ownerId}`] || {};
    ads.push({
      id: String(row.id),
      campaignId: String(row.id),
      advertiserId: ownerId,
      advertiserName: String(advUser.displayName || advUser.username || acc.business_name || headline),
      advertiserAvatar: typeof advUser.photoURL === 'string' ? advUser.photoURL : null,
      partnerCreatorId: typeof creative.partnerCreatorId === 'string' ? creative.partnerCreatorId : null,
      sourcePostId,
      promotionKind: String(creative.promotionKind || 'post'),
      objective: String(creative.clientObjective || row.objective || 'reach'),
      title: headline,
      headline,
      description: bodyText,
      body: bodyText,
      mediaUrl: typeof creative.mediaUrl === 'string' && creative.mediaUrl ? creative.mediaUrl : null,
      thumbnailUrl: typeof creative.mediaUrl === 'string' && creative.mediaUrl ? creative.mediaUrl : null,
      ctaLabel: String(creative.ctaLabel || 'Learn More'),
      destinationUrl: typeof creative.destinationUrl === 'string' && creative.destinationUrl ? creative.destinationUrl : null,
      disclosureType: String(creative.disclosureType || 'sponsored_ad'),
      sourcePostSnapshot: creative.sourcePostSnapshot || null,
      placements: Array.isArray(creative.placements) ? creative.placements : ['home'],
      keywords: campKeywords,
      targeting,
    });
    if (ads.length >= limitNum) break;
  }

  return { success: true, ads };
}

export async function handleGetAdCampaignAnalytics(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_analytics:${caller.uid}`, 60, 60, true);
  const campaignId = String(body.campaignId || '').trim();
  if (!campaignId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'campaignId is required.');

  const { data: campaignRow, error } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('id', campaignId)
    .maybeSingle();
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
  if (!campaignRow) throw new GatewayHttpError(404, 'functions/not-found', 'Campaign not found.');

  const serialized = serializeAdCampaign(campaignRow as Record<string, unknown>);
  const isOwnerOrPartner =
    serialized.advertiserId === caller.uid ||
    serialized.partnerCreatorId === caller.uid ||
    (await checkIsAdminCaller(caller));
  if (!isOwnerOrPartner) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Access denied to campaign analytics.');
  }

  const { data: events, error: evtErr } = await supabase
    .from('ad_delivery_events')
    .select('event_type, viewer_uid, billed_minor, created_at')
    .eq('campaign_id', campaignId)
    .order('created_at', { ascending: false })
    .limit(5000);
  if (evtErr) throw new GatewayHttpError(500, 'functions/internal', evtErr.message);

  const dailyMap = new Map<string, { dateKey: string; impressions: number; clicks: number; conversions: number; spendCents: number }>();
  let convCount = 0;

  for (const evt of events || []) {
    const dk = getDateKey(evt.created_at ? new Date(String(evt.created_at)) : new Date());
    const bucket = dailyMap.get(dk) || { dateKey: dk, impressions: 0, clicks: 0, conversions: 0, spendCents: 0 };
    if (evt.event_type === 'impression') {
      bucket.impressions += 1;
    } else if (evt.event_type === 'click') {
      bucket.clicks += 1;
    } else if (evt.event_type === 'conversion') {
      bucket.conversions += 1;
      convCount += 1;
    }
    bucket.spendCents += Number(evt.billed_minor || 0);
    dailyMap.set(dk, bucket);
  }

  const { data: reachRow, error: reachErr } = await supabase
    .rpc('arvdoul_ad_campaign_reach', { p_campaign_id: campaignId });
  if (reachErr) throw new GatewayHttpError(500, 'functions/internal', reachErr.message);
  const impressions = Number(campaignRow.impressions || 0);
  const clicks = Number(campaignRow.clicks || 0);
  const conversions = Math.max(Number(campaignRow.conversions || 0), convCount);
  const spendCents = Number(campaignRow.spent_minor || 0);
  const reach = Math.max(0, Number(reachRow || 0));
  const ctr = impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0;
  const cpmCents = impressions > 0 ? Math.round((spendCents / impressions) * 1000) : 0;
  const cpcCents = clicks > 0 ? Math.round(spendCents / clicks) : 0;

  const daily = Array.from(dailyMap.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey)).slice(0, 60);

  return {
    success: true,
    campaign: serialized,
    summary: { impressions, reach, clicks, conversions, spendCents, ctr, cpmCents, cpcCents },
    daily,
    conversionsCount: conversions,
  };
}

export async function handleRecordAdDeliveryEvent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_evt:${caller.uid}`, 120, 60, true);
  const campaignId = String(body.campaignId || '').trim();
  const eventType = String(body.eventType || '').toLowerCase();
  if (!campaignId || !['impression', 'click', 'conversion'].includes(eventType)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid campaignId and eventType required.');
  }

  const { data: campaign } = await supabase
    .from('ad_campaigns')
    .select('id, owner_uid, ad_account_id, status, budget_total_minor, spent_minor, bid_cpm_minor, impressions, clicks, conversions, starts_at, ends_at, creative')
    .eq('id', campaignId)
    .maybeSingle();

  if (!campaign) throw new GatewayHttpError(404, 'functions/not-found', 'Campaign not found.');
  if (campaign.owner_uid === caller.uid) {
    return { success: true, counted: false, reason: 'self_delivery', chargedCents: 0 };
  }
  if (campaign.status !== 'active') {
    return { success: true, counted: false, reason: 'inactive_campaign', chargedCents: 0 };
  }
  const nowMs = Date.now();
  if ((campaign.starts_at && Date.parse(String(campaign.starts_at)) > nowMs) || (campaign.ends_at && Date.parse(String(campaign.ends_at)) < nowMs)) {
    return { success: true, counted: false, reason: 'outside_schedule', chargedCents: 0 };
  }

  const dateKey = getDateKey();
  const placement = VALID_PLACEMENTS.has(String(body.placement)) ? String(body.placement) : 'home';

  // `dailyFrequencyCap` was displayed in the advertiser UI but never enforced,
  // and the minute-bucketed key let one viewer bill an impression every minute
  // (and a click every minute) for the life of the campaign. Enforce the
  // advertiser's cap server-side; a click is one billable event per viewer per
  // campaign per day.
  const creative = (campaign.creative && typeof campaign.creative === 'object'
    ? campaign.creative
    : {}) as Record<string, unknown>;
  const dailyCap = Math.max(1, Math.min(Number(creative.dailyFrequencyCap) || 3, 20));
  const eventCap = eventType === 'click' ? 1 : eventType === 'impression' ? dailyCap : 1;
  if (eventType !== 'conversion') {
    const dayStart = new Date(`${dateKey}T00:00:00.000Z`).toISOString();
    const { count, error: countErr } = await supabase
      .from('ad_delivery_events')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('viewer_uid', caller.uid)
      .eq('event_type', eventType)
      .gte('created_at', dayStart);
    if (countErr) throw new GatewayHttpError(500, 'functions/internal', countErr.message);
    if (Number(count || 0) >= eventCap) {
      return { success: true, recorded: false, counted: false, reason: 'frequency_cap', chargedCents: 0 };
    }
  }

  // Server-owned dedupe key. A client-supplied key let one viewer mint an
  // unlimited number of billable clicks by varying it.
  const idempotencyKey = eventType === 'conversion'
    ? `conv_${caller.uid}_${campaignId}_${dateKey}`
    : eventType === 'click'
      ? `click:${campaignId}:${caller.uid}:${dateKey}`
      : `impression:${campaignId}:${caller.uid}:${Math.floor(nowMs / 60_000)}`;

  const bidCap = Math.max(MIN_AD_BID_CAP_CENTS, Number(campaign.bid_cpm_minor || 150));
  const rawCharge = eventType === 'click'
    ? Math.min(bidCap, Math.max(MIN_AD_CLICK_CENTS, Math.round(bidCap * 0.25)))
    : eventType === 'impression'
      ? Math.min(bidCap, Math.max(MIN_AD_IMPRESSION_CENTS, Math.round(bidCap * 0.04)))
      : 0;

  const { data: insertedEvt, error: evtErr } = await supabase
    .from('ad_delivery_events')
    .upsert(
      {
        idempotency_key: idempotencyKey,
        campaign_id: campaignId,
        viewer_uid: caller.uid,
        event_type: eventType,
        placement,
        billed_minor: 0,
        metadata: body.valueCents ? { valueCents: Number(body.valueCents) || 0 } : {},
      },
      { onConflict: 'idempotency_key', ignoreDuplicates: true },
    )
    .select('id')
    .maybeSingle();
  if (evtErr) throw new GatewayHttpError(500, 'functions/internal', evtErr.message);

  let billedMinor = 0;
  if (insertedEvt?.id) {
    // Balance, campaign counters and the spend ledger move in one SQL
    // transaction; a concurrent event can no longer overwrite a charge.
    const { data: chargeData, error: chargeErr } = await supabase.rpc('arvdoul_charge_ad_delivery', {
      p_campaign_id: campaignId,
      p_event_id: insertedEvt.id,
      p_event_type: eventType,
      p_amount_minor: rawCharge,
      p_idempotency_key: `ad_spend_${idempotencyKey}`,
      p_revenue_key: `ad_rev_${idempotencyKey}`,
      p_metadata: { eventType, placement },
    });
    if (chargeErr) throw new GatewayHttpError(500, 'functions/internal', chargeErr.message);
    const charge = Array.isArray(chargeData) ? chargeData[0] : chargeData;
    billedMinor = charge?.applied ? rawCharge : 0;
  }

  return { success: true, recorded: true, counted: Boolean(insertedEvt?.id), chargedCents: billedMinor, idempotencyKey };
}

export async function handleTrackAdConversion(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  const campaignId = String(body.campaignId || '').trim();
  if (!campaignId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'campaignId is required.');
  // Billing-adjacent: fail closed if the limiter is unavailable.
  await enforceRateLimit(supabase, `ad_conv:${caller.uid}`, 30, 60, true);
  const dateKey = getDateKey();
  const safeType = cleanText(body.eventType || 'click', 32) || 'click';
  const res = await handleRecordAdDeliveryEvent(supabase, caller, {
    campaignId,
    eventType: 'conversion',
    valueCents: Number(body.valueCents || 0),
    idempotencyKey: `conv_${caller.uid}_${campaignId}_${safeType}_${dateKey}`,
  });
  return { success: true, counted: res.counted, conversionId: res.idempotencyKey };
}

export async function handleGetAdBillingLedger(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_billing:${caller.uid}`, 60, 60, true);
  const limitNum = Math.min(Math.max(1, Number(body.limit || 50)), 100);
  const { data: accountRow } = await supabase
    .from('ad_accounts')
    .select('*')
    .eq('owner_uid', caller.uid)
    .maybeSingle();

  if (!accountRow) {
    return { success: true, account: null, entries: [], disputes: [] };
  }

  const { data, error } = await supabase
    .from('ad_billing_ledger')
    .select('*')
    .eq('ad_account_id', accountRow.id)
    .order('created_at', { ascending: false })
    .limit(limitNum);
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);

  const rows = (data || []) as Array<Record<string, unknown>>;
  const entries = rows
    .filter((r) => r.entry_type !== 'dispute_hold')
    .map((r) => serializeBillingEntry(r));
  const disputes = rows
    .filter((r) => r.entry_type === 'dispute_hold' || (r.metadata as Record<string, unknown> | undefined)?.kind === 'dispute')
    .map((r) => serializeDispute(r));

  return {
    success: true,
    account: serializeAdAccount(accountRow as Record<string, unknown>),
    entries,
    disputes,
  };
}

export async function handleListAdInvoices(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_inv:${caller.uid}`, 60, 60, true);
  const limitNum = Math.min(Math.max(1, Number(body.limit || 50)), 100);
  const { data: accountRow } = await supabase
    .from('ad_accounts')
    .select('*')
    .eq('owner_uid', caller.uid)
    .maybeSingle();

  const account = serializeAdAccount((accountRow as Record<string, unknown>) || null);
  if (!accountRow) {
    return {
      success: true,
      account: null,
      invoices: [],
      summary: {
        invoiceCount: 0,
        totalDepositedCents: 0,
        totalRefundedCents: 0,
        lifetimeSpendCents: 0,
        balanceCents: 0,
        currency: 'USD',
      },
    };
  }

  const { data: rows, error } = await supabase
    .from('ad_billing_ledger')
    .select('*')
    .eq('ad_account_id', accountRow.id)
    .in('entry_type', ['deposit', 'refund'])
    .order('created_at', { ascending: false })
    .limit(limitNum);
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);

  const invoices = (rows || []).map((r) => {
    const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
    const amt = Number(r.amount_minor || 0);
    return {
      id: String(r.id),
      invoiceNumber: `INV-AD-${String(r.id).slice(0, 8).toUpperCase()}`,
      type: r.entry_type,
      // A won dispute restores the refund row to `settled`; it is no longer a
      // refund credit note.
      status: r.entry_type === 'refund'
        ? (String(r.status || '') === 'settled' ? 'restored' : String(r.status || 'refunded'))
        : 'paid',
      amountCents: amt,
      currency: String(r.currency || 'USD_CENTS') === 'COIN' ? 'COIN' : 'USD',
      reference: r.external_ref || meta.paymentReference || meta.disputeId || null,
      createdAt: r.created_at || null,
    };
  });

  return {
    success: true,
    account,
    invoices,
    summary: {
      invoiceCount: invoices.length,
      // `invoices` is a bounded page. Totals come from the account aggregate,
      // never from the visible rows.
      totalDepositedCents: Number(account?.totalDepositedCents || 0),
      totalRefundedCents: Number(account?.refundedCents || 0),
      lifetimeSpendCents: Number(account?.lifetimeSpendCents || 0),
      balanceCents: Number(account?.balanceCents || 0),
      currency: String(account?.currency || 'USD'),
    },
  };
}

export async function handleRequestAdRefundOrDispute(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_dispute:${caller.uid}`, 10, 60, true);
  const campaignId = typeof body.campaignId === 'string' && body.campaignId.trim() ? body.campaignId.trim() : null;
  const reason = cleanText(body.reason, 500);
  const amount = Number(body.requestedAmountCents);
  if (!reason || !Number.isInteger(amount) || amount < 100) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid reason and requestedAmountCents (>= 100) are required.');
  }

  const accountRow = await ensureAdAccountRow(supabase, caller.uid);
  if (campaignId) {
    const { data: camp } = await supabase
      .from('ad_campaigns')
      .select('id, owner_uid')
      .eq('id', campaignId)
      .maybeSingle();
    if (!camp || camp.owner_uid !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Campaign does not belong to your ad account.');
    }
  }

  const { data: inserted, error } = await supabase
    .from('ad_billing_ledger')
    .insert({
      idempotency_key: `ad_dispute_${caller.uid}_${crypto.randomUUID()}`,
      ad_account_id: accountRow.id,
      campaign_id: campaignId,
      entry_type: 'dispute_hold',
      amount_minor: amount,
      currency: accountRow.currency || 'USD_CENTS',
      status: 'disputed',
      metadata: {
        kind: 'dispute',
        advertiserId: caller.uid,
        reason,
        requestedAmountCents: amount,
        disputeStatus: 'open',
      },
    })
    .select('*')
    .single();
  if (error || !inserted) throw new GatewayHttpError(500, 'functions/internal', error?.message || 'Could not submit dispute.');

  return { success: true, disputeId: inserted.id, status: 'open' };
}

export async function handleListAdModerationQueue(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  await enforceRateLimit(supabase, `ad_mod_q:${caller.uid}`, 60, 60, true);

  const statusFilter = typeof body.status === 'string' && body.status.trim() ? body.status.trim() : 'pending_review';
  const [{ data: campRows, error: cErr }, { data: disputeRows, error: dErr }] = await Promise.all([
    supabase
      .from('ad_campaigns')
      .select('*')
      .eq('status', statusFilter)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('ad_billing_ledger')
      .select('*')
      .eq('entry_type', 'dispute_hold')
      .eq('status', 'disputed')
      .order('created_at', { ascending: false })
      .limit(50),
  ]);
  if (cErr) throw new GatewayHttpError(500, 'functions/internal', cErr.message);
  if (dErr) throw new GatewayHttpError(500, 'functions/internal', dErr.message);

  const reviews = (campRows || []).map((row) => {
    const camp = serializeAdCampaign(row as Record<string, unknown>);
    return {
      id: `rev_${camp.id}`,
      campaignId: camp.id,
      advertiserId: camp.advertiserId,
      sourcePostId: camp.sourcePostId,
      status: camp.status,
      notes: camp.complianceNotes || '',
      campaign: camp,
      createdAt: camp.createdAt,
    };
  });

  const disputes = (disputeRows || [])
    .map((r) => serializeDispute(r as Record<string, unknown>))
    .filter((d) => d.status === 'open');

  return { success: true, reviews, disputes };
}

export async function handleReviewAdCampaign(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  await enforceRateLimit(supabase, `ad_review:${caller.uid}`, 60, 60, true);

  const campaignId = String(body.campaignId || '').trim();
  const decision = String(body.decision || '').trim();
  const notes = cleanText(body.notes || '', 500);
  if (!campaignId || (decision !== 'approved' && decision !== 'rejected')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'campaignId and decision (approved|rejected) required.');
  }

  const { data: campaign } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('id', campaignId)
    .maybeSingle();
  if (!campaign) throw new GatewayHttpError(404, 'functions/not-found', 'Campaign not found.');

  const { data: acc } = await supabase
    .from('ad_accounts')
    .select('balance_minor')
    .eq('id', campaign.ad_account_id)
    .maybeSingle();
  const hasBalance = Number(acc?.balance_minor || 0) >= 100;
  const resolvedStatus = decision === 'approved' ? (hasBalance ? 'active' : 'paused') : 'rejected';

  const prevCreative = (campaign.creative && typeof campaign.creative === 'object' ? campaign.creative : {}) as Record<string, unknown>;
  const { error: updErr } = await supabase
    .from('ad_campaigns')
    .update({
      status: resolvedStatus,
      moderation_notes: notes,
      creative: { ...prevCreative, reviewStatus: decision, reviewedBy: caller.uid, reviewedAt: new Date().toISOString() },
      updated_at: new Date().toISOString(),
    })
    .eq('id', campaignId);
  if (updErr) throw new GatewayHttpError(500, 'functions/internal', updErr.message);

  if (typeof prevCreative.sourcePostId === 'string' && getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `posts/${prevCreative.sourcePostId}`,
      { adReviewStatus: decision, updatedAt: new Date() },
      { useAdmin: true, fieldPaths: ['adReviewStatus', 'updatedAt'] },
    ).catch(() => null);
  }

  await writeAdAuditLog(
    caller.uid,
    `ad_campaign_${decision}`,
    campaignId,
    { advertiserId: campaign.owner_uid, notes, nextCampaignStatus: resolvedStatus },
    'ad_campaign',
  );

  return { success: true, campaignId, decision, status: resolvedStatus };
}

export async function handleAdminResolveAdDispute(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  await enforceRateLimit(supabase, `ad_dispute_res:${caller.uid}`, 30, 60, true);

  const disputeId = String(body.disputeId || '').trim();
  const decision = String(body.decision || '').trim();
  const resolutionNotes = cleanText(body.resolutionNotes || '', 500);
  if (!disputeId || (decision !== 'approved' && decision !== 'rejected')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'disputeId and decision (approved|rejected) required.');
  }

  const { data: disputeRow } = await supabase
    .from('ad_billing_ledger')
    .select('*')
    .eq('id', disputeId)
    .eq('entry_type', 'dispute_hold')
    .maybeSingle();
  if (!disputeRow) throw new GatewayHttpError(404, 'functions/not-found', 'Dispute not found.');

  const meta = (disputeRow.metadata && typeof disputeRow.metadata === 'object' ? disputeRow.metadata : {}) as Record<string, unknown>;
  if (meta.disputeStatus && meta.disputeStatus !== 'open') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Dispute has already been resolved.');
  }

  const { data: resolved, error: resolveErr } = await supabase.rpc('arvdoul_resolve_ad_dispute', {
    p_dispute_id: disputeId,
    p_decision: decision,
    p_resolution_notes: resolutionNotes,
    p_admin_uid: caller.uid,
  });
  if (resolveErr) {
    const message = resolveErr.message || '';
    if (message.includes('DISPUTE_NOT_FOUND')) {
      throw new GatewayHttpError(404, 'functions/not-found', 'Dispute not found.');
    }
    if (message.includes('DISPUTE_ALREADY_RESOLVED')) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Dispute has already been resolved.');
    }
    throw new GatewayHttpError(500, 'functions/internal', message);
  }
  const resolvedRow = (Array.isArray(resolved) ? resolved[0] : resolved) as Record<string, unknown> | null;
  const refundAmount = Math.max(0, Number(resolvedRow?.refund_minor || 0));
  const newBalanceCents = resolvedRow?.balance_after != null ? Number(resolvedRow.balance_after) : null;

  await writeAdAuditLog(
    caller.uid,
    `ad_dispute_${decision}`,
    disputeId,
    { refundAmount, resolutionNotes },
    'ad_dispute',
  );

  return { success: true, disputeId, decision, refundAmount, newBalanceCents };
}

// ---------------------------------------------------------------------------
// Gift, Tip & Boost Handlers (PostgreSQL Double-Entry Ledger + Firestore Sync)
// ---------------------------------------------------------------------------

async function applyCoinDebitToLedger(
  supabase: SupabaseClient,
  params: {
    idempotencyKey: string;
    entryType: string;
    senderUid: string;
    creditUid: string;
    amountCoins: number;
    referenceType: string;
    referenceId: string | null;
    metadata: Record<string, unknown>;
  },
): Promise<{
  ledgerId: string | null;
  applied: boolean;
  newBalance: number | null;
  valueMinor: number;
  allocations: Array<Record<string, unknown>>;
}> {
  const { data, error } = await supabase.rpc('arvdoul_spend_coin_allocations', {
    p_idempotency_key: params.idempotencyKey,
    p_uid: params.senderUid,
    p_credit_uid: params.creditUid,
    p_coins: params.amountCoins,
    p_entry_type: params.entryType,
    p_reference_type: params.referenceType,
    p_reference_id: params.referenceId,
    p_metadata: params.metadata,
  });
  if (error) {
    if (error.message.includes('INSUFFICIENT_BALANCE')) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient coin balance.');
    }
    if (error.message.includes('INSUFFICIENT_PURCHASED_ALLOCATIONS')) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'No purchased coin allocation backs this spend.');
    }
    throw new GatewayHttpError(500, 'functions/internal', error.message);
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  const newBalance = row?.new_balance != null ? Number(row.new_balance) : null;
  const valueMinor = Math.max(0, Math.round(Number(row?.value_minor) || 0));
  const allocations = Array.isArray(row?.allocations) ? row.allocations as Array<Record<string, unknown>> : [];

  // Keep the sender's Firestore projection in sync. The recipient of a spend
  // is a revenue/escrow account unless a separate creator-earnings credit
  // moves cash, so there is no recipient coin balance to mirror.
  if (getFirebaseAdminAvailability().configured && newBalance != null) {
    try {
      // PostgreSQL commits before this projection. A retry therefore returns
      // `applied: false`; the coin transaction doc is the atomic-batch marker,
      // so replay the supply/ledger/allocation writes only while it is absent.
      const projectionMarker = await firestoreGetDoc(
        `coin_transactions/${params.idempotencyKey.slice(0, 120)}`,
        { useAdmin: true },
      );
      const needsProjectionReplay = !projectionMarker;
      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: fullFirestoreDocResourceName(`users_private/${params.senderUid}`),
            fields: encodeFirestoreFields({ coins: newBalance, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['coins', 'updatedAt'] },
        },
      ];
      if (needsProjectionReplay) {
        writes.push({
          transform: {
            document: fullFirestoreDocResourceName('system/coin_supply'),
            fieldTransforms: [
              { fieldPath: 'totalCoins', increment: { integerValue: String(-params.amountCoins) } },
            ],
          },
        });
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`coin_transactions/${params.idempotencyKey.slice(0, 120)}`),
            fields: encodeFirestoreFields({
              userId: params.senderUid,
              type: 'debit',
              amount: params.amountCoins,
              reason: params.referenceType,
              metadata: { ...params.metadata, source: 'supabase_gateway' },
              idempotencyKey: params.idempotencyKey,
              balanceAfter: newBalance,
              createdAt: new Date(),
              expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
            }),
          },
        });
        // The SQL ledger is authoritative, but the Firestore allocation mirror
        // is what the UI shows and what a legacy spend reads. Decrement it in
        // the same idempotent projection as the wallet balance.
        const allocationWrites = await buildFirestoreAllocationSpendWrites(
          supabase,
          { idempotencyKey: params.idempotencyKey },
          allocations,
        );
        writes.push(...allocationWrites);
      }
      await firestoreCommitWrites(writes);
    } catch {
      throw new GatewayHttpError(503, 'functions/unavailable', 'Coin balance projection failed. Please retry.');
    }
  }

  return {
    ledgerId: row?.ledger_id ? String(row.ledger_id) : null,
    applied: Boolean(row?.applied),
    newBalance,
    valueMinor,
    allocations,
  };
}

function resolveGiftCoinCost(giftType: unknown): { giftType: string; giftValue: number } {
  const key = String(giftType || '').trim();
  const giftValue = GIFT_VALUES[key];
  if (!key || !Number.isInteger(giftValue) || giftValue <= 0 || giftValue > MAX_COIN_OPERATION) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Unknown gift type: ${key || 'empty'}`);
  }
  return { giftType: key, giftValue };
}

export async function handleSendCreatorTip(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `creator_tip:${caller.uid}`, 20, 60, true);
  const recipientUid = String(body.recipientUid || '').trim();
  const amount = Math.floor(Number(body.amount));
  if (!recipientUid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'recipientUid is required.');
  if (recipientUid === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'You cannot tip yourself.');
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'amount must be between 1 and 100000 coins.');
  }
  if (await checkBlockedPairServer(caller.uid, recipientUid, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(recipientUid, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `tip_${caller.uid}_${recipientUid}`);
  const contextType = cleanText(body.contextType || 'profile', 40) || 'profile';
  const contextId = typeof body.contextId === 'string' ? body.contextId.slice(0, 200) : null;
  const message = cleanText(body.message || '', 300);
  if (contextType === 'space') {
    if (!contextId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'contextId is required for a Space tip.');
    const space = await firestoreGetDoc(`spaces/${contextId}`, { useAdmin: true });
    if (!space) throw new GatewayHttpError(404, 'functions/not-found', 'Space not found.');
    const participantIds = new Set<string>();
    const addParticipant = (value: unknown) => {
      if (typeof value === 'string' && value) participantIds.add(value);
    };
    addParticipant(space.hostId);
    addParticipant((space.host as { id?: unknown } | undefined)?.id);
    for (const entry of [
      ...(Array.isArray(space.speakers) ? space.speakers : []),
      ...(Array.isArray(space.listeners) ? space.listeners : []),
    ]) {
      const record = entry as { id?: unknown; uid?: unknown } | null;
      addParticipant(record?.id);
      addParticipant(record?.uid);
    }
    for (const entry of Array.isArray(space.participants) ? space.participants : []) {
      addParticipant(entry);
    }
    if (!participantIds.has(recipientUid)) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'The tip recipient is not in this Space.');
    }
  }
  const operationKey = safeKey(`${key}_${recipientUid}_${amount}_${contextType}_${contextId || ''}`, 'tip');

  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `tip_${operationKey}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    amountCoins: amount,
    referenceType: 'creator_tip',
    referenceId: contextId,
    metadata: { contextType, contextId, message },
  });

  const creatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const platformRevenueMinor = Math.max(0, ledger.valueMinor - creatorEarningsMinor);
  const tipId = `tip_${operationKey}`;
  await creditCreatorCashEarnings(supabase, {
    creatorUid: recipientUid,
    creatorEarningsMinor,
    platformEarningsMinor: platformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'creator_tip',
    sourceId: contextId || tipId,
    idempotencyKey: `tip_${operationKey}`,
    metadata: { contextType, tipId },
  });

  if (ledger.ledgerId) {
    await firestorePatchDoc(
      `creator_tips/${tipId}`,
      {
        senderId: caller.uid,
        recipientId: recipientUid,
        coinUnits: amount,
        creatorEarningsMinor,
        platformRevenueMinor,
        currency: 'USD',
        contextType,
        contextId,
        message,
        financialStatus: 'settled',
        idempotencyKey: key,
        createdAt: new Date(),
      },
      { useAdmin: true },
    );

    const tipActionUrl = contextType === 'profile'
      ? `/profile/${recipientUid}`
      : contextId && contextType === 'post'
        ? `/post/${contextId}`
        : contextId && (contextType === 'video' || contextType === 'spark')
          ? `/sparks/${contextId}`
          : contextId && contextType === 'space'
            ? `/spaces/${contextId}`
            : '/wallet';
    if (contextType === 'space' && contextId) {
      await applyMoneySideEffectsOnce(`creator_tip_effects/${tipId}`, [
        {
          transform: {
            document: fullFirestoreDocResourceName(`spaces/${contextId}`),
            fieldTransforms: [
              { fieldPath: 'tipsTotalCoins', increment: { integerValue: String(amount) } },
            ],
          },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`creator_tip_effects/${tipId}`),
            fields: encodeFirestoreFields({ tipId, spaceId: contextId, amount, createdAt: new Date() }),
          },
          currentDocument: { exists: false },
        },
      ]);
    }

    await dispatchAuthoritativeNotification(supabase, {
      recipientId: recipientUid,
      type: 'gift_received',
      title: 'Tip received',
      message: `You received a ${amount.toLocaleString()} coin tip.`,
      senderId: caller.uid,
      actionUrl: tipActionUrl,
      metadata: { tipId, amount, contextType },
      idempotencyKey: `tip_notif_${operationKey}`,
    }).catch(() => null);
  }

  return {
    success: true,
    tip: {
      id: tipId,
      senderId: caller.uid,
      recipientId: recipientUid,
      coinUnits: amount,
      creatorEarningsMinor,
      platformRevenueMinor,
      currency: 'USD',
      financialStatus: 'settled',
      newBalance: ledger.newBalance,
    },
  };
}

export async function handleSendPostGift(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `post_gift:${caller.uid}`, 10, 60, true);
  const postId = String(body.postId || '').trim();
  if (!postId || postId.includes('/')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId is required.');
  }
  const { giftType, giftValue } = resolveGiftCoinCost(body.giftType);

  const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
  if (!post || post.isDeleted === true) {
    throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
  }
  if (post.status === 'removed' || post.status === 'scheduled' || post.moderationStatus === 'rejected') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post is not available for gifts.');
  }
  const engagement = (post.engagementControls && typeof post.engagementControls === 'object'
    ? post.engagementControls
    : {}) as Record<string, unknown>;
  const creatorPrograms = (post.creatorPrograms && typeof post.creatorPrograms === 'object'
    ? post.creatorPrograms
    : {}) as Record<string, unknown>;
  if (post.enableGifts === false || engagement.enableGifts === false || creatorPrograms.enableGiftsForPost === false) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Gifts are disabled on this post.');
  }
  const authorId = String(post.authorId || '');
  if (!authorId) throw new GatewayHttpError(500, 'functions/internal', 'Post has no author.');
  if (authorId === caller.uid) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'You cannot gift your own post.');
  }
  await assertPostVisibleForGift(post, caller.uid, caller.token);
  if (await checkBlockedPairServer(caller.uid, authorId, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(authorId, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `post_gift_${caller.uid}_${postId}_${giftType}`);
  const operationKey = safeKey(`${key}_${postId}_${giftType}`, 'post_gift');
  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `post_gift:${operationKey}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    amountCoins: giftValue,
    referenceType: 'post_gift',
    referenceId: postId,
    metadata: { giftType, postId },
  });
  const giftTransactionId = `gift_${operationKey}`;
  const giftCreatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const giftPlatformRevenueMinor = Math.max(0, ledger.valueMinor - giftCreatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid: authorId,
    creatorEarningsMinor: giftCreatorEarningsMinor,
    platformEarningsMinor: giftPlatformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'post_gift',
    sourceId: giftTransactionId,
    idempotencyKey: `post_gift:${operationKey}`,
    metadata: { postId, giftType, giftTransactionId },
  });

  const postGiftMarker = `gift_transactions/${giftTransactionId}`;
  const postGiftApplied = await applyMoneySideEffectsOnce(postGiftMarker, [
    shardedCounterTransform(`posts/${postId}`, 'gifts', 1),
    shardedCounterTransform(`posts/${postId}`, 'giftValue', giftValue),
    {
      update: {
        name: fullFirestoreDocResourceName(postGiftMarker),
        fields: encodeFirestoreFields({
          senderId: caller.uid,
          receiverId: authorId,
          postId,
          giftType,
          coinValue: giftValue,
          financialStatus: 'coin_transfer',
          createdAt: new Date(),
        }),
      },
      currentDocument: { exists: false },
    },
  ]);

  if (postGiftApplied || ledger.ledgerId) {
    const senderName = callerDoc?.displayName || callerDoc?.username
      ? String(callerDoc.displayName || callerDoc.username).slice(0, 80)
      : null;
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: authorId,
      type: 'gift_received',
      title: 'Gift received',
      message: `You received a ${giftType} gift (${giftValue} coins).`,
      senderId: caller.uid,
      ...(senderName ? { senderName } : {}),
      actionUrl: `/post/${postId}`,
      metadata: { postId, giftType, coins: giftValue, giftTransactionId },
      idempotencyKey: `post_gift_notif_${operationKey}`,
    }).catch(() => null);
  }

  await awardXpSafeInternal(supabase, caller.uid, 'gift_sent', { source: giftTransactionId });
  await awardXpSafeInternal(supabase, authorId, 'gift_received', { source: giftTransactionId });

  return {
    success: true,
    applied: ledger.applied,
    newBalance: ledger.newBalance,
    giftTransactionId,
    giftType,
    coinValue: giftValue,
    receiverId: authorId,
    postId,
  };
}

export async function handleSendMessageGift(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `msg_gift:${caller.uid}`, 10, 60, true);
  const conversationId = String(body.conversationId || '').trim();
  const recipientId = String(body.recipientId || '').trim();
  if (!conversationId || !recipientId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'conversationId, recipientId, and giftType are required.');
  }
  if (recipientId === caller.uid) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'You cannot send a chat gift to yourself.');
  }
  const { giftType, giftValue } = resolveGiftCoinCost(body.giftType);

  const conv = await firestoreGetDoc(`conversations/${conversationId}`, { callerToken: caller.token });
  if (!conv) throw new GatewayHttpError(404, 'functions/not-found', 'Conversation not found.');
  const participants = Array.isArray(conv.participants) ? conv.participants.map(String) : [];
  if (!participants.includes(caller.uid) || !participants.includes(recipientId)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Both sender and recipient must be participants in this conversation.');
  }
  if (await checkBlockedPairServer(caller.uid, recipientId, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(recipientId, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `msg_gift_${caller.uid}`);
  const operationKey = safeKey(`${key}_${conversationId}_${giftType}_${recipientId}`, 'msggift');
  const note = cleanText(body.note || '', 140);
  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `msggift_${operationKey}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    amountCoins: giftValue,
    referenceType: 'chat_gift',
    referenceId: conversationId,
    metadata: { conversationId, giftType, note },
  });

  const giftTxId = `gtx_${operationKey}`;
  const messageId = `gmsg_${operationKey}`;
  const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
  const messageGiftCreatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const messageGiftPlatformRevenueMinor = Math.max(0, ledger.valueMinor - messageGiftCreatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid: recipientId,
    creatorEarningsMinor: messageGiftCreatorEarningsMinor,
    platformEarningsMinor: messageGiftPlatformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'chat_gift',
    sourceId: giftTxId,
    idempotencyKey: `msggift_${operationKey}`,
    metadata: { conversationId, giftType, giftTxId },
  });

  const messageGiftMarker = `conversations/${conversationId}/messages/${messageId}`;
  const messageText = `Sent a ${giftType} gift (${giftValue} coins)`;
  const messageGiftApplied = await applyMoneySideEffectsOnce(messageGiftMarker, [
      {
        update: {
          name: fullFirestoreDocResourceName(messageGiftMarker),
          fields: encodeFirestoreFields({
            id: messageId,
            conversationId,
            senderId: caller.uid,
            senderName,
            senderPhoto: typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null,
            type: 'gift_message',
            content: note || messageText,
            giftData: {
              giftTxId,
              giftType,
              coins: giftValue,
              recipientId,
              note,
            },
            giftTransactionId: giftTxId,
            reactions: {},
            isEdited: false,
            isDeleted: false,
            deletedFor: [],
            readBy: [caller.uid],
            deliveredTo: [caller.uid],
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`last_messages/${conversationId}`),
          fields: encodeFirestoreFields({
            messageId,
            senderId: caller.uid,
            type: 'gift_message',
            text: messageText.slice(0, 120),
            timestamp: new Date(),
            updatedAt: new Date(),
          }),
        },
      },
  ]);

  if (messageGiftApplied || ledger.ledgerId) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId,
      type: 'gift_received',
      title: 'Chat gift received',
      message: `${senderName} sent you a ${giftType} gift (${giftValue} coins)`,
      senderId: caller.uid,
      senderName,
      actionUrl: `/messages/${conversationId}`,
      metadata: { conversationId, giftType, coins: giftValue, giftTxId },
      idempotencyKey: `msggift_notif_${operationKey}`,
    }).catch(() => null);
  }

  await awardXpSafeInternal(supabase, caller.uid, 'gift_sent', { source: giftTxId });
  await awardXpSafeInternal(supabase, recipientId, 'gift_received', { source: giftTxId });

  return {
    success: true,
    newBalance: ledger.newBalance,
    giftTxId,
    messageId,
    receiverId: recipientId,
    senderName,
    creatorEarningsMinor: Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE),
    currency: 'USD',
  };
}

export async function handleSendVibeGift(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `vibe_gift:${caller.uid}`, 10, 60, true);
  const vibeId = String(body.vibeId || body.storyId || '').trim();
  if (!vibeId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'vibeId and giftType are required.');
  const { giftType, giftValue } = resolveGiftCoinCost(body.giftType);

  const story = await firestoreGetDoc(`stories/${vibeId}`, { callerToken: caller.token });
  if (!story) throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
  const creatorUid = String(story.userId || story.authorId || '');
  if (!creatorUid) throw new GatewayHttpError(500, 'functions/internal', 'Vibe has no creator.');
  if (creatorUid === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'You cannot gift your own Vibe.');
  if (story.isDeleted || story.status === 'removed' || story.status === 'expired' || story.moderationStatus === 'rejected') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This Vibe is no longer active.');
  }
  if (story.allowGifts === false || story.whoCanSendGifts === 'nobody') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Gifts are disabled on this Vibe.');
  }
  if (await checkBlockedPairServer(caller.uid, creatorUid, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(creatorUid, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `vibe_gift_${caller.uid}`);
  const operationKey = safeKey(`${key}_${vibeId}_${giftType}`, 'vibegift');
  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `vibegift_${operationKey}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    amountCoins: giftValue,
    referenceType: 'vibe_gift',
    referenceId: vibeId,
    metadata: { vibeId, giftType },
  });

  const giftTxId = `vgtx_${operationKey}`;
  const giftId = `vg_${operationKey}`;
  const vibeGiftCreatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const vibeGiftPlatformRevenueMinor = Math.max(0, ledger.valueMinor - vibeGiftCreatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid,
    creatorEarningsMinor: vibeGiftCreatorEarningsMinor,
    platformEarningsMinor: vibeGiftPlatformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'vibe_gift',
    sourceId: giftTxId,
    idempotencyKey: `vibegift_${operationKey}`,
    metadata: { vibeId, giftType, giftTxId },
  });
  const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);

  const vibeGiftMarker = `stories/${vibeId}/gifts/${giftId}`;
  const vibeGiftApplied = await applyMoneySideEffectsOnce(vibeGiftMarker, [
    {
      update: {
        name: fullFirestoreDocResourceName(vibeGiftMarker),
        fields: encodeFirestoreFields({
          senderId: caller.uid,
          senderName,
          senderAvatar: typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null,
          recipientId: creatorUid,
          vibeId,
          giftType,
          coins: giftValue,
          coinUnits: giftValue,
          financialStatus: 'settled',
          idempotencyKey: key,
          createdAt: new Date(),
        }),
      },
      currentDocument: { exists: false },
    },
    {
      transform: {
        document: fullFirestoreDocResourceName(`stories/${vibeId}`),
        fieldTransforms: [
          { fieldPath: 'stats.gifts', increment: { integerValue: '1' } },
          { fieldPath: 'stats.giftCoins', increment: { integerValue: String(giftValue) } },
        ],
      },
    },
  ]);

  if (vibeGiftApplied || ledger.ledgerId) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: creatorUid,
      type: 'gift_received',
      title: 'Vibe gift received',
      message: `${senderName} sent a ${giftType} gift on your Vibe (${giftValue} coins)`,
      senderId: caller.uid,
      senderName,
      actionUrl: `/stories?vibeId=${vibeId}`,
      metadata: { vibeId, giftType, coins: giftValue, giftTxId },
      idempotencyKey: `vibegift_notif_${operationKey}`,
    }).catch(() => null);
  }

  await awardXpSafeInternal(supabase, caller.uid, 'gift_sent', { source: giftId });
  await awardXpSafeInternal(supabase, creatorUid, 'gift_received', { source: giftId });

  return {
    success: true,
    newBalance: ledger.newBalance,
    giftTxId,
    giftId,
    receiverId: creatorUid,
    vibeId,
    giftType,
    coinValue: giftValue,
    creatorEarningsMinor: Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE),
    currency: 'USD',
  };
}

export async function handleSendLiveGift(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `live_gift:${caller.uid}`, 30, 60, true);
  const streamId = String(body.streamId || '').trim();
  if (!streamId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'streamId is required.');
  const { giftType, giftValue } = resolveGiftCoinCost(body.giftType);

  const stream = await firestoreGetDoc(`live_streams/${streamId}`, { callerToken: caller.token });
  if (!stream) throw new GatewayHttpError(404, 'functions/not-found', 'Stream not found.');
  if (stream.status !== 'live') throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stream is not live.');
  const monetization = (stream.monetization && typeof stream.monetization === 'object' ? stream.monetization : {}) as Record<string, unknown>;
  if (!monetization.giftsEnabled) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Gifts are disabled for this stream.');

  const recipientUid = String(stream.userId || stream.hostId || '');
  if (!recipientUid) throw new GatewayHttpError(500, 'functions/internal', 'Stream has no owner.');
  if (recipientUid === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot gift your own stream.');
  if (await checkBlockedPairServer(caller.uid, recipientUid, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(recipientUid, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `live_gift_${caller.uid}`);
  const operationKey = safeKey(`${key}_${streamId}_${giftType}_${recipientUid}`, 'livegift');
  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `livegift_${operationKey}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    amountCoins: giftValue,
    referenceType: 'live_gift',
    referenceId: streamId,
    metadata: { streamId, giftType },
  });

  const giftId = `lg_${operationKey}`;
  const liveGiftCreatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const liveGiftPlatformRevenueMinor = Math.max(0, ledger.valueMinor - liveGiftCreatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid: recipientUid,
    creatorEarningsMinor: liveGiftCreatorEarningsMinor,
    platformEarningsMinor: liveGiftPlatformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'live_gift',
    sourceId: giftId,
    idempotencyKey: `livegift_${operationKey}`,
    metadata: { streamId, giftType, giftId },
  });
  const liveGiftMarker = `live_gifts/${giftId}`;
  await applyMoneySideEffectsOnce(liveGiftMarker, [
    {
      update: {
        name: fullFirestoreDocResourceName(liveGiftMarker),
        fields: encodeFirestoreFields({
          streamId,
          senderId: caller.uid,
          recipientId: recipientUid,
          giftType,
          coinValue: giftValue,
          coinUnits: giftValue,
          financialStatus: 'settled',
          idempotencyKey: key,
          createdAt: new Date(),
        }),
      },
      currentDocument: { exists: false },
    },
    {
      transform: {
        document: fullFirestoreDocResourceName(`live_streams/${streamId}`),
        fieldTransforms: [
          { fieldPath: 'stats.totalGifts', increment: { integerValue: '1' } },
          { fieldPath: 'stats.coinsEarned', increment: { integerValue: String(giftValue) } },
        ],
      },
    },
  ]);

  await awardXpSafeInternal(supabase, caller.uid, 'gift_sent', { source: giftId });
  await awardXpSafeInternal(supabase, recipientUid, 'gift_received', { source: giftId });

  return {
    success: true,
    newBalance: ledger.newBalance,
    giftId,
    recipientId: recipientUid,
    coinValue: giftValue,
    creatorEarningsMinor: Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE),
    currency: 'USD',
  };
}

export async function handleSendLiveTip(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `live_tip:${caller.uid}`, 10, 60, true);
  const streamId = String(body.streamId || '').trim();
  const amount = Number(body.amount);
  if (!streamId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'streamId is required.');
  if (!Number.isInteger(amount) || amount < LIVE_TIP_MIN || amount > LIVE_TIP_MAX) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `amount must be an integer between ${LIVE_TIP_MIN} and ${LIVE_TIP_MAX}.`);
  }

  const stream = await firestoreGetDoc(`live_streams/${streamId}`, { callerToken: caller.token });
  if (!stream) throw new GatewayHttpError(404, 'functions/not-found', 'Stream not found.');
  if (stream.status !== 'live') throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stream is not live.');
  const monetization = (stream.monetization && typeof stream.monetization === 'object' ? stream.monetization : {}) as Record<string, unknown>;
  if (!monetization.tipsEnabled) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Tips are disabled for this stream.');

  const recipientUid = String(stream.userId || stream.hostId || '');
  if (!recipientUid) throw new GatewayHttpError(500, 'functions/internal', 'Stream has no owner.');
  if (recipientUid === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot tip your own stream.');
  if (await checkBlockedPairServer(caller.uid, recipientUid, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(recipientUid, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `live_tip_${caller.uid}`);
  const operationKey = safeKey(`${key}_${streamId}_${amount}_${recipientUid}`, 'livetip');
  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `livetip_${operationKey}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    amountCoins: amount,
    referenceType: 'live_tip',
    referenceId: streamId,
    metadata: { streamId },
  });

  const tipId = `lt_${operationKey}`;
  const liveTipCreatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const liveTipPlatformRevenueMinor = Math.max(0, ledger.valueMinor - liveTipCreatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid: recipientUid,
    creatorEarningsMinor: liveTipCreatorEarningsMinor,
    platformEarningsMinor: liveTipPlatformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'live_tip',
    sourceId: tipId,
    idempotencyKey: `livetip_${operationKey}`,
    metadata: { streamId, tipId },
  });
  const liveTipMarker = `live_tips/${tipId}`;
  await applyMoneySideEffectsOnce(liveTipMarker, [
    {
      update: {
        name: fullFirestoreDocResourceName(liveTipMarker),
        fields: encodeFirestoreFields({
          streamId,
          senderId: caller.uid,
          recipientId: recipientUid,
          amount,
          coinUnits: amount,
          financialStatus: 'settled',
          idempotencyKey: key,
          createdAt: new Date(),
        }),
      },
      currentDocument: { exists: false },
    },
    {
      transform: {
        document: fullFirestoreDocResourceName(`live_streams/${streamId}`),
        fieldTransforms: [
          { fieldPath: 'stats.totalTips', increment: { integerValue: '1' } },
          { fieldPath: 'stats.coinsEarned', increment: { integerValue: String(amount) } },
        ],
      },
    },
  ]);

  return {
    success: true,
    newBalance: ledger.newBalance,
    tipId,
    recipientId: recipientUid,
    amount,
    creatorEarningsMinor: Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE),
    currency: 'USD',
  };
}

export async function handleBoostPost(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `boost_post:${caller.uid}`, 5, 60, true);
  const postId = String(body.postId || '').trim();
  const days = Number(body.days);
  if (!postId || !Number.isInteger(days) || days <= 0 || days > 30) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and days (1-30) required.');
  }
  const totalCost = BOOST_DAILY_RATE_COINS * days;
  if (totalCost > MAX_COIN_OPERATION) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Boost cost exceeds maximum allowed.');
  }

  const postDoc = await firestoreGetDoc(`posts/${postId}`, { callerToken: caller.token });
  if (!postDoc) throw new GatewayHttpError(404, 'functions/not-found', 'Post does not exist.');
  const authorId = String(postDoc.authorId || postDoc.userId || '');
  if (authorId !== caller.uid) throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the post owner can boost.');
  if (postDoc.isDeleted === true || postDoc.status === 'deleted') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Deleted posts cannot be boosted.');
  }
  if (postDoc.visibility === 'private') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Private posts cannot be boosted.');
  }

  const boostData = (postDoc.boostData && typeof postDoc.boostData === 'object' ? postDoc.boostData : {}) as Record<string, unknown>;
  const existingExp = Number(boostData.boostExpiresAt || 0);
  if (boostData.isBoosted === true && (!existingExp || existingExp > Date.now())) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Post is already boosted.');
  }

  const key = safeKey(body.idempotencyKey, `boost_${postId}`);
  const ledger = await applyCoinDebitToLedger(supabase, {
    idempotencyKey: `boost_${key}`,
    entryType: 'coin_spend',
    senderUid: caller.uid,
    creditUid: 'system:boost_revenue',
    amountCoins: totalCost,
    referenceType: 'post_boost',
    referenceId: postId,
    metadata: { postId, days },
  });

  const boostedExpiresAt = Date.now() + days * 86_400_000;
  if (!ledger.ledgerId) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Boost was not charged. Please retry.');
  }
  // A replay of the same key returns applied=false but still carries the
  // original ledger id. Project the boost whenever the charge exists, and let
  // the marker make the projection itself idempotent. Gating on `applied`
  // meant a Firestore failure after the debit paid for a boost that never
  // appeared, and every retry skipped the write.
  const boostEffectMarker = `boost_effects/${key}`;
  await applyMoneySideEffectsOnce(boostEffectMarker, [
    {
      update: {
        name: fullFirestoreDocResourceName(boostEffectMarker),
        fields: encodeFirestoreFields({
          postId,
          userId: authorId,
          key,
          createdAt: new Date(),
        }),
      },
      currentDocument: { exists: false },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`posts/${postId}`),
        fields: encodeFirestoreFields({
          boostData: {
            isBoosted: true,
            boostedBy: caller.uid,
            boostExpiresAt: boostedExpiresAt,
          },
          updatedAt: new Date(),
        }),
      },
      updateMask: { fieldPaths: ['boostData', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`boosted_posts/${postId}`),
        fields: encodeFirestoreFields({
          postId,
          userId: authorId,
          boostedBy: caller.uid,
          expiresAt: boostedExpiresAt,
          expireAt: new Date(boostedExpiresAt),
          createdAt: new Date(),
        }),
      },
    },
  ]);

  return {
    success: true,
    newBalance: ledger.newBalance,
    boostedExpiresAt,
  };
}
