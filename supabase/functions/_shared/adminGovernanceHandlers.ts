// supabase/functions/_shared/adminGovernanceHandlers.ts
//
// Authoritative Server-Side Administration, Moderation, Feature Flags,
// Content Analytics, Migration, & Financial Governance Handlers
// for Arvdoul Edge Gateways (`social-gateway` & `commerce-gateway`).
//
// Security invariants:
//   - Every admin mutation re-checks `admins/{uid}` (and financial roles where
//     required) via Firebase Admin REST; never trusts client claims or UIDs.
//   - Every administrative action writes an immutable entry to `moderation_logs`.
//   - Feature flags validate strictly against the canonical registry.
//   - Financial reconciliation, withdrawal settlement, and coin adjustments run
//     against authoritative PostgreSQL ledgers + Stripe APIs + Firestore models.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  FIREBASE_SCOPES,
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  getFirebaseProjectId,
  getGoogleAccessToken,
  revokeFirebaseRefreshTokens,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

// ---------------------------------------------------------------------------
// Canonical Constants & Helpers
// ---------------------------------------------------------------------------

const COINS_PER_DOLLAR = 100;
const CREATOR_SHARE_RATE = 0.8;
const STRIPE_DISPUTE_FEE_CENTS = 1500;
const MIN_AD_IMPRESSION_CENTS = 1;
const HISTORICAL_ROLLUP_DOC_ID = 'financial_pnl_rollup';

const ADMIN_USER_ACTIONS: Record<string, Record<string, unknown>> = {
  ban: { accountStatus: 'banned' },
  suspend: { accountStatus: 'suspended' },
  unban: { accountStatus: 'active' },
  restore: { accountStatus: 'active' },
  verify: { isVerified: true },
  unverify: { isVerified: false },
};

const REPORT_COLLECTIONS: Record<string, string> = {
  user: 'user_reports',
  comment: 'comment_reports',
  video: 'video_reports',
  post: 'post_reports',
  story: 'story_reports',
  vibe_reply: 'vibe_reply_reports',
  ad: 'ad_reports',
  message: 'message_reports',
  group: 'group_reports',
  community: 'community_reports',
  channel: 'channel_reports',
  call: 'call_reports',
};

const CONTENT_TARGETS: Record<string, { collection: string; field: string }> = {
  post: { collection: 'posts', field: 'postId' },
  comment: { collection: 'comments', field: 'commentId' },
  video: { collection: 'videos', field: 'videoId' },
  story: { collection: 'stories', field: 'storyId' },
  vibe_reply: { collection: 'story_replies', field: 'replyId' },
  ad: { collection: 'ads', field: 'adId' },
};

const MODERATABLE_CONTENT: Record<string, string> = {
  post: 'posts',
  video: 'videos',
  comment: 'comments',
  story: 'stories',
};

// Keep in strict sync with src/shared/featureFlagRegistry.cjs
const FEATURE_FLAG_REGISTRY: Record<string, { defaultValue: boolean; type: 'boolean' }> = {
  'feed.ml_ranking': { defaultValue: false, type: 'boolean' },
  'feed.diversity_rerank': { defaultValue: true, type: 'boolean' },
  'feed.ads': { defaultValue: false, type: 'boolean' },
  'messaging.e2ee': { defaultValue: false, type: 'boolean' },
  'messaging.calls': { defaultValue: false, type: 'boolean' },
  'ai.studio': { defaultValue: false, type: 'boolean' },
  'stories.music_library': { defaultValue: false, type: 'boolean' },
  'monetization.pay_per_view': { defaultValue: false, type: 'boolean' },
  'monetization.coin_purchases': { defaultValue: false, type: 'boolean' },
  'monetization.creator_payouts': { defaultValue: false, type: 'boolean' },
  'monetization.gifts_and_tips': { defaultValue: true, type: 'boolean' },
  'monetization.marketplace': { defaultValue: false, type: 'boolean' },
  'monetization.paid_events': { defaultValue: false, type: 'boolean' },
  'monetization.brand_collabs': { defaultValue: false, type: 'boolean' },
  'ads.campaign_delivery': { defaultValue: false, type: 'boolean' },
  'ads.adsense_web': { defaultValue: false, type: 'boolean' },
  'search.vector': { defaultValue: false, type: 'boolean' },
  'search.sponsored_ads': { defaultValue: false, type: 'boolean' },
  'moderation.auto_review': { defaultValue: true, type: 'boolean' },
};

const FINANCIAL_ROLES = [
  'finance_viewer',
  'payout_reviewer',
  'refund_operator',
  'fraud_investigator',
  'financial_admin',
  'super_admin',
];

const STRIPE_PAYOUT_METHODS = new Set(['stripe', 'stripe_connected', 'stripe_express']);

function requireFirebaseAdmin(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function asInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

function toIsoSafe(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return new Date(val).toISOString();
  return null;
}

function toEpochMsSafe(val: unknown): number {
  if (val == null) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function safeDocKey(raw: unknown, prefix = 'key'): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${prefix}_${crypto.randomUUID()}`;
}

async function assertAdminCaller(caller: VerifiedCaller): Promise<string> {
  requireFirebaseAdmin();
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin access required.');
  }
  return caller.uid;
}

async function resolveAdminRoles(uid: string): Promise<string[]> {
  requireFirebaseAdmin();
  const doc = await firestoreGetDoc(`admins/${uid}`, { useAdmin: true }).catch(() => null);
  if (!doc) return [];
  const rawRoles = doc.roles;
  if (Array.isArray(rawRoles) && rawRoles.length > 0) {
    const normalized = rawRoles.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean);
    return normalized.length > 0 ? Array.from(new Set(normalized)) : ['super_admin'];
  }
  return ['super_admin'];
}

async function assertAdminRole(
  caller: VerifiedCaller,
  allowedRoles: string[] = FINANCIAL_ROLES,
): Promise<{ uid: string; roles: string[] }> {
  const roles = await resolveAdminRoles(caller.uid);
  if (roles.length === 0) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin access required.');
  }
  const hasAccess = roles.includes('super_admin') ||
    allowedRoles.some((role) => roles.includes(String(role || '').toLowerCase()));
  if (!hasAccess) {
    throw new GatewayHttpError(
      403,
      'functions/permission-denied',
      `Financial role permission denied. Required one of: ${allowedRoles.join(', ')}.`,
    );
  }
  return { uid: caller.uid, roles };
}

async function writeAuditLog(
  actorUid: string,
  action: string,
  targetId: string,
  details: Record<string, unknown> = {},
  targetType = 'user',
): Promise<void> {
  const auditId = `audit_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await firestorePatchDoc(
    `moderation_logs/${auditId}`,
    {
      actorId: actorUid,
      actorUid,
      action,
      targetId,
      targetType,
      details,
      createdAt: new Date(),
    },
    { useAdmin: true },
  );
}

async function setFirebaseAuthUserDisabled(uid: string, disabled: boolean): Promise<void> {
  const token = await getGoogleAccessToken([FIREBASE_SCOPES.IDENTITY]);
  const projectId = getFirebaseProjectId();
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:update`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ localId: uid, disableUser: disabled }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Identity Toolkit disableUser failed (${res.status}): ${text.slice(0, 160)}`);
  }
}

async function queryCollectionAll(
  collectionId: string,
  options: { pageSize?: number; maxPages?: number; where?: Record<string, unknown>; orderBy?: Array<Record<string, unknown>> } = {},
): Promise<{ docs: Array<Record<string, unknown>>; truncated: boolean }> {
  const pageSize = Math.max(10, Math.min(options.pageSize || 500, 500));
  const maxPages = Math.max(1, Math.min(options.maxPages || 20, 40));
  const docs: Array<Record<string, unknown>> = [];
  let lastName: string | null = null;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const sq: Record<string, unknown> = {
      from: [{ collectionId }],
      orderBy: options.orderBy || [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: pageSize,
    };
    if (options.where) sq.where = options.where;
    if (lastName) {
      sq.startAt = {
        values: [{ referenceValue: fullFirestoreDocResourceName(`${collectionId}/${lastName}`) }],
        before: false,
      };
    }
    const batch = await firestoreRunQuery('', sq, { useAdmin: true });
    if (batch.length === 0) break;
    docs.push(...batch);
    if (batch.length < pageSize) {
      truncated = false;
      break;
    }
    lastName = String(batch[batch.length - 1].__id || '');
    if (page === maxPages - 1) truncated = true;
  }
  return { docs, truncated };
}

// ---------------------------------------------------------------------------
// 1. Admin Roster & User Management (social-gateway)
// ---------------------------------------------------------------------------

export async function handleBootstrapOwner(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `bootstrapOwner:${caller.uid}`, 5, 60);

  const rawOwners = String(Deno.env.get('OWNER_EMAILS') || Deno.env.get('OWNER_EMAIL') || '');
  const owners = rawOwners.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (owners.length === 0) {
    throw new GatewayHttpError(
      412,
      'functions/failed-precondition',
      'No OWNER_EMAILS is configured for this deployment.',
    );
  }
  const email = String(caller.claims?.email || '').toLowerCase();
  if (!email || !owners.includes(email)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This account is not a configured platform owner.');
  }
  if (caller.claims?.email_verified !== true && caller.claims?.email_verified !== 'true') {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'Verify your email address before claiming ownership.');
  }

  const existing = await firestoreGetDoc(`admins/${caller.uid}`, { useAdmin: true });
  const created = !existing;
  if (created) {
    await firestorePatchDoc(
      `admins/${caller.uid}`,
      {
        grantedBy: caller.uid,
        grantedAt: new Date(),
        roles: ['super_admin'],
        reason: 'owner bootstrap',
      },
      { useAdmin: true },
    );
  }
  await writeAuditLog(caller.uid, created ? 'admin_bootstrap' : 'admin_bootstrap_noop', caller.uid, { email });
  return { success: true, created, uid: caller.uid };
}

export async function handleGrantAdmin(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `grantAdmin:${actorUid}`, 30, 60);

  const userId = String(body.userId || '').trim();
  const reason = cleanText(body.reason, 500);
  if (!userId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A userId is required.');

  const targetUser = await firestoreGetDoc(`users/${userId}`, { useAdmin: true });
  if (!targetUser) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');

  const existing = await firestoreGetDoc(`admins/${userId}`, { useAdmin: true });
  const created = !existing;
  if (created) {
    await firestorePatchDoc(
      `admins/${userId}`,
      {
        grantedBy: actorUid,
        grantedAt: new Date(),
        roles: Array.isArray(body.roles) && body.roles.length > 0 ? body.roles : ['super_admin'],
        reason,
      },
      { useAdmin: true },
    );
  }
  await writeAuditLog(actorUid, created ? 'admin_grant' : 'admin_grant_noop', userId, { reason });
  return { success: true, userId, created };
}

export async function handleRevokeAdmin(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `revokeAdmin:${actorUid}`, 30, 60);

  const userId = String(body.userId || '').trim();
  if (!userId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A userId is required.');

  const roster = await firestoreRunQuery('', {
    from: [{ collectionId: 'admins' }],
    limit: 2,
  }, { useAdmin: true });
  if (roster.length <= 1) {
    throw new GatewayHttpError(
      412,
      'functions/failed-precondition',
      'Refusing to remove the last admin: the platform would lose all moderation access.',
    );
  }
  const target = await firestoreGetDoc(`admins/${userId}`, { useAdmin: true });
  if (!target) throw new GatewayHttpError(404, 'functions/not-found', 'That account is not an admin.');

  await firestoreDeleteDoc(`admins/${userId}`);
  await writeAuditLog(actorUid, 'admin_revoke', userId, {});
  return { success: true, userId };
}

export async function handleListAdmins(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `listAdmins:${actorUid}`, 30, 60, false);
  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'admins' }],
    limit: 500,
  }, { useAdmin: true });
  return {
    success: true,
    admins: docs.map((d) => ({ uid: d.__id, ...d })),
  };
}

export async function handleListUsers(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `listUsers:${actorUid}`, 30, 60, false);

  const limitCount = Math.min(Math.max(Number(body.limit) || 50, 1), 200);
  const cursor = body.cursor;
  const sq: Record<string, unknown> = {
    from: [{ collectionId: 'users' }],
    orderBy: [
      { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
    ],
    limit: limitCount + 1,
  };

  if (typeof cursor === 'string' && cursor.trim() && !Number.isFinite(Number(cursor))) {
    const cursorDoc = await firestoreGetDoc(`users/${cursor.trim()}`, { useAdmin: true });
    if (!cursorDoc) {
      return { success: true, users: [], hasMore: false, nextCursor: null, cursorExpired: true };
    }
    if (cursorDoc.createdAt) {
      sq.startAt = {
        values: [
          { timestampValue: String(cursorDoc.createdAt) },
          { referenceValue: fullFirestoreDocResourceName(`users/${cursor.trim()}`) },
        ],
        before: false,
      };
    }
  } else if (cursor != null && Number.isFinite(Number(cursor)) && Number(cursor) > 0) {
    sq.startAt = {
      values: [{ timestampValue: new Date(Number(cursor)).toISOString() }],
      before: false,
    };
  }

  const docs = await firestoreRunQuery('', sq, { useAdmin: true });
  const hasMore = docs.length > limitCount;
  const pageDocs = docs.slice(0, limitCount);
  const privatePaths = pageDocs.map((d) => `users_private/${String(d.__id || '')}`).filter(Boolean);
  const privateDocs = privatePaths.length > 0
    ? await firestoreBatchGetDocs(privatePaths, { useAdmin: true }).catch(() => ({}))
    : {};

  const last = pageDocs[pageDocs.length - 1];
  return {
    success: true,
    users: pageDocs.map((d) => {
      const uid = String(d.__id || '');
      const priv = (privateDocs as Record<string, Record<string, unknown> | null>)[`users_private/${uid}`];
      return {
        id: uid,
        ...d,
        email: priv?.email || d.email || '',
      };
    }),
    hasMore,
    nextCursor: hasMore ? (last?.__id ? String(last.__id) : null) : null,
  };
}

