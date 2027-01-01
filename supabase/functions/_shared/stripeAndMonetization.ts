// supabase/functions/_shared/stripeAndMonetization.ts
//
// Authoritative Stripe payment verification, Subscriptions, Pay-Per-View, Spark Tips,
// Marketplace Purchases, Creator Cash Balances & Stripe Connect Payouts, Creator Tax
// Profiles, Billing History, Affiliate Links/Promo Codes, and Ad Inventory / Reward
// handlers executed inside `commerce-gateway`.
//
// Security invariants:
//   - Server-authoritative pricing (`COIN_PACKAGES_BY_ID`, `SUBSCRIPTION_TIERS`,
//     listing `priceCoins` / Spark `price`) — never trusts client amounts or totals.
//   - Atomic PostgreSQL double-entry ledger (`arvdoul_apply_ledger_entry`) prevents
//     overdrafts, race conditions, and duplicate coin credits.
//   - Stripe calls require `STRIPE_SECRET_KEY` and send deterministic idempotency keys;
//     fails closed with 503 (`functions/failed-precondition`) when unconfigured.
//   - Raw tax IDs (SSN/TIN/EIN/passport) are rejected cleanly.
//   - Rewarded ad views never mint coins (`rewardCoins: 0`) and enforce daily bounds.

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
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import { creditCreatorCashEarnings, SYSTEM_REVENUE_UID } from './creatorEarnings.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';
import { assertRecipientGiftPolicy } from './giftPolicyServer.ts';

// ---------------------------------------------------------------------------
// Single source of truth constants (keep synced with src/shared/levelConfig.cjs)
// ---------------------------------------------------------------------------

export const COIN_PACKAGES_BY_ID: Record<string, { coins: number; priceUsdCents: number }> = {
  coins_100: { coins: 100, priceUsdCents: 99 },
  coins_500: { coins: 500, priceUsdCents: 479 },
  coins_1200: { coins: 1200, priceUsdCents: 999 },
  coins_2500: { coins: 2500, priceUsdCents: 1999 },
  coins_5000: { coins: 5000, priceUsdCents: 3999 },
};

export const SUBSCRIPTION_TIERS: Record<string, { priceUsdCents: number; coinsPerMonth: number }> = {
  basic: { priceUsdCents: 499, coinsPerMonth: 400 },
  pro: { priceUsdCents: 999, coinsPerMonth: 1200 },
  premium: { priceUsdCents: 1999, coinsPerMonth: 3000 },
};

export const SUBSCRIPTION_GRACE_PERIOD_MS = 72 * 3600 * 1000;

const STRIPE_PERCENT_BPS = 290;
const STRIPE_FIXED_FEE_CENTS = 30;
const PLATFORM_RESERVE_BPS = 600;
const CREATOR_SHARE_RATE = 0.8;
const MIN_CREATOR_PAYOUT_MINOR = 1000;
const MAX_CREATOR_PAYOUT_MINOR = 500_000;
const MAX_ADS_PER_USER_PER_DAY = 10;
const MAX_COIN_OPERATION = 10_000;
const LEVEL_GATE_CREATOR = 5;

// Money handlers write a Firestore projection (users_private.coins,
// subscriptions, creator_balances, content). Without Admin credentials those
// writes are unauthenticated, so the PostgreSQL ledger and the read model would
// diverge. Fail closed rather than accept a payment the product cannot show.
function requireFirebaseAdminForMoney(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Financial services are not fully configured (FIREBASE_SERVICE_ACCOUNT_JSON is missing).',
    );
  }
}

const PAYOUT_JURISDICTIONS: Record<string, { currency: string; railsLabel: string }> = {
  US: { currency: 'USD', railsLabel: 'Stripe Express (US ACH / Instant)' },
  CA: { currency: 'USD', railsLabel: 'Stripe Express (Canada EFT)' },
  GB: { currency: 'USD', railsLabel: 'Stripe Express (UK Faster Payments)' },
  AU: { currency: 'USD', railsLabel: 'Stripe Express (Australia BECS)' },
  DE: { currency: 'USD', railsLabel: 'Stripe Express (EU SEPA)' },
  FR: { currency: 'USD', railsLabel: 'Stripe Express (EU SEPA)' },
  NL: { currency: 'USD', railsLabel: 'Stripe Express (EU SEPA)' },
  IE: { currency: 'USD', railsLabel: 'Stripe Express (EU SEPA)' },
  ES: { currency: 'USD', railsLabel: 'Stripe Express (EU SEPA)' },
  IT: { currency: 'USD', railsLabel: 'Stripe Express (EU SEPA)' },
  SE: { currency: 'USD', railsLabel: 'Stripe Express (SEPA / Bankgiro)' },
  NO: { currency: 'USD', railsLabel: 'Stripe Express (Norway Domestic)' },
  DK: { currency: 'USD', railsLabel: 'Stripe Express (Denmark Domestic)' },
  CH: { currency: 'USD', railsLabel: 'Stripe Express (Switzerland SIC)' },
  NZ: { currency: 'USD', railsLabel: 'Stripe Express (New Zealand Domestic)' },
  SG: { currency: 'USD', railsLabel: 'Stripe Express (Singapore FAST)' },
  JP: { currency: 'USD', railsLabel: 'Stripe Express (Japan Zengin)' },
};

const CREATOR_TAX_CLASSIFICATIONS = new Set([
  'individual_us',
  'individual_non_us',
  'sole_proprietor',
  'llc_single_member',
  'llc_multi_member',
  'corporation',
  'partnership',
]);

const TAX_DECLARATION_STATUSES = new Set(['unverified', 'declared', 'pending_review', 'verified', 'rejected']);

// ---------------------------------------------------------------------------
// Economic & utility helpers
// ---------------------------------------------------------------------------

export function computeCashEconomics({
  grossUsdCents,
  coinsLiabilityCents = 0,
  extraCostCents = 0,
  feeCentsOverride = null,
}: {
  grossUsdCents: number;
  coinsLiabilityCents?: number;
  extraCostCents?: number;
  feeCentsOverride?: number | null;
}): {
  grossUsdCents: number;
  stripeFeeCents: number;
  reserveCents: number;
  coinsLiabilityCents: number;
  extraCostCents: number;
  netRevenueCents: number;
  netProfitCents: number;
  marginBps: number;
} {
  const gross = Math.max(0, Math.round(Number(grossUsdCents) || 0));
  const fee = feeCentsOverride != null && Number.isFinite(Number(feeCentsOverride))
    ? Math.max(0, Math.round(Number(feeCentsOverride)))
    : (gross > 0 ? Math.ceil((gross * STRIPE_PERCENT_BPS) / 10000) + STRIPE_FIXED_FEE_CENTS : 0);
  const reserve = gross > 0 ? Math.ceil((gross * PLATFORM_RESERVE_BPS) / 10000) : 0;
  const coinLiab = Math.max(0, Math.round(Number(coinsLiabilityCents) || 0));
  const extra = Math.max(0, Math.round(Number(extraCostCents) || 0));
  const netRevenueCents = gross - fee;
  const netProfitCents = netRevenueCents - reserve - coinLiab - extra;
  const marginBps = gross > 0 ? Math.round((netProfitCents * 10000) / gross) : 0;
  return {
    grossUsdCents: gross,
    stripeFeeCents: fee,
    reserveCents: reserve,
    coinsLiabilityCents: coinLiab,
    extraCostCents: extra,
    netRevenueCents,
    netProfitCents,
    marginBps,
  };
}

export function computeAllocationEligibleNetMinor(grossUsdCents: number): number {
  const econ = computeCashEconomics({ grossUsdCents, coinsLiabilityCents: 0 });
  return Math.max(0, econ.grossUsdCents - econ.stripeFeeCents - econ.reserveCents);
}

function safeKey(raw: unknown, prefix = 'key'): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${prefix}_${crypto.randomUUID()}`;
}

async function commitDedupedWrite(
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

function cleanText(raw: unknown, maxLen = 200): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

function toEpochMsSafe(val: unknown): number {
  if (val == null) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof val === 'object') {
    const rec = val as { toMillis?: () => number; seconds?: unknown; _seconds?: unknown };
    if (typeof rec.toMillis === 'function') {
      const ms = rec.toMillis();
      return Number.isFinite(ms) ? ms : 0;
    }
    const rawSec = rec.seconds ?? rec._seconds;
    if (rawSec != null) {
      const s = Number(rawSec);
      return Number.isFinite(s) ? s * 1000 : 0;
    }
  }
  return 0;
}

function toIsoSafe(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  const ms = toEpochMsSafe(val);
  return ms > 0 ? new Date(ms).toISOString() : null;
}

function normalizeCountryCode(raw: unknown): string {
  const code = String(raw || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : '';
}

function validatePayoutJurisdiction(countryCode: string): {
  allowed: boolean;
  code: string;
  currency: string | null;
  railsLabel: string | null;
  reason?: string;
  guidance?: string;
} {
  const code = normalizeCountryCode(countryCode);
  if (!code) {
    return {
      allowed: false,
      code: '',
      currency: null,
      railsLabel: null,
      reason: 'A valid 2-letter country code is required.',
      guidance: 'Provide an ISO 3166-1 alpha-2 country code (e.g., US, GB, CA).',
    };
  }
  const entry = PAYOUT_JURISDICTIONS[code];
  if (!entry) {
    return {
      allowed: false,
      code,
      currency: null,
      railsLabel: null,
      reason: `Creator payouts are not currently enabled in ${code}.`,
      guidance: 'Payouts currently support US, CA, GB, AU, EU SEPA, CH, NO, DK, NZ, SG, and JP.',
    };
  }
  return {
    allowed: true,
    code,
    currency: entry.currency,
    railsLabel: entry.railsLabel,
  };
}

function sanitizePayoutReturnUrl(rawUrl: unknown): string {
  const fallback = 'https://arvdoul.app/payouts';
  if (!rawUrl || typeof rawUrl !== 'string') return fallback;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isLocal = (host === 'localhost' || host === '127.0.0.1') && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
    const isTrustedHttps = parsed.protocol === 'https:' && (
      host === 'arvdoul.app' ||
      host.endsWith('.arvdoul.app') ||
      host === 'arvdoul.com' ||
      host.endsWith('.arvdoul.com') ||
      host.endsWith('.run.app') ||
      host.endsWith('.web.app') ||
      host.endsWith('.firebaseapp.com')
    );
    return (isLocal || isTrustedHttps) ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

function hasCreatorStanding(userData: Record<string, unknown> | null | undefined): boolean {
  if (!userData) return false;
  if (userData.isCreator === true || userData.creatorApproved === true) return true;
  const tier = String(userData.creatorTier || userData.tier || '').toLowerCase();
  if (tier && tier !== 'standard' && tier !== 'none') return true;
  const level = Number(userData.level ?? 0);
  return Number.isFinite(level) && level >= LEVEL_GATE_CREATOR;
}

function resolveSubscriptionEntitlement(sub: Record<string, unknown> | null | undefined, nowMs = Date.now()) {
  if (!sub || typeof sub !== 'object') {
    return {
      active: false,
      status: 'none',
      tier: null as string | null,
      inGracePeriod: false,
      gracePeriodEndsAtMs: null as number | null,
    };
  }
  const status = String(sub.status || 'none').toLowerCase();
  const tier = typeof sub.tier === 'string' ? sub.tier : null;
  const periodEndMs = toEpochMsSafe(sub.currentPeriodEnd);

  if (status === 'active' || status === 'trialing') {
    const active = periodEndMs === 0 || periodEndMs > nowMs;
    return {
      active,
      status,
      tier: active ? tier : null,
      inGracePeriod: false,
      gracePeriodEndsAtMs: null,
    };
  }
  if (status === 'past_due') {
    const explicitGraceMs = toEpochMsSafe(sub.gracePeriodEndsAt);
    const failedAtMs = toEpochMsSafe(sub.lastPaymentFailedAt);
    const gracePeriodEndsAtMs = explicitGraceMs > 0
      ? explicitGraceMs
      : (failedAtMs > 0 ? failedAtMs + SUBSCRIPTION_GRACE_PERIOD_MS : 0);
    const inGracePeriod = gracePeriodEndsAtMs > nowMs;
    return {
      active: inGracePeriod,
      status,
      tier: inGracePeriod ? tier : null,
      inGracePeriod,
      gracePeriodEndsAtMs: gracePeriodEndsAtMs || null,
    };
  }
  return {
    active: false,
    status,
    tier: null,
    inGracePeriod: false,
    gracePeriodEndsAtMs: null,
  };
}

// ---------------------------------------------------------------------------
// Stripe REST client (pure fetch; avoids heavyweight Node polyfills in Deno)
// ---------------------------------------------------------------------------

function getStripeSecretKey(): string {
  return String(Deno.env.get('STRIPE_SECRET_KEY') || '').trim();
}

function appendFormEntries(params: URLSearchParams, prefix: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => appendFormEntries(params, `${prefix}[${idx}]`, item));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      appendFormEntries(params, `${prefix}[${k}]`, v);
    }
    return;
  }
  if (typeof value === 'boolean') {
    params.append(prefix, value ? 'true' : 'false');
    return;
  }
  params.append(prefix, String(value));
}

function encodeStripeForm(payload: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(payload)) {
    appendFormEntries(params, k, v);
  }
  return params.toString();
}

async function stripeRequest<T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  payload?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<T> {
  const secretKey = getStripeSecretKey();
  if (!secretKey) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured yet.');
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secretKey}`,
  };
  let body: string | undefined;
  if (method === 'POST') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = encodeStripeForm(payload || {});
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey.slice(0, 255);
    }
  }
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: { message?: string; code?: string; type?: string };
  };
  if (!res.ok) {
    const errMsg = json?.error?.message || `Stripe request failed (${res.status})`;
    const status = res.status >= 400 && res.status < 500 ? 409 : 502;
    const code = res.status === 402 || res.status === 400 ? 'functions/failed-precondition' : 'functions/unavailable';
    throw new GatewayHttpError(status, code, errMsg);
  }
  return json as T;
}

async function getOrCreateStripeCustomerId(uid: string, callerToken?: string): Promise<string> {
  const priv = await firestoreGetDoc(`users_private/${uid}`, { callerToken }).catch(() => null);
  if (typeof priv?.stripeCustomerId === 'string' && priv.stripeCustomerId) {
    return priv.stripeCustomerId;
  }
  const pub = await firestoreGetDoc(`users/${uid}`, { callerToken }).catch(() => null);
  const email = typeof pub?.email === 'string' ? pub.email : undefined;
  const customer = await stripeRequest<{ id: string }>(
    'POST',
    '/customers',
    {
      ...(email ? { email } : {}),
      metadata: { userId: uid },
    },
    `cust_${uid}`,
  );
  if (getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `users_private/${uid}`,
      { stripeCustomerId: customer.id, updatedAt: new Date() },
      { useAdmin: true, fieldPaths: ['stripeCustomerId', 'updatedAt'] },
    ).catch(() => null);
  }
  return customer.id;
}