export async function handleApplyUserAdminAction(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `applyUserAdminAction:${actorUid}`, 60, 60);

  const userId = String(body.userId || '').trim();
  const action = String(body.action || '').trim();
  if (!userId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A userId is required.');
  const patch = ADMIN_USER_ACTIONS[action];
  if (!patch) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      `action must be one of: ${Object.keys(ADMIN_USER_ACTIONS).join(', ')}.`,
    );
  }

  const targetUser = await firestoreGetDoc(`users/${userId}`, { useAdmin: true });
  if (!targetUser) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');

  await firestorePatchDoc(`users/${userId}`, { ...patch, updatedAt: new Date() }, { useAdmin: true });

  if (action === 'ban' || action === 'suspend') {
    await setFirebaseAuthUserDisabled(userId, true).catch(() => null);
    await revokeFirebaseRefreshTokens(userId).catch(() => null);
  } else if (action === 'unban' || action === 'restore') {
    await setFirebaseAuthUserDisabled(userId, false).catch(() => null);
  }

  await writeAuditLog(actorUid, action, userId, patch, 'user');

  const notice = action === 'suspend' || action === 'ban'
    ? {
        type: 'account_warning',
        title: action === 'suspend' ? 'Account suspended' : 'Account banned',
        message: action === 'suspend'
          ? 'An administrator suspended your account. Contact support if you believe this is a mistake.'
          : 'An administrator banned your account. Contact support if you believe this is a mistake.',
        actionUrl: '/help',
      }
    : action === 'verify' || action === 'unverify'
      ? {
          type: 'verification',
          title: action === 'verify' ? 'Verified badge granted' : 'Verified badge removed',
          message: action === 'verify'
            ? 'An administrator granted your account the verified badge.'
            : 'An administrator removed the verified badge from your account.',
          actionUrl: '/profile/me',
        }
      : action === 'restore' || action === 'unban'
        ? {
            type: 'account_restored',
            title: 'Account restored',
            message: 'An administrator restored your account. You can sign in and use Arvdoul again.',
            actionUrl: '/profile/me',
          }
        : null;
  if (notice) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: userId,
      senderId: actorUid,
      type: notice.type,
      title: notice.title,
      message: notice.message,
      actionUrl: notice.actionUrl,
      metadata: { action },
    }).catch(() => null);
  }

  return { success: true, userId, action, applied: patch };
}

// ---------------------------------------------------------------------------
// 2. Moderation Queues, Verifications, Communities, Support & Feature Flags
// ---------------------------------------------------------------------------

export async function handleResolveUserReport(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `resolveUserReport:${actorUid}`, 60, 60);

  const reportId = String(body.reportId || '').trim();
  const action = String(body.action || '').trim();
  const reportType = String(body.reportType || 'user').trim();
  const reason = cleanText(body.reason, 500);
  const collectionName = REPORT_COLLECTIONS[reportType];
  const validActions = ['resolved', 'dismissed', 'escalated', 'warned', 'removed'];
  if (!reportId || !collectionName || !validActions.includes(action)) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      `reportId, a known reportType and action (${validActions.join('|')}) are required.`,
    );
  }

  const reportData = await firestoreGetDoc(`${collectionName}/${reportId}`, { useAdmin: true });
  if (!reportData) throw new GatewayHttpError(404, 'functions/not-found', 'Report not found.');

  if (action === 'removed') {
    const target = CONTENT_TARGETS[reportType];
    const targetId = target
      ? String(reportData[target.field] || reportData.targetId || reportData.contentId || '')
      : '';
    if (!target || !targetId) {
      throw new GatewayHttpError(
        412,
        'functions/failed-precondition',
        `A ${reportType} report has no moderatable content target. Dismiss, warn or escalate it instead.`,
      );
    }
    const targetCollection = reportType === 'video'
      ? (await firestoreGetDoc(`posts/${targetId}`, { useAdmin: true }).catch(() => null) ? 'posts' : 'videos')
      : target.collection;
    await firestorePatchDoc(
      `${targetCollection}/${targetId}`,
      {
        isDeleted: true,
        moderationStatus: 'removed',
        moderatedBy: actorUid,
        updatedAt: new Date(),
      },
      { useAdmin: true },
    );
    await writeAuditLog(actorUid, 'content_removed', targetId, {
      contentType: reportType,
      reportId,
      action,
      reportType,
    });
  }

  let released: { reportCount: number; restored: boolean } | null = null;
  if (action === 'dismissed') {
    const target = CONTENT_TARGETS[reportType];
    const targetId = target
      ? String(reportData[target.field] || reportData.targetId || reportData.contentId || '')
      : '';
    if (target && targetId) {
      const col = reportType === 'video'
        ? (await firestoreGetDoc(`posts/${targetId}`, { useAdmin: true }).catch(() => null) ? 'posts' : 'videos')
        : target.collection;
      const contentDoc = await firestoreGetDoc(`${col}/${targetId}`, { useAdmin: true }).catch(() => null);
      if (contentDoc) {
        const nextCount = Math.max(0, asInt(contentDoc.reportCount) - 1);
        const patch: Record<string, unknown> = { reportCount: nextCount };
        let restored = false;
        if (
          contentDoc.autoHiddenReason === 'report_threshold' &&
          nextCount < 3 &&
          contentDoc.moderationStatus === 'pending_review'
        ) {
          if (reportType === 'comment') {
            patch.isHidden = false;
          } else {
            patch.status = 'published';
          }
          patch.moderationStatus = 'approved';
          patch.autoHiddenReason = null;
          restored = true;
        }
        await firestorePatchDoc(`${col}/${targetId}`, patch, { useAdmin: true }).catch(() => null);
        released = { reportCount: nextCount, restored };
      }
    }
  }

  await firestorePatchDoc(
    `${collectionName}/${reportId}`,
    {
      status: action,
      resolutionReason: reason,
      resolvedBy: actorUid,
      resolvedAt: new Date(),
      ...(released ? { targetReportCount: released.reportCount, contentRestored: released.restored } : {}),
    },
    { useAdmin: true },
  );

  await writeAuditLog(actorUid, 'resolve_report', reportId, {
    action,
    reportType,
    ...(released?.restored ? { contentRestored: true } : {}),
  });

  const recipientId = typeof reportData.reportedUserId === 'string' ? reportData.reportedUserId : '';
  if (recipientId && (action === 'removed' || action === 'warned')) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId,
      senderId: actorUid,
      type: action === 'removed' ? 'content_removed' : 'account_warning',
      title: action === 'removed' ? 'Content removed' : 'Account warning',
      message: action === 'removed'
        ? 'A moderator removed content associated with your account. Contact support if you believe this was a mistake.'
        : 'A moderator reviewed content associated with your account and issued a warning. Review the community guidelines to avoid further action.',
      actionUrl: '/help',
      metadata: {
        reportId,
        targetId: reportData.targetId || null,
        contentType: reportData.type || reportType,
      },
    }).catch(() => null);
  }

  return { success: true, reportId, status: action, reportType };
}

function resolveVerificationType(category = '', profileType = ''): string {
  const cat = String(category || '').toLowerCase();
  const pType = String(profileType || '').toUpperCase();
  if (cat.includes('business') || cat.includes('entrepreneur') || cat.includes('brand') || pType === 'BUSINESS') {
    return 'business';
  }
  if (cat.includes('organization') || cat.includes('civic') || cat.includes('community') || pType === 'ORGANIZATION' || pType === 'COMMUNITY') {
    return 'organization';
  }
  if (cat.includes('public figure') || cat.includes('journalist') || cat.includes('notable')) {
    return 'public_figure';
  }
  return 'creator';
}

export async function handleApplyVerificationDecision(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `applyVerificationDecision:${actorUid}`, 60, 60);

  const applicationId = String(body.applicationId || '').trim();
  const decision = String(body.decision || '').trim();
  const reason = cleanText(body.reason, 500);
  if (!applicationId || !['approved', 'rejected', 'revoked'].includes(decision)) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      'applicationId and decision (approved|rejected|revoked) are required.',
    );
  }

  const appData = await firestoreGetDoc(`creator_verifications/${applicationId}`, { useAdmin: true });
  if (!appData) throw new GatewayHttpError(404, 'functions/not-found', 'Verification application not found.');

  const applicantUserId = typeof appData.userId === 'string' ? appData.userId : '';
  const userDoc = applicantUserId
    ? await firestoreGetDoc(`users/${applicantUserId}`, { useAdmin: true }).catch(() => null)
    : null;
  const resolvedType = resolveVerificationType(
    String(appData.category || ''),
    String(userDoc?.profileType || ''),
  );

  const appPatch: Record<string, unknown> = {
    status: decision,
    reviewedBy: actorUid,
    reviewedAt: new Date(),
  };
  if (decision === 'rejected') {
    appPatch.rejectionReason = reason;
  } else if (decision === 'revoked') {
    appPatch.revocationReason = reason;
    appPatch.revokedBy = actorUid;
    appPatch.revokedAt = new Date();
  } else {
    appPatch.verifiedType = resolvedType;
  }

  const writes: Array<Record<string, unknown>> = [{
    update: {
      name: fullFirestoreDocResourceName(`creator_verifications/${applicationId}`),
      fields: encodeFirestoreFields(appPatch),
    },
    updateMask: { fieldPaths: Object.keys(appPatch) },
  }];

  if (applicantUserId && userDoc) {
    if (decision === 'approved') {
      const userPatch = {
        isVerified: true,
        isCreator: true,
        verifiedType: resolvedType,
        verifiedCategory: String(appData.category || '').slice(0, 80),
        verifiedAt: new Date(),
        verifiedBy: actorUid,
        verificationRevokedAt: null,
        verificationRevokedBy: null,
        updatedAt: new Date(),
      };
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`users/${applicantUserId}`),
          fields: encodeFirestoreFields(userPatch),
        },
        updateMask: { fieldPaths: Object.keys(userPatch) },
      });
    } else if (decision === 'revoked') {
      const userPatch = {
        isVerified: false,
        verifiedType: null,
        verificationRevokedAt: new Date(),
        verificationRevokedBy: actorUid,
        updatedAt: new Date(),
      };
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`users/${applicantUserId}`),
          fields: encodeFirestoreFields(userPatch),
        },
        updateMask: { fieldPaths: Object.keys(userPatch) },
      });
    }
  }
  await firestoreCommitWrites(writes);

  const auditAction = decision === 'approved'
    ? 'CREATOR_VERIFICATION_APPROVED'
    : decision === 'revoked'
      ? 'CREATOR_VERIFICATION_REVOKED'
      : 'CREATOR_VERIFICATION_REJECTED';

  await writeAuditLog(actorUid, auditAction, applicationId, {
    applicantUserId,
    ...(decision === 'approved' ? { verifiedType: resolvedType } : {}),
    ...(appData.category ? { category: appData.category } : {}),
    ...(decision !== 'approved' ? { reason } : {}),
  });

  if (applicantUserId) {
    const trimmedReason = reason.slice(0, 300);
    const notice = decision === 'approved'
      ? {
          title: 'Verification approved',
          message: 'Your creator verification application was approved. Your profile now carries the verified badge.',
        }
      : decision === 'revoked'
        ? {
            title: 'Verification revoked',
            message: `Your creator verification was revoked${trimmedReason ? `: ${trimmedReason}` : '.'}`,
          }
        : {
            title: 'Verification not approved',
            message: `Your creator verification application was not approved${trimmedReason ? `: ${trimmedReason}` : '.'}`,
          };
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: applicantUserId,
      senderId: actorUid,
      type: 'verification',
      title: notice.title,
      message: notice.message,
      actionUrl: '/profile/me',
      metadata: { applicationId, decision },
    }).catch(() => null);
  }

  return {
    success: true,
    applicationId,
    decision,
    verifiedType: decision === 'approved' ? resolvedType : null,
  };
}

export async function handleAdminListCommunities(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminListCommunities:${actorUid}`, 30, 60, false);

  const pageSize = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'communities' }],
    orderBy: [{ field: { fieldPath: 'stats.memberCount' }, direction: 'DESCENDING' }],
    limit: pageSize,
  }, { useAdmin: true });

  return {
    success: true,
    communities: docs.filter((d) => d.isDeleted !== true).map((d) => ({ id: d.__id, ...d })),
  };
}

export async function handleAdminSetCommunityVerified(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminSetCommunityVerified:${actorUid}`, 60, 60);

  const communityId = String(body.communityId || '').trim();
  const verified = body.verified;
  if (!communityId || typeof verified !== 'boolean') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'communityId and verified (boolean) are required.');
  }

  const existing = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
  if (!existing) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');

  await firestorePatchDoc(
    `communities/${communityId}`,
    {
      isVerified: verified,
      verifiedBy: verified ? actorUid : null,
      verifiedAt: verified ? new Date() : null,
      updatedAt: new Date(),
    },
    { useAdmin: true },
  );

  await writeAuditLog(
    actorUid,
    verified ? 'community_verified' : 'community_unverified',
    communityId,
    { communityName: existing.name || null },
    'community',
  );
  return { success: true, communityId, isVerified: verified };
}

export async function handleAdminIssueCommunityStrike(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminIssueCommunityStrike:${actorUid}`, 30, 60);

  const communityId = String(body.communityId || '').trim();
  const reason = cleanText(body.reason, 500);
  if (!communityId || !reason) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'communityId and reason are required.');
  }

  const existing = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
  if (!existing) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');

  const strikeId = `strike_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
  await firestoreCommitWrites([
    {
      transform: {
        document: fullFirestoreDocResourceName(`communities/${communityId}`),
        fieldTransforms: [
          { fieldPath: 'strikesCount', increment: { integerValue: '1' } },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`communities/${communityId}/strikes/${strikeId}`),
        fields: encodeFirestoreFields({
          reason,
          issuedBy: actorUid,
          createdAt: new Date(),
        }),
      },
    },
  ]);

  await writeAuditLog(
    actorUid,
    'community_strike_issued',
    communityId,
    { communityName: existing.name || null, reason },
    'community',
  );
  return { success: true, communityId, reason };
}

export async function handleAdminModerateContent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminModerateContent:${actorUid}`, 60, 60);

  const contentType = String(body.contentType || 'post').trim();
  const contentId = String(body.contentId || '').trim();
  const action = String(body.action || '').trim();
  const collectionName = MODERATABLE_CONTENT[contentType];
  if (!contentId || !collectionName || !['remove', 'restore'].includes(action)) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      'contentId, a known contentType and action (remove|restore) are required.',
    );
  }

  const removed = action === 'remove';
  const content = await firestoreGetDoc(`${collectionName}/${contentId}`, { useAdmin: true });
  if (!content) throw new GatewayHttpError(404, 'functions/not-found', 'Content not found.');

  const ownerId = String(
    content.authorId || content.userId || content.creatorId || content.senderId || content.ownerId || '',
  );

  await firestorePatchDoc(
    `${collectionName}/${contentId}`,
    {
      isDeleted: removed,
      moderationStatus: removed ? 'removed' : 'approved',
      moderatedBy: actorUid,
      updatedAt: new Date(),
    },
    { useAdmin: true },
  );

  await writeAuditLog(actorUid, `content_${action}`, contentId, { contentType }, contentType);

  if (removed && ownerId) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: ownerId,
      senderId: actorUid,
      type: 'content_removed',
      title: 'Content removed',
      message: 'A moderator removed content associated with your account. Contact support if you believe this was a mistake.',
      actionUrl: '/help',
      metadata: { targetId: contentId, contentType },
    }).catch(() => null);
  }
  return { success: true, contentId, action, contentType };
}

export async function handleAdminListModerationReports(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminListModerationReports:${actorUid}`, 60, 60, false);

  const limitCount = Math.min(Math.max(Number(body.limit) || 100, 1), 200);
  const entries = Object.entries(REPORT_COLLECTIONS);
  const snapshots = await Promise.all(
    entries.map(([, collection]) =>
      firestoreRunQuery('', {
        from: [{ collectionId: collection }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: limitCount,
      }, { useAdmin: true }).catch(() => null),
    ),
  );

  const reports: Array<Record<string, unknown>> = [];
  const failedTypes: string[] = [];
  snapshots.forEach((docs, i) => {
    if (!docs) {
      failedTypes.push(entries[i][0]);
      return;
    }
    const [type] = entries[i];
    for (const doc of docs) {
      reports.push({
        ...doc,
        id: doc.__id,
        type,
        status: doc.status || 'pending',
        createdAt: toIsoSafe(doc.createdAt),
      });
    }
  });

  const STATUS_RANK: Record<string, number> = { pending: 0, escalated: 0, in_progress: 1 };
  const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, normal: 2, low: 3 };
  reports.sort((a, b) => {
    const status = (STATUS_RANK[String(a.status)] ?? 2) - (STATUS_RANK[String(b.status)] ?? 2);
    if (status !== 0) return status;
    const priority = (PRIORITY_RANK[String(a.priority)] ?? 2) - (PRIORITY_RANK[String(b.priority)] ?? 2);
    if (priority !== 0) return priority;
    const count = Number(b.reportCount || 0) - Number(a.reportCount || 0);
    if (count !== 0) return count;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });

  return {
    success: true,
    reports,
    partial: failedTypes.length > 0,
    failedTypes,
  };
}

export async function handleAdminReportSummary(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminReportSummary:${actorUid}`, 30, 60, false);

  const entries = Object.entries(REPORT_COLLECTIONS);
  const results = await Promise.all(
    entries.map(async ([type, collection]) => {
      try {
        const docs = await firestoreRunQuery('', {
          from: [{ collectionId: collection }],
          where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
          select: { fields: [{ fieldPath: '__name__' }] },
          limit: 500,
        }, { useAdmin: true });
        return [type, docs.length] as const;
      } catch {
        return [type, null] as const;
      }
    }),
  );
  const pending = Object.fromEntries(results);
  const values = Object.values(pending);
  const partial = values.some((v) => v === null);
  const total = partial ? null : values.reduce<number>((sum, v) => sum + Number(v || 0), 0);
  return { success: true, pending, total, partial };
}

export async function handleAdminListSupportTickets(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminListSupportTickets:${actorUid}`, 60, 60, false);

  const limitCount = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'support_tickets' }],
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: limitCount,
  }, { useAdmin: true });

  return {
    success: true,
    tickets: docs.map((d) => ({ id: d.__id, ...d })),
  };
}

export async function handleAdminResolveSupportTicket(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `adminResolveSupportTicket:${actorUid}`, 60, 60);

  const ticketId = String(body.ticketId || '').trim();
  const status = String(body.status || 'resolved').trim();
  const replyText = cleanText(body.reply, 4000);
  if (!ticketId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'ticketId is required.');
  if (!['open', 'in_progress', 'resolved'].includes(status)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unknown ticket status.');
  }

  const ticket = await firestoreGetDoc(`support_tickets/${ticketId}`, { useAdmin: true });
  if (!ticket) throw new GatewayHttpError(404, 'functions/not-found', 'Ticket not found.');

  const messages = Array.isArray(ticket.messages) ? [...ticket.messages] : [];
  if (replyText) {
    messages.push({ sender: 'agent', text: replyText, timestamp: new Date().toISOString() });
  }

  await firestorePatchDoc(
    `support_tickets/${ticketId}`,
    {
      status,
      messages,
      updatedAt: new Date(),
      resolvedBy: status === 'resolved' ? actorUid : null,
    },
    { useAdmin: true },
  );

  await writeAuditLog(actorUid, 'support_ticket_updated', ticketId, { status, replied: Boolean(replyText) });

  const ticketUserId = typeof ticket.userId === 'string' ? ticket.userId : '';
  if (replyText && ticketUserId) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: ticketUserId,
      senderId: actorUid,
      type: 'support_reply',
      title: 'Support replied',
      message: replyText.slice(0, 500),
      actionUrl: '/help',
      metadata: { ticketId },
    }).catch(() => null);
  }
  return { success: true, ticketId, status };
}

export async function handleGetFeatureFlagOverrides(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `getFeatureFlagOverrides:${actorUid}`, 60, 60, false);

  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'feature_flags' }],
    limit: 100,
  }, { useAdmin: true });

  const overrides: Record<string, unknown> = {};
  for (const doc of docs) {
    const id = String(doc.__id || '');
    if (id && doc.overridden === true && doc.value !== undefined) {
      overrides[id] = doc.value;
    }
  }
  return { success: true, overrides };
}

export async function handleSetFeatureFlagOverride(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `setFeatureFlagOverride:${actorUid}`, 60, 60);

  const flag = String(body.flag || '').trim();
  const def = FEATURE_FLAG_REGISTRY[flag];
  if (!flag || !def) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unknown or missing flag.');
  }

  const rawValue = body.value;
  const clearing = rawValue === null || rawValue === undefined;
  const coercedValue = clearing ? def.defaultValue : (rawValue === true || rawValue === 'true');
  const record = {
    value: coercedValue,
    overridden: !clearing,
    type: def.type,
    updatedBy: actorUid,
    updatedAt: new Date(),
  };

  await firestorePatchDoc(`feature_flags/${flag}`, record, { useAdmin: true });
  await writeAuditLog(
    actorUid,
    clearing ? 'feature_flag_cleared' : 'feature_flag_overridden',
    flag,
    { value: record.value, overridden: record.overridden },
    'feature_flag',
  );
  return { success: true, flag, value: record.value, overridden: record.overridden };
}

// ---------------------------------------------------------------------------
// 3. Content Moderation, Prediction, Privacy Backfill, Migrations & Analytics
// ---------------------------------------------------------------------------

const EXPLICIT_SEXUAL_SERVER_PATTERNS = [
  /\b(?:csam|child\s*porn(?:ography)?|underage\s*(?:sex|nudes?|porn)|loli(?:con)?|shota(?:con)?|jailbait)\b/i,
  /\b(?:porn(?:ography|hub|ographic)?|xxx|nsfw\s*(?:nudes?|leaks?|video|pics?)|xvideos|xnxx|redtube|youporn|brazzers|onlyfans\s*(?:leaks?|nudes?|promo|free)|fansly\s*(?:leaks?|nudes?)|chaturbate|camgirl|camboy|hentai|rule34|nude\s*(?:leaks?|pics?|videos?|selfies?)|send\s*nudes|leak(?:ed)?\s*nudes|sextape|sex\s*tape)\b/i,
  /\b(?:blowjob|handjob|rimjob|footjob|titjob|deepthroat|creampie|gangbang|bukkake|cumshot|cunnilingus|fellatio|threesome\s*sex|orgy|bdsm\s*(?:slave|dungeon|porn)|bondage\s*porn|dildo|fleshlight|masturbat(?:e|ing|ion)|jacking\s*off|jerking\s*off|pussy\s*(?:pics?|videos?|licking|eating)|cock\s*(?:sucking|riding|pics?)|dick\s*(?:pics?|rate|sucking)|anal\s*sex|oral\s*sex|vaginal\s*sex|bareback\s*sex|sexting)\b/i,
  /\b(?:escort\s*(?:service|available|incall|outcall)|full\s*service\s*escort|incall\s*outcall|happy\s*ending\s*massage|erotic\s*massage|sugar\s*(?:daddy|baby)\s*(?:meet|sex|pay)|hookup\s*(?:tonight|nsfw|sex)|cash\s*meet\s*sex)\b/i,
  /\b(?:slut(?:s|ty)?|whore(?:s)?|milf(?:s)?|dilf(?:s)?|jizz|splooge|clitoris|erotic\s*(?:story|stories|video|videos|photos?)|naked\s*(?:pics?|photos?|videos?|selfies?))\b/i,
];

function containsExplicitSexualText(rawText: string): boolean {
  const clean = rawText
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[_*`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  return EXPLICIT_SEXUAL_SERVER_PATTERNS.some((re) => re.test(clean));
}

export async function handleModeratePost(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `moderatePost:${caller.uid}`, 30, 60);
  const content = cleanText(body.content, 5000);
  if (!content) throw new GatewayHttpError(400, 'functions/invalid-argument', 'content is required.');

  if (containsExplicitSexualText(content)) {
    return {
      success: true,
      approved: false,
      unknown: false,
      flags: ['sexually_explicit'],
      reason: 'explicit_sexual_content',
    };
  }

  const apiKey = String(Deno.env.get('PERSPECTIVE_API_KEY') || '').trim();
  if (!apiKey) {
    return {
      success: true,
      approved: false,
      unknown: true,
      flags: [],
      reason: 'moderation_unconfigured',
    };
  }

  try {
    const res = await fetch(
      `https://commentanalyzer.googleapis.com/v1alpha1/comments:analyze?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          comment: { text: content },
          languages: ['en', 'ha', 'fr', 'auto'],
          requestedAttributes: {
            TOXICITY: {},
            SEVERE_TOXICITY: {},
            THREAT: {},
            IDENTITY_ATTACK: {},
            SEXUALLY_EXPLICIT: {},
          },
        }),
        signal: AbortSignal.timeout(6000),
      },
    );
    if (!res.ok) {
      return { success: true, approved: false, unknown: true, flags: [], reason: `provider_error_${res.status}` };
    }
    const result = (await res.json()) as {
      attributeScores?: Record<string, { summaryScore?: { value?: number } }>;
    };
    const scores = result?.attributeScores || {};
    const scoreOf = (attr: string) => Number(scores[attr]?.summaryScore?.value || 0);
    const thresholds: Record<string, number> = {
      TOXICITY: 0.7,
      SEVERE_TOXICITY: 0.5,
      THREAT: 0.6,
      IDENTITY_ATTACK: 0.6,
      SEXUALLY_EXPLICIT: 0.6,
    };
    const flags = Object.entries(thresholds)
      .filter(([attr, threshold]) => scoreOf(attr) >= threshold)
      .map(([attr]) => attr.toLowerCase());
    const toxicity = scoreOf('TOXICITY');
    return {
      success: true,
      approved: flags.length === 0,
      unknown: false,
      flags,
      needsReview: flags.length === 0 && toxicity >= 0.3,
      scores: { toxicity },
    };
  } catch {
    return { success: true, approved: false, unknown: true, flags: [], reason: 'provider_unreachable' };
  }
}

const POST_TYPE_BASE: Record<string, { reach: number; engagement: number }> = {
  video: { reach: 2200, engagement: 5.4 },
  reel: { reach: 2600, engagement: 6.1 },
  image: { reach: 1400, engagement: 4.2 },
  text: { reach: 700, engagement: 3.1 },
  carousel: { reach: 1800, engagement: 4.9 },
  poll: { reach: 1100, engagement: 6.8 },
  question: { reach: 900, engagement: 5.2 },
  audio: { reach: 1200, engagement: 4.4 },
  link: { reach: 800, engagement: 2.8 },
  event: { reach: 1000, engagement: 4.0 },
};