/**
 * A subscription grant is stored in `payment_orders` under the invoice id,
 * because that is the authoritative period object. Refund/dispute events carry
 * the charge or PaymentIntent id instead, so a straight lookup by the event's
 * payment id misses and the clawback is silently skipped.
 */
export async function resolveStripeChargeInvoiceId(chargeId: string | null): Promise<string | null> {
  if (!chargeId) return null;
  try {
    const charge = await stripeRequest<Record<string, unknown>>('GET', `/charges/${encodeURIComponent(chargeId)}`);
    const invoice = charge?.invoice;
    if (typeof invoice === 'string' && invoice) return invoice;
    if (invoice && typeof invoice === 'object' && typeof (invoice as Record<string, unknown>).id === 'string') {
      return String((invoice as Record<string, unknown>).id);
    }
  } catch {
    // The event still has to be acknowledged; the caller falls back to the
    // PaymentIntent id it carries.
  }
  return null;
}

// ---------------------------------------------------------------------------
// Coin crediting & ledger helpers
// ---------------------------------------------------------------------------

export async function creditPurchasedCoinPackage(
  supabase: SupabaseClient,
  params: {
    uid: string;
    packageId: string;
    coins: number;
    grossUsdCents: number;
    paymentIntentId: string;
    invoiceId?: string | null;
    idempotencyKey: string;
    sourceType: string;
    provider?: string;
    providerFeeMinor?: number;
  },
): Promise<{ ledgerId: string | null; applied: boolean; newBalance: number | null }> {
  const {
    uid,
    packageId,
    coins,
    grossUsdCents,
    paymentIntentId,
    invoiceId = null,
    idempotencyKey,
    sourceType,
    provider = 'stripe',
    providerFeeMinor = null,
  } = params;
  const safeCoins = Math.max(0, Math.round(Number(coins) || 0));
  if (!uid || safeCoins <= 0) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid uid and positive coin amount required.');
  }
  const eligibleNet = computeAllocationEligibleNetMinor(grossUsdCents);
  const { data, error } = await supabase.rpc('arvdoul_apply_coin_purchase', {
    p_idempotency_key: idempotencyKey.slice(0, 180),
    p_uid: uid,
    p_coins: safeCoins,
    p_eligible_value_minor: eligibleNet,
    p_source_type: sourceType,
    p_source_id: paymentIntentId,
    p_provider_payment_id: paymentIntentId,
    p_provider_event_id: paymentIntentId,
    p_metadata: {
      packageId,
      grossUsdCents,
      ...(invoiceId ? { invoiceId } : {}),
    },
  });
  if (error) {
    throw new GatewayHttpError(500, 'functions/internal', error.message);
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  const newBalance = row?.balance_after != null ? Number(row.balance_after) : null;
  const allocationId = row?.allocation_id ? String(row.allocation_id) : null;
  const ledgerId = row?.ledger_id ? String(row.ledger_id) : null;
  const orderKey = safeKey(`${sourceType}_${paymentIntentId}`, 'order');

  const { error: orderErr } = await supabase.from('payment_orders').upsert({
    order_key: orderKey,
    firebase_uid: uid,
    provider,
    provider_payment_id: paymentIntentId,
    product_type: sourceType,
    product_id: packageId,
    amount_minor: Math.max(0, Math.round(grossUsdCents)),
    coins: safeCoins,
    currency: 'USD_CENTS',
    status: 'succeeded',
    metadata: { packageId, ledgerId, allocationId, invoiceId: invoiceId || null },
    fulfilled_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'order_key' });
  if (orderErr) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Payment order could not be recorded. Please retry.');
  }

  // A subscription grant is already recorded as subscription revenue by the
  // invoice handler (`sub_inv_*`). Recording the same invoice as a coin sale
  // again doubled `gross_minor` in the financial health report. Keep the coin
  // liability entry, but carry no cash on it.
  const isSubscriptionGrant = sourceType === 'subscription_grant';
  const grossMinor = Math.max(0, Math.round(grossUsdCents));
  const saleEcon = computeCashEconomics({ grossUsdCents: grossMinor, coinsLiabilityCents: eligibleNet });
  const { error: revenueErr } = await supabase.from('platform_revenue_entries').upsert({
    idempotency_key: `coin_sale_${paymentIntentId}`,
    entry_type: isSubscriptionGrant ? 'subscription_coin_grant' : 'coin_sale',
    accounting_category: isSubscriptionGrant ? 'subscription_coin_liability' : 'deferred_coin_liability',
    firebase_uid: uid,
    reference_type: sourceType,
    reference_id: paymentIntentId,
    currency: 'USD',
    gross_minor: isSubscriptionGrant ? 0 : grossMinor,
    stripe_fee_minor: isSubscriptionGrant ? 0 : (providerFeeMinor ?? saleEcon.stripeFeeCents),
    reserve_minor: isSubscriptionGrant ? 0 : saleEcon.reserveCents,
    coin_liability_minor: eligibleNet,
    net_revenue_minor: 0,
    net_profit_minor: 0,
    margin_bps: 0,
    metadata: { packageId, ledgerId, allocationId, sourceType, invoiceId: invoiceId || null, grossMinor },
  }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
  if (revenueErr) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Coin sale revenue could not be recorded. Please retry.');
  }

  if (row?.ledger_id && getFirebaseAdminAvailability().configured) {
    // The PostgreSQL ledger commits before this Firestore read model. If the
    // mirror failed, a retry returns `applied: false` (the ledger is
    // idempotent), so replaying only the `applied` branch would permanently
    // lose the allocation, coin ledger row and supply counter. The coin
    // transaction doc is the projection marker: its absence means the atomic
    // Firestore batch never committed.
    let projectionMarker: Record<string, unknown> | null;
    try {
      projectionMarker = await firestoreGetDoc(
        `coin_transactions/${ledgerId}`,
        { useAdmin: true },
      );
    } catch {
      throw new GatewayHttpError(503, 'functions/unavailable', 'Coin projection status is unavailable. Please retry.');
    }
    const needsProjectionReplay = !projectionMarker;
    const writes: Array<Record<string, unknown>> = [];
    if (newBalance != null) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`users_private/${uid}`),
          fields: encodeFirestoreFields({ coins: newBalance, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['coins', 'updatedAt'] },
      });
    }
    if (needsProjectionReplay) {
      // Never re-seed `remainingCoins` on a webhook replay: the allocation is
      // decremented as the user spends, and a replay that reset it to the full
      // purchase would make already-spent coins spendable again. The marker
      // check above ensures this only runs while the atomic projection is
      // missing.
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`coin_allocations/${safeKey(idempotencyKey, 'alloc')}`),
          fields: encodeFirestoreFields({
            uid,
            packageId,
            originalCoins: safeCoins,
            remainingCoins: safeCoins,
            eligibleValueMinor: eligibleNet,
            remainingValueMinor: eligibleNet,
            currency: 'USD',
            sourceType,
            paymentIntentId,
            providerPaymentId: paymentIntentId,
            gatewayManaged: true,
            paymentOrderId: orderKey,
            createdAt: new Date(),
          }),
        },
      });
    }
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`payment_orders/${orderKey}`),
        fields: encodeFirestoreFields({
          orderId: orderKey,
          userId: uid,
          provider: 'stripe',
          providerPaymentId: paymentIntentId,
          productType: sourceType,
          productId: packageId,
          amountMinor: Math.max(0, Math.round(grossUsdCents)),
          coins: safeCoins,
          currency: 'USD',
          status: 'succeeded',
          ledgerId,
          allocationId,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
    });
    if (needsProjectionReplay) {
      writes.push({
        transform: {
          document: fullFirestoreDocResourceName('system/coin_supply'),
          fieldTransforms: [
            { fieldPath: 'totalCoins', increment: { integerValue: String(safeCoins) } },
          ],
        },
      });
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`coin_transactions/${ledgerId}`),
        fields: encodeFirestoreFields({
          userId: uid,
          type: 'credit',
          amount: safeCoins,
          reason: sourceType,
          metadata: { packageId, providerPaymentId: paymentIntentId, source: 'supabase_gateway' },
          idempotencyKey: `coin_sale_${paymentIntentId}`,
          balanceAfter: newBalance,
          createdAt: new Date(),
          expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        }),
        },
      });
    }
    try {
      await firestoreCommitWrites(writes);
    } catch {
      // The Stripe webhook/ledger committed; the read model did not. A retry
      // replays this mirror because it is keyed on ledger_id, not applied.
      throw new GatewayHttpError(503, 'functions/unavailable', 'Coin balance projection failed. Please retry.');
    }
  }

  return {
    ledgerId,
    applied: Boolean(row?.applied),
    newBalance,
  };
}

export async function buildFirestoreAllocationSpendWrites(
  supabase: SupabaseClient,
  params: { idempotencyKey: string },
  allocations: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  if (!getFirebaseAdminAvailability().configured || allocations.length === 0) return [];
  const syncId = safeKey(`alloc_sync_${params.idempotencyKey}`, 'alloc_sync');
  const syncPath = `coin_spend_syncs/${syncId}`;
  const existingSync = await firestoreGetDoc(syncPath, { useAdmin: true });
  if (existingSync) return [];

  const allocationIds = allocations
    .map((part) => String(part.allocationId || ''))
    .filter(Boolean);
  if (allocationIds.length === 0) return [];

  const { data: rows, error } = await supabase
    .from('coin_allocations')
    .select('id, allocation_key')
    .in('id', allocationIds);
  if (error) throw new Error(`allocation key lookup failed: ${error.message}`);
  const keyById = new Map<string, string>(
    (rows || []).map((row: Record<string, unknown>) => [String(row.id), String(row.allocation_key || '')]),
  );
  if (keyById.size !== new Set(allocationIds).size) {
    throw new Error('One or more PostgreSQL coin allocations could not be resolved for Firestore projection.');
  }

  const writes: Array<Record<string, unknown>> = [];
  const paths = allocations
    .map((part) => keyById.get(String(part.allocationId || '')))
    .filter((key): key is string => Boolean(key))
    .map((key) => `coin_allocations/${safeKey(key, 'alloc')}`);
  const docs = paths.length > 0
    ? await firestoreBatchGetDocs(paths, { useAdmin: true })
    : {};

  for (const part of allocations) {
    const allocationId = String(part.allocationId || '');
    const key = keyById.get(allocationId);
    if (!key) {
      throw new Error(`Coin allocation ${allocationId || '(missing id)'} has no canonical allocation key.`);
    }
    const path = `coin_allocations/${safeKey(key, 'alloc')}`;
    if (!docs[path]) {
      throw new Error(`Firestore coin allocation projection is missing for ${key}.`);
    }
    const coins = Math.max(0, Math.round(Number(part.coins) || 0));
    const valueMinor = Math.max(0, Math.round(Number(part.valueMinor) || 0));
    if (coins <= 0) {
      throw new Error(`Coin allocation spend for ${key} is invalid.`);
    }
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(path),
        fields: encodeFirestoreFields({ updatedAt: new Date() }),
        updateMask: { fieldPaths: ['updatedAt'] },
        updateTransforms: [
          { fieldPath: 'remainingCoins', increment: { integerValue: String(-coins) } },
          { fieldPath: 'remainingValueMinor', increment: { integerValue: String(-valueMinor) } },
        ],
      },
    });
  }

  if (writes.length === 0) return [];
  writes.push({
    update: {
      name: fullFirestoreDocResourceName(syncPath),
      fields: encodeFirestoreFields({
        idempotencyKey: params.idempotencyKey,
        createdAt: new Date(),
      }),
    },
    currentDocument: { exists: false },
  });
  return writes;
}

async function applyInternalCoinSpend(
  supabase: SupabaseClient,
  params: {
    idempotencyKey: string;
    entryType: string;
    senderUid: string;
    creditUid: string;
    coins: number;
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
    p_idempotency_key: params.idempotencyKey.slice(0, 180),
    p_uid: params.senderUid,
    p_credit_uid: params.creditUid,
    p_coins: params.coins,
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
  if (getFirebaseAdminAvailability().configured) {
    // Same projection-marker contract as a purchase: the PostgreSQL spend is
    // committed first, so a retry has `applied: false`. The coin transaction
    // doc proves the atomic Firestore batch committed; if it is absent, replay
    // the supply delta and ledger row as well as the balance.
    let projectionMarker: Record<string, unknown> | null;
    try {
      projectionMarker = await firestoreGetDoc(
        `coin_transactions/${params.idempotencyKey.slice(0, 120)}`,
        { useAdmin: true },
      );
    } catch {
      throw new GatewayHttpError(503, 'functions/unavailable', 'Coin projection status is unavailable. Please retry.');
    }
    const needsProjectionReplay = !projectionMarker;
    const writes: Array<Record<string, unknown>> = [];
    if (newBalance != null) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`users_private/${params.senderUid}`),
          fields: encodeFirestoreFields({ coins: newBalance, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['coins', 'updatedAt'] },
      });
      if (needsProjectionReplay) {
        writes.push({
          transform: {
            document: fullFirestoreDocResourceName('system/coin_supply'),
            fieldTransforms: [
              { fieldPath: 'totalCoins', increment: { integerValue: String(-params.coins) } },
            ],
          },
        });
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`coin_transactions/${params.idempotencyKey.slice(0, 120)}`),
          fields: encodeFirestoreFields({
            userId: params.senderUid,
            type: 'debit',
            amount: params.coins,
            reason: params.referenceType,
            metadata: { ...params.metadata, source: 'supabase_gateway' },
            idempotencyKey: params.idempotencyKey,
            balanceAfter: newBalance,
            createdAt: new Date(),
            expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
          }),
          },
        });
      }
    }
    const allocationWrites = await buildFirestoreAllocationSpendWrites(
      supabase,
      { idempotencyKey: params.idempotencyKey },
      allocations,
    );
    writes.push(...allocationWrites);
    if (writes.length > 0) {
      try {
        await firestoreCommitWrites(writes);
      } catch {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Coin balance projection failed. Please retry.');
      }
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

// ---------------------------------------------------------------------------
// Direct coin spending (server-authoritative, purchased allocations only)
// ---------------------------------------------------------------------------
export async function handleSpendCoins(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `spend_coins:${caller.uid}`, 10, 60, true);

  const amount = Number(body.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_COIN_OPERATION) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      `amount must be an integer between 1 and ${MAX_COIN_OPERATION}.`,
    );
  }

  const rawKey = String(body.idempotencyKey || '').trim();
  if (rawKey.length < 3 || rawKey.length > 180) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid idempotencyKey is required.');
  }

  const reason = String(body.reason || 'platform_purchase').trim().slice(0, 64);
  const metadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
    ? body.metadata as Record<string, unknown>
    : {};
  if (JSON.stringify(metadata).length > 4096) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Spend metadata is too large.');
  }

  const idempotencyKey = safeKey(rawKey, 'spend');
  const spend = await applyInternalCoinSpend(supabase, {
    idempotencyKey,
    entryType: 'coin_spend',
    senderUid: caller.uid,
    creditUid: 'system:coin_burn',
    coins: amount,
    referenceType: reason,
    referenceId: idempotencyKey,
    metadata: { ...metadata, reason, source: 'supabase_spend_coins' },
  });

  if (!spend.ledgerId) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Coin spend was not confirmed. Please retry.');
  }

  return {
    success: true,
    newBalance: spend.newBalance,
    transactionId: spend.ledgerId,
    valueMinor: spend.valueMinor,
    currency: 'USD',
    applied: spend.applied,
  };
}