export async function handlePredictPostPerformance(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `predictPostPerformance:${caller.uid}`, 60, 60, false);

  const postType = String(body.postType || 'text');
  const content = String(body.content || '');
  const mediaCount = Number(body.mediaCount || 0);
  const scheduledTime = body.scheduledTime || null;
  const visibility = String(body.visibility || 'public');
  const boost = body.boost && typeof body.boost === 'object' ? (body.boost as Record<string, unknown>) : null;

  const base = POST_TYPE_BASE[postType] || POST_TYPE_BASE.text;
  const text = cleanText(content, 5000);
  const hashtags = (text.match(/#[\p{L}\p{N}_]+/gu) || []).length;
  const factors: string[] = [];
  let reach = base.reach;
  let engagement = base.engagement;

  if (text.length >= 60 && text.length <= 280) {
    reach *= 1.12;
    engagement *= 1.1;
    factors.push('Caption length is in the optimal 60–280 character range.');
  } else if (text.length > 0 && text.length < 60) {
    reach *= 0.92;
    engagement *= 0.95;
    factors.push('Very short captions tend to under-perform.');
  } else if (text.length > 600) {
    reach *= 0.94;
    factors.push('Long captions are truncated in feed previews.');
  }

  if (hashtags >= 3 && hashtags <= 8) {
    reach *= 1.08;
    factors.push(`${hashtags} hashtags is a healthy range for discovery.`);
  } else if (hashtags > 12) {
    reach *= 0.9;
    factors.push('Hashtag stuffing can reduce reach.');
  }

  if (mediaCount > 0) {
    reach *= 1.15;
    engagement *= 1.2;
    factors.push(`${mediaCount} media item${mediaCount > 1 ? 's' : ''} attached.`);
  }
  if (postType === 'video' && mediaCount === 0) {
    reach *= 0.6;
    factors.push('A video post without media will not be distributed.');
  }

  if (visibility === 'private') {
    reach *= 0.05;
    engagement *= 0.6;
    factors.push('Private posts are only visible to you.');
  } else if (visibility === 'friends' || visibility === 'close_friends') {
    reach *= 0.35;
    factors.push('Limited-audience posts reach a smaller audience.');
  }

  if (boost && boost.type && boost.type !== 'none') {
    reach *= 1.6;
    factors.push('An active boost expands distribution.');
  }

  let suggestedWindow: string | null = null;
  if (scheduledTime) {
    const when = new Date(String(scheduledTime));
    if (!Number.isNaN(when.getTime())) {
      const isWeekend = [0, 6].includes(when.getDay());
      reach *= isWeekend ? 0.95 : 1.05;
      factors.push(isWeekend ? 'Weekend posts see slightly lower weekday traffic.' : 'Weekday posting aligns with peak traffic.');
      suggestedWindow = isWeekend ? 'Weekend' : 'Weekday';
    }
  }

  const viralScore = Math.min(95, Math.round(engagement * 6 + reach / 400));
  return {
    success: true,
    reach: Math.round(reach).toLocaleString('en-US'),
    engagement: Number(engagement.toFixed(1)),
    viralScore,
    suggestedWindow,
    factors,
    deterministic: true,
  };
}

export async function handleBackfillPostPrivacy(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `backfillPostPrivacy:${actorUid}`, 5, 60);

  const limit = Math.min(Math.max(Number(body.limit) || 200, 1), 500);
  const users = await firestoreRunQuery('', {
    from: [{ collectionId: 'users' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit,
  }, { useAdmin: true });

  let postsUpdated = 0;
  let storiesUpdated = 0;
  let usersScanned = 0;
  const PAGE_SIZE = 200;

  for (const userDoc of users) {
    const uid = String(userDoc.__id || '');
    if (!uid) continue;
    usersScanned += 1;
    const isPrivate = userDoc.isPrivate === true;

    let postCursor: string | null = null;
    for (let page = 0; page < 25; page += 1) {
      const sq: Record<string, unknown> = {
        from: [{ collectionId: 'posts' }],
        where: { fieldFilter: { field: { fieldPath: 'authorId' }, op: 'EQUAL', value: { stringValue: uid } } },
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        limit: PAGE_SIZE,
      };
      if (postCursor) {
        sq.startAt = {
          values: [{ referenceValue: fullFirestoreDocResourceName(`posts/${postCursor}`) }],
          before: false,
        };
      }
      const posts = await firestoreRunQuery('', sq, { useAdmin: true });
      if (!Array.isArray(posts) || posts.length === 0) break;

      const stale = posts.filter((p) => p.__id && p.authorIsPrivate !== isPrivate);
      if (stale.length > 0) {
        const now = new Date();
        for (let i = 0; i < stale.length; i += 200) {
          await firestoreCommitWrites(
            stale.slice(i, i + 200).map((p) => ({
              update: {
                name: fullFirestoreDocResourceName(`posts/${String(p.__id)}`),
                fields: encodeFirestoreFields({ authorIsPrivate: isPrivate, updatedAt: now }),
              },
              updateMask: { fieldPaths: ['authorIsPrivate', 'updatedAt'] },
            })),
          );
        }
        postsUpdated += stale.length;
      }

      if (posts.length < PAGE_SIZE) break;
      const lastId = String(posts[posts.length - 1]?.__id || '');
      if (!lastId || lastId === postCursor) break;
      postCursor = lastId;
    }

    let storyCursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const storySq: Record<string, unknown> = {
        from: [{ collectionId: 'stories' }],
        where: { fieldFilter: { field: { fieldPath: 'ownerId' }, op: 'EQUAL', value: { stringValue: uid } } },
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        limit: PAGE_SIZE,
      };
      if (storyCursor) {
        storySq.startAt = {
          values: [{ referenceValue: fullFirestoreDocResourceName(`stories/${storyCursor}`) }],
          before: false,
        };
      }
      const stories = await firestoreRunQuery('', storySq, { useAdmin: true }).catch(() => []);
      if (!Array.isArray(stories) || stories.length === 0) break;

      const staleStories = stories.filter((s) => s.__id && s.isDeleted !== true && s.authorIsPrivate !== isPrivate);
      if (staleStories.length > 0) {
        const now = new Date();
        for (let i = 0; i < staleStories.length; i += 200) {
          await firestoreCommitWrites(
            staleStories.slice(i, i + 200).map((s) => ({
              update: {
                name: fullFirestoreDocResourceName(`stories/${String(s.__id)}`),
                fields: encodeFirestoreFields({ authorIsPrivate: isPrivate, updatedAt: now }),
              },
              updateMask: { fieldPaths: ['authorIsPrivate', 'updatedAt'] },
            })),
          );
        }
        storiesUpdated += staleStories.length;
      }

      if (stories.length < PAGE_SIZE) break;
      const lastStoryId = String(stories[stories.length - 1]?.__id || '');
      if (!lastStoryId || lastStoryId === storyCursor) break;
      storyCursor = lastStoryId;
    }
  }

  await writeAuditLog(actorUid, 'backfill_post_privacy', 'posts', {
    usersScanned,
    postsUpdated,
    storiesUpdated,
    limit,
  }, 'system');
  return { success: true, usersScanned, postsUpdated, storiesUpdated };
}

export async function handleMigrateLegacyVideosToPosts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `migrateLegacyVideosToPosts:${actorUid}`, 10, 60);

  const dryRun = Boolean(body.dryRun);
  const safeBatchSize = Math.min(Math.max(Number(body.batchSize) || 50, 1), 200);
  const safeJobId = String(body.jobId || 'legacy_videos_to_posts_v1').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) ||
    'legacy_videos_to_posts_v1';
  const resetCursor = Boolean(body.resetCursor);

  let lastDocId: string | null = null;
  if (!resetCursor) {
    const checkpoint = await firestoreGetDoc(`migration_checkpoints/${safeJobId}`, { useAdmin: true });
    if (checkpoint && typeof checkpoint.lastDocId === 'string') {
      lastDocId = checkpoint.lastDocId;
    }
  }

  const sq: Record<string, unknown> = {
    from: [{ collectionId: 'videos' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: safeBatchSize,
  };
  if (lastDocId) {
    sq.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`videos/${lastDocId}`) }],
      before: false,
    };
  }
  const videos = await firestoreRunQuery('', sq, { useAdmin: true });
  if (videos.length === 0) {
    if (!dryRun) {
      await firestorePatchDoc(`migration_checkpoints/${safeJobId}`, {
        jobId: safeJobId,
        completed: true,
        updatedAt: new Date(),
        updatedBy: actorUid,
      }, { useAdmin: true });
    }
    return {
      success: true,
      dryRun,
      processed: 0,
      migrated: 0,
      alreadyMigrated: 0,
      skipped: 0,
      hasMore: false,
      lastDocId,
      results: [],
    };
  }

  const results: Array<Record<string, unknown>> = [];
  for (const legacy of videos) {
    const legacyId = String(legacy.__id || '');
    const ownerId = String(legacy.authorId || legacy.userId || '');
    if (!legacyId || !ownerId) {
      results.push({ legacyId, status: 'skipped_no_owner' });
      continue;
    }
    const existingMap = await firestoreGetDoc(`video_migration_map/${legacyId}`, { useAdmin: true }).catch(() => null);
    if (existingMap && typeof existingMap.canonicalPostId === 'string') {
      results.push({ legacyId, canonicalPostId: existingMap.canonicalPostId, status: 'already_migrated' });
      continue;
    }
    const candidatePostId = String(legacy.canonicalPostId || legacy.postId || legacyId);
    if (dryRun) {
      results.push({ legacyId, canonicalPostId: candidatePostId, status: 'would_migrate' });
      continue;
    }

    const ownerDoc = await firestoreGetDoc(`users/${ownerId}`, { useAdmin: true }).catch(() => null);
    const playbackId = legacy.muxPlaybackId || legacy.playbackId || null;
    const playbackUrl = legacy.videoUrl || (playbackId ? `https://stream.mux.com/${playbackId}.m3u8` : null);
    const thumbnailUrl = legacy.thumbnailUrl || (playbackId ? `https://image.mux.com/${playbackId}/thumbnail.jpg` : null);
    const rawStats = (legacy.stats && typeof legacy.stats === 'object') ? legacy.stats as Record<string, unknown> : {};
    const statusStr = String(legacy.status || '').toLowerCase();
    const postStatus = legacy.isDeleted === true
      ? 'deleted'
      : ['ready', 'published', 'live'].includes(statusStr)
        ? 'published'
        : ['failed', 'error'].includes(statusStr)
          ? 'failed'
          : 'processing';
    const postPayload = {
      authorId: ownerId,
      userId: ownerId,
      authorName: legacy.authorName || ownerDoc?.displayName || ownerDoc?.username || '',
      authorPhoto: legacy.authorPhoto || ownerDoc?.photoURL || null,
      authorIsPrivate: typeof legacy.authorIsPrivate === 'boolean' ? legacy.authorIsPrivate : Boolean(ownerDoc?.isPrivate),
      type: 'video',
      subType: legacy.type === 'reel' || legacy.subType === 'reel' ? 'reel' : 'spark',
      title: legacy.title || 'Spark',
      content: legacy.description || legacy.caption || legacy.title || '',
      description: legacy.description || '',
      tags: Array.isArray(legacy.tags) ? legacy.tags : [],
      hashtags: Array.isArray(legacy.hashtags) ? legacy.hashtags : (Array.isArray(legacy.tags) ? legacy.tags : []),
      visibility: ['public', 'followers', 'friends', 'private'].includes(String(legacy.visibility || '')) ? legacy.visibility : 'public',
      status: postStatus,
      isDeleted: legacy.isDeleted === true,
      mediaAssetId: legacyId,
      canonicalPostId: candidatePostId,
      muxAssetId: legacy.muxAssetId || null,
      muxPlaybackId: playbackId,
      videoUrl: playbackUrl,
      thumbnailUrl,
      duration: Number(legacy.duration) || 0,
      stats: {
        views: Math.max(0, Number(rawStats.views) || 0),
        likes: Math.max(0, Number(rawStats.likes) || 0),
        comments: Math.max(0, Number(rawStats.comments) || 0),
        shares: Math.max(0, Number(rawStats.shares) || 0),
        saves: Math.max(0, Number(rawStats.saves) || 0),
        gifts: Math.max(0, Number(rawStats.gifts) || 0),
        giftValue: Math.max(0, Number(rawStats.giftValue) || 0),
      },
      migratedFromVideoId: legacyId,
      migratedAt: new Date(),
      updatedAt: new Date(),
    };

    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${candidatePostId}`),
          fields: encodeFirestoreFields(postPayload),
        },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`videos/${legacyId}`),
          fields: encodeFirestoreFields({
            canonicalPostId: candidatePostId,
            postId: candidatePostId,
            authorId: ownerId,
            migratedToPostAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['canonicalPostId', 'postId', 'authorId', 'migratedToPostAt'] },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`video_migration_map/${legacyId}`),
          fields: encodeFirestoreFields({
            legacyVideoId: legacyId,
            canonicalPostId: candidatePostId,
            ownerId,
            status: 'migrated',
            migratedAt: new Date(),
          }),
        },
      },
    ]);
    results.push({ legacyId, canonicalPostId: candidatePostId, status: 'migrated' });
  }

  const nextCursor = String(videos[videos.length - 1].__id || '');
  const hasMore = videos.length === safeBatchSize;
  if (!dryRun) {
    await firestorePatchDoc(`migration_checkpoints/${safeJobId}`, {
      jobId: safeJobId,
      lastDocId: nextCursor,
      completed: !hasMore,
      lastRunCount: videos.length,
      updatedAt: new Date(),
      updatedBy: actorUid,
    }, { useAdmin: true });
  }

  await writeAuditLog(actorUid, 'migrate_legacy_videos_to_posts', safeJobId, {
    dryRun,
    processed: videos.length,
    lastDocId: nextCursor,
    hasMore,
  }, 'migration');

  return {
    success: true,
    dryRun,
    processed: videos.length,
    migrated: results.filter((r) => r.status === 'migrated' || r.status === 'would_migrate').length,
    alreadyMigrated: results.filter((r) => r.status === 'already_migrated').length,
    skipped: results.filter((r) => String(r.status).startsWith('skipped') || r.status === 'error').length,
    hasMore,
    lastDocId: nextCursor,
    results,
  };
}

export async function handleRollbackLegacyVideoMigration(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `rollbackLegacyVideoMigration:${actorUid}`, 10, 60);

  const legacyVideoId = String(body.legacyVideoId || '').trim();
  const jobId = String(body.jobId || 'legacy_videos_to_posts_v1').trim();
  if (!legacyVideoId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'legacyVideoId is required.');

  const mapDoc = await firestoreGetDoc(`video_migration_map/${legacyVideoId}`, { useAdmin: true });
  if (!mapDoc) throw new GatewayHttpError(404, 'functions/not-found', 'Migration mapping not found.');

  const canonicalPostId = typeof mapDoc.canonicalPostId === 'string' ? mapDoc.canonicalPostId : '';
  const writes: Array<Record<string, unknown>> = [];
  if (canonicalPostId) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`posts/${canonicalPostId}`),
        fields: encodeFirestoreFields({
          status: 'archived',
          isDeleted: true,
          rolledBackAt: new Date(),
          rolledBackBy: actorUid,
        }),
      },
      updateMask: { fieldPaths: ['status', 'isDeleted', 'rolledBackAt', 'rolledBackBy'] },
    });
  }
  writes.push({ delete: fullFirestoreDocResourceName(`video_migration_map/${legacyVideoId}`) });
  await firestoreCommitWrites(writes);

  await writeAuditLog(actorUid, 'rollback_legacy_video_migration', legacyVideoId, { canonicalPostId, jobId }, 'migration');
  return { success: true, legacyVideoId, canonicalPostId };
}

const MESSAGE_SHARD_PATTERN = /^messages_\d{4}_\d{2}$/;

export async function handleMigrateMessageShards(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const actorUid = await assertAdminCaller(caller);
  await enforceRateLimit(supabase, `migrateMessageShards:${actorUid}`, 20, 60);

  const conversationId = typeof body.conversationId === 'string' && body.conversationId.trim()
    ? body.conversationId.trim()
    : null;
  const shardId = typeof body.shardId === 'string' && body.shardId.trim()
    ? body.shardId.trim()
    : null;
  const afterId = typeof body.afterId === 'string' && body.afterId.trim() ? body.afterId.trim() : null;
  const pageSize = Math.min(Math.max(1, Number(body.pageSize) || 100), 200);

  if (!conversationId) {
    const convs = await firestoreRunQuery('', {
      from: [{ collectionId: 'conversations' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'type' }, op: 'EQUAL', value: { stringValue: 'group' } } },
            { fieldFilter: { field: { fieldPath: 'participantCount' }, op: 'GREATER_THAN_OR_EQUAL', value: { integerValue: '500' } } },
          ],
        },
      },
      limit: 50,
    }, { useAdmin: true });
    return { success: true, conversationIds: convs.map((c) => c.__id).filter(Boolean) };
  }

  const conv = await firestoreGetDoc(`conversations/${conversationId}`, { useAdmin: true });
  if (!conv) throw new GatewayHttpError(404, 'functions/not-found', 'Conversation not found.');

  if (!shardId) {
    const token = await getGoogleAccessToken([FIREBASE_SCOPES.FIRESTORE]);
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(getFirebaseProjectId())}/databases/(default)/documents/conversations/${encodeURIComponent(conversationId)}:listCollectionIds`;
    const res = await fetch(base, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageSize: 100 }),
    });
    const json = res.ok ? (await res.json() as { collectionIds?: string[] }) : {};
    const shardIds = (json.collectionIds || []).filter((id) => MESSAGE_SHARD_PATTERN.test(id));
    return { success: true, shardIds };
  }

  if (!MESSAGE_SHARD_PATTERN.test(shardId)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Not a message shard collection.');
  }

  const sq: Record<string, unknown> = {
    from: [{ collectionId: shardId }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: pageSize,
  };
  if (afterId) {
    sq.startAt = {
      values: [{ referenceValue: fullFirestoreDocResourceName(`conversations/${conversationId}/${shardId}/${afterId}`) }],
      before: false,
    };
  }
  const page = await firestoreRunQuery(`conversations/${conversationId}`, sq, { useAdmin: true });
  if (page.length === 0) {
    return { success: true, scanned: 0, copied: 0, alreadyPresent: 0, nextAfterId: null };
  }

  const targetPaths = page.map((d) => `conversations/${conversationId}/messages/${String(d.__id || '')}`).filter(Boolean);
  const existingMap = await firestoreBatchGetDocs(targetPaths, { useAdmin: true });

  const writes: Array<Record<string, unknown>> = [];
  let copied = 0;
  let alreadyPresent = 0;
  for (const doc of page) {
    const id = String(doc.__id || '');
    if (!id) continue;
    const targetPath = `conversations/${conversationId}/messages/${id}`;
    if (existingMap[targetPath]) {
      alreadyPresent += 1;
      continue;
    }
    const cleanDoc = { ...doc };
    delete cleanDoc.__id;
    delete cleanDoc.__path;
    delete cleanDoc.__updateTime;
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(targetPath),
        fields: encodeFirestoreFields({
          ...cleanDoc,
          _migratedFromShard: true,
          _migratedAt: new Date(),
        }),
      },
    });
    copied += 1;
  }
  if (writes.length > 0) await firestoreCommitWrites(writes);

  const nextAfterId = page.length === pageSize ? String(page[page.length - 1].__id || '') : null;
  await writeAuditLog(actorUid, 'migrate_message_shards', `${conversationId}/${shardId}`, {
    scanned: page.length,
    copied,
    alreadyPresent,
  }, 'conversation');

  return { success: true, scanned: page.length, copied, alreadyPresent, nextAfterId };
}