// ---------------------------------------------------------------------------
// Coin Purchases (Stripe PaymentIntents + 3DS confirmation)
// ---------------------------------------------------------------------------

export async function handlePurchaseCoins(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `purchase_coins:${caller.uid}`, 5, 60, true);
  const packageId = String(body.packageId || '').trim();
  const paymentMethodId = typeof body.paymentMethodId === 'string' ? body.paymentMethodId.trim() : '';
  const allow3ds = Boolean(body.allow3ds);
  const pkg = COIN_PACKAGES_BY_ID[packageId];
  if (!pkg) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid coin package.');
  }
  if (!paymentMethodId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'A payment method is required to purchase coins.');
  }
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured yet.');
  }

  const key = safeKey(body.idempotencyKey, `coin_${caller.uid}_${packageId}`);
  const { data: existingEvent } = await supabase
    .from('payment_events')
    .select('*')
    .eq('provider', 'stripe')
    .eq('provider_event_id', `coin:${key}`)
    .maybeSingle();
  if (existingEvent && existingEvent.firebase_uid === caller.uid && existingEvent.status === 'processed') {
    const cached = (existingEvent.payload as Record<string, unknown>)?.result;
    if (cached && typeof cached === 'object') {
      // A caller-chosen key must not replay a different package's receipt.
      if ((cached as Record<string, unknown>).packageId !== packageId) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', 'Idempotency key was used for a different coin package.');
      }
      return cached;
    }
  }

  const customerId = await getOrCreateStripeCustomerId(caller.uid, caller.token);
  const pi = await stripeRequest<{ id: string; status: string; client_secret?: string }>(
    'POST',
    '/payment_intents',
    {
      amount: pkg.priceUsdCents,
      currency: 'usd',
      payment_method: paymentMethodId,
      customer: customerId,
      confirm: true,
      ...(allow3ds ? {} : { off_session: true }),
      metadata: {
        userId: caller.uid,
        firebaseUid: caller.uid,
        packageId,
        coins: pkg.coins,
        idempotencyKey: key,
        // Marks the PaymentIntent as gateway-owned. The legacy Firebase
        // webhook must not also credit the same purchase (N1009).
        gateway: 'supabase_coin_purchase',
      },
    },
    `pi_${key}`,
  );

  if (allow3ds && pi.status === 'requires_action' && pi.client_secret) {
    return {
      success: false,
      requiresAction: true,
      clientSecret: pi.client_secret,
      paymentIntentId: pi.id,
      idempotencyKey: key,
    };
  }

  if (pi.status !== 'succeeded') {
    await stripeRequest('POST', `/payment_intents/${encodeURIComponent(pi.id)}/cancel`, {}).catch(() => null);
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `Payment not completed (status: ${pi.status || 'unknown'}). Please complete authentication and try again.`,
    );
  }

  const credit = await creditPurchasedCoinPackage(supabase, {
    uid: caller.uid,
    packageId,
    coins: pkg.coins,
    grossUsdCents: pkg.priceUsdCents,
    paymentIntentId: pi.id,
    idempotencyKey: `coin_purchase:${key}`,
    sourceType: 'coin_purchase',
  });

  const result = {
    success: true,
    packageId,
    coinsAdded: pkg.coins,
    newBalance: credit.newBalance,
    transactionId: credit.ledgerId,
    paymentIntentId: pi.id,
  };

  // The ledger commit already succeeded; the audit row is best-effort.
  await Promise.resolve(supabase.from('payment_events').upsert({
    provider: 'stripe',
    provider_event_id: `coin:${key}`,
    event_type: 'purchaseCoins',
    signature_verified: true,
    status: 'processed',
    firebase_uid: caller.uid,
    amount_minor: pkg.priceUsdCents,
    currency: 'USD',
    payload: { result },
    processed_at: new Date().toISOString(),
  }, { onConflict: 'provider,provider_event_id', ignoreDuplicates: true })).catch(() => null);

  return result;
}

export async function handleConfirmCoinPurchaseIntent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `confirm_coin:${caller.uid}`, 10, 60, true);
  const packageId = String(body.packageId || '').trim();
  const paymentIntentId = typeof body.paymentIntentId === 'string' ? body.paymentIntentId.trim() : '';
  const pkg = COIN_PACKAGES_BY_ID[packageId];
  if (!pkg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid coin package.');
  if (!paymentIntentId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'paymentIntentId is required.');
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured yet.');
  }

  const pi = await stripeRequest<{
    id: string;
    status: string;
    amount: number;
    currency: string;
    metadata?: Record<string, string>;
  }>('GET', `/payment_intents/${encodeURIComponent(paymentIntentId)}`);

  if (!pi || (pi.metadata?.userId !== caller.uid && pi.metadata?.firebaseUid !== caller.uid) || pi.metadata?.packageId !== packageId) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'PaymentIntent does not match this user or package.');
  }
  // The legacy Firebase webhook credits a PI without a gateway marker. Only a
  // PI minted by this gateway may be credited into the PostgreSQL ledger, or
  // one payment funds both ledgers.
  if (pi.metadata?.gateway !== 'supabase_coin_purchase') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'PaymentIntent was not created by this gateway.');
  }
  if (Number(pi.amount) !== pkg.priceUsdCents || String(pi.currency || '').toLowerCase() !== 'usd') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'PaymentIntent amount or currency mismatch.');
  }
  if (pi.status !== 'succeeded') {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `Payment not completed (status: ${pi.status || 'unknown'}). Please finish authentication.`,
    );
  }

  // Use the key stamped on the PaymentIntent at creation. A client retry that
  // omits `idempotencyKey` must not mint a second credit for the same intent,
  // and the webhook settles it under the same key.
  const key = safeKey(pi.metadata?.idempotencyKey || body.idempotencyKey || paymentIntentId, `coin_3ds_${caller.uid}`);
  const credit = await creditPurchasedCoinPackage(supabase, {
    uid: caller.uid,
    packageId,
    coins: pkg.coins,
    grossUsdCents: pkg.priceUsdCents,
    paymentIntentId: pi.id,
    idempotencyKey: `coin_purchase:${key}`,
    sourceType: 'coin_purchase',
  });

  return {
    success: true,
    packageId,
    coinsAdded: pkg.coins,
    newBalance: credit.newBalance,
    transactionId: credit.ledgerId,
    paymentIntentId: pi.id,
  };
}

// ---------------------------------------------------------------------------
// Ad Account Funding (Stripe PaymentIntents + PostgreSQL `ad_accounts` & `ad_billing_ledger`)
// ---------------------------------------------------------------------------

export async function handleFundAdAccount(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `ad_fund:${caller.uid}`, 10, 60, true);
  const amountCents = Number(body.amountCents);
  if (!Number.isInteger(amountCents) || amountCents < 100 || amountCents > 50_000_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'amountCents must be an integer between 100 ($1) and 50,000,000.');
  }
  const currency = String(body.currency || 'USD').trim().toUpperCase().slice(0, 8) || 'USD';
  // Ad balances are stored as USD cents; a EUR/JPY deposit must not be
  // credited 1:1 as dollars.
  if (currency !== 'USD') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Ad account funding is supported in USD only.');
  }
  const paymentMethodId = typeof body.paymentMethodId === 'string' ? body.paymentMethodId.trim() : '';
  const paymentIntentId = typeof body.paymentIntentId === 'string' ? body.paymentIntentId.trim() : '';
  const allow3ds = Boolean(body.allow3ds);
  const paymentReference = cleanText(body.paymentReference || '', 120);

  if (!paymentMethodId && !paymentIntentId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'A verified Stripe payment method is required to fund an Ad Account.');
  }
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured yet.');
  }

  const idempotencyKey = safeKey(body.idempotencyKey, `ad_fund_${caller.uid}`);
  if (paymentIntentId) {
    const { data: existingEntry } = await supabase
      .from('ad_billing_ledger')
      .select('*')
      .eq('idempotency_key', `ad_deposit:${paymentIntentId}`)
      .maybeSingle();
    if (existingEntry) {
      // The idempotency key is caller-chosen, so a cached entry must be proved
      // to belong to the caller's ad account before its balance is returned.
      const { data: account } = await supabase
        .from('ad_accounts')
        .select('id, balance_minor')
        .eq('id', existingEntry.ad_account_id)
        .eq('owner_uid', caller.uid)
        .maybeSingle();
      if (!account) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Deposit reference belongs to another ad account.');
      }
      return {
        success: true,
        balanceCents: account.balance_minor ?? null,
        entryId: existingEntry.id,
        currency,
        stripePaymentIntentId: existingEntry.stripe_payment_intent_id || paymentIntentId,
      };
    }
  }

  let pi: { id: string; status: string; amount: number; currency: string; client_secret?: string; metadata?: Record<string, string> };
  if (paymentIntentId) {
    pi = await stripeRequest('GET', `/payment_intents/${encodeURIComponent(paymentIntentId)}`);
    if (!pi || pi.metadata?.userId !== caller.uid || pi.metadata?.type !== 'ad_account_deposit') {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'PaymentIntent does not belong to this ad account deposit.');
    }
    if (Number(pi.amount) !== amountCents || String(pi.currency || '').toUpperCase() !== currency) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'PaymentIntent amount or currency mismatch.');
    }
  } else {
    const customerId = await getOrCreateStripeCustomerId(caller.uid, caller.token);
    pi = await stripeRequest(
      'POST',
      '/payment_intents',
      {
        amount: amountCents,
        currency: currency.toLowerCase(),
        payment_method: paymentMethodId,
        customer: customerId,
        confirm: true,
        ...(allow3ds ? {} : { off_session: true }),
        metadata: {
          userId: caller.uid,
          firebaseUid: caller.uid,
          type: 'ad_account_deposit',
          idempotencyKey,
          paymentReference,
          gateway: 'supabase_ad_deposit',
        },
      },
      `ad_pi_${idempotencyKey}`,
    );
  }

  if (allow3ds && !paymentIntentId && pi.status === 'requires_action' && pi.client_secret) {
    return {
      success: false,
      requiresAction: true,
      clientSecret: pi.client_secret,
      paymentIntentId: pi.id,
      idempotencyKey,
    };
  }

  if (pi.status !== 'succeeded') {
    await stripeRequest('POST', `/payment_intents/${encodeURIComponent(pi.id)}/cancel`, {}).catch(() => null);
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `Payment not completed (status: ${pi.status || 'unknown'}). Please authenticate and try again.`,
    );
  }

  // One transaction: insert the ledger row (idempotency key is UNIQUE), then
  // move the balance only when the row was actually inserted. The previous
  // read-then-update let a concurrent duplicate credit the account twice while
  // the ledger insert failed silently.
  const { data: depositRows, error: depositErr } = await supabase.rpc('arvdoul_apply_ad_deposit', {
    p_owner_uid: caller.uid,
    p_amount_minor: amountCents,
    // Key on the PaymentIntent, not the client's retry key: the webhook
    // settles the same intent with `ad_deposit:<pi.id>`. Two different keys
    // would credit the same payment twice.
    p_idempotency_key: `ad_deposit:${pi.id}`,
    p_stripe_payment_intent_id: pi.id,
    p_metadata: {
      paymentReference: paymentReference || `stripe_${pi.id}`,
      idempotencyKey,
      source: 'fund_ad_account',
    },
  });
  if (depositErr) {
    throw new GatewayHttpError(500, 'functions/internal', depositErr.message);
  }
  const deposit = (Array.isArray(depositRows) ? depositRows[0] : depositRows) as Record<string, unknown> | null;
  const nextBal = deposit?.balance_after != null ? Number(deposit.balance_after) : null;
  if (nextBal == null) {
    throw new GatewayHttpError(500, 'functions/internal', 'Ad deposit did not return a balance.');
  }

  return {
    success: true,
    balanceCents: nextBal,
    entryId: deposit?.ledger_id ? String(deposit.ledger_id) : null,
    currency,
    paymentIntentId: pi.id,
    stripePaymentIntentId: pi.id,
  };
}

// ---------------------------------------------------------------------------
// Firestore-backed subscription & payout lookups for Stripe webhooks
//
// `subscriptions/{uid}` is the authoritative subscription document (written by
// `handleCreateSubscription` and read by `handleGetSubscriptionStatus`). The
// webhook used to update a Supabase `user_subscriptions` table that no
// migration created, so renewals silently never granted their monthly coins.
// ---------------------------------------------------------------------------
function requireFirebaseAdminForWebhook(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'FIREBASE_SERVICE_ACCOUNT_JSON is required to reconcile Stripe webhooks.',
    );
  }
}

export async function findSubscriptionByStripeId(
  stripeSubscriptionId: string,
): Promise<Record<string, unknown> | null> {
  if (!stripeSubscriptionId) return null;
  requireFirebaseAdminForWebhook();
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'subscriptions' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'stripeSubscriptionId' },
        op: 'EQUAL',
        value: { stringValue: stripeSubscriptionId },
      },
    },
    limit: 1,
  }, { useAdmin: true });
  return rows[0] || null;
}

export async function patchSubscriptionByStripeId(
  stripeSubscriptionId: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  const row = await findSubscriptionByStripeId(stripeSubscriptionId);
  const docId = String(row?.__id || row?.userId || '').trim();
  if (!docId) return false;
  await firestorePatchDoc(`subscriptions/${docId}`, {
    ...patch,
    updatedAt: new Date(),
  }, { useAdmin: true });
  return true;
}

export async function patchPayoutSettingsByStripeAccount(
  stripeAccountId: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  if (!stripeAccountId) return false;
  requireFirebaseAdminForWebhook();
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'payout_settings' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'stripeAccountId' },
        op: 'EQUAL',
        value: { stringValue: stripeAccountId },
      },
    },
    limit: 1,
  }, { useAdmin: true });
  const docId = String(rows[0]?.__id || rows[0]?.userId || '').trim();
  if (!docId) return false;
  await firestorePatchDoc(`payout_settings/${docId}`, {
    ...patch,
    updatedAt: new Date(),
  }, { useAdmin: true });
  return true;
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

export async function handleGetSubscriptionStatus(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  const sub = await firestoreGetDoc(`subscriptions/${caller.uid}`, { callerToken: caller.token });
  if (!sub) {
    return {
      success: true,
      active: false,
      tier: null,
      inGracePeriod: false,
      gracePeriodEndsAt: null,
      subscription: null,
    };
  }
  const ent = resolveSubscriptionEntitlement(sub, Date.now());
  return {
    success: true,
    active: ent.active,
    tier: ent.tier,
    inGracePeriod: ent.inGracePeriod,
    gracePeriodEndsAt: ent.gracePeriodEndsAtMs ? new Date(ent.gracePeriodEndsAtMs).toISOString() : null,
    subscription: {
      ...sub,
      currentPeriodEnd: toIsoSafe(sub.currentPeriodEnd),
      gracePeriodEndsAt: toIsoSafe(sub.gracePeriodEndsAt) || (ent.gracePeriodEndsAtMs ? new Date(ent.gracePeriodEndsAtMs).toISOString() : null),
      createdAt: toIsoSafe(sub.createdAt),
    },
  };
}

export async function handleCreateSubscription(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `sub_create:${caller.uid}`, 5, 60, true);
  const tier = String(body.tier || '').trim();
  const paymentMethodId = typeof body.paymentMethodId === 'string' ? body.paymentMethodId.trim() : '';
  const tierCfg = SUBSCRIPTION_TIERS[tier];
  if (!tierCfg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid subscription tier.');
  if (!paymentMethodId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'A payment method is required to subscribe.');
  }
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured yet.');
  }

  const existing = await firestoreGetDoc(`subscriptions/${caller.uid}`, { callerToken: caller.token }).catch(() => null);
  const existingStatus = String(existing?.status || '').toLowerCase();
  if (existing && !['canceled', 'inactive', 'ended', 'incomplete_expired', ''].includes(existingStatus)) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `You already have an active subscription (${existingStatus} ${existing.tier || ''}). Cancel it before starting a new one.`,
    );
  }

  const key = safeKey(body.idempotencyKey, `sub_${caller.uid}_${tier}`);
  const customerId = await getOrCreateStripeCustomerId(caller.uid, caller.token);

  // A retry after a failed local write must not open a second Stripe
  // subscription. If the customer already has an active subscription for this
  // tier, reconcile the local document and return it instead of charging again.
  const activeSubs = await stripeRequest<{ data?: Array<Record<string, unknown>> }>(
    'GET',
    `/subscriptions?customer=${encodeURIComponent(customerId)}&status=active&limit=1`,
  ).catch(() => ({ data: [] }));
  const activeSub = activeSubs?.data?.[0];
  if (activeSub?.id) {
    const activeTier = String((activeSub.metadata as Record<string, unknown> | undefined)?.tier || '');
    if (activeTier && activeTier !== tier) {
      throw new GatewayHttpError(
        409,
        'functions/failed-precondition',
        `You already have an active ${activeTier} subscription. Cancel it before starting a ${tier} subscription.`,
      );
    }
    const activeInvoice = typeof activeSub.latest_invoice === 'string'
      ? activeSub.latest_invoice
      : (activeSub.latest_invoice && typeof activeSub.latest_invoice === 'object'
        ? String((activeSub.latest_invoice as Record<string, unknown>).id || '')
        : '');
    // The first attempt may have created the Stripe subscription and then
    // failed before granting the first month or writing the local document. A
    // retry lands here; grant idempotently under the same invoice key instead
    // of returning success with no coins.
    if (String(activeSub.status || '') === 'active') {
      await creditPurchasedCoinPackage(supabase, {
        uid: caller.uid,
        packageId: `sub_${tier}`,
        coins: tierCfg.coinsPerMonth,
        grossUsdCents: tierCfg.priceUsdCents,
        paymentIntentId: activeInvoice || String(activeSub.id),
        invoiceId: activeInvoice || null,
        idempotencyKey: `sub_first_${activeInvoice || String(activeSub.id)}`,
        sourceType: 'subscription_grant',
      });
    }
    await firestorePatchDoc(`subscriptions/${caller.uid}`, {
      tier,
      status: String(activeSub.status || 'active'),
      stripeSubscriptionId: String(activeSub.id),
      stripeCustomerId: customerId,
      cancelAtPeriodEnd: Boolean(activeSub.cancel_at_period_end),
      ...(activeSub.current_period_end
        ? { currentPeriodEnd: new Date(Number(activeSub.current_period_end) * 1000) }
        : {}),
      updatedAt: new Date(),
    }, { useAdmin: true }).catch(() => null);
    return {
      success: true,
      alreadyActive: true,
      tier,
      status: String(activeSub.status || 'active'),
      subscriptionId: String(activeSub.id),
      clientSecret: null,
    };
  }

  const existingSubscriptionId = typeof body.subscriptionId === 'string' ? body.subscriptionId.trim() : '';
  const allow3ds = body.allow3ds === true;

  type ExpandedSubscription = {
    id: string;
    status: string;
    current_period_end?: number;
    cancel_at_period_end?: boolean;
    metadata?: Record<string, string>;
    latest_invoice?: string | {
      id?: string;
      payment_intent?: string | { id?: string; status?: string; client_secret?: string };
    };
  };

  let sub: ExpandedSubscription;
  if (existingSubscriptionId) {
    sub = await stripeRequest<ExpandedSubscription>(
      'GET',
      `/subscriptions/${encodeURIComponent(existingSubscriptionId)}?expand[]=latest_invoice.payment_intent`,
    );
    const metaUid = sub?.metadata?.userId || sub?.metadata?.firebaseUid || '';
    if (metaUid && metaUid !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Subscription does not belong to your account.');
    }
    if (sub?.metadata?.tier && sub.metadata.tier !== tier) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Subscription tier mismatch.');
    }
  } else {
    const price = await stripeRequest<{ id: string }>(
      'POST',
      '/prices',
      {
        unit_amount: tierCfg.priceUsdCents,
        currency: 'usd',
        recurring: { interval: 'month' },
        product_data: { name: `Arvdoul ${tier.charAt(0).toUpperCase() + tier.slice(1)}` },
      },
      `sub_price_${tier}_${tierCfg.priceUsdCents}`,
    );

    await stripeRequest(
      'POST',
      `/payment_methods/${encodeURIComponent(paymentMethodId)}/attach`,
      { customer: customerId },
      `sub_pm_${key}`,
    ).catch((err) => {
      const msg = String(err?.message || '').toLowerCase();
      if (!msg.includes('already') && !msg.includes('attached')) throw err;
    });

    await stripeRequest('POST', `/customers/${encodeURIComponent(customerId)}`, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });

    sub = await stripeRequest<ExpandedSubscription>(
      'POST',
      '/subscriptions',
      {
        customer: customerId,
        items: [{ price: price.id }],
        payment_behavior: allow3ds ? 'default_incomplete' : 'error_if_incomplete',
        payment_settings: { save_default_payment_method: 'on_subscription' },
        expand: ['latest_invoice.payment_intent'],
        metadata: { userId: caller.uid, firebaseUid: caller.uid, tier, gateway: 'supabase_subscription' },
      },
      `sub_create_${key}`,
    );
  }

  const latestInvoiceObj = sub.latest_invoice && typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null;
  const piObj = latestInvoiceObj?.payment_intent && typeof latestInvoiceObj.payment_intent === 'object'
    ? latestInvoiceObj.payment_intent
    : null;

  if (
    allow3ds &&
    !existingSubscriptionId &&
    sub?.status === 'incomplete' &&
    piObj?.status === 'requires_action' &&
    typeof piObj.client_secret === 'string' &&
    piObj.client_secret
  ) {
    return {
      success: false,
      requiresAction: true,
      clientSecret: piObj.client_secret,
      paymentIntentId: piObj.id || null,
      subscriptionId: sub.id,
      tier,
      idempotencyKey: key,
    };
  }

  if (!sub || (sub.status !== 'active' && sub.status !== 'trialing')) {
    if (sub?.id) {
      await stripeRequest('DELETE', `/subscriptions/${encodeURIComponent(sub.id)}`).catch(() => null);
    }
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `Subscription not active (status: ${sub?.status || 'unknown'}). Please complete payment and try again.`,
    );
  }

  const latestInvoiceId = typeof sub.latest_invoice === 'string'
    ? sub.latest_invoice
    : (sub.latest_invoice?.id || null);

  if (sub.status === 'active') {
    await creditPurchasedCoinPackage(supabase, {
      uid: caller.uid,
      packageId: `sub_${tier}`,
      coins: tierCfg.coinsPerMonth,
      grossUsdCents: tierCfg.priceUsdCents,
      paymentIntentId: latestInvoiceId || sub.id,
      invoiceId: latestInvoiceId,
      // The invoice/subscription id is server-derived, so a retry cannot mint
      // a second first-month grant just because the client omitted its key.
      idempotencyKey: `sub_first_${latestInvoiceId || sub.id}`,
      sourceType: 'subscription_grant',
    });
  }

  const periodEndDate = sub.current_period_end
    ? new Date(Number(sub.current_period_end) * 1000)
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  if (getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `subscriptions/${caller.uid}`,
      {
        userId: caller.uid,
        tier,
        status: sub.status === 'trialing' ? 'trialing' : 'active',
        cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
        coinsPerMonth: tierCfg.coinsPerMonth,
        latestInvoice: latestInvoiceId,
        currentPeriodEnd: periodEndDate,
        stripeSubscriptionId: sub.id,
        updatedAt: new Date(),
      },
      { useAdmin: true },
    ).catch(() => null);
  }

  return {
    success: true,
    tier,
    stripeSubscriptionId: sub.id,
    status: sub.status,
  };
}

export async function handleChangeSubscriptionTier(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `sub_chg:${caller.uid}`, 5, 60, true);
  const targetTier = String(body.tier || '').trim();
  const tierCfg = SUBSCRIPTION_TIERS[targetTier];
  if (!tierCfg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid subscription tier.');
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured yet.');
  }

  const subData = await firestoreGetDoc(`subscriptions/${caller.uid}`, { callerToken: caller.token });
  if (!subData) throw new GatewayHttpError(404, 'functions/not-found', 'No subscription found to update.');
  const stripeSubId = typeof subData.stripeSubscriptionId === 'string' ? subData.stripeSubscriptionId : '';
  const curStatus = String(subData.status || '').toLowerCase();
  if (!stripeSubId || ['canceled', 'inactive', 'ended', 'incomplete_expired'].includes(curStatus)) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Only an active subscription can switch tiers.');
  }
  if (subData.tier === targetTier) {
    return { success: true, tier: targetTier, unchanged: true, stripeSubscriptionId: stripeSubId };
  }

  const price = await stripeRequest<{ id: string }>(
    'POST',
    '/prices',
    {
      unit_amount: tierCfg.priceUsdCents,
      currency: 'usd',
      recurring: { interval: 'month' },
      product_data: { name: `Arvdoul ${targetTier.charAt(0).toUpperCase() + targetTier.slice(1)}` },
    },
    `sub_price_${targetTier}_${tierCfg.priceUsdCents}`,
  );

  const stripeSub = await stripeRequest<{ items?: { data?: Array<{ id?: string }> } }>(
    'GET',
    `/subscriptions/${encodeURIComponent(stripeSubId)}`,
  );
  const firstItemId = stripeSub?.items?.data?.[0]?.id;
  if (!firstItemId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stripe subscription item could not be resolved.');
  }

  const key = safeKey(body.idempotencyKey, `sub_chg_${caller.uid}_${targetTier}`);
  const updatedSub = await stripeRequest<{ status?: string }>(
    'POST',
    `/subscriptions/${encodeURIComponent(stripeSubId)}`,
    {
      items: [{ id: firstItemId, price: price.id }],
      proration_behavior: 'create_prorations',
      cancel_at_period_end: false,
      metadata: { userId: caller.uid, tier: targetTier },
    },
    `sub_chg_${key}`,
  );

  if (getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `subscriptions/${caller.uid}`,
      {
        tier: targetTier,
        coinsPerMonth: tierCfg.coinsPerMonth,
        cancelAtPeriodEnd: false,
        status: updatedSub?.status || subData.status || 'active',
        updatedAt: new Date(),
      },
      { useAdmin: true },
    ).catch(() => null);
  }

  await dispatchAuthoritativeNotification(supabase, {
    recipientId: caller.uid,
    type: 'subscription_updated',
    title: 'Subscription plan updated',
    message: `Your subscription is now on the ${targetTier.toUpperCase()} tier (${tierCfg.coinsPerMonth} coins/month on renewal).`,
    actionUrl: '/subscription',
    metadata: { previousTier: subData.tier || null, tier: targetTier },
    idempotencyKey: `sub_chg_notif_${key}`,
  }).catch(() => null);

  return {
    success: true,
    previousTier: subData.tier || null,
    tier: targetTier,
    stripeSubscriptionId: stripeSubId,
    coinsPerMonth: tierCfg.coinsPerMonth,
    status: updatedSub?.status || subData.status,
  };
}

export async function handleCancelSubscription(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  _body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `sub_cancel:${caller.uid}`, 5, 60, true);
  const subData = await firestoreGetDoc(`subscriptions/${caller.uid}`, { callerToken: caller.token });
  if (!subData) throw new GatewayHttpError(404, 'functions/not-found', 'No active subscription.');

  const stripeSubId = typeof subData.stripeSubscriptionId === 'string' ? subData.stripeSubscriptionId : '';
  if (stripeSubId) {
    if (!getStripeSecretKey()) {
      throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payments are not configured; the subscription cannot be canceled.');
    }
    await stripeRequest('POST', `/subscriptions/${encodeURIComponent(stripeSubId)}`, {
      cancel_at_period_end: true,
    });
  }

  const periodEndMs = toEpochMsSafe(subData.currentPeriodEnd);
  const curStatus = String(subData.status || '').toLowerCase();
  const nextStatus = (curStatus === 'active' || curStatus === 'trialing') && periodEndMs > Date.now()
    ? curStatus
    : 'canceled';

  if (getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `subscriptions/${caller.uid}`,
      {
        status: nextStatus,
        cancelAtPeriodEnd: true,
        canceledAt: new Date(),
        updatedAt: new Date(),
      },
      { useAdmin: true, fieldPaths: ['status', 'cancelAtPeriodEnd', 'canceledAt', 'updatedAt'] },
    ).catch(() => null);
  }

  return {
    success: true,
    status: nextStatus,
    cancelAtPeriodEnd: true,
    message: 'Subscription will end at the current period.',
  };
}

// ---------------------------------------------------------------------------
// Spark Pay-Per-View, Spark Tips & Marketplace Purchases
// ---------------------------------------------------------------------------