export async function handleGetPostSeparatedAnalytics(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `getPostSeparatedAnalytics:${caller.uid}`, 60, 60, false);

  const postId = String(body.postId || '').trim();
  if (!postId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId is required.');

  const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
  if (!post) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');

  const [campaigns, earnings, counterShards] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'ad_campaigns' }],
      where: { fieldFilter: { field: { fieldPath: 'sourcePostId' }, op: 'EQUAL', value: { stringValue: postId } } },
      limit: 20,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'creator_earnings_ledger' }],
      where: { fieldFilter: { field: { fieldPath: 'postId' }, op: 'EQUAL', value: { stringValue: postId } } },
      limit: 100,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery(`posts/${postId}`, {
      from: [{ collectionId: 'counters' }],
      limit: 25,
    }, { useAdmin: true }).catch(() => []),
  ]);

  const linkedCampaigns = campaigns
    .filter((c) => c.advertiserId === caller.uid || c.partnerCreatorId === caller.uid || post.authorId === caller.uid)
    .map((c) => ({
      id: c.__id,
      title: c.title,
      status: c.status,
      objective: c.objective,
      budgetCents: Number(c.budgetCents || 0),
      spentCents: Number(c.spentCents || 0),
      currency: c.currency || 'USD',
      metrics: c.metrics || { impressions: 0, reach: 0, clicks: 0, conversions: 0, spendCents: 0 },
    }));

  if (post.authorId !== caller.uid && linkedCampaigns.length === 0) {
    throw new GatewayHttpError(
      403,
      'functions/permission-denied',
      'Separated post analytics are restricted to the author or authorized campaign partner.',
    );
  }

  const paidAggregate = linkedCampaigns.reduce(
    (acc, c) => {
      const m = (c.metrics && typeof c.metrics === 'object') ? c.metrics as Record<string, unknown> : {};
      acc.impressions += Number(m.impressions || 0);
      acc.reach += Number(m.reach || 0);
      acc.clicks += Number(m.clicks || 0);
      acc.conversions += Number(m.conversions || 0);
      acc.spendCents += Number(c.spentCents || m.spendCents || 0);
      return acc;
    },
    { impressions: 0, reach: 0, clicks: 0, conversions: 0, spendCents: 0 },
  );

  const shardSums: Record<string, { value: number; found: number }> = {};
  for (const shard of counterShards) {
    for (const metric of ['likes', 'comments', 'shares', 'saves', 'views', 'gifts', 'giftValue']) {
      if (typeof shard[metric] === 'number') {
        if (!shardSums[metric]) shardSums[metric] = { value: 0, found: 0 };
        shardSums[metric].value += Number(shard[metric]);
        shardSums[metric].found += 1;
      }
    }
  }
  const postStats = (post.stats && typeof post.stats === 'object') ? post.stats as Record<string, unknown> : {};
  const resolveMetric = (field: string): number => {
    if (shardSums[field]?.found > 0) return shardSums[field].value;
    return typeof postStats[field] === 'number' ? Number(postStats[field]) : 0;
  };

  const giftCoins = resolveMetric('giftValue');
  const boostData = (post.boostData && typeof post.boostData === 'object') ? post.boostData as Record<string, unknown> : null;
  const boostExpiresMs = toEpochMsSafe(boostData?.boostExpiresAt);

  return {
    success: true,
    postId,
    organic: {
      views: resolveMetric('views'),
      likes: resolveMetric('likes'),
      comments: resolveMetric('comments'),
      shares: resolveMetric('shares'),
      saves: resolveMetric('saves'),
      gifts: resolveMetric('gifts'),
      giftValueCoins: giftCoins,
    },
    paid: {
      ...paidAggregate,
      ctr: paidAggregate.impressions > 0 ? Number(((paidAggregate.clicks / paidAggregate.impressions) * 100).toFixed(2)) : 0,
      cpcCents: paidAggregate.clicks > 0 ? Math.round(paidAggregate.spendCents / paidAggregate.clicks) : 0,
      cpmCents: paidAggregate.impressions > 0 ? Math.round((paidAggregate.spendCents / paidAggregate.impressions) * 1000) : 0,
      campaigns: linkedCampaigns,
      hasActiveBoost: Boolean(boostData?.isBoosted && (!boostExpiresMs || boostExpiresMs > Date.now())),
    },
    creatorAttribution: {
      giftValueCoins: giftCoins,
      ledgerEntries: earnings.map((e) => ({ id: e.__id, ...e })),
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Financial Admin Governance & Reconciliation (commerce-gateway)
// ---------------------------------------------------------------------------

export async function handleGetEconomySummary(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  const { uid: actorUid } = await assertAdminRole(caller, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await enforceRateLimit(supabase, `getEconomySummary:${actorUid}`, 30, 60, false);

  const monthAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [pendingWithdrawals, completedWithdrawals, pendingPayouts, paidPayouts, wallets, allocations, supplyDoc] =
    await Promise.all([
      firestoreRunQuery('', {
        from: [{ collectionId: 'withdrawal_requests' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'IN',
            value: { arrayValue: { values: [{ stringValue: 'pending' }, { stringValue: 'pending_review' }, { stringValue: 'processing' }] } },
          },
        },
        limit: 500,
      }, { useAdmin: true }).catch(() => null),
      firestoreRunQuery('', {
        from: [{ collectionId: 'withdrawal_requests' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'completed' } } },
              { fieldFilter: { field: { fieldPath: 'processedAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: monthAgoIso } } },
            ],
          },
        },
        limit: 500,
      }, { useAdmin: true }).catch(() => null),
      firestoreRunQuery('', {
        from: [{ collectionId: 'creator_payouts' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'IN',
            value: { arrayValue: { values: [{ stringValue: 'pending' }, { stringValue: 'pending_review' }, { stringValue: 'processing' }] } },
          },
        },
        limit: 500,
      }, { useAdmin: true }).catch(() => null),
      firestoreRunQuery('', {
        from: [{ collectionId: 'creator_payouts' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'paid' } } },
              { fieldFilter: { field: { fieldPath: 'paidAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: monthAgoIso } } },
            ],
          },
        },
        limit: 500,
      }, { useAdmin: true }).catch(() => null),
      queryCollectionAll('users_private', { maxPages: 10 }).catch(() => null),
      queryCollectionAll('coin_allocations', { maxPages: 10 }).catch(() => null),
      firestoreGetDoc('system/coin_supply', { useAdmin: true }).catch(() => null),
    ]);

  const pendingAmountCoins = pendingWithdrawals
    ? pendingWithdrawals.reduce((sum, d) => sum + Number(d.amount || 0), 0)
    : null;
  const completedPayoutCoins = completedWithdrawals
    ? completedWithdrawals.reduce((sum, d) => sum + Number(d.amount || 0), 0)
    : null;
  const circulatingCoins = wallets
    ? wallets.docs.reduce((sum, d) => sum + Math.max(0, Number(d.coins || 0)), 0)
    : (supplyDoc ? asInt(supplyDoc.totalCoins) : null);
  const unspentAllocationMinor = allocations
    ? allocations.docs.reduce((sum, d) => sum + Math.max(0, Number(d.remainingValueMinor || 0)), 0)
    : null;

  return {
    success: true,
    coinsPerDollar: COINS_PER_DOLLAR,
    circulatingCoins,
    pendingPayoutCoins: pendingAmountCoins,
    pendingCreatorPayoutMinor: pendingPayouts
      ? pendingPayouts.reduce((sum, d) => sum + Math.max(0, Number(d.amountMinor || 0)), 0)
      : null,
    pendingCreatorPayoutCount: pendingPayouts ? pendingPayouts.length : null,
    paidCreatorPayoutMinor: paidPayouts
      ? paidPayouts.reduce((sum, d) => sum + Math.max(0, Number(d.amountMinor || 0)), 0)
      : null,
    pendingPayoutCount: pendingWithdrawals ? pendingWithdrawals.length : null,
    pendingPayoutTruncated: pendingWithdrawals ? pendingWithdrawals.length === 500 : false,
    completedPayoutCoins,
    completedPayoutCount: completedWithdrawals ? completedWithdrawals.length : null,
    completedPayoutTruncated: completedWithdrawals ? completedWithdrawals.length === 500 : false,
    monthlyVolumeCoins: null,
    unspentAllocationMinor,
    treasuryReserveUsd: unspentAllocationMinor === null ? null : unspentAllocationMinor / 100,
    generatedAt: new Date().toISOString(),
  };
}

export async function handleAdminDecideWithdrawal(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: actorUid } = await assertAdminRole(caller, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await enforceRateLimit(supabase, `adminDecideWithdrawal:${actorUid}`, 60, 60);

  const withdrawalId = String(body.withdrawalId || '').trim();
  const action = String(body.action || '').trim();
  const reason = cleanText(body.reason, 500);
  if (!withdrawalId || !['approve', 'reject'].includes(action)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'withdrawalId and action (approve|reject) are required.');
  }

  const withdrawal = await firestoreGetDoc(`withdrawal_requests/${withdrawalId}`, { useAdmin: true });
  if (!withdrawal) throw new GatewayHttpError(404, 'functions/not-found', 'Withdrawal request not found.');
  const status = String(withdrawal.status || '');
  if (status !== 'pending' && status !== 'pending_review') {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'Withdrawal already processed.');
  }

  const ownerUid = String(withdrawal.userId || '');
  const amount = Math.max(0, Math.round(Number(withdrawal.amount) || 0));
  if (!ownerUid || amount <= 0) {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'Invalid withdrawal owner or amount.');
  }

  const privDoc = await firestoreGetDoc(`users_private/${ownerUid}`, { useAdmin: true });
  const currentCoins = asInt(privDoc?.coins || 0);
  const currentLocked = asInt(privDoc?.lockedCoins || 0);

  const lockRows = await firestoreRunQuery('', {
    from: [{ collectionId: 'coin_transactions' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'metadata.withdrawalId' }, op: 'EQUAL', value: { stringValue: withdrawalId } } },
          { fieldFilter: { field: { fieldPath: 'type' }, op: 'EQUAL', value: { stringValue: 'withdrawal_lock' } } },
        ],
      },
    },
    limit: 20,
  }, { useAdmin: true }).catch(() => []);

  if (action === 'reject') {
    if (withdrawal.stripePayoutId || withdrawal.providerPayoutId || withdrawal.payoutMayExist === true) {
      throw new GatewayHttpError(
        412,
        'functions/failed-precondition',
        'A payout has already been sent for this withdrawal; wait for its provider status instead of rejecting it.',
      );
    }
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: fullFirestoreDocResourceName(`users_private/${ownerUid}`),
          fields: encodeFirestoreFields({
            lockedCoins: Math.max(0, currentLocked - amount),
            updatedAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['lockedCoins', 'updatedAt'] },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`withdrawal_requests/${withdrawalId}`),
          fields: encodeFirestoreFields({
            status: 'rejected',
            ...(reason ? { failureReason: reason } : {}),
            processedAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['status', ...(reason ? ['failureReason'] : []), 'processedAt'] },
      },
    ];
    for (const row of lockRows) {
      if (row.__id) {
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`coin_transactions/${String(row.__id)}`),
            fields: encodeFirestoreFields({ status: 'cancelled', cancelledAt: new Date() }),
          },
          updateMask: { fieldPaths: ['status', 'cancelledAt'] },
        });
      }
    }
    await firestoreCommitWrites(writes);
    await writeAuditLog(actorUid, 'withdrawal_rejected', withdrawalId, { action, amount, usdAmount: null, reason });
    return { success: true, status: 'rejected', amount };
  }

  // action === 'approve'
  const stripeKey = String(Deno.env.get('STRIPE_SECRET_KEY') || '').trim();
  if (!stripeKey) {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'Payments are not configured yet.');
  }
  const method = String(withdrawal.paymentMethod || '');
  if (!STRIPE_PAYOUT_METHODS.has(method)) {
    throw new GatewayHttpError(412, 'functions/failed-precondition', `Unsupported payout method: ${method || 'none'}.`);
  }
  const payoutSettings = await firestoreGetDoc(`payout_settings/${ownerUid}`, { useAdmin: true });
  const stripeAccountId = typeof payoutSettings?.stripeAccountId === 'string' ? payoutSettings.stripeAccountId : '';
  if (!payoutSettings || !stripeAccountId || payoutSettings.status !== 'ready') {
    throw new GatewayHttpError(
      412,
      'functions/failed-precondition',
      'No verified Stripe payout account. Complete payout onboarding before withdrawing.',
    );
  }
  if (privDoc?.payoutHold === true) {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'Payouts on hold.');
  }
  if (currentLocked < amount || currentCoins < amount) {
    throw new GatewayHttpError(412, 'functions/failed-precondition', 'Insufficient balance to settle this withdrawal.');
  }

  const usdAmount = Number((amount / COINS_PER_DOLLAR).toFixed(2));
  const stripeAmount = Math.round(usdAmount * 100);
  await firestorePatchDoc(`withdrawal_requests/${withdrawalId}`, {
    status: 'processing',
    payoutMayExist: true,
    processingStartedAt: new Date(),
  }, { useAdmin: true });

  const transferRes = await fetch('https://api.stripe.com/v1/transfers', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': `wd_${withdrawalId}`,
    },
    body: new URLSearchParams({
      amount: String(stripeAmount),
      currency: 'usd',
      destination: stripeAccountId,
      'metadata[withdrawalId]': withdrawalId,
      'metadata[userId]': ownerUid,
    }),
  });
  const payout = (await transferRes.json().catch(() => ({}))) as {
    id?: string;
    status?: string;
    error?: { message?: string };
  };
  if (!transferRes.ok || !payout?.id) {
    await firestorePatchDoc(`withdrawal_requests/${withdrawalId}`, {
      status: 'pending',
      processingError: payout?.error?.message || `Stripe HTTP ${transferRes.status}`,
    }, { useAdmin: true });
    throw new GatewayHttpError(503, 'functions/unavailable', `Stripe payout failed: ${payout?.error?.message || transferRes.status}`);
  }

  const { error: ledgerErr } = await supabase.rpc('arvdoul_apply_ledger_entry', {
    p_idempotency_key: `withdrawal_settle_${withdrawalId}`,
    p_entry_type: 'withdrawal_completed',
    p_currency: 'COIN',
    p_debit_uid: ownerUid,
    p_credit_uid: 'system:reserve',
    p_amount_minor: amount,
    p_actor_uid: actorUid,
    p_reference_type: 'withdrawal_request',
    p_reference_id: withdrawalId,
    p_provider: 'stripe',
    p_provider_event_id: payout.id,
    p_metadata: { withdrawalId, stripePayoutId: payout.id, usdAmount },
  });
  if (ledgerErr && !ledgerErr.message.includes('INSUFFICIENT')) {
    throw new GatewayHttpError(500, 'functions/internal', ledgerErr.message);
  }

  const txId = `wd_tx_${withdrawalId}`;
  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: fullFirestoreDocResourceName(`users_private/${ownerUid}`),
        fields: encodeFirestoreFields({
          coins: currentCoins - amount,
          lockedCoins: Math.max(0, currentLocked - amount),
          lastWithdrawalCompletedAt: new Date(),
          updatedAt: new Date(),
        }),
      },
      updateMask: { fieldPaths: ['coins', 'lockedCoins', 'lastWithdrawalCompletedAt', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`coin_transactions/${txId}`),
        fields: encodeFirestoreFields({
          userId: ownerUid,
          type: 'debit',
          amount,
          reason: 'withdrawal_completed',
          metadata: { withdrawalId, stripePayoutId: payout.id, usdAmount },
          balanceAfter: currentCoins - amount,
          createdAt: new Date(),
          expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        }),
      },
    },
    {
      transform: {
        document: fullFirestoreDocResourceName('system/coin_supply'),
        fieldTransforms: [{ fieldPath: 'totalCoins', increment: { integerValue: String(-amount) } }],
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`withdrawal_requests/${withdrawalId}`),
        fields: encodeFirestoreFields({
          status: 'completed',
          stripePayoutId: payout.id,
          providerPayoutId: payout.id,
          payoutMayExist: false,
          processedAt: new Date(),
        }),
      },
      updateMask: { fieldPaths: ['status', 'stripePayoutId', 'providerPayoutId', 'payoutMayExist', 'processedAt'] },
    },
  ];
  for (const row of lockRows) {
    if (row.__id) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`coin_transactions/${String(row.__id)}`),
          fields: encodeFirestoreFields({ status: 'settled', settledAt: new Date() }),
        },
        updateMask: { fieldPaths: ['status', 'settledAt'] },
      });
    }
  }
  await firestoreCommitWrites(writes);
  await writeAuditLog(actorUid, 'withdrawal_completed', withdrawalId, { action, amount, usdAmount, reason });
  return { success: true, status: 'completed', payoutId: payout.id, usdAmount, amount };
}