export async function handlePayPerView(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `ppv:${caller.uid}`, 5, 60, true);
  const targetId = String(body.postId || body.videoId || '').trim();
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');

  const [postDoc, videoDoc] = await Promise.all([
    firestoreGetDoc(`posts/${targetId}`, { callerToken: caller.token }),
    firestoreGetDoc(`videos/${targetId}`, { callerToken: caller.token }),
  ]);
  const primary = postDoc || videoDoc;
  if (!primary) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');

  const ownerId = String(primary.authorId || primary.userId || videoDoc?.userId || videoDoc?.authorId || '');
  if (!ownerId) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Spark owner missing.');
  if (ownerId === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot purchase your own Spark.');
  if (await checkBlockedPairServer(caller.uid, ownerId, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot unlock an inaccessible Spark.');
  }

  const purchasePath = `video_purchases/${caller.uid}_${targetId}`;
  const existingPurchase = await firestoreGetDoc(purchasePath, { callerToken: caller.token });
  if (existingPurchase) {
    throw new GatewayHttpError(409, 'functions/already-exists', 'You already have access.');
  }

  const mon = (primary.monetization && typeof primary.monetization === 'object' ? primary.monetization : {}) as Record<string, unknown>;
  const vMon = (videoDoc?.monetization && typeof videoDoc.monetization === 'object' ? videoDoc.monetization : {}) as Record<string, unknown>;
  const price = Math.round(Number(mon.price ?? vMon.price ?? 0));
  if (!Number.isInteger(price) || price < 0 || price > 100_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'This Spark has an invalid price.');
  }
  if (price > 0) {
    const expectedPrice = Number(body.expectedPrice);
    if (!Number.isInteger(expectedPrice) || expectedPrice !== price) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This Spark price changed. Review the new price before unlocking.');
    }
  }

  if (price <= 0) {
    await firestorePatchDoc(purchasePath, {
      userId: caller.uid,
      videoId: targetId,
      postId: targetId,
      title: cleanText(primary.title || videoDoc?.title || '', 120),
      price: 0,
      grantedAt: new Date(),
    }, { useAdmin: true });
    return { success: true, free: true, postId: targetId };
  }

  const key = safeKey(body.idempotencyKey, `ppv_${caller.uid}_${targetId}`);
  const ledger = await applyInternalCoinSpend(supabase, {
    idempotencyKey: `ppv_${key}`,
    entryType: 'coin_spend',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    coins: price,
    referenceType: 'pay_per_view',
    referenceId: targetId,
    metadata: { videoId: targetId, postId: targetId, idempotencyKey: key },
  });

  const creatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const platformRevenueMinor = Math.max(0, ledger.valueMinor - creatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid: ownerId,
    creatorEarningsMinor,
    platformEarningsMinor: platformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'pay_per_view',
    sourceId: targetId,
    idempotencyKey: `ppv_${key}`,
    metadata: { postId: targetId, videoId: targetId },
  });

  // Write the entitlement even when the ledger call was a duplicate: a retry
  // after a failed entitlement write must not return success with no access.
  if (ledger.ledgerId) {
    await firestorePatchDoc(purchasePath, {
      userId: caller.uid,
      videoId: targetId,
      postId: targetId,
      title: cleanText(primary.title || videoDoc?.title || '', 120),
      price,
      creatorEarningsMinor,
      platformRevenueMinor,
      currency: 'USD',
      transactionId: ledger.ledgerId,
      createdAt: new Date(),
    }, { useAdmin: true });

    await dispatchAuthoritativeNotification(supabase, {
      recipientId: ownerId,
      type: 'purchase',
      title: 'Spark unlocked',
      message: `Someone unlocked your Spark for ${price} coins.`,
      senderId: caller.uid,
      actionUrl: `/sparks/${targetId}`,
      metadata: { postId: targetId, amount: price },
      idempotencyKey: `ppv_notif_${key}`,
    }).catch(() => null);
  }

  return {
    success: true,
    postId: targetId,
    newFromBalance: ledger.newBalance,
    newToBalance: null,
    transactionId: ledger.ledgerId,
    creatorEarningsMinor,
    currency: 'USD',
  };
}

export async function handleSendSparkTip(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `spark_tip:${caller.uid}`, 10, 60, true);
  const targetId = String(body.postId || body.videoId || '').trim();
  const safeAmount = Math.floor(Number(body.amount));
  if (!targetId || !Number.isFinite(safeAmount) || safeAmount <= 0 || safeAmount > 100_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId and a positive amount (max 100000 coins) are required.');
  }

  const [postDoc, videoDoc] = await Promise.all([
    firestoreGetDoc(`posts/${targetId}`, { callerToken: caller.token }),
    firestoreGetDoc(`videos/${targetId}`, { callerToken: caller.token }),
  ]);
  const primary = postDoc || videoDoc;
  if (!primary) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');
  if (primary.isDeleted === true || primary.status === 'removed' || primary.status === 'scheduled' || primary.moderationStatus === 'rejected') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This Spark is not available for tips.');
  }

  const ownerId = String(primary.authorId || primary.userId || videoDoc?.userId || videoDoc?.authorId || '');
  if (!ownerId) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Spark owner missing.');
  if (ownerId === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot tip yourself.');
  if (await checkBlockedPairServer(caller.uid, ownerId, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions are blocked between these accounts.');
  }
  await assertRecipientGiftPolicy(ownerId, caller.uid, caller.token);

  const key = safeKey(body.idempotencyKey, `tip_${caller.uid}_${targetId}`);
  const safeMessage = cleanText(body.message || '', 300);
  const ledger = await applyInternalCoinSpend(supabase, {
    idempotencyKey: `spark_tip_${key}`,
    entryType: 'gift',
    senderUid: caller.uid,
    creditUid: SYSTEM_REVENUE_UID,
    coins: safeAmount,
    referenceType: 'tip',
    referenceId: targetId,
    metadata: { videoId: targetId, postId: targetId, message: safeMessage, idempotencyKey: key },
  });

  const creatorEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const platformRevenueMinor = Math.max(0, ledger.valueMinor - creatorEarningsMinor);
  await creditCreatorCashEarnings(supabase, {
    creatorUid: ownerId,
    creatorEarningsMinor,
    platformEarningsMinor: platformRevenueMinor,
    grossMinor: ledger.valueMinor,
    sourceType: 'spark_tip',
    sourceId: targetId,
    idempotencyKey: `spark_tip_${key}`,
    metadata: { postId: targetId, videoId: targetId },
  });

  if (ledger.ledgerId) {
    await firestorePatchDoc(`tips/tip_${key}`, {
      videoId: targetId,
      postId: targetId,
      fromUserId: caller.uid,
      toUserId: ownerId,
      amount: safeAmount,
      message: safeMessage,
      creatorEarningsMinor,
      platformRevenueMinor,
      currency: 'USD',
      transactionId: ledger.ledgerId,
      idempotencyKey: key,
      createdAt: new Date(),
    }, { useAdmin: true });

    await dispatchAuthoritativeNotification(supabase, {
      recipientId: ownerId,
      type: 'tip',
      title: 'You received a tip!',
      message: `Someone sent you ${safeAmount} coins on your Spark.`,
      senderId: caller.uid,
      actionUrl: `/sparks/${targetId}`,
      metadata: { postId: targetId, amount: safeAmount },
      idempotencyKey: `spark_tip_notif_${key}`,
    }).catch(() => null);
  }

  return {
    success: true,
    postId: targetId,
    newFromBalance: ledger.newBalance,
    newToBalance: null,
    transactionId: ledger.ledgerId,
    creatorEarningsMinor,
    currency: 'USD',
  };
}

export async function handlePurchaseMarketplaceItem(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `marketplace:${caller.uid}`, 10, 60, true);
  const productId = String(body.productId || '').trim();
  if (!productId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'productId required.');

  const product = await firestoreGetDoc(`marketplace_items/${productId}`, { callerToken: caller.token });
  if (!product) throw new GatewayHttpError(404, 'functions/not-found', 'Product not found.');
  if (product.isDeleted === true || product.status === 'deleted' || product.isActive === false) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This product listing is no longer available.');
  }
  if (Number(product.stock || 0) <= 0) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This item is currently out of stock.');
  }
  const price = Number(product.priceCoins) || 0;
  if (!Number.isInteger(price) || price <= 0 || price > MAX_COIN_OPERATION) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Product has no valid coin price.');
  }
  const sellerId = typeof product.creatorId === 'string' ? product.creatorId : '';
  if (!sellerId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This listing has no seller and cannot be purchased.');
  }
  if (sellerId === caller.uid) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'You cannot purchase your own listing.');
  }
  if (await checkBlockedPairServer(caller.uid, sellerId, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot purchase from this account.');
  }

  const key = safeKey(body.idempotencyKey || body.orderId, `mp_${caller.uid}_${productId}`);
  const ESCROW_UID = 'system:marketplace_escrow';
  const ledger = await applyInternalCoinSpend(supabase, {
    idempotencyKey: `mp_${key}`,
    entryType: 'marketplace_purchase',
    senderUid: caller.uid,
    // Coins leave circulation into escrow until the stock decrement commits.
    // The seller is paid in cash (creator earnings), never in coins.
    creditUid: ESCROW_UID,
    coins: price,
    referenceType: 'marketplace_purchase',
    referenceId: productId,
    metadata: { productId, productTitle: String(product.title || '').slice(0, 120) },
  });

  const sellerEarningsMinor = Math.floor(ledger.valueMinor * CREATOR_SHARE_RATE);
  const orderId = `ord_${key}`;
  const orderPayload = {
    orderId,
    productId,
    productTitle: String(product.title || ''),
    buyerId: caller.uid,
    sellerId,
    purchasedAt: new Date().toISOString(),
    amountPaidCoins: price,
    amountPaidMinor: ledger.valueMinor,
    sellerEarningsMinor,
    currency: 'USD',
    downloadUrl: product.downloadUrl || null,
    status: 'Completed',
    createdAt: new Date().toISOString(),
  };

  const settleSeller = () => creditCreatorCashEarnings(supabase, {
    creatorUid: sellerId,
    creatorEarningsMinor: sellerEarningsMinor,
    platformEarningsMinor: Math.max(0, ledger.valueMinor - sellerEarningsMinor),
    grossMinor: ledger.valueMinor,
    sourceType: 'marketplace_sale',
    sourceId: orderId,
    idempotencyKey: `mp_settle_${key}`,
    metadata: { orderId, productId },
  });

  if (!ledger.applied && getFirebaseAdminAvailability().configured) {
    // A retry after a successful stock decrement must still settle the seller.
    const existingOrder = await firestoreGetDoc(`orders/${orderId}`, { callerToken: caller.token }).catch(() => null);
    if (existingOrder) {
      await settleSeller();
      return { success: true, duplicate: true, order: existingOrder, newBalance: null, transactionId: ledger.ledgerId };
    }
    // The debit committed but the order/stock commit did not. Fall through and
    // repair that projection instead of refusing a purchase the buyer paid for.
  }

  if (getFirebaseAdminAvailability().configured) {
    try {
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`orders/${orderId}`),
            fields: encodeFirestoreFields({
              ...orderPayload,
              product,
              purchasedAt: new Date(),
              createdAt: new Date(),
            }),
          },
        },
        {
          transform: {
            document: fullFirestoreDocResourceName(`marketplace_items/${productId}`),
            fieldTransforms: [
              { fieldPath: 'stock', increment: { integerValue: '-1' } },
              { fieldPath: 'salesCount', increment: { integerValue: '1' } },
            ],
          },
          // Two buyers can read stock=1 at the same time. The precondition
          // makes the second commit fail instead of selling the last item twice.
          ...(product.__updateTime ? { currentDocument: { updateTime: String(product.__updateTime) } } : {}),
        },
      ]);
    } catch {
      // The debit already moved the coins into escrow. Return them from escrow;
      // a system debit cannot fail on the seller's balance.
      const refund = await applyInternalCoinSpend(supabase, {
        idempotencyKey: `mp_refund_${key}`,
        entryType: 'refund',
        senderUid: ESCROW_UID,
        creditUid: caller.uid,
        coins: price,
        referenceType: 'marketplace_refund',
        referenceId: productId,
        metadata: { reason: 'stock_conflict', orderId },
      }).catch(() => null);
      if (!refund?.applied) {
        throw new GatewayHttpError(
          500,
          'functions/internal',
          'The purchase could not be completed and the refund could not be recorded. Contact support with this order id.',
        );
      }
      throw new GatewayHttpError(
        409,
        'functions/failed-precondition',
        'This item sold out while your purchase was completing. Your coins have been returned.',
      );
    }

    // The item is sold and the order exists. Settlement is idempotent; a retry
    // of this request re-runs it through the duplicate branch above.
    await settleSeller();
  }

  return {
    success: true,
    order: { id: orderId, ...orderPayload },
    newBalance: ledger.newBalance,
    transactionId: ledger.ledgerId,
  };
}

// ---------------------------------------------------------------------------
// Creator Cash Balance, Payouts & Tax Profiles
// ---------------------------------------------------------------------------

export async function handleGetCreatorCashBalance(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `creator_bal:${caller.uid}`, 30, 60, true);
  const bal = await firestoreGetDoc(`creator_balances/${caller.uid}`, { callerToken: caller.token });
  const d = bal || {};
  return {
    success: true,
    currency: String(d.currency || 'USD'),
    pendingMinor: Math.max(0, Math.round(Number(d.pendingMinor) || 0)),
    availableMinor: Math.max(0, Math.round(Number(d.availableMinor) || 0)),
    heldMinor: Math.max(0, Math.round(Number(d.heldMinor) || 0)),
    paidMinor: Math.max(0, Math.round(Number(d.paidMinor) || 0)),
    lifetimeEarnedMinor: Math.max(0, Math.round(Number(d.lifetimeEarnedMinor) || 0)),
    minPayoutMinor: MIN_CREATOR_PAYOUT_MINOR,
    maxPayoutMinor: MAX_CREATOR_PAYOUT_MINOR,
    supportedCurrencies: ['USD'],
  };
}

export async function handleGetPayoutSettings(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  const settings = await firestoreGetDoc(`payout_settings/${caller.uid}`, { callerToken: caller.token });
  return { success: true, settings: settings || null };
}

export async function handleCreatePayoutAccount(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `payout_acct:${caller.uid}`, 5, 60, true);
  const countryCode = String(body.countryCode || 'US');
  const jurisdiction = validatePayoutJurisdiction(countryCode);
  if (!jurisdiction.allowed) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `${jurisdiction.reason} ${jurisdiction.guidance}`.trim());
  }
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Payouts are not configured yet.');
  }

  const [userDoc, existingSettings] = await Promise.all([
    firestoreGetDoc(`users/${caller.uid}`, { callerToken: caller.token }),
    firestoreGetDoc(`payout_settings/${caller.uid}`, { callerToken: caller.token }),
  ]);
  if (!userDoc) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  if (!hasCreatorStanding(userDoc)) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Withdrawals are not unlocked for this account yet.');
  }

  let accountId = typeof existingSettings?.stripeAccountId === 'string' ? existingSettings.stripeAccountId : '';
  if (!accountId) {
    const account = await stripeRequest<{ id: string }>(
      'POST',
      '/accounts',
      {
        type: 'express',
        country: jurisdiction.code,
        ...(typeof userDoc.email === 'string' && userDoc.email ? { email: userDoc.email } : {}),
        capabilities: { transfers: { requested: true } },
        metadata: { userId: caller.uid, countryCode: jurisdiction.code },
      },
      `payout_account_${caller.uid}`,
    );
    accountId = account.id;
  }

  const refreshUrl = sanitizePayoutReturnUrl(body.returnUrl);
  const link = await stripeRequest<{ url: string }>('POST', '/account_links', {
    account: accountId,
    refresh_url: refreshUrl,
    return_url: refreshUrl,
    type: 'account_onboarding',
  });

  if (getFirebaseAdminAvailability().configured) {
    await Promise.all([
      firestorePatchDoc(`payout_settings/${caller.uid}`, {
        stripeAccountId: accountId,
        countryCode: jurisdiction.code,
        payoutCurrency: jurisdiction.currency,
        railsLabel: jurisdiction.railsLabel,
        status: existingSettings?.status === 'ready' ? 'ready' : 'onboarding',
        onboardingUrl: link.url,
        updatedAt: new Date(),
      }, { useAdmin: true }),
      firestorePatchDoc(`users_private/${caller.uid}`, { stripeAccountId: accountId }, { useAdmin: true, fieldPaths: ['stripeAccountId'] }),
    ]).catch(() => null);
  }

  return {
    success: true,
    onboardingUrl: link.url,
    accountId,
    countryCode: jurisdiction.code,
    payoutCurrency: jurisdiction.currency,
  };
}