export async function handleAdminClearPayoutHold(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: actorUid } = await assertAdminRole(caller, [
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await enforceRateLimit(supabase, `adminClearPayoutHold:${actorUid}`, 30, 60);

  const userId = String(body.userId || '').trim();
  const reason = cleanText(body.reason, 500);
  if (!userId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'userId is required.');
  if (!reason) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A reason is required to clear a payout hold.');

  const privDoc = await firestoreGetDoc(`users_private/${userId}`, { useAdmin: true });
  if (!privDoc) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  if (privDoc.payoutHold !== true) {
    return { success: true, userId, alreadyClear: true };
  }

  await firestorePatchDoc(
    `users_private/${userId}`,
    {
      payoutHold: false,
      payoutHoldSources: [],
      payoutHoldClearedAt: new Date(),
      payoutHoldClearedBy: actorUid,
      payoutHoldClearReason: reason,
      disputeHoldReason: null,
      updatedAt: new Date(),
    },
    { useAdmin: true },
  );
  await writeAuditLog(actorUid, 'payout_hold_cleared', userId, { reason });
  return { success: true, userId, alreadyClear: false };
}

interface PnlSummary {
  rowCount: number;
  cashInflowGrossCents: number;
  coinPurchasesGrossCents: number;
  subscriptionGrossCents: number;
  adDepositsGrossCents: number;
  stripeProcessingFeesCents: number;
  taxCollectedCents: number;
  riskReservesAllocatedCents: number;
  recognizedPlatformRevenueCents: number;
  recognizedAdGrossCents: number;
  recognizedAdPlatformNetCents: number;
  recognizedCreatorSettlementPlatformFeeCents: number;
  recognizedCoinServiceRedemptionCents: number;
  recognizedSubscriptionMarginCents: number;
  creatorShareAccruedCents: number;
  creatorShareFromCoinsCents: number;
  creatorShareFromAdsCents: number;
  reversalsGrossCents: number;
  disputeFeesIncurredCents: number;
  disputeRecoveredGrossCents: number;
  disputeFeesRecoveredCents: number;
  adEventCount: number;
  monetizationOpCount: number;
  negativeMarginRowCount: number;
  negativeMarginSampleIds: string[];
  netDisputeLossCents: number;
  netDisputeFeesCents: number;
  modeledInfraCostCents: number;
  contributionMarginCents: number;
  estimatedNetOperatingProfitCents: number;
}

function emptyPnlSummary(): PnlSummary {
  return {
    rowCount: 0,
    cashInflowGrossCents: 0,
    coinPurchasesGrossCents: 0,
    subscriptionGrossCents: 0,
    adDepositsGrossCents: 0,
    stripeProcessingFeesCents: 0,
    taxCollectedCents: 0,
    riskReservesAllocatedCents: 0,
    recognizedPlatformRevenueCents: 0,
    recognizedAdGrossCents: 0,
    recognizedAdPlatformNetCents: 0,
    recognizedCreatorSettlementPlatformFeeCents: 0,
    recognizedCoinServiceRedemptionCents: 0,
    recognizedSubscriptionMarginCents: 0,
    creatorShareAccruedCents: 0,
    creatorShareFromCoinsCents: 0,
    creatorShareFromAdsCents: 0,
    reversalsGrossCents: 0,
    disputeFeesIncurredCents: 0,
    disputeRecoveredGrossCents: 0,
    disputeFeesRecoveredCents: 0,
    adEventCount: 0,
    monetizationOpCount: 0,
    negativeMarginRowCount: 0,
    negativeMarginSampleIds: [],
    netDisputeLossCents: 0,
    netDisputeFeesCents: 0,
    modeledInfraCostCents: 0,
    contributionMarginCents: 0,
    estimatedNetOperatingProfitCents: 0,
  };
}

function aggregateRevenueDocs(docs: Array<Record<string, unknown>>): PnlSummary {
  const s = emptyPnlSummary();
  for (const raw of docs) {
    s.rowCount += 1;
    const type = String(raw.type || '');
    const cat = String(raw.accountingCategory || '');
    const gross = asInt(raw.grossCents || raw.grossValueMinor || 0);
    const stripeFee = Math.max(0, asInt(raw.stripeFeeCents || raw.amortizedProcessingCents || 0));
    const reserve = Math.max(0, asInt(raw.reserveCents || raw.servingReserveCents || raw.servingCostCents || 0));
    const docId = String(raw.id || raw.__id || '');

    if (cat === 'reversal' || type === 'charge_reversal' || type === 'charge_dispute' || type === 'ad_dispute_refund') {
      s.reversalsGrossCents += Math.abs(gross);
      s.disputeFeesIncurredCents += Math.max(0, asInt(raw.disputeFeeCents));
      s.monetizationOpCount += 1;
      continue;
    }
    if (cat === 'reversal_recovery' || type === 'charge_dispute_won') {
      s.disputeRecoveredGrossCents += Math.max(0, gross);
      s.disputeFeesRecoveredCents += Math.max(0, asInt(raw.disputeFeeCents));
      s.monetizationOpCount += 1;
      continue;
    }
    if (type === 'coin_purchase' || cat === 'deferred_coin_inflow') {
      s.cashInflowGrossCents += Math.max(0, gross);
      s.coinPurchasesGrossCents += Math.max(0, gross);
      s.stripeProcessingFeesCents += stripeFee;
      s.riskReservesAllocatedCents += reserve;
      s.monetizationOpCount += 1;
      continue;
    }
    if (type === 'ad_account_deposit' || cat === 'deferred_deposit') {
      s.cashInflowGrossCents += Math.max(0, gross);
      s.adDepositsGrossCents += Math.max(0, gross);
      s.stripeProcessingFeesCents += stripeFee;
      s.riskReservesAllocatedCents += reserve;
      s.monetizationOpCount += 1;
      continue;
    }
    if (type === 'subscription_invoice' || cat === 'recognized_subscription_margin') {
      const subGross = Math.max(0, gross);
      s.cashInflowGrossCents += subGross;
      s.subscriptionGrossCents += subGross;
      s.stripeProcessingFeesCents += stripeFee;
      s.taxCollectedCents += Math.max(0, asInt(raw.taxCents));
      s.riskReservesAllocatedCents += reserve;
      const allocLiab = raw.allocatedCoinLiabilityMinor != null
        ? Math.max(0, asInt(raw.allocatedCoinLiabilityMinor))
        : Math.max(0, Math.round(Math.max(0, subGross - stripeFee - reserve) * CREATOR_SHARE_RATE));
      const subMargin = Math.max(0, subGross - stripeFee - reserve - allocLiab);
      s.recognizedSubscriptionMarginCents += subMargin;
      s.recognizedPlatformRevenueCents += subMargin;
      s.monetizationOpCount += 1;
      if (asInt(raw.netProfitCents) < 0) {
        s.negativeMarginRowCount += 1;
        if (docId && s.negativeMarginSampleIds.length < 10) s.negativeMarginSampleIds.push(docId);
      }
      continue;
    }
    if (type === 'ad_delivery' || type === 'ad_reward_non_cash' || cat === 'ad_delivery') {
      const adGross = Math.max(0, gross);
      const creatorShare = Math.max(0, asInt(raw.creatorShareCents));
      const netPlatform = raw.netPlatformCents != null
        ? Math.max(0, asInt(raw.netPlatformCents))
        : Math.max(0, adGross - creatorShare);
      s.recognizedAdGrossCents += adGross;
      s.recognizedAdPlatformNetCents += netPlatform;
      s.recognizedPlatformRevenueCents += netPlatform;
      s.creatorShareFromAdsCents += creatorShare;
      s.creatorShareAccruedCents += creatorShare;
      s.adEventCount += 1;
      continue;
    }
    if (cat === 'creator_revenue') {
      const platformFee = Math.max(0, asInt(raw.platformAmountMinor ?? raw.platformFeeMinor ?? 0));
      const creatorShare = Math.max(0, asInt(raw.creatorAmountMinor ?? raw.creatorShareMinor ?? 0));
      s.recognizedCreatorSettlementPlatformFeeCents += platformFee;
      s.recognizedPlatformRevenueCents += platformFee;
      s.creatorShareFromCoinsCents += creatorShare;
      s.creatorShareAccruedCents += creatorShare;
      s.monetizationOpCount += 1;
      continue;
    }
    if (cat === 'coin_redemption_service' || cat === 'recognized_deferred_revenue' || type === 'coin_spend' || type.endsWith('_boost')) {
      const svcGross = Math.max(0, asInt(raw.grossValueMinor || gross));
      s.recognizedCoinServiceRedemptionCents += svcGross;
      s.recognizedPlatformRevenueCents += svcGross;
      s.monetizationOpCount += 1;
    }
  }
  s.netDisputeLossCents = Math.max(0, s.reversalsGrossCents - s.disputeRecoveredGrossCents);
  s.netDisputeFeesCents = Math.max(0, s.disputeFeesIncurredCents - s.disputeFeesRecoveredCents);
  s.modeledInfraCostCents = Math.round(s.adEventCount * 0.002 + s.monetizationOpCount * 0.5);
  s.contributionMarginCents = s.recognizedPlatformRevenueCents - s.netDisputeLossCents - s.netDisputeFeesCents;
  s.estimatedNetOperatingProfitCents = s.contributionMarginCents - s.modeledInfraCostCents;
  return s;
}

function mergePnl(base: PnlSummary, delta: PnlSummary): PnlSummary {
  const numericKeys = [
    'rowCount',
    'cashInflowGrossCents',
    'coinPurchasesGrossCents',
    'subscriptionGrossCents',
    'adDepositsGrossCents',
    'stripeProcessingFeesCents',
    'taxCollectedCents',
    'riskReservesAllocatedCents',
    'recognizedPlatformRevenueCents',
    'recognizedAdGrossCents',
    'recognizedAdPlatformNetCents',
    'recognizedCreatorSettlementPlatformFeeCents',
    'recognizedCoinServiceRedemptionCents',
    'recognizedSubscriptionMarginCents',
    'creatorShareAccruedCents',
    'creatorShareFromCoinsCents',
    'creatorShareFromAdsCents',
    'reversalsGrossCents',
    'disputeFeesIncurredCents',
    'disputeRecoveredGrossCents',
    'disputeFeesRecoveredCents',
    'adEventCount',
    'monetizationOpCount',
    'negativeMarginRowCount',
  ] as const;
  const merged = emptyPnlSummary();
  for (const k of numericKeys) {
    merged[k] = asInt(base[k]) + asInt(delta[k]);
  }
  merged.negativeMarginSampleIds = Array.from(new Set([
    ...(base.negativeMarginSampleIds || []),
    ...(delta.negativeMarginSampleIds || []),
  ])).slice(0, 10);
  merged.netDisputeLossCents = Math.max(0, merged.reversalsGrossCents - merged.disputeRecoveredGrossCents);
  merged.netDisputeFeesCents = Math.max(0, merged.disputeFeesIncurredCents - merged.disputeFeesRecoveredCents);
  merged.modeledInfraCostCents = Math.round(merged.adEventCount * 0.002 + merged.monetizationOpCount * 0.5);
  merged.contributionMarginCents = merged.recognizedPlatformRevenueCents - merged.netDisputeLossCents - merged.netDisputeFeesCents;
  merged.estimatedNetOperatingProfitCents = merged.contributionMarginCents - merged.modeledInfraCostCents;
  return merged;
}

async function advanceHistoricalRollupInternal(maxPages = 4, pageSize = 250): Promise<Record<string, unknown>> {
  const safeMaxPages = Math.max(1, Math.min(Math.round(maxPages || 4), 10));
  const safePageSize = Math.max(10, Math.min(Math.round(pageSize || 250), 500));
  const existing = await firestoreGetDoc(`system/${HISTORICAL_ROLLUP_DOC_ID}`, { useAdmin: true }).catch(() => null);
  let cumulativePnl: PnlSummary = existing?.cumulativePnl && typeof existing.cumulativePnl === 'object'
    ? { ...emptyPnlSummary(), ...(existing.cumulativePnl as Partial<PnlSummary>) }
    : emptyPnlSummary();
  let lastDocId = typeof existing?.lastProcessedDocId === 'string' ? existing.lastProcessedDocId : null;
  let lastCreatedAtIso = typeof existing?.lastProcessedCreatedAtIso === 'string' ? existing.lastProcessedCreatedAtIso : null;
  let processedDelta = 0;
  let isComplete = false;

  for (let page = 0; page < safeMaxPages; page += 1) {
    const sq: Record<string, unknown> = {
      from: [{ collectionId: 'platform_revenue' }],
      orderBy: [
        { field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: safePageSize,
    };
    if (lastDocId && lastCreatedAtIso) {
      sq.startAt = {
        values: [
          { timestampValue: lastCreatedAtIso },
          { referenceValue: fullFirestoreDocResourceName(`platform_revenue/${lastDocId}`) },
        ],
        before: false,
      };
    }
    const batch = await firestoreRunQuery('', sq, { useAdmin: true });
    if (batch.length === 0) {
      isComplete = true;
      break;
    }
    cumulativePnl = mergePnl(cumulativePnl, aggregateRevenueDocs(batch));
    processedDelta += batch.length;
    const tail = batch[batch.length - 1];
    lastDocId = String(tail.__id || '');
    lastCreatedAtIso = toIsoSafe(tail.createdAt) || lastCreatedAtIso;
    if (batch.length < safePageSize) {
      isComplete = true;
      break;
    }
  }

  const totalProcessedRows = asInt(cumulativePnl.rowCount);
  await firestorePatchDoc(`system/${HISTORICAL_ROLLUP_DOC_ID}`, {
    lastProcessedDocId: lastDocId,
    lastProcessedCreatedAtIso: lastCreatedAtIso,
    processedRowCount: totalProcessedRows,
    isComplete,
    cumulativePnl,
    updatedAt: new Date(),
  }, { useAdmin: true });

  return {
    processedDelta,
    processedRowCount: totalProcessedRows,
    lastProcessedDocId: lastDocId,
    lastProcessedCreatedAtIso: lastCreatedAtIso,
    isComplete,
    cumulativePnl,
  };
}

export async function handleAdminAdvanceHistoricalPnlRollup(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await enforceRateLimit(supabase, `adminAdvanceHistoricalPnlRollup:${adminUid}`, 12, 60);

  const maxPages = Math.max(1, Math.min(Number(body.maxPages) || 8, 10));
  const rollup = await advanceHistoricalRollupInternal(maxPages, 250);
  await writeAuditLog(adminUid, 'historical_pnl_rollup_advanced', HISTORICAL_ROLLUP_DOC_ID, {
    processedDelta: rollup.processedDelta,
    processedRowCount: rollup.processedRowCount,
    isComplete: rollup.isComplete,
  }, 'financial_reconciliation');

  return { success: true, rollup };
}

export async function handleAdminRunFinancialReconciliation(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await enforceRateLimit(supabase, `adminRunFinancialReconciliation:${adminUid}`, 10, 60);

  const [supplyDoc, wallets, allocations, negAds, creatorBals, adAccounts, payRecon, recentRev, payoutHolds, processingPayouts] =
    await Promise.all([
      firestoreGetDoc('system/coin_supply', { useAdmin: true }).catch(() => null),
      queryCollectionAll('users_private', { maxPages: 10 }).catch(() => ({ docs: [], truncated: true })),
      queryCollectionAll('coin_allocations', { maxPages: 10 }).catch(() => ({ docs: [], truncated: true })),
      firestoreRunQuery('', {
        from: [{ collectionId: 'ad_accounts' }],
        where: { fieldFilter: { field: { fieldPath: 'balanceCents' }, op: 'LESS_THAN', value: { integerValue: '0' } } },
        limit: 50,
      }, { useAdmin: true }).catch(() => []),
      queryCollectionAll('creator_balances', { maxPages: 10 }).catch(() => ({ docs: [], truncated: true })),
      queryCollectionAll('ad_accounts', { maxPages: 10 }).catch(() => ({ docs: [], truncated: true })),
      firestoreRunQuery('', {
        from: [{ collectionId: 'payment_reconciliation' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'IN',
            value: { arrayValue: { values: [{ stringValue: 'refund_failed' }, { stringValue: 'rollback_failed' }, { stringValue: 'unsettled_payment' }, { stringValue: 'refund_pending' }] } },
          },
        },
        limit: 100,
      }, { useAdmin: true }).catch(() => []),
      firestoreRunQuery('', {
        from: [{ collectionId: 'platform_revenue' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 1000,
      }, { useAdmin: true }).catch(() => []),
      firestoreRunQuery('', {
        from: [{ collectionId: 'users_private' }],
        where: { fieldFilter: { field: { fieldPath: 'payoutHold' }, op: 'EQUAL', value: { booleanValue: true } } },
        limit: 500,
      }, { useAdmin: true }).catch(() => []),
      firestoreRunQuery('', {
        from: [{ collectionId: 'creator_payouts' }],
        where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'processing' } } },
        limit: 500,
      }, { useAdmin: true }).catch(() => []),
    ]);

  const systemCoinSupplyCoins = asInt(supplyDoc?.totalCoins || 0);
  const totalWalletCoins = wallets.docs.reduce((sum, d) => sum + asInt(d.coins || 0), 0);
  const negativeUsersCount = wallets.docs.filter((d) => Number(d.coins || 0) < 0).length;
  const totalAllocatedCoins = allocations.docs.reduce((sum, d) => sum + asInt(d.remainingCoins || 0), 0);
  const totalAllocatedRemainingMinor = allocations.docs.reduce((sum, d) => sum + asInt(d.remainingValueMinor || 0), 0);
  const negCreatorBal = creatorBals.docs.filter((b) => Number(b.pendingMinor) < 0 || Number(b.availableMinor) < 0 || Number(b.heldMinor) < 0).length;
  const negativeBalanceCount = negativeUsersCount + negAds.length + negCreatorBal;

  let adAccountLedgerMismatchCount = 0;
  let adReservationMismatchCount = 0;
  for (const acc of adAccounts.docs) {
    const bal = Number(acc.balanceCents || 0);
    const resv = Number(acc.reservedCents || 0);
    if (bal < 0 || Number(acc.lifetimeSpendCents) < 0 || Number(acc.refundedCents || 0) < 0) adAccountLedgerMismatchCount += 1;
    if (resv < 0 || resv > Math.max(0, bal)) adReservationMismatchCount += 1;
  }

  const staleThresholdMs = Date.now() - 15 * 60 * 1000;
  const staleProcessingPayoutCount = processingPayouts.filter((p) => {
    const ms = toEpochMsSafe(p.processingStartedAt) || toEpochMsSafe(p.updatedAt);
    return ms > 0 && ms < staleThresholdMs;
  }).length;

  const pnl = aggregateRevenueDocs(recentRev);
  const anomalies: Array<Record<string, unknown>> = [];
  const supplyDiff = totalWalletCoins - systemCoinSupplyCoins;
  if (supplyDiff !== 0) {
    anomalies.push({
      code: 'COIN_SUPPLY_DRIFT',
      severity: Math.abs(supplyDiff) >= 1000 ? 'critical' : 'warning',
      message: `Wallet coin sum (${totalWalletCoins}) differs from system/coin_supply (${systemCoinSupplyCoins}) by ${supplyDiff} coins.`,
      deltaCoins: supplyDiff,
    });
  }
  if (negativeBalanceCount > 0) {
    anomalies.push({
      code: 'NEGATIVE_BALANCE_DETECTED',
      severity: 'critical',
      message: `${negativeBalanceCount} wallet, ad, or creator balance document(s) carry negative balances.`,
      count: negativeBalanceCount,
    });
  }
  if (payRecon.length > 0) {
    anomalies.push({
      code: 'OPEN_PAYMENT_RECONCILIATION_EXCEPTIONS',
      severity: 'critical',
      message: `${payRecon.length} payment reconciliation record(s) require manual resolution.`,
      count: payRecon.length,
    });
  }
  if (adReservationMismatchCount > 0) {
    anomalies.push({
      code: 'AD_RESERVATION_INVARIANT_MISMATCH',
      severity: 'critical',
      message: `${adReservationMismatchCount} ad account(s) have invalid budget reservations.`,
      count: adReservationMismatchCount,
    });
  }
  if (staleProcessingPayoutCount > 0) {
    anomalies.push({
      code: 'STALE_PROCESSING_CREATOR_PAYOUTS',
      severity: 'warning',
      message: `${staleProcessingPayoutCount} creator payout(s) have remained in processing state for over 15 minutes.`,
      count: staleProcessingPayoutCount,
    });
  }

  const hasCritical = anomalies.some((a) => a.severity === 'critical');
  const status = hasCritical ? 'critical' : (anomalies.length > 0 ? 'warning' : 'healthy');
  const runId = `recon_${Date.now()}`;
  const dateKey = new Date().toISOString().slice(0, 10);

  const report = {
    id: runId,
    triggeredBy: 'admin_manual',
    adminUid,
    status,
    anomalies,
    metrics: {
      systemCoinSupplyCoins,
      totalWalletCoins,
      totalAllocatedCoins,
      unallocatedPromotionalOrLegacyCoins: Math.max(0, totalWalletCoins - totalAllocatedCoins),
      totalAllocatedRemainingMinor,
      maxCreatorPayoutExposureMinor: Math.round(totalAllocatedRemainingMinor * CREATOR_SHARE_RATE),
      negativeBalanceCount,
      openPaymentReconciliationCount: payRecon.length,
      negativeMarginRowCount: pnl.negativeMarginRowCount,
      adAccountLedgerMismatchCount,
      adReservationMismatchCount,
      staleProcessingPayoutCount,
      payoutHoldsCount: payoutHolds.length,
      minAdImpressionCents: MIN_AD_IMPRESSION_CENTS,
      stripeDisputeFeeCents: STRIPE_DISPUTE_FEE_CENTS,
    },
    pnlSummary: {
      cashInflowGrossCents: pnl.cashInflowGrossCents,
      recognizedPlatformRevenueCents: pnl.recognizedPlatformRevenueCents,
      creatorShareAccruedCents: pnl.creatorShareAccruedCents,
      netDisputeLossCents: pnl.netDisputeLossCents,
      netDisputeFeesCents: pnl.netDisputeFeesCents,
      modeledInfraCostCents: pnl.modeledInfraCostCents,
      estimatedNetOperatingProfitCents: pnl.estimatedNetOperatingProfitCents,
    },
    dateKey,
    createdAt: new Date(),
  };

  await firestorePatchDoc(`financial_reconciliations/${runId}`, report, { useAdmin: true });
  const historicalRollup = await advanceHistoricalRollupInternal(4, 250).catch(() => null);
  await writeAuditLog(adminUid, 'financial_reconciliation_run', runId, { status, anomalyCount: anomalies.length }, 'financial_reconciliation');

  return {
    success: true,
    report: {
      ...report,
      createdAt: new Date().toISOString(),
      historicalRollupSummary: historicalRollup
        ? {
            processedRowCount: historicalRollup.processedRowCount,
            processedDelta: historicalRollup.processedDelta,
            isComplete: historicalRollup.isComplete,
          }
        : null,
    },
  };
}

export async function handleAdminListFinancialReconciliations(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await enforceRateLimit(supabase, `adminListFinancialReconciliations:${adminUid}`, 30, 60, false);

  const limitCount = Math.min(Math.max(Number(body.limit) || 15, 1), 50);
  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'financial_reconciliations' }],
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: limitCount,
  }, { useAdmin: true });

  return {
    success: true,
    reports: docs.map((d) => ({
      id: d.__id,
      ...d,
      createdAt: toIsoSafe(d.createdAt),
    })),
  };
}

export async function handleAdminUpdateReconciliationFinding(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await enforceRateLimit(supabase, `adminUpdateReconciliationFinding:${adminUid}`, 30, 60);

  const findingId = String(body.findingId || '').trim();
  const status = String(body.status || '').trim();
  const resolutionNote = cleanText(body.resolutionNote, 500);
  if (!findingId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'findingId is required.');
  if (!['open', 'investigating', 'resolved', 'escalated'].includes(status)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'status must be open, investigating, resolved, or escalated.');
  }

  const existing = await firestoreGetDoc(`reconciliation_findings/${findingId}`, { useAdmin: true });
  if (!existing) throw new GatewayHttpError(404, 'functions/not-found', 'Reconciliation finding not found.');

  await firestorePatchDoc(`reconciliation_findings/${findingId}`, {
    status,
    resolutionNote,
    updatedBy: adminUid,
    updatedAt: new Date(),
    ...(status === 'resolved' ? { resolvedAt: new Date(), resolvedBy: adminUid } : {}),
  }, { useAdmin: true });

  await writeAuditLog(adminUid, `reconciliation_finding_${status}`, findingId, { status, resolutionNote }, 'financial_reconciliation');
  return {
    success: true,
    findingId,
    status,
    resolutionNote,
    updatedAt: new Date().toISOString(),
  };
}