export async function handleRequestCreatorPayout(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `req_payout:${caller.uid}`, 3, 60, true);
  const [userDoc, privDoc, settingsDoc, balDoc] = await Promise.all([
    firestoreGetDoc(`users/${caller.uid}`, { callerToken: caller.token }),
    firestoreGetDoc(`users_private/${caller.uid}`, { callerToken: caller.token }),
    firestoreGetDoc(`payout_settings/${caller.uid}`, { callerToken: caller.token }),
    firestoreGetDoc(`creator_balances/${caller.uid}`, { callerToken: caller.token }),
  ]);
  if (!userDoc) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  if (!hasCreatorStanding(userDoc)) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Withdrawals are not unlocked for this account yet.');
  }

  const amountMinor = Math.round(Number(body.amountMinor));
  const currency = String(body.currency || 'USD').toUpperCase();
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'amountMinor must be a positive integer.');
  }
  if (currency !== 'USD') {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Unsupported payout currency: ${currency}.`);
  }
  if (amountMinor < MIN_CREATOR_PAYOUT_MINOR) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Minimum payout is ${MIN_CREATOR_PAYOUT_MINOR} minor units.`);
  }
  if (amountMinor > MAX_CREATOR_PAYOUT_MINOR) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Maximum payout is ${MAX_CREATOR_PAYOUT_MINOR} minor units.`);
  }

  if (privDoc?.payoutHold === true) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Payouts are on hold while a payment dispute or refund shortfall is reviewed.');
  }
  const destinationAccountId = String(settingsDoc?.stripeAccountId || privDoc?.stripeAccountId || '');
  if (!destinationAccountId || settingsDoc?.payoutsEnabled !== true || settingsDoc?.status !== 'ready') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Payout onboarding is not complete.');
  }

  const availableMinor = Math.max(0, Math.round(Number(balDoc?.availableMinor) || 0));
  if (availableMinor < amountMinor) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient available creator earnings.');
  }

  const key = safeKey(body.idempotencyKey, `payout_${caller.uid}`);
  const payoutId = `payout_${key}`;
  const existing = await firestoreGetDoc(`creator_payouts/${payoutId}`, { callerToken: caller.token });
  if (existing) {
    if (existing.creatorId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Idempotency key belongs to another creator.');
    }
    return { success: true, payout: { ...existing, id: payoutId, duplicate: true } };
  }

  const payout = {
    creatorId: caller.uid,
    amountMinor,
    currency,
    status: 'pending_review',
    provider: 'stripe',
    destinationAccountId,
    idempotencyKey: key,
    requestedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    schemaVersion: 1,
  };

  // Optimistic concurrency: read the balance and commit the decrement with the
  // document's updateTime as a precondition. A concurrent payout invalidates the
  // precondition, so the second request re-reads and sees the reduced balance
  // instead of overdrawing it. The old read-then-increment did not.
  let committed = false;
  for (let attempt = 0; attempt < 4 && !committed; attempt += 1) {
    const freshBalance = await firestoreGetDoc(`creator_balances/${caller.uid}`, { useAdmin: true });
    const freshAvailable = Math.max(0, Math.round(Number(freshBalance?.availableMinor) || 0));
    if (freshAvailable < amountMinor) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient available creator earnings.');
    }
    const updateTime = String(freshBalance?.__updateTime || '');
    try {
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`creator_balances/${caller.uid}`),
            fields: encodeFirestoreFields({ updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['updatedAt'] },
          updateTransforms: [
            { fieldPath: 'availableMinor', increment: { integerValue: String(-amountMinor) } },
            { fieldPath: 'heldMinor', increment: { integerValue: String(amountMinor) } },
            { fieldPath: 'projectionVersion', increment: { integerValue: '1' } },
          ],
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`creator_payouts/${payoutId}`),
            fields: encodeFirestoreFields(payout),
          },
          currentDocument: { exists: false },
        },
      ]);
      committed = true;
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }

  return {
    success: true,
    payout: {
      ...payout,
      id: payoutId,
      requestedAt: payout.requestedAt.toISOString(),
      createdAt: payout.createdAt.toISOString(),
      updatedAt: payout.updatedAt.toISOString(),
    },
  };
}

export async function handleGetCreatorPayouts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `list_payouts:${caller.uid}`, 30, 60, true);
  const limitNum = Math.min(Math.max(Number(body.limit) || 25, 1), 100);
  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'creator_payouts' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'creatorId' },
        op: 'EQUAL',
        value: { stringValue: caller.uid },
      },
    },
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: limitNum,
  }, { callerToken: caller.token });

  return {
    success: true,
    payouts: docs.map((row) => ({
      id: row.__id,
      ...row,
      requestedAt: toIsoSafe(row.requestedAt),
      createdAt: toIsoSafe(row.createdAt),
    })),
  };
}

export async function handleAdminListCreatorPayouts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  await enforceRateLimit(supabase, `admin_payouts:${caller.uid}`, 30, 60, true);
  const limitNum = Math.min(Math.max(Number(body.limit) || 100, 1), 200);
  const status = String(body.status || 'awaiting');

  const where = status === 'awaiting'
    ? {
        fieldFilter: {
          field: { fieldPath: 'status' },
          op: 'IN',
          value: { arrayValue: { values: [{ stringValue: 'pending' }, { stringValue: 'pending_review' }] } },
        },
      }
    : (status !== 'all'
        ? {
            fieldFilter: {
              field: { fieldPath: 'status' },
              op: 'EQUAL',
              value: { stringValue: status },
            },
          }
        : undefined);

  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'creator_payouts' }],
    ...(where ? { where } : {}),
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: limitNum,
  }, { useAdmin: true });

  return {
    success: true,
    payouts: docs.map((row) => ({
      id: row.__id,
      ...row,
      requestedAt: toIsoSafe(row.requestedAt),
      createdAt: toIsoSafe(row.createdAt),
    })),
  };
}

export async function handleApproveCreatorPayout(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  const payoutId = String(body.payoutId || '').trim();
  if (!payoutId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'payoutId is required.');

  const payout = await firestoreGetDoc(`creator_payouts/${payoutId}`, { useAdmin: true });
  if (!payout) throw new GatewayHttpError(404, 'functions/not-found', 'Payout not found.');
  const creatorId = String(payout.creatorId || '');
  if (creatorId === caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Separation of duties: admins cannot approve or reject their own creator payout.');
  }
  if (payout.status === 'paid') {
    return { success: true, payout: { id: payoutId, ...payout } };
  }
  if (!['pending', 'pending_review', 'processing'].includes(String(payout.status || ''))) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Payout is ${payout.status}.`);
  }
  if (!getStripeSecretKey()) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Stripe is not configured.');
  }

  const docs = await firestoreBatchGetDocs([
    `users_private/${creatorId}`,
    `payout_settings/${creatorId}`,
    `creator_balances/${creatorId}`,
    `creator_tax_profiles/${creatorId}`,
  ], { useAdmin: true });
  const priv = docs[`users_private/${creatorId}`] || {};
  const settings = docs[`payout_settings/${creatorId}`] || {};
  const bal = docs[`creator_balances/${creatorId}`] || {};
  const tax = docs[`creator_tax_profiles/${creatorId}`];

  if (tax && (tax.taxFormStatus === 'rejected' || tax.payoutJurisdictionSupported === false)) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Creator tax profile or payout jurisdiction is not eligible for settlement.');
  }
  if (Number(bal.pendingMinor || 0) < 0 || Number(bal.availableMinor || 0) < 0 || Number(bal.heldMinor || 0) < 0) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Creator ledger anomaly detected (negative balance). Resolve reconciliation before payout.');
  }
  if (priv.payoutHold === true) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This creator has a payout hold while a payment dispute or refund shortfall is reviewed.');
  }
  const destination = String(payout.destinationAccountId || settings.stripeAccountId || priv.stripeAccountId || '');
  if (!destination) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Creator has no connected payout account.');
  }

  const amountMinor = Math.round(Number(payout.amountMinor || 0));
  if (!Number.isInteger(amountMinor) || amountMinor <= 0 || amountMinor > MAX_CREATOR_PAYOUT_MINOR) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Payout amount is invalid. Resolve reconciliation before paying.');
  }
  if (Number(bal.heldMinor || 0) < amountMinor) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      'Creator ledger anomaly: the held amount is smaller than the payout. Resolve reconciliation before paying.',
    );
  }
  const transfer = await stripeRequest<{ id: string }>(
    'POST',
    '/transfers',
    {
      amount: amountMinor,
      currency: String(payout.currency || 'USD').toLowerCase(),
      destination,
      metadata: { payoutId, creatorId },
    },
    `payout_${payoutId}`,
  );

  if (getFirebaseAdminAvailability().configured) {
    try {
      await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`creator_payouts/${payoutId}`),
          fields: encodeFirestoreFields({
            status: 'paid',
            providerTransferId: transfer.id,
            paidAt: new Date(),
            approvedBy: caller.uid,
            updatedAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['status', 'providerTransferId', 'paidAt', 'approvedBy', 'updatedAt'] },
        ...(payout.__updateTime ? { currentDocument: { updateTime: String(payout.__updateTime) } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`creator_balances/${creatorId}`),
          fields: encodeFirestoreFields({ updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['updatedAt'] },
        updateTransforms: [
          { fieldPath: 'heldMinor', increment: { integerValue: String(-amountMinor) } },
          { fieldPath: 'paidMinor', increment: { integerValue: String(amountMinor) } },
          { fieldPath: 'projectionVersion', increment: { integerValue: '1' } },
        ],
        ...(bal.__updateTime ? { currentDocument: { updateTime: String(bal.__updateTime) } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`moderation_logs/payout_paid_${safeKey(payoutId)}`),
          fields: encodeFirestoreFields({
            action: 'creator_payout_paid',
            adminId: caller.uid,
            payoutId,
            creatorId,
            amountMinor,
            currency: String(payout.currency || 'USD'),
            providerTransferId: transfer.id,
            createdAt: new Date(),
          }),
        },
      },
      ]);
    } catch (err) {
      // Another admin may have won the race. The Stripe transfer is idempotent
      // on `payout_<id>`, so returning the paid record is safe; never decrement
      // `heldMinor` twice.
      const fresh = await firestoreGetDoc(`creator_payouts/${payoutId}`, { useAdmin: true }).catch(() => null);
      if (String(fresh?.status || '') === 'paid') {
        return { success: true, payoutId, providerTransferId: String(fresh?.providerTransferId || transfer.id), duplicate: true };
      }
      throw err;
    }
  }

  return { success: true, payoutId, providerTransferId: transfer.id };
}

export async function handleRejectCreatorPayout(
  _supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  const payoutId = String(body.payoutId || '').trim();
  if (!payoutId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'payoutId is required.');
  const reason = cleanText(body.reason || '', 500);

  const payout = await firestoreGetDoc(`creator_payouts/${payoutId}`, { useAdmin: true });
  if (!payout) throw new GatewayHttpError(404, 'functions/not-found', 'Payout not found.');
  const creatorId = String(payout.creatorId || '');
  const bal = await firestoreGetDoc(`creator_balances/${creatorId}`, { useAdmin: true }).catch(() => null);
  if (payout.creatorId === caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Separation of duties: admins cannot approve or reject their own creator payout.');
  }
  if (payout.status === 'rejected') return { success: true, payoutId };
  if (payout.status === 'paid') throw new GatewayHttpError(409, 'functions/failed-precondition', 'A paid payout cannot be rejected.');
  if (!['pending', 'pending_review'].includes(String(payout.status || ''))) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Payout is ${payout.status}.`);
  }

  const amountMinor = Math.round(Number(payout.amountMinor || 0));
  if (!Number.isInteger(amountMinor) || amountMinor <= 0 || amountMinor > MAX_CREATOR_PAYOUT_MINOR) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Payout amount is invalid. Resolve reconciliation before rejecting.');
  }
  if (Number(bal?.heldMinor || 0) < amountMinor) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      'Creator ledger anomaly: the held amount is smaller than the payout. Resolve reconciliation before rejecting.',
    );
  }
  if (getFirebaseAdminAvailability().configured) {
    try {
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`creator_payouts/${payoutId}`),
          fields: encodeFirestoreFields({
            status: 'rejected',
            rejectionReason: reason || null,
            rejectedBy: caller.uid,
            updatedAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['status', 'rejectionReason', 'rejectedBy', 'updatedAt'] },
        ...(payout.__updateTime ? { currentDocument: { updateTime: String(payout.__updateTime) } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`creator_balances/${creatorId}`),
          fields: encodeFirestoreFields({ updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['updatedAt'] },
        updateTransforms: [
          { fieldPath: 'heldMinor', increment: { integerValue: String(-amountMinor) } },
          { fieldPath: 'availableMinor', increment: { integerValue: String(amountMinor) } },
          { fieldPath: 'projectionVersion', increment: { integerValue: '1' } },
        ],
        ...(bal?.__updateTime ? { currentDocument: { updateTime: String(bal.__updateTime) } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`moderation_logs/payout_rej_${safeKey(payoutId)}`),
          fields: encodeFirestoreFields({
            action: 'creator_payout_rejected',
            adminId: caller.uid,
            payoutId,
            creatorId,
            amountMinor,
            reason: reason || null,
            createdAt: new Date(),
          }),
        },
      },
    ]);
    } catch (err) {
      const fresh = await firestoreGetDoc(`creator_payouts/${payoutId}`, { useAdmin: true }).catch(() => null);
      if (String(fresh?.status || '') === 'rejected') return { success: true, payoutId, duplicate: true };
      throw err;
    }
  }

  return { success: true, payoutId };
}

export async function handleUpdateCreatorTaxProfile(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `tax_profile:${caller.uid}`, 10, 60, true);
  if ('ssn' in body || 'tin' in body || 'ein' in body || 'taxId' in body || 'passportNumber' in body) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      'Raw government tax identification numbers are never stored in Arvdoul. Complete tax identity verification directly through Stripe Connect.',
    );
  }
  const countryCode = normalizeCountryCode(body.countryCode || body.taxCountry);
  if (!countryCode) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid 2-letter ISO country code is required.');
  }
  const classification = String(body.classification || '').trim();
  if (!CREATOR_TAX_CLASSIFICATIONS.has(classification)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid creator tax classification is required.');
  }
  const requestedTaxStatus = String(body.taxFormStatus || 'declared').trim();
  if (!TAX_DECLARATION_STATUSES.has(requestedTaxStatus)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid tax declaration status.');
  }
  if (requestedTaxStatus !== 'declared' && requestedTaxStatus !== 'unverified') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Tax verification status is set by the verification provider, not the client.');
  }
  const taxFormStatus = 'declared';
  const legalEntityName = cleanText(body.legalEntityName || '', 120);
  const jurisdiction = validatePayoutJurisdiction(countryCode);

  const profilePatch = {
    userId: caller.uid,
    taxCountry: countryCode,
    classification,
    taxFormStatus,
    legalEntityName,
    payoutJurisdictionSupported: jurisdiction.allowed,
    payoutCurrency: jurisdiction.currency || null,
    jurisdictionGuidance: jurisdiction.guidance || null,
    updatedAt: new Date(),
  };

  if (getFirebaseAdminAvailability().configured) {
    await Promise.all([
      firestorePatchDoc(`creator_tax_profiles/${caller.uid}`, profilePatch, { useAdmin: true }),
      firestorePatchDoc(`payout_settings/${caller.uid}`, {
        countryCode,
        payoutCurrency: jurisdiction.currency || null,
        taxCountry: countryCode,
        taxClassification: classification,
        taxDeclarationStatus: taxFormStatus,
        updatedAt: new Date(),
      }, { useAdmin: true }),
    ]);
  }

  return {
    success: true,
    creatorTaxProfile: {
      ...profilePatch,
      updatedAt: new Date().toISOString(),
    },
    jurisdiction,
  };
}

// ---------------------------------------------------------------------------
// Creator Earnings Ledger & User Billing History
// ---------------------------------------------------------------------------

export async function handleGetCreatorEarningsLedger(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `creator_ledger:${caller.uid}`, 60, 60, true);
  const limitNum = Math.min(Math.max(Number(body.limit) || 50, 1), 100);

  const [ledgerDocs, giftDocs, balanceDoc] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'creator_earnings_ledger' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: limitNum,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'gift_transactions' }],
      where: { fieldFilter: { field: { fieldPath: 'receiverId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: limitNum,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreGetDoc(`creator_balances/${caller.uid}`, { callerToken: caller.token }).catch(() => null),
  ]);

  const ledgerRows = ledgerDocs as unknown as Array<Record<string, unknown>>;
  const giftRows = giftDocs as unknown as Array<Record<string, unknown>>;
  const entries = ledgerRows.map((row) => ({
    id: row.__id,
    ...row,
    amountMinor: Number(row.amountMinor ?? row.amountCents ?? 0),
    amountCents: Number(row.amountMinor ?? row.amountCents ?? 0),
    createdAt: toIsoSafe(row.createdAt),
  }));
  const giftEntries = giftRows.map((g) => ({
    id: `gift_${g.__id}`,
    sourceType: 'gift',
    postId: g.postId || null,
    coinsEquivalent: Number(g.value || 0),
    amountMinor: Number(g.creatorEarningsMinor || 0),
    amountCents: Number(g.creatorEarningsMinor || 0),
    currency: g.currency || 'USD',
    status: g.financialStatus || 'settled',
    createdAt: toIsoSafe(g.createdAt),
  }));

  const bal = balanceDoc || {};
  return {
    success: true,
    summary: {
      totalGiftCoins: giftRows.reduce((acc, g) => acc + (Number(g.value) || 0), 0),
      totalCashCents: ledgerRows.reduce((acc, r) => acc + (Number(r.amountCents ?? r.amountMinor) || 0), 0),
      totalPaidCents: Math.max(0, Number(bal.paidMinor) || 0),
      pendingMinor: Math.max(0, Number(bal.pendingMinor) || 0),
      availableMinor: Math.max(0, Number(bal.availableMinor) || 0),
      heldMinor: Math.max(0, Number(bal.heldMinor) || 0),
      lifetimeEarnedMinor: Math.max(0, Number(bal.lifetimeEarnedMinor) || 0),
      currency: String(bal.currency || 'USD'),
    },
    entries: [...entries, ...giftEntries]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, limitNum),
  };
}

export async function handleGetUserBillingHistory(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `billing_hist:${caller.uid}`, 30, 60, true);
  const [
    batchDocs,
    allocDocs,
    orderDocs,
    orderDocsLegacy,
    videoPurchases,
    eventTickets,
    marketOrders,
  ] = await Promise.all([
    firestoreBatchGetDocs([
      `users_private/${caller.uid}`,
      `users/${caller.uid}`,
      `subscriptions/${caller.uid}`,
      `creator_tax_profiles/${caller.uid}`,
    ], { callerToken: caller.token }),
    firestoreRunQuery('', {
      from: [{ collectionId: 'coin_allocations' }],
      where: { fieldFilter: { field: { fieldPath: 'uid' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 200,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'payment_orders' }],
      where: { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
    // Legacy Firebase writers stamped `uid`; keep those orders visible.
    firestoreRunQuery('', {
      from: [{ collectionId: 'payment_orders' }],
      where: { fieldFilter: { field: { fieldPath: 'uid' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'video_purchases' }],
      where: { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'event_tickets' }],
      where: { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'orders' }],
      where: { fieldFilter: { field: { fieldPath: 'buyerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
  ]);

  const priv = batchDocs[`users_private/${caller.uid}`] || {};
  const pub = batchDocs[`users/${caller.uid}`] || {};
  const subData = batchDocs[`subscriptions/${caller.uid}`];
  const taxData = batchDocs[`creator_tax_profiles/${caller.uid}`];

  const { data: walletRow } = await supabase
    .from('wallet_balances')
    .select('available_minor')
    .eq('firebase_uid', caller.uid)
    .eq('currency', 'COIN')
    .maybeSingle();

  const rawCoins = walletRow?.available_minor != null
    ? Number(walletRow.available_minor)
    : (priv.coins !== undefined ? Number(priv.coins) : Number(pub.coins || 0));
  const rawLocked = priv.lockedCoins !== undefined ? Number(priv.lockedCoins) : Number(pub.lockedCoins || 0);
  const totalCoins = Math.max(0, Math.round(rawCoins || 0));
  const lockedCoins = Math.max(0, Math.round(rawLocked || 0));
  const spendableCoins = Math.max(0, totalCoins - lockedCoins);

  let purchasedAllocatedCoins = 0;
  let purchasedRemainingValueMinor = 0;
  for (const row of allocDocs) {
    const rem = Math.max(0, Math.round(Number(row.remainingCoins) || 0));
    if (rem <= 0) continue;
    purchasedAllocatedCoins += rem;
    purchasedRemainingValueMinor += Math.max(0, Math.round(Number(row.remainingValueMinor) || 0));
  }

  const orderById = new Map<string, Record<string, unknown>>();
  for (const row of [...orderDocs, ...orderDocsLegacy]) {
    const id = row?.__id ? String(row.__id) : '';
    if (id && !orderById.has(id)) orderById.set(id, row);
  }
  const paymentOrders = [...orderById.values()].map((row) => ({
    id: row.__id,
    productId: row.productId || null,
    productType: row.productType || 'coin_package',
    provider: row.provider || 'stripe',
    storefront: row.storefront || 'web',
    currency: String(row.currency || 'USD').toUpperCase(),
    amountMinor: Math.max(0, Math.round(Number(row.amountMinor) || 0)),
    taxMinor: Math.max(0, Math.round(Number(row.taxMinor) || 0)),
    feeMinor: Math.max(0, Math.round(Number(row.feeMinor) || 0)),
    netSettledMinor: Math.max(0, Math.round(Number(row.netSettledMinor) || 0)),
    status: row.status || 'unknown',
    createdAt: toIsoSafe(row.createdAt),
    verifiedAt: toIsoSafe(row.verifiedAt),
  })).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 30);

  // Subscription grants are recorded as `payment_orders` rows under the
  // invoice id. The wallet rendered an empty "Membership invoices" list while
  // the real invoices sat in `paymentOrders`, so derive the list from them.
  const subscriptionInvoices = paymentOrders
    .filter((order) => order.productType === 'subscription_grant')
    .map((order) => ({
      id: order.id,
      invoiceId: order.id,
      tier: String(order.productId || '').replace(/^sub_/, '') || null,
      billingReason: 'subscription_cycle',
      grossCents: order.amountMinor,
      taxCents: order.taxMinor,
      currency: order.currency,
      status: order.status,
      createdAt: order.createdAt,
    }));

  const contentPurchases = [
    ...videoPurchases.map((row) => ({
      id: row.__id,
      kind: 'spark',
      title: row.title || 'Paid Spark',
      amountCoins: Math.max(0, Math.round(Number(row.price) || 0)),
      status: 'unlocked',
      createdAt: toIsoSafe(row.createdAt),
      href: row.videoId || row.postId ? `/sparks/${row.videoId || row.postId}` : null,
    })),
    ...eventTickets.map((row) => ({
      id: row.__id,
      kind: 'event_ticket',
      title: row.eventTitle || 'Event ticket',
      amountCoins: Math.max(0, Math.round(Number(row.coinsPaid) || 0)),
      status: row.status || 'active',
      createdAt: toIsoSafe(row.createdAt),
      href: row.eventId ? `/event/${row.eventId}` : null,
    })),
    ...marketOrders.map((row) => ({
      id: row.__id,
      kind: 'marketplace',
      title: row.productTitle || 'Marketplace purchase',
      amountCoins: Math.max(0, Math.round(Number(row.amountPaidCoins) || 0)),
      status: row.status || 'Completed',
      createdAt: toIsoSafe(row.purchasedAt || row.createdAt),
      href: '/marketplace',
    })),
  ].filter((r) => r.id).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 30);

  return {
    success: true,
    walletBreakdown: {
      totalCoins,
      lockedCoins,
      spendableCoins,
      purchasedAllocatedCoins,
      purchasedRemainingValueMinor,
      promotionalOrUnallocatedCoins: Math.max(0, totalCoins - purchasedAllocatedCoins),
    },
    subscription: subData
      ? {
          status: subData.status || 'inactive',
          tier: subData.tier || null,
          cancelAtPeriodEnd: Boolean(subData.cancelAtPeriodEnd),
          currentPeriodEnd: toIsoSafe(subData.currentPeriodEnd),
          lastFailedInvoice: subData.lastFailedInvoice || null,
          lastPaymentFailedAt: toIsoSafe(subData.lastPaymentFailedAt),
        }
      : null,
    paymentOrders,
    subscriptionInvoices,
    contentPurchases,
    creatorTaxProfile: taxData
      ? {
          taxCountry: taxData.taxCountry || null,
          classification: taxData.classification || null,
          taxFormStatus: taxData.taxFormStatus || 'unverified',
          legalEntityName: taxData.legalEntityName || '',
          payoutJurisdictionSupported: Boolean(taxData.payoutJurisdictionSupported),
          payoutCurrency: taxData.payoutCurrency || null,
          updatedAt: toIsoSafe(taxData.updatedAt),
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Affiliates & Promo Codes
// ---------------------------------------------------------------------------

export async function handleCreateAffiliateLink(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `aff_link:${caller.uid}`, 20, 60, true);
  const userDoc = await firestoreGetDoc(`users/${caller.uid}`, { callerToken: caller.token });
  if (!userDoc) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  if (!hasCreatorStanding(userDoc)) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Creator standing is required for this feature.');
  }

  const destinationUrl = typeof body.destinationUrl === 'string' ? body.destinationUrl.trim() : '';
  if (!/^https?:\/\//i.test(destinationUrl)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid http(s) destinationUrl is required.');
  }
  const linkId = `aff_${crypto.randomUUID()}`;
  const commissionRatePct = Math.max(0, Math.min(Number(body.commissionRatePct) || 10, 80));

  await firestorePatchDoc(`affiliate_links/${linkId}`, {
    creatorId: caller.uid,
    postId: body.postId ? String(body.postId).slice(0, 128) : null,
    label: cleanText(body.label || 'Featured product', 160) || 'Featured product',
    destinationUrl: destinationUrl.slice(0, 1000),
    commissionRatePct,
    clicks: 0,
    conversions: 0,
    createdAt: new Date(),
  }, { useAdmin: true });

  return { success: true, linkId };
}

export async function handleCreatePromoCode(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `promo_code:${caller.uid}`, 20, 60, true);
  const userDoc = await firestoreGetDoc(`users/${caller.uid}`, { callerToken: caller.token });
  if (!userDoc) throw new GatewayHttpError(404, 'functions/not-found', 'User not found.');
  if (!hasCreatorStanding(userDoc)) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Creator standing is required for this feature.');
  }

  const cleanCode = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 48);
  if (!cleanCode) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid promo code is required.');
  }
  const promoId = `promo_${crypto.randomUUID()}`;
  await firestorePatchDoc(`promo_codes/${promoId}`, {
    creatorId: caller.uid,
    code: cleanCode,
    discountText: cleanText(body.discountText || '', 120),
    expiresAt: body.expiresAt ? String(body.expiresAt).slice(0, 40) : null,
    redemptions: 0,
    createdAt: new Date(),
  }, { useAdmin: true });

  return { success: true, promoId, code: cleanCode };
}

export async function handleListCreatorAffiliateAssets(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `list_aff:${caller.uid}`, 60, 60, true);
  const [linksDocs, codesDocs] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'affiliate_links' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'promo_codes' }],
      where: { fieldFilter: { field: { fieldPath: 'creatorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 30,
    }, { callerToken: caller.token }).catch(() => []),
  ]);

  return {
    success: true,
    affiliateLinks: linksDocs.map((d) => ({ id: d.__id, ...d, createdAt: toIsoSafe(d.createdAt) })),
    promoCodes: codesDocs.map((d) => ({ id: d.__id, ...d, createdAt: toIsoSafe(d.createdAt) })),
  };
}

export async function handleTrackAffiliateConversion(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `aff_track:${caller.uid}`, 60, 60, true);
  const linkId = String(body.linkId || '').trim().slice(0, 128);
  const eventType = String(body.eventType || 'click').trim();
  if (!linkId || (eventType !== 'click' && eventType !== 'conversion')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid linkId and eventType required.');
  }

  const linkData = await firestoreGetDoc(`affiliate_links/${linkId}`, { callerToken: caller.token });
  if (!linkData) throw new GatewayHttpError(404, 'functions/not-found', 'Affiliate link not found.');
  if (linkData.isActive === false || linkData.isDeleted === true) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Affiliate link is inactive.');
  }
  if (linkData.creatorId && linkData.creatorId === caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot track affiliate events on your own link.');
  }

  const dateKey = new Date().toISOString().slice(0, 10);
  const safeSlug = linkId.replace(/[^A-Za-z0-9_-]/g, '_');
  const eventDocId = `${caller.uid}_${safeSlug}_${eventType}_${dateKey}`.slice(0, 180);
  const existingEvent = await firestoreGetDoc(`affiliate_events/${eventDocId}`, { callerToken: caller.token });
  if (existingEvent) {
    return { success: true, linkId, eventType, deduplicated: true };
  }

  if (getFirebaseAdminAvailability().configured) {
    await commitDedupedWrite(`affiliate_events/${eventDocId}`, [
      {
        update: {
          name: fullFirestoreDocResourceName(`affiliate_events/${eventDocId}`),
          fields: encodeFirestoreFields({
            linkId,
            creatorId: linkData.creatorId || null,
            viewerId: caller.uid,
            eventType,
            dateKey,
            createdAt: new Date(),
            expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          }),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`affiliate_links/${linkId}`),
          fields: encodeFirestoreFields({ updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['updatedAt'] },
        updateTransforms: [
          { fieldPath: eventType === 'conversion' ? 'conversions' : 'clicks', increment: { integerValue: '1' } },
        ],
      },
    ]);
  }

  return { success: true, linkId, eventType, deduplicated: false };
}

// ---------------------------------------------------------------------------
// Legacy / Shared Ad Serving, Rewarded Video (Non-Coin), Impressions, Reports & Sponsored Search
// ---------------------------------------------------------------------------

export async function handleGetAd(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `get_ad:${caller.uid}`, 30, 60, true);
  const placement = String(body.placement || '').trim();
  if (!placement) throw new GatewayHttpError(400, 'functions/invalid-argument', 'placement is required.');
  const adContext = (body.context && typeof body.context === 'object' ? body.context : {}) as Record<string, unknown>;
  const requestedAdId = typeof adContext.adId === 'string' ? adContext.adId.trim() : '';
  const nowMs = Date.now();

  if (requestedAdId) {
    const specific = await firestoreGetDoc(`ads/${requestedAdId}`, { callerToken: caller.token });
    const specificAdvertiser = String(specific?.advertiserId || specific?.ownerId || specific?.userId || '');
    const specificBlocked = specificAdvertiser
      ? await checkBlockedPairServer(caller.uid, specificAdvertiser, caller.token).catch(() => false)
      : false;
    if (specific && specific.active === true && !specificBlocked) {
      const startMs = toEpochMsSafe(specific.startDate);
      const endMs = toEpochMsSafe(specific.endDate);
      if ((!startMs || startMs <= nowMs) && (!endMs || endMs >= nowMs)) {
        return {
          success: true,
          ad: {
            id: specific.__id || requestedAdId,
            type: specific.type,
            media: specific.media,
            link: specific.link,
            title: specific.title,
            cta: specific.cta,
            advertiserId: specific.advertiserId,
          },
          cacheTTL: 300,
        };
      }
    }
  }

  const docs = await firestoreRunQuery('', {
    from: [{ collectionId: 'ads' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'active' }, op: 'EQUAL', value: { booleanValue: true } } },
          { fieldFilter: { field: { fieldPath: 'placements' }, op: 'ARRAY_CONTAINS', value: { stringValue: placement } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'priority' }, direction: 'DESCENDING' }],
    limit: 5,
  }, { callerToken: caller.token }).catch(() => []);

  let eligible: Record<string, unknown> | null = null;
  for (const candidate of docs) {
    const startMs = toEpochMsSafe(candidate.startDate);
    const endMs = toEpochMsSafe(candidate.endDate);
    if ((startMs && startMs > nowMs) || (endMs && endMs < nowMs)) continue;
    const advertiser = String(candidate.advertiserId || candidate.ownerId || candidate.userId || '');
    if (advertiser && await checkBlockedPairServer(caller.uid, advertiser, caller.token).catch(() => false)) continue;
    eligible = candidate;
    break;
  }

  if (!eligible) return { success: true, ad: null, cacheTTL: 300 };
  return {
    success: true,
    ad: {
      id: eligible.__id,
      type: eligible.type,
      media: eligible.media,
      link: eligible.link,
      title: eligible.title,
      cta: eligible.cta,
      advertiserId: eligible.advertiserId,
    },
    cacheTTL: 300,
  };
}

export async function handleWatchAd(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `watch_ad:${caller.uid}`, 20, 60, true);
  await enforceRateLimit(supabase, `watch_ad_daily:${caller.uid}:${new Date().toISOString().slice(0, 10)}`, MAX_ADS_PER_USER_PER_DAY, 86400, true);

  const placement = String(body.placement || '').trim();
  const adId = String(body.adId || '').trim();
  const seconds = Number(body.watchDurationSeconds);
  if (!adId || !placement) throw new GatewayHttpError(400, 'functions/invalid-argument', 'adId and placement are required.');
  if (!Number.isFinite(seconds) || seconds < 5) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'watchDurationSeconds must be >= 5.');
  }

  const ad = await firestoreGetDoc(`ads/${adId}`, { callerToken: caller.token });
  const nowMs = Date.now();
  const startMs = toEpochMsSafe(ad?.startDate);
  const endMs = toEpochMsSafe(ad?.endDate);
  if (!ad || ad.active !== true || (startMs && startMs > nowMs) || (endMs && endMs < nowMs)) {
    throw new GatewayHttpError(404, 'functions/not-found', 'Ad campaign not found or inactive.');
  }

  const key = safeKey(body.idempotencyKey, `watch_${caller.uid}_${adId}`);
  const maxWatchSeconds = Math.max(
    5,
    Math.min(120, Number(ad.durationSeconds || ad.duration || 0) || 120),
  );
  const verifiedWatchSeconds = Math.min(seconds, maxWatchSeconds);

  if (getFirebaseAdminAvailability().configured) {
    // A rewarded view is not a delivery charge. `recordAdDeliveryEvent` is the
    // only writer that prices an event and debits the advertiser's prepaid
    // account in one transaction; incrementing `spentCents` here billed a
    // campaign without moving the balance it is supposed to come from.
    await commitDedupedWrite(`ad_impressions/watch_${key}`, [{
      update: {
        name: fullFirestoreDocResourceName(`ad_impressions/watch_${key}`),
        fields: encodeFirestoreFields({
          userId: caller.uid,
          adId,
          placement,
          watchDurationSeconds: verifiedWatchSeconds,
          rewardCoins: 0,
          xpAwarded: 0,
          createdAt: new Date(),
          expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        }),
      },
      currentDocument: { exists: false },
    }]);
  }

  return { success: true, coinsAdded: 0, rewardCoins: 0, xpAwarded: 0, rewardType: 'none' };
}

export async function handleRecordAdImpression(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ad_imp:${caller.uid}`, 60, 60, true);
  const adId = String(body.adId || '').trim().slice(0, 128);
  const placement = String(body.placement || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
  if (!adId || !placement) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'adId and placement required.');
  }

  const [batchDocs, campaignRes] = await Promise.all([
    firestoreBatchGetDocs([`ads/${adId}`, `ad_campaigns/${adId}`, `stories/${adId}`], { callerToken: caller.token }),
    supabase.from('ad_campaigns').select('id, owner_uid, status').eq('id', adId).maybeSingle(),
  ]);

  const adDoc = batchDocs[`ads/${adId}`];
  const fsCampaignDoc = batchDocs[`ad_campaigns/${adId}`];
  const storyDoc = batchDocs[`stories/${adId}`];
  const pgCampaign = campaignRes?.data as Record<string, unknown> | null;

  let ownerId: string | null = null;
  if (pgCampaign) {
    if (pgCampaign.status !== 'active') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Ad campaign is not active.');
    }
    ownerId = String(pgCampaign.owner_uid || '');
  } else if (fsCampaignDoc) {
    if (fsCampaignDoc.status !== 'active' && fsCampaignDoc.reviewStatus !== 'approved') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Ad campaign is not active.');
    }
    ownerId = String(fsCampaignDoc.advertiserId || fsCampaignDoc.userId || '');
  } else if (adDoc) {
    if (adDoc.isDeleted === true || adDoc.status === 'ended' || adDoc.status === 'rejected') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Ad is not active.');
    }
    ownerId = String(adDoc.advertiserId || adDoc.ownerId || adDoc.userId || '');
  } else if (storyDoc && storyDoc.isSponsored === true) {
    ownerId = String(storyDoc.userId || storyDoc.authorId || '');
  } else {
    throw new GatewayHttpError(404, 'functions/not-found', 'Ad creative not found.');
  }

  if (ownerId && ownerId === caller.uid) {
    return { success: true, deduplicated: true, skippedSelfImpression: true };
  }

  const dateKey = new Date().toISOString().slice(0, 10);
  const safeAdSlug = adId.replace(/[^A-Za-z0-9_-]/g, '_');
  const dedupeId = `${caller.uid}_${safeAdSlug}_${placement}_${dateKey}`.slice(0, 180);
  const existing = await firestoreGetDoc(`ad_impressions/${dedupeId}`, { callerToken: caller.token });
  if (existing) {
    return { success: true, deduplicated: true };
  }

  if (getFirebaseAdminAvailability().configured) {
    const shardId = Math.floor(Math.random() * 10);
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`ad_impressions/${dedupeId}`),
          fields: encodeFirestoreFields({
            adId,
            userId: caller.uid,
            placement,
            dateKey,
            timestamp: new Date(),
            expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          }),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`ad_stats/${adId}/shards/${shardId}`),
          fields: encodeFirestoreFields({ updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['updatedAt'] },
        updateTransforms: [{ fieldPath: 'impressions', increment: { integerValue: '1' } }],
      },
    ]);
  }

  return { success: true, deduplicated: false };
}