export async function handleAdminInspectUserFinance(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await enforceRateLimit(supabase, `adminInspectUserFinance:${adminUid}`, 30, 60, false);

  const targetUid = String(body.targetUid || '').trim();
  if (!targetUid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'targetUid is required.');

  const [pub, priv, cb, ps, tax, sub, allocs, orders, txs, payouts, earnings] = await Promise.all([
    firestoreGetDoc(`users/${targetUid}`, { useAdmin: true }).catch(() => null),
    firestoreGetDoc(`users_private/${targetUid}`, { useAdmin: true }).catch(() => null),
    firestoreGetDoc(`creator_balances/${targetUid}`, { useAdmin: true }).catch(() => null),
    firestoreGetDoc(`payout_settings/${targetUid}`, { useAdmin: true }).catch(() => null),
    firestoreGetDoc(`creator_tax_profiles/${targetUid}`, { useAdmin: true }).catch(() => null),
    firestoreGetDoc(`subscriptions/${targetUid}`, { useAdmin: true }).catch(() => null),
    firestoreRunQuery('', {
      from: [{ collectionId: 'coin_allocations' }],
      where: { fieldFilter: { field: { fieldPath: 'uid' }, op: 'EQUAL', value: { stringValue: targetUid } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'payment_orders' }],
      where: { fieldFilter: { field: { fieldPath: 'uid' }, op: 'EQUAL', value: { stringValue: targetUid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 20,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'coin_transactions' }],
      where: { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: targetUid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 20,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'creator_payouts' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: targetUid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 15,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'creator_earnings_ledger' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: targetUid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 20,
    }, { useAdmin: true }).catch(() => []),
  ]);

  if (!pub && !priv) throw new GatewayHttpError(404, 'functions/not-found', 'Target user not found.');

  let activeAllocatedCoins = 0;
  let activeAllocatedMinor = 0;
  for (const row of allocs) {
    const rem = Math.max(0, asInt(row.remainingCoins || 0));
    if (rem > 0) {
      activeAllocatedCoins += rem;
      activeAllocatedMinor += Math.max(0, asInt(row.remainingValueMinor || 0));
    }
  }

  const coins = priv?.coins !== undefined ? asInt(priv.coins) : asInt(pub?.coins || 0);
  const lockedCoins = priv?.lockedCoins !== undefined ? asInt(priv.lockedCoins) : asInt(pub?.lockedCoins || 0);
  await writeAuditLog(adminUid, 'admin_inspect_user_finance', targetUid, {}, 'user_finance');

  return {
    success: true,
    user: {
      uid: targetUid,
      displayName: pub?.displayName || null,
      username: pub?.username || null,
      isCreator: Boolean(pub?.isCreator),
      isVerified: Boolean(pub?.isVerified),
      accountStatus: pub?.accountStatus || 'active',
    },
    wallet: {
      coins,
      lockedCoins,
      spendableCoins: Math.max(0, coins - lockedCoins),
      activeAllocatedCoins,
      activeAllocatedMinor,
      unallocatedCoins: Math.max(0, coins - activeAllocatedCoins),
      payoutHold: Boolean(priv?.payoutHold),
      disputeHoldReason: priv?.disputeHoldReason || null,
      payoutHoldSources: Array.isArray(priv?.payoutHoldSources) ? priv.payoutHoldSources : [],
    },
    creatorBalance: {
      currency: cb?.currency || 'USD',
      pendingMinor: asInt(cb?.pendingMinor || 0),
      availableMinor: asInt(cb?.availableMinor || 0),
      heldMinor: asInt(cb?.heldMinor || 0),
      paidMinor: asInt(cb?.paidMinor || 0),
      lifetimeEarnedMinor: asInt(cb?.lifetimeEarnedMinor || 0),
    },
    payoutSettings: {
      status: ps?.status || 'not_started',
      payoutsEnabled: Boolean(ps?.payoutsEnabled),
      countryCode: ps?.countryCode || ps?.taxCountry || null,
      payoutCurrency: ps?.payoutCurrency || null,
      taxDeclarationStatus: ps?.taxDeclarationStatus || (tax?.taxFormStatus || 'unverified'),
    },
    taxProfileSummary: tax
      ? {
          taxCountry: tax.taxCountry || null,
          classification: tax.classification || null,
          taxFormStatus: tax.taxFormStatus || 'unverified',
          payoutJurisdictionSupported: Boolean(tax.payoutJurisdictionSupported),
        }
      : null,
    subscription: sub
      ? {
          status: sub.status || 'inactive',
          tier: sub.tier || null,
          cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
          currentPeriodEnd: toIsoSafe(sub.currentPeriodEnd),
        }
      : null,
    recentOrders: orders.map((d) => ({
      id: d.__id,
      productId: d.productId || null,
      amountMinor: asInt(d.amountMinor || 0),
      currency: d.currency || 'USD',
      status: d.status || 'unknown',
      createdAt: toIsoSafe(d.createdAt),
    })),
    recentTransactions: txs.map((d) => ({
      id: d.__id,
      type: d.type || null,
      amount: asInt(d.amount || 0),
      reason: d.reason || null,
      balanceAfter: d.balanceAfter ?? null,
      createdAt: toIsoSafe(d.createdAt),
    })),
    recentPayouts: payouts.map((d) => ({
      id: d.__id,
      amountMinor: asInt(d.amountMinor || 0),
      currency: d.currency || 'USD',
      status: d.status || null,
      createdAt: toIsoSafe(d.createdAt),
    })),
    recentEarnings: earnings.map((d) => ({
      id: d.__id,
      sourceType: d.sourceType || null,
      amountMinor: asInt(d.amountMinor || 0),
      status: d.status || null,
      createdAt: toIsoSafe(d.createdAt),
    })),
  };
}

export async function handleAdminAdjustCoinBalance(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, ['financial_admin', 'super_admin']);
  await enforceRateLimit(supabase, `adminAdjustCoinBalance:${adminUid}`, 20, 60);

  const targetUid = String(body.targetUid || '').trim();
  const deltaCoins = Math.round(Number(body.deltaCoins));
  const reasonCode = String(body.reasonCode || '').trim().replace(/[^a-z0-9_-]/gi, '_').slice(0, 64);
  const notes = cleanText(body.notes, 500);
  const key = safeDocKey(body.idempotencyKey || `adj_${targetUid}_${crypto.randomUUID()}`, 'adj');

  if (!targetUid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'targetUid is required.');
  if (!Number.isInteger(deltaCoins) || deltaCoins === 0 || Math.abs(deltaCoins) > 1_000_000) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      'deltaCoins must be a non-zero integer between -1,000,000 and 1,000,000.',
    );
  }
  if (!reasonCode) throw new GatewayHttpError(400, 'functions/invalid-argument', 'reasonCode is required.');
  if (!notes) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Adjustment notes are required for auditability.');

  const existingMarker = await firestoreGetDoc(`idempotency_ledger/admin_adj_${key}`, { useAdmin: true }).catch(() => null);
  if (existingMarker?.result && typeof existingMarker.result === 'object') {
    return { ...(existingMarker.result as Record<string, unknown>), duplicate: true };
  }

  const [userDoc, privDoc] = await Promise.all([
    firestoreGetDoc(`users/${targetUid}`, { useAdmin: true }),
    firestoreGetDoc(`users_private/${targetUid}`, { useAdmin: true }),
  ]);
  if (!userDoc) throw new GatewayHttpError(404, 'functions/not-found', 'Target user not found.');

  const prevCoins = privDoc?.coins !== undefined ? asInt(privDoc.coins) : asInt(userDoc.coins || 0);
  const lockedCoins = privDoc?.lockedCoins !== undefined ? asInt(privDoc.lockedCoins) : asInt(userDoc.lockedCoins || 0);
  const nextCoins = prevCoins + deltaCoins;
  if (nextCoins < 0) {
    throw new GatewayHttpError(
      412,
      'functions/failed-precondition',
      `Adjustment would drop coin balance below zero (current: ${prevCoins}, delta: ${deltaCoins}).`,
    );
  }
  if (nextCoins < lockedCoins) {
    throw new GatewayHttpError(
      412,
      'functions/failed-precondition',
      `Adjustment would drop total coins below lockedCoins (${lockedCoins}).`,
    );
  }

  const { data: ledgerData, error: ledgerErr } = await supabase.rpc('arvdoul_apply_ledger_entry', {
    p_idempotency_key: `admin_adj_${key}`,
    p_entry_type: `admin_${reasonCode}`,
    p_currency: 'COIN',
    p_debit_uid: deltaCoins > 0 ? 'system:coin_supply' : targetUid,
    p_credit_uid: deltaCoins > 0 ? targetUid : 'system:coin_supply',
    p_amount_minor: Math.abs(deltaCoins),
    p_actor_uid: adminUid,
    p_reference_type: 'admin_coin_adjustment',
    p_reference_id: key,
    p_provider: 'internal',
    p_metadata: { reasonCode, notes },
  });
  if (ledgerErr) throw new GatewayHttpError(500, 'functions/internal', ledgerErr.message);

  const txId = `adj_${key}`;
  const resultData = {
    success: true,
    targetUid,
    previousCoins: prevCoins,
    deltaCoins,
    newBalance: nextCoins,
    transactionId: txId,
    reasonCode,
  };
  const ledgerRow = (Array.isArray(ledgerData) ? ledgerData[0] : ledgerData) as Record<string, unknown> | null;
  const authoritativeBal = deltaCoins > 0 ? ledgerRow?.credit_balance_after : ledgerRow?.debit_balance_after;
  const mirroredCoins = authoritativeBal != null ? Number(authoritativeBal) : nextCoins;

  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`users_private/${targetUid}`),
        fields: encodeFirestoreFields({ coins: mirroredCoins, updatedAt: new Date() }),
      },
      updateMask: { fieldPaths: ['coins', 'updatedAt'] },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`coin_transactions/${txId}`),
        fields: encodeFirestoreFields({
          userId: targetUid,
          type: deltaCoins > 0 ? 'credit' : 'debit',
          amount: Math.abs(deltaCoins),
          reason: `admin_${reasonCode}`,
          isPromotional: deltaCoins > 0,
          adminId: adminUid,
          metadata: { reasonCode, notes, idempotencyKey: key },
          idempotencyKey: key,
          balanceAfter: mirroredCoins,
          createdAt: new Date(),
          expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        }),
      },
    },
    {
      transform: {
        document: fullFirestoreDocResourceName('system/coin_supply'),
        fieldTransforms: [{ fieldPath: 'totalCoins', increment: { integerValue: String(deltaCoins) } }],
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`idempotency_ledger/admin_adj_${key}`),
        fields: encodeFirestoreFields({
          function: 'adminAdjustCoinBalance',
          userId: adminUid,
          targetUid,
          result: resultData,
          processedAt: new Date(),
          expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        }),
      },
    },
  ]);

  await writeAuditLog(adminUid, 'admin_coin_adjustment', targetUid, {
    deltaCoins,
    previousCoins: prevCoins,
    newBalance: mirroredCoins,
    reasonCode,
    notes,
    transactionId: txId,
  }, 'user_finance');

  return { ...resultData, newBalance: mirroredCoins };
}

const ALLOWED_LEDGER_COLLECTIONS = new Set([
  'coin_transactions',
  'platform_revenue',
  'creator_earnings_ledger',
  'ad_billing_ledger',
  'financial_journals',
  'payment_orders',
]);

export async function handleAdminQueryFinancialLedger(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { uid: adminUid } = await assertAdminRole(caller, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await enforceRateLimit(supabase, `adminQueryFinancialLedger:${adminUid}`, 60, 60, false);

  const collection = String(body.collection || 'platform_revenue').trim();
  if (!ALLOWED_LEDGER_COLLECTIONS.has(collection)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported ledger collection.');
  }
  const limitCount = Math.min(Math.max(Number(body.limit) || 25, 1), 50);
  const cursorId = typeof body.cursorId === 'string' && body.cursorId.trim() ? body.cursorId.trim() : null;
  const filterUserId = typeof body.filterUserId === 'string' && body.filterUserId.trim() ? body.filterUserId.trim() : null;
  const filterStatus = typeof body.filterStatus === 'string' && body.filterStatus.trim() ? body.filterStatus.trim().toLowerCase() : null;

  const hasFilter = Boolean(filterUserId || filterStatus);
  const fetchSize = hasFilter ? 150 : limitCount + 1;

  const sq: Record<string, unknown> = {
    from: [{ collectionId: collection }],
    orderBy: [
      { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
    ],
    limit: fetchSize,
  };
  if (cursorId) {
    const cursorDoc = await firestoreGetDoc(`${collection}/${cursorId}`, { useAdmin: true }).catch(() => null);
    if (cursorDoc?.createdAt) {
      sq.startAt = {
        values: [
          { timestampValue: String(cursorDoc.createdAt) },
          { referenceValue: fullFirestoreDocResourceName(`${collection}/${cursorId}`) },
        ],
        before: false,
      };
    }
  }
  const docs = await firestoreRunQuery('', sq, { useAdmin: true });

  const filtered = hasFilter
    ? docs.filter((docData) => {
        if (filterUserId) {
          const targetFields = [
            docData.userId,
            docData.uid,
            docData.creatorId,
            docData.advertiserId,
            docData.senderId,
            docData.receiverId,
          ];
          if (!targetFields.some((val) => val === filterUserId)) return false;
        }
        if (filterStatus) {
          const statusVal = String(docData.status || docData.type || docData.eventType || docData.reason || '').toLowerCase();
          if (!statusVal.includes(filterStatus)) return false;
        }
        return true;
      })
    : docs;

  const hasMore = hasFilter ? docs.length === fetchSize : filtered.length > limitCount;
  const pageDocs = filtered.slice(0, limitCount);
  const lastScanned = hasFilter
    ? (docs.length > 0 ? docs[docs.length - 1] : null)
    : (pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null);

  const entries = pageDocs.map((raw) => ({
    id: raw.__id,
    ...raw,
    createdAt: toIsoSafe(raw.createdAt),
    updatedAt: toIsoSafe(raw.updatedAt),
    availableAt: toIsoSafe(raw.availableAt),
    verifiedAt: toIsoSafe(raw.verifiedAt),
    processedAt: toIsoSafe(raw.processedAt),
  }));

  return {
    success: true,
    collection,
    entries,
    hasMore,
    nextCursorId: hasMore && lastScanned?.__id ? String(lastScanned.__id) : null,
  };
}