export async function handleReportAd(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `report_ad:${caller.uid}`, 10, 60, true);
  const adId = String(body.adId || '').trim();
  if (!adId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'adId is required.');
  const cleanedReason = cleanText(body.reason || 'unspecified', 300) || 'unspecified';
  const details = cleanText(body.details || '', 1000);

  const reportPath = `ad_reports/${caller.uid}_${adId}`;
  const existing = await firestoreGetDoc(reportPath, { callerToken: caller.token });
  if (existing) {
    throw new GatewayHttpError(409, 'functions/already-exists', 'You have already reported this ad.');
  }

  const docs = await firestoreBatchGetDocs([`users/${caller.uid}`, `ads/${adId}`], { callerToken: caller.token });
  const reporter = docs[`users/${caller.uid}`] || {};
  const ad = docs[`ads/${adId}`] || {};

  if (getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(reportPath, {
      adId,
      reporterId: caller.uid,
      reporterName: reporter.username || reporter.displayName || null,
      reason: cleanedReason,
      details,
      content: ad.title || ad.brandName || '',
      status: 'pending',
      priority: 'normal',
      createdAt: new Date(),
      resolvedAt: null,
      resolvedBy: null,
    }, { useAdmin: true });
  }

  return { success: true, adId };
}

export async function handleGetSponsoredSearchResult(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `sponsored_search:${caller.uid}`, 30, 60, true);
  const query = typeof body.query === 'string' ? body.query.trim() : '';
  if (!query) throw new GatewayHttpError(400, 'functions/invalid-argument', 'query must be a string.');

  const [userDoc, outBlocks, inBlocks, adsDocs] = await Promise.all([
    firestoreGetDoc(`users/${caller.uid}`, { callerToken: caller.token }).catch(() => null),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 500,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
      limit: 500,
    }, { callerToken: caller.token }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'ads' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'placements' }, op: 'ARRAY_CONTAINS', value: { stringValue: 'search' } } },
            { fieldFilter: { field: { fieldPath: 'active' }, op: 'EQUAL', value: { booleanValue: true } } },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: 'priority' }, direction: 'DESCENDING' }],
      limit: 20,
    }, { callerToken: caller.token }).catch(() => []),
  ]);

  const blockedAdvertisers = new Set<string>();
  for (const b of outBlocks) {
    if (typeof b.blockedId === 'string') blockedAdvertisers.add(b.blockedId);
  }
  for (const b of inBlocks) {
    if (typeof b.blockerId === 'string') blockedAdvertisers.add(b.blockerId);
  }

  let bestAd: Record<string, unknown> | null = null;
  let bestScore = -1;
  const queryLower = query.toLowerCase();
  const nowMs = Date.now();
  const userAge = Number(userDoc?.age || 0);
  const userCountry = typeof userDoc?.country === 'string' ? userDoc.country : '';

  for (const ad of adsDocs) {
    const advId = typeof ad.advertiserId === 'string' ? ad.advertiserId : '';
    if (advId && blockedAdvertisers.has(advId)) continue;
    if (Number(ad.budgetCents || 0) > 0 && Number(ad.spentCents || 0) >= Number(ad.budgetCents)) continue;
    if (Number(ad.dailyBudgetCents || 0) > 0 && Number(ad.dailySpentCents || 0) >= Number(ad.dailyBudgetCents)) continue;
    const startMs = toEpochMsSafe(ad.startDate);
    const endMs = toEpochMsSafe(ad.endDate);
    if ((startMs && startMs > nowMs) || (endMs && endMs < nowMs)) continue;
    if (ad.targetAgeMin && userAge < Number(ad.targetAgeMin)) continue;
    if (ad.targetAgeMax && userAge > Number(ad.targetAgeMax)) continue;
    if (ad.targetCountry && userCountry && ad.targetCountry !== userCountry) continue;

    const keywords = Array.isArray(ad.keywords) ? ad.keywords.map((kw) => String(kw).toLowerCase()) : [];
    const matchCount = keywords.filter((kw) => kw && queryLower.includes(kw)).length;
    const relevance = matchCount > 0 ? matchCount : 0.5;
    const score = relevance + (Number(ad.priority) || 0) * 0.1;
    if (score > bestScore) {
      bestScore = score;
      bestAd = ad;
    }
  }

  if (!bestAd) return { sponsoredResult: null };

  if (getFirebaseAdminAvailability().configured) {
    const impId = `search_${caller.uid}_${String(bestAd.__id)}_${Date.now()}`;
    await firestorePatchDoc(`ad_impressions/${impId}`, {
      adId: String(bestAd.__id),
      userId: caller.uid,
      placement: 'search',
      query: query.slice(0, 120),
      timestamp: new Date(),
      expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    }, { useAdmin: true }).catch(() => null);
  }

  return {
    sponsoredResult: {
      type: String(bestAd.adType || 'post'),
      id: String(bestAd.__id),
      data: {
        title: bestAd.title || '',
        description: bestAd.description || '',
        imageUrl: bestAd.mediaUrl || bestAd.imageUrl || null,
        link: bestAd.url || bestAd.link || null,
      },
    },
  };
}
