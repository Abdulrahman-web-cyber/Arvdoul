// supabase/functions/_shared/stripeAndMonetization.ts
//
// Authoritative Stripe Payments, Subscriptions, Creator Cash Earnings,
// Stripe Connect Express Payouts, Tax Declarations, Affiliates, Ad Delivery,
// Pay-Per-View, Marketplace & Platform Profitability Engine for `commerce-gateway`.
//
// Single-source-of-truth pricing & unit economics synchronized with
// `src/shared/levelConfig.cjs` and `src/shared/jurisdictionCatalog.cjs`.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

// ---------------------------------------------------------------------------
// Canonical Economics & Catalog Constants (synced with src/shared/levelConfig.cjs)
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
export const CREATOR_SHARE_RATE = 0.8;
export const CREATOR_PAYOUT_CURRENCIES = ['USD'];
export const MIN_CREATOR_PAYOUT_MINOR = 1000; // $10.00
export const MAX_CREATOR_PAYOUT_MINOR = 500000; // $5,000.00
export const CREATOR_PAYOUT_HOLD_DAYS = 7;
export const EXTENDED_CREATOR_HOLD_DAYS = 14;
export const HIGH_VALUE_CREATOR_TX_MINOR = 25000;
export const STRIPE_PERCENT_BPS = 290;
export const STRIPE_FIXED_FEE_CENTS = 30;
export const PLATFORM_RESERVE_BPS = 600;
export const MIN_AD_IMPRESSION_CENTS = 3;
export const MAX_ADS_PER_USER_PER_DAY = 10;

// Synced with src/shared/jurisdictionCatalog.cjs
const STRIPE_CONNECT_SUPPORTED_COUNTRIES: Record<string, { code: string; name: string; currency: string; railsLabel: string }> = {
  US: { code: 'US', name: 'United States', currency: 'USD', railsLabel: 'ACH / Instant Debit' },
  GB: { code: 'GB', name: 'United Kingdom', currency: 'GBP', railsLabel: 'Faster Payments / BACS' },
  CA: { code: 'CA', name: 'Canada', currency: 'CAD', railsLabel: 'EFT / Interac' },
  AU: { code: 'AU', name: 'Australia', currency: 'AUD', railsLabel: 'BECS Direct Credit' },
  DE: { code: 'DE', name: 'Germany', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  FR: { code: 'FR', name: 'France', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  IE: { code: 'IE', name: 'Ireland', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  NL: { code: 'NL', name: 'Netherlands', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  ES: { code: 'ES', name: 'Spain', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  IT: { code: 'IT', name: 'Italy', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  SE: { code: 'SE', name: 'Sweden', currency: 'SEK', railsLabel: 'Bankgirot / SEPA' },
  DK: { code: 'DK', name: 'Denmark', currency: 'DKK', railsLabel: 'NemKonto / SEPA' },
  NO: { code: 'NO', name: 'Norway', currency: 'NOK', railsLabel: 'NICS Bank Transfer' },
  CH: { code: 'CH', name: 'Switzerland', currency: 'CHF', railsLabel: 'SIC Bank Transfer' },
  AT: { code: 'AT', name: 'Austria', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  BE: { code: 'BE', name: 'Belgium', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  FI: { code: 'FI', name: 'Finland', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  PT: { code: 'PT', name: 'Portugal', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  PL: { code: 'PL', name: 'Poland', currency: 'PLN', railsLabel: 'Elixir / SEPA' },
  CZ: { code: 'CZ', name: 'Czech Republic', currency: 'CZK', railsLabel: 'CERTIS Bank Transfer' },
  LU: { code: 'LU', name: 'Luxembourg', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  GR: { code: 'GR', name: 'Greece', currency: 'EUR', railsLabel: 'SEPA Credit Transfer' },
  SG: { code: 'SG', name: 'Singapore', currency: 'SGD', railsLabel: 'FAST / GIRO' },
  JP: { code: 'JP', name: 'Japan', currency: 'JPY', railsLabel: 'Zengin Bank Transfer' },
  NZ: { code: 'NZ', name: 'New Zealand', currency: 'NZD', railsLabel: 'BECS Direct Credit' },
  MX: { code: 'MX', name: 'Mexico', currency: 'MXN', railsLabel: 'SPEI / CLABE' },
  BR: { code: 'BR', name: 'Brazil', currency: 'BRL', railsLabel: 'TED / PIX Bank Settlement' },
  AE: { code: 'AE', name: 'United Arab Emirates', currency: 'AED', railsLabel: 'UAEFTS Bank Transfer' },
  HK: { code: 'HK', name: 'Hong Kong', currency: 'HKD', railsLabel: 'HKICL / FPS' },
  MY: { code: 'MY', name: 'Malaysia', currency: 'MYR', railsLabel: 'IBG / DuitNow' },
  TH: { code: 'TH', name: 'Thailand', currency: 'THB', railsLabel: 'BAHTNET / Bank Transfer' },
};

const VALID_TAX_CLASSIFICATIONS = new Set([
  'individual_us',
  'business_us',
  'non_us_individual',
  'non_us_entity',
]);

const VALID_TAX_STATUSES = new Set([
  'unverified',
  'declared',
  'w9_confirmed',
  'w8ben_confirmed',
]);

function safeKey(raw: unknown, prefix = 'key'): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${prefix}_${crypto.randomUUID()}`;
}

function asMinor(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function estimateStripeFeeCents(grossUsdCents: number): number {
  const gross = asMinor(grossUsdCents);
  if (gross <= 0) return 0;
  return Math.ceil((gross * STRIPE_PERCENT_BPS) / 10000) + STRIPE_FIXED_FEE_CENTS;
}

export function computeCashEconomics(params: {
  grossUsdCents: number;
  coinsLiabilityCents?: number;
  extraCostCents?: number;
  feeCentsOverride?: number | null;
}) {
  const gross = asMinor(params.grossUsdCents);
  const stripeFeeCents = params.feeCentsOverride != null
    ? asMinor(params.feeCentsOverride)
    : estimateStripeFeeCents(gross);
  const reserveCents = gross > 0 ? Math.ceil((gross * PLATFORM_RESERVE_BPS) / 10000) : 0;
  const coinsLiabilityCents = asMinor(params.coinsLiabilityCents ?? 0);
  const extraCostCents = asMinor(params.extraCostCents ?? 0);
  const netRevenueCents = gross - stripeFeeCents;
  const netProfitCents = netRevenueCents - reserveCents - coinsLiabilityCents - extraCostCents;
  const marginBps = gross > 0 ? Math.round((netProfitCents * 10000) / gross) : 0;
  return {
    grossUsdCents: gross,
    stripeFeeCents,
    reserveCents,
    coinsLiabilityCents,
    extraCostCents,
    netRevenueCents,
    netProfitCents,
    marginBps,
  };
}

export function computeAllocationEligibleNetMinor(grossUsdCents: number): number {
  const econ = computeCashEconomics({ grossUsdCents, coinsLiabilityCents: 0 });
  return Math.max(0, econ.grossUsdCents - econ.stripeFeeCents - econ.reserveCents);
}

export function resolveSubscriptionEntitlement(sub: Record<string, unknown> | null, nowMs = Date.now()) {
  if (!sub || typeof sub !== 'object') {
    return { active: false, status: 'none', tier: null, inGracePeriod: false, gracePeriodEndsAtMs: null };
  }
  const status = String(sub.status || 'none').toLowerCase();
  const tier = typeof sub.tier === 'string' ? sub.tier : null;
  const periodEndMs = sub.current_period_end ? Date.parse(String(sub.current_period_end)) : 0;

  if (status === 'active' || status === 'trialing') {
    const active = !Number.isFinite(periodEndMs) || periodEndMs === 0 || periodEndMs > nowMs;
    return { active, status, tier: active ? tier : null, inGracePeriod: false, gracePeriodEndsAtMs: null };
  }

  if (status === 'past_due') {
    const explicitGraceMs = sub.grace_period_ends_at ? Date.parse(String(sub.grace_period_ends_at)) : 0;
    const failedAtMs = sub.last_payment_failed_at ? Date.parse(String(sub.last_payment_failed_at)) : 0;
    const gracePeriodEndsAtMs = Number.isFinite(explicitGraceMs) && explicitGraceMs > 0
      ? explicitGraceMs
      : (Number.isFinite(failedAtMs) && failedAtMs > 0 ? failedAtMs + SUBSCRIPTION_GRACE_PERIOD_MS : 0);
    const inGracePeriod = gracePeriodEndsAtMs > nowMs;
    return {
      active: inGracePeriod,
      status,
      tier: inGracePeriod ? tier : null,
      inGracePeriod,
      gracePeriodEndsAtMs: gracePeriodEndsAtMs || null,
    };
  }

  return { active: false, status, tier: null, inGracePeriod: false, gracePeriodEndsAtMs: null };
}

export function validatePayoutJurisdiction(countryCode: unknown) {
  const code = String(countryCode || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) {
    return {
      allowed: false,
      code: '',
      name: 'Unknown',
      currency: null,
      railsLabel: null,
      reason: 'A valid 2-letter ISO country code is required.',
      guidance: 'Select your country of legal tax residence.',
    };
  }
  const supported = STRIPE_CONNECT_SUPPORTED_COUNTRIES[code];
  if (supported) {
    return {
      allowed: true,
      ...supported,
      reason: null,
      guidance: `Supported via Stripe Connect Express (${supported.currency} · ${supported.railsLabel}).`,
    };
  }
  return {
    allowed: false,
    code,
    name: code,
    currency: null,
    railsLabel: null,
    reason: `Stripe Connect Express payouts are not currently enabled for country code ${code}.`,
    guidance: 'Earnings remain safely reserved in your creator balance until regional payout rails open.',
  };
}

function sanitizePayoutReturnUrl(rawUrl: unknown): string {
  const fallback = 'https://arvdoul.app/payouts';
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return fallback;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const isLocal = (host === 'localhost' || host === '127.0.0.1') && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
    const isTrusted = parsed.protocol === 'https:' && (
      host === 'arvdoul.app'
      || host.endsWith('.arvdoul.app')
      || host.endsWith('.web.app')
      || host.endsWith('.firebaseapp.com')
      || /^ais-(?:dev|pre)-[a-z0-9-]+-\d+\.europe-west2\.run\.app$/.test(host)
    );
    return (isLocal || isTrusted) ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Stripe HTTP REST Client (Zero Node SDK dependency inside Deno Edge)
// ---------------------------------------------------------------------------
function getStripeSecretKey(): string {
  return String(Deno.env.get('STRIPE_SECRET_KEY') || '').trim();
}

function appendFormValue(params: URLSearchParams, prefix: string, value: unknown) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => appendFormValue(params, `${prefix}[${idx}]`, item));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      appendFormValue(params, `${prefix}[${k}]`, v);
    }
    return;
  }
  params.append(prefix, String(value));
}

async function stripeRequest<T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  path: string,
  payload?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<T> {
  const secretKey = getStripeSecretKey();
  if (!secretKey) {
    throw new GatewayHttpError(
      503,
      'functions/failed-precondition',
      'Live payments are disabled until STRIPE_SECRET_KEY is configured.',
    );
  }
  const url = `https://api.stripe.com/v1/${path.replace(/^\/+/, '')}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secretKey}`,
  };
  let body: string | undefined;
  if (method === 'POST' && payload) {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(payload)) {
      appendFormValue(form, k, v);
    }
    body = form.toString();
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  const res = await fetch(url, { method, headers, body });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errObj = (json.error as Record<string, unknown> | undefined) || {};
    const msg = String(errObj.message || `Stripe request failed (${res.status})`);
    const errType = String(errObj.type || '');
    const httpStatus = res.status >= 400 && res.status < 500 ? 402 : 502;
    const code = res.status === 402 || errType === 'card_error'
      ? 'functions/failed-precondition'
      : 'functions/unavailable';
    const gw = new GatewayHttpError(httpStatus, code, msg);
    throw gw;
  }
  return json as T;
}

async function getOrCreateStripeCustomerId(
  supabase: SupabaseClient,
  uid: string,
  callerEmail?: string | null,
): Promise<string> {
  const { data: settings } = await supabase
    .from('payout_settings')
    .select('stripe_customer_id')
    .eq('firebase_uid', uid)
    .maybeSingle();
  if (settings?.stripe_customer_id) return String(settings.stripe_customer_id);

  const customer = await stripeRequest<{ id: string }>(
    'POST',
    'customers',
    {
      ...(callerEmail ? { email: callerEmail } : {}),
      metadata: { firebaseUid: uid, userId: uid },
    },
    `cust_${uid}`,
  );
  await supabase.from('payout_settings').upsert({
    firebase_uid: uid,
    stripe_customer_id: customer.id,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'firebase_uid' });
  return customer.id;
}

// ---------------------------------------------------------------------------
// Core Credit & FIFO Purchased-Coin Spend Helpers
// ---------------------------------------------------------------------------
export async function creditPurchasedCoinPackage(
  supabase: SupabaseClient,
  params: {
    uid: string;
    packageId: string;
    coins: number;
    grossUsdCents: number;
    paymentIntentId: string;
    idempotencyKey: string;
    sourceType?: 'coin_purchase' | 'subscription_grant';
    invoiceId?: string | null;
  },
): Promise<{ newBalance: number; ledgerId: string | null; allocationId: string | null; applied: boolean }> {
  const sourceType = params.sourceType || 'coin_purchase';
  const econ = computeCashEconomics({ grossUsdCents: params.grossUsdCents, coinsLiabilityCents: 0 });
  const eligibleNetMinor = Math.max(0, econ.grossUsdCents - econ.stripeFeeCents - econ.reserveCents);

  const { data: ledgerRows, error: ledgerErr } = await supabase.rpc('arvdoul_apply_ledger_entry', {
    p_idempotency_key: params.idempotencyKey,
    p_entry_type: sourceType,
    p_currency: 'COIN',
    p_debit_uid: 'provider:stripe',
    p_credit_uid: params.uid,
    p_amount_minor: params.coins,
    p_actor_uid: params.uid,
    p_reference_type: sourceType === 'subscription_grant' ? 'stripe_invoice' : 'stripe_payment_intent',
    p_reference_id: params.invoiceId || params.paymentIntentId,
    p_provider: 'stripe',
    p_provider_event_id: `${sourceType}:${params.idempotencyKey}`,
    p_metadata: {
      packageId: params.packageId,
      grossUsdCents: params.grossUsdCents,
      eligibleNetMinor,
      stripeFeeCents: econ.stripeFeeCents,
      reserveCents: econ.reserveCents,
    },
  });
  if (ledgerErr) throw new GatewayHttpError(500, 'functions/internal', ledgerErr.message);

  const row = (Array.isArray(ledgerRows) ? ledgerRows[0] : ledgerRows) as Record<string, unknown> | null;
  const newBalance = Number(row?.credit_balance_after ?? 0);
  const applied = Boolean(row?.applied);

  let allocationId: string | null = null;
  if (applied) {
    const { data: alloc } = await supabase
      .from('coin_allocations')
      .upsert({
        idempotency_key: `alloc_${params.idempotencyKey}`,
        firebase_uid: params.uid,
        purchase_id: params.paymentIntentId || params.invoiceId || params.idempotencyKey,
        source_type: sourceType,
        currency: 'USD',
        original_coins: params.coins,
        remaining_coins: params.coins,
        gross_minor: params.grossUsdCents,
        stripe_fee_minor: econ.stripeFeeCents,
        reserve_minor: econ.reserveCents,
        eligible_net_value_minor: eligibleNetMinor,
        remaining_value_minor: eligibleNetMinor,
        metadata: { packageId: params.packageId },
      }, { onConflict: 'idempotency_key', ignoreDuplicates: true })
      .select('id')
      .maybeSingle();
    allocationId = alloc?.id ? String(alloc.id) : null;

    if (sourceType === 'coin_purchase') {
      // Reserve 100% of eligible net cash as deferred coin liability until spent
      const coinLiabilityMinor = eligibleNetMinor;
      const deferredEcon = computeCashEconomics({
        grossUsdCents: params.grossUsdCents,
        coinsLiabilityCents: coinLiabilityMinor,
      });
      await supabase.from('platform_revenue_entries').upsert({
        idempotency_key: `rev_${params.idempotencyKey}`,
        entry_type: 'coin_purchase_deferred',
        accounting_category: 'deferred_coin_liability',
        firebase_uid: params.uid,
        reference_type: 'stripe_payment_intent',
        reference_id: params.paymentIntentId,
        currency: 'USD',
        gross_minor: deferredEcon.grossUsdCents,
        stripe_fee_minor: deferredEcon.stripeFeeCents,
        reserve_minor: deferredEcon.reserveCents,
        coin_liability_minor: coinLiabilityMinor,
        creator_share_minor: 0,
        net_revenue_minor: deferredEcon.netRevenueCents,
        net_profit_minor: deferredEcon.netProfitCents,
        margin_bps: deferredEcon.marginBps,
        metadata: { packageId: params.packageId, coins: params.coins },
      }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
    }

    if (getFirebaseAdminAvailability().configured) {
      await firestorePatchDoc(
        `users_private/${params.uid}`,
        { coins: newBalance, updatedAt: new Date() },
        { useAdmin: true, fieldPaths: ['coins', 'updatedAt'] },
      ).catch(() => null);
    }
  }

  return {
    newBalance,
    ledgerId: row?.ledger_id ? String(row.ledger_id) : null,
    allocationId,
    applied,
  };
}

async function spendPurchasedCoinsAndCreditCreator(
  supabase: SupabaseClient,
  params: {
    idempotencyKey: string;
    senderUid: string;
    creatorUid: string;
    coinUnits: number;
    sourceType: string;
    sourceId: string;
    creatorRate?: number;
    metadata?: Record<string, unknown>;
  },
) {
  const { data: spendRows, error: spendErr } = await supabase.rpc('arvdoul_spend_purchased_coins', {
    p_idempotency_key: `spend_${params.idempotencyKey}`,
    p_sender_uid: params.senderUid,
    p_coin_units: params.coinUnits,
    p_source_type: params.sourceType,
    p_source_id: params.sourceId,
    p_metadata: params.metadata || {},
  });
  if (spendErr) {
    if (spendErr.message.includes('INSUFFICIENT_BALANCE')) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient available coins.');
    }
    if (spendErr.message.includes('NO_PURCHASED_ALLOCATION')) {
      throw new GatewayHttpError(
        409,
        'functions/failed-precondition',
        'No purchased coin allocation backs this spend. Free or promotional coins cannot be spent on creator earnings.',
      );
    }
    throw new GatewayHttpError(500, 'functions/internal', spendErr.message);
  }
  const spendRow = (Array.isArray(spendRows) ? spendRows[0] : spendRows) as Record<string, unknown>;
  const newBalance = Number(spendRow?.new_coin_balance ?? 0);
  const valueMinor = asMinor(spendRow?.consumed_value_minor ?? 0);
  const applied = Boolean(spendRow?.applied);
  const rate = Math.max(0, Math.min(params.creatorRate ?? CREATOR_SHARE_RATE, 0.85));
  const creatorShareMinor = Math.floor(valueMinor * rate);
  const platformShareMinor = Math.max(0, valueMinor - creatorShareMinor);

  if (applied && creatorShareMinor > 0) {
    const holdDays = valueMinor >= HIGH_VALUE_CREATOR_TX_MINOR
      ? EXTENDED_CREATOR_HOLD_DAYS
      : CREATOR_PAYOUT_HOLD_DAYS;
    const reserveReason = valueMinor >= HIGH_VALUE_CREATOR_TX_MINOR
      ? 'high_value_transaction'
      : 'standard_settlement_window';
    const availableAt = new Date(Date.now() + holdDays * 86_400_000).toISOString();

    await supabase.from('creator_earnings_entries').upsert({
      idempotency_key: `earn_${params.idempotencyKey}`,
      creator_uid: params.creatorUid,
      sender_uid: params.senderUid,
      source_type: params.sourceType,
      source_id: params.sourceId,
      currency: 'USD',
      gross_value_minor: valueMinor,
      eligible_net_value_minor: valueMinor,
      creator_share_rate: rate,
      creator_amount_minor: creatorShareMinor,
      platform_amount_minor: platformShareMinor,
      status: 'pending',
      hold_days: holdDays,
      reserve_reason: reserveReason,
      available_at: availableAt,
      metadata: params.metadata || {},
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true });

    // Credit creator's pending USD_CENTS balance (not withdrawable until hold matures)
    const { data: existingBal } = await supabase
      .from('wallet_balances')
      .select('pending_minor, lifetime_earned_minor')
      .eq('firebase_uid', params.creatorUid)
      .eq('currency', 'USD_CENTS')
      .maybeSingle();

    await supabase.from('wallet_balances').upsert({
      firebase_uid: params.creatorUid,
      currency: 'USD_CENTS',
      pending_minor: Number(existingBal?.pending_minor || 0) + creatorShareMinor,
      lifetime_earned_minor: Number(existingBal?.lifetime_earned_minor || 0) + creatorShareMinor,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'firebase_uid,currency' });
  }

  if (applied && valueMinor > 0) {
    await supabase.from('platform_revenue_entries').upsert({
      idempotency_key: `share_${params.idempotencyKey}`,
      entry_type: 'creator_share',
      accounting_category: 'recognized_platform_margin',
      firebase_uid: params.senderUid,
      creator_uid: params.creatorUid,
      reference_type: params.sourceType,
      reference_id: params.sourceId,
      currency: 'USD',
      gross_minor: valueMinor,
      stripe_fee_minor: 0,
      reserve_minor: 0,
      coin_liability_minor: 0,
      creator_share_minor: creatorShareMinor,
      net_revenue_minor: platformShareMinor,
      net_profit_minor: platformShareMinor,
      margin_bps: valueMinor > 0 ? Math.round((platformShareMinor * 10000) / valueMinor) : 0,
      metadata: params.metadata || {},
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
  }

  if (applied && getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `users_private/${params.senderUid}`,
      { coins: newBalance, updatedAt: new Date() },
      { useAdmin: true, fieldPaths: ['coins', 'updatedAt'] },
    ).catch(() => null);
  }

  return {
    ledgerId: spendRow?.ledger_id ? String(spendRow.ledger_id) : null,
    applied,
    newBalance,
    eligibleValueMinor: valueMinor,
    creatorShareMinor,
    platformShareMinor,
    currency: 'USD',
  };
}

// ---------------------------------------------------------------------------
// 1. Coin Purchases (Stripe PaymentIntents + 3DS confirmation)
// ---------------------------------------------------------------------------
export async function handlePurchaseCoins(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `purchase_coins:${caller.uid}`, 6, 60);
  const packageId = String(body.packageId || '').trim();
  const pkg = COIN_PACKAGES_BY_ID[packageId];
  if (!pkg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid coin package.');
  const paymentMethodId = String(body.paymentMethodId || '').trim();
  if (!paymentMethodId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'A payment method is required to purchase coins.');
  }
  const allow3ds = Boolean(body.allow3ds);
  const key = safeKey(body.idempotencyKey, `coin_${caller.uid}`);

  const { data: existingEvent } = await supabase
    .from('payment_events')
    .select('status, payload')
    .eq('provider', 'stripe')
    .eq('provider_event_id', `rpc_coin_${key}`)
    .maybeSingle();
  if (existingEvent?.status === 'processed' && existingEvent.payload) {
    return existingEvent.payload as Record<string, unknown>;
  }

  const customerId = await getOrCreateStripeCustomerId(supabase, caller.uid, caller.email);
  const pi = await stripeRequest<{ id: string; status: string; client_secret?: string; amount: number; currency: string }>(
    'POST',
    'payment_intents',
    {
      amount: pkg.priceUsdCents,
      currency: 'usd',
      customer: customerId,
      payment_method: paymentMethodId,
      confirm: true,
      ...(allow3ds ? {} : { off_session: true }),
      metadata: { firebaseUid: caller.uid, userId: caller.uid, packageId, coins: pkg.coins, idempotencyKey: key },
    },
    `pi_coin_${key}`,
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

  const out = {
    success: true,
    coinsAdded: pkg.coins,
    newBalance: credit.newBalance,
    receiptId: pi.id,
    transactionId: credit.ledgerId,
    allocationId: credit.allocationId,
    amountUsdCents: pkg.priceUsdCents,
  };

  await supabase.from('payment_events').upsert({
    provider: 'stripe',
    provider_event_id: `rpc_coin_${key}`,
    event_type: 'rpc.purchaseCoins',
    signature_verified: true,
    status: 'processed',
    firebase_uid: caller.uid,
    amount_minor: pkg.priceUsdCents,
    currency: 'USD',
    payload: out,
    processed_at: new Date().toISOString(),
  }, { onConflict: 'provider,provider_event_id', ignoreDuplicates: true });

  await dispatchAuthoritativeNotification(supabase, {
    recipientId: caller.uid,
    type: 'payment_received',
    title: 'Coin purchase completed',
    message: `${pkg.coins.toLocaleString()} coins have been added to your wallet.`,
    actionUrl: '/coins',
    metadata: { paymentIntentId: pi.id, packageId, coins: pkg.coins },
    idempotencyKey: `coin_notif_${key}`,
  }).catch(() => null);

  return out;
}

export async function handleConfirmCoinPurchaseIntent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `confirm_coin:${caller.uid}`, 10, 60);
  const packageId = String(body.packageId || '').trim();
  const pkg = COIN_PACKAGES_BY_ID[packageId];
  if (!pkg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid coin package.');
  const paymentIntentId = String(body.paymentIntentId || '').trim();
  if (!paymentIntentId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'paymentIntentId is required.');
  const key = safeKey(body.idempotencyKey || paymentIntentId, 'coin3ds');

  const pi = await stripeRequest<{ id: string; status: string; amount: number; currency: string; metadata?: Record<string, string> }>(
    'GET',
    `payment_intents/${encodeURIComponent(paymentIntentId)}`,
  );
  const metaUid = pi.metadata?.firebaseUid || pi.metadata?.userId;
  if (metaUid !== caller.uid || pi.metadata?.packageId !== packageId) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'PaymentIntent does not match this user or package.');
  }
  if (Number(pi.amount) !== pkg.priceUsdCents || String(pi.currency || '').toLowerCase() !== 'usd') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'PaymentIntent amount or currency mismatch.');
  }
  if (pi.status !== 'succeeded') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Payment not completed (status: ${pi.status || 'unknown'}).`);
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

  return {
    success: true,
    coinsAdded: pkg.coins,
    newBalance: credit.newBalance,
    receiptId: pi.id,
    transactionId: credit.ledgerId,
    allocationId: credit.allocationId,
  };
}

// ---------------------------------------------------------------------------
// 2. Fund Internal Ad Account via Stripe PaymentIntents
// ---------------------------------------------------------------------------
export async function handleFundAdAccount(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `fund_ad:${caller.uid}`, 10, 60);
  const amountCents = Number(body.amountCents);
  if (!Number.isInteger(amountCents) || amountCents < 100 || amountCents > 50_000_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'amountCents must be an integer between 100 ($1) and 50,000,000.');
  }
  const currency = String(body.currency || 'USD').toUpperCase();
  const paymentMethodId = String(body.paymentMethodId || '').trim();
  const paymentIntentId = String(body.paymentIntentId || '').trim();
  const allow3ds = Boolean(body.allow3ds);
  if (!paymentMethodId && !paymentIntentId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'A verified Stripe payment method is required to fund an Ad Account.');
  }
  const key = safeKey(body.idempotencyKey, `adfund_${caller.uid}`);

  let pi: { id: string; status: string; client_secret?: string; amount: number; currency: string; metadata?: Record<string, string> };
  if (paymentIntentId) {
    pi = await stripeRequest('GET', `payment_intents/${encodeURIComponent(paymentIntentId)}`);
    if ((pi.metadata?.firebaseUid || pi.metadata?.userId) !== caller.uid || pi.metadata?.type !== 'ad_account_deposit') {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'PaymentIntent does not belong to this ad account deposit.');
    }
    if (Number(pi.amount) !== amountCents || String(pi.currency || '').toUpperCase() !== currency) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'PaymentIntent amount or currency mismatch.');
    }
  } else {
    const customerId = await getOrCreateStripeCustomerId(supabase, caller.uid, caller.email);
    pi = await stripeRequest(
      'POST',
      'payment_intents',
      {
        amount: amountCents,
        currency: currency.toLowerCase(),
        customer: customerId,
        payment_method: paymentMethodId,
        confirm: true,
        ...(allow3ds ? {} : { off_session: true }),
        metadata: { firebaseUid: caller.uid, userId: caller.uid, type: 'ad_account_deposit', idempotencyKey: key },
      },
      `pi_ad_${key}`,
    );
  }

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
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Deposit not settled (status: ${pi.status}).`);
  }

  const { data: existingDep } = await supabase
    .from('ad_billing_ledger')
    .select('id')
    .eq('stripe_payment_intent_id', pi.id)
    .maybeSingle();

  let { data: account } = await supabase
    .from('ad_accounts')
    .select('*')
    .eq('owner_uid', caller.uid)
    .maybeSingle();
  if (!account) {
    const { data: inserted } = await supabase
      .from('ad_accounts')
      .insert({ owner_uid: caller.uid, currency: 'USD_CENTS', verification_status: 'verified' })
      .select('*')
      .single();
    account = inserted;
  }

  if (!existingDep && account) {
    const nextBalance = Number(account.balance_minor || 0) + amountCents;
    await supabase
      .from('ad_accounts')
      .update({ balance_minor: nextBalance, updated_at: new Date().toISOString() })
      .eq('id', account.id);
    await supabase.from('ad_billing_ledger').insert({
      ad_account_id: account.id,
      entry_type: 'deposit',
      amount_minor: amountCents,
      currency: 'USD_CENTS',
      stripe_payment_intent_id: pi.id,
      status: 'settled',
      metadata: { idempotencyKey: key, balanceAfterCents: nextBalance },
    });
    account.balance_minor = nextBalance;
  }

  return {
    success: true,
    paymentIntentId: pi.id,
    depositedCents: amountCents,
    balanceCents: Number(account?.balance_minor || 0),
    currency,
  };
}

// ---------------------------------------------------------------------------
// 3. Subscriptions (Status, Create, Tier Upgrade/Downgrade, Cancel)
// ---------------------------------------------------------------------------
async function syncUserSubscriptionFirestore(uid: string, sub: Record<string, unknown>) {
  if (!getFirebaseAdminAvailability().configured) return;
  const ent = resolveSubscriptionEntitlement(sub);
  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`subscriptions/${uid}`),
        fields: encodeFirestoreFields({
          userId: uid,
          tier: sub.tier || null,
          status: sub.status || 'inactive',
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          coinsPerMonth: Number(sub.coins_per_month || 0),
          stripeSubscriptionId: sub.stripe_subscription_id || null,
          currentPeriodEnd: sub.current_period_end ? new Date(String(sub.current_period_end)) : null,
          updatedAt: new Date(),
        }),
      },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`users/${uid}`),
        fields: encodeFirestoreFields({
          isPremium: ent.active,
          subscriptionTier: ent.active ? ent.tier : null,
          updatedAt: new Date(),
        }),
      },
      updateMask: { fieldPaths: ['isPremium', 'subscriptionTier', 'updatedAt'] },
    },
  ]).catch(() => null);
}

export async function handleGetSubscriptionStatus(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  const { data: sub } = await supabase
    .from('user_subscriptions')
    .select('*')
    .eq('firebase_uid', caller.uid)
    .maybeSingle();
  if (!sub) {
    return { success: true, active: false, tier: null, inGracePeriod: false, gracePeriodEndsAt: null, subscription: null };
  }
  const ent = resolveSubscriptionEntitlement(sub);
  return {
    success: true,
    active: ent.active,
    tier: ent.tier,
    inGracePeriod: ent.inGracePeriod,
    gracePeriodEndsAt: ent.gracePeriodEndsAtMs ? new Date(ent.gracePeriodEndsAtMs).toISOString() : null,
    subscription: {
      userId: sub.firebase_uid,
      tier: sub.tier,
      status: sub.status,
      coinsPerMonth: sub.coins_per_month,
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
      currentPeriodEnd: sub.current_period_end,
      gracePeriodEndsAt: sub.grace_period_ends_at,
      stripeSubscriptionId: sub.stripe_subscription_id,
      createdAt: sub.created_at,
    },
  };
}

export async function handleCreateSubscription(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `sub_create:${caller.uid}`, 5, 60);
  const tier = String(body.tier || '').trim();
  const tierCfg = SUBSCRIPTION_TIERS[tier];
  if (!tierCfg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid subscription tier.');
  const paymentMethodId = String(body.paymentMethodId || '').trim();
  if (!paymentMethodId) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'A payment method is required to subscribe.');
  }
  const key = safeKey(body.idempotencyKey, `sub_${caller.uid}`);

  const { data: existingSub } = await supabase
    .from('user_subscriptions')
    .select('*')
    .eq('firebase_uid', caller.uid)
    .maybeSingle();
  if (existingSub && !['canceled', 'inactive', 'ended', 'incomplete_expired'].includes(String(existingSub.status || ''))) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      `You already have an active subscription (${existingSub.status} ${existingSub.tier}). Cancel it before starting a new one.`,
    );
  }

  const customerId = await getOrCreateStripeCustomerId(supabase, caller.uid, caller.email);
  await stripeRequest(
    'POST',
    `payment_methods/${encodeURIComponent(paymentMethodId)}/attach`,
    { customer: customerId },
    `sub_pm_${key}`,
  ).catch((err) => {
    if (!String(err?.message || '').toLowerCase().includes('already attached')) throw err;
  });

  await stripeRequest('POST', `customers/${encodeURIComponent(customerId)}`, {
    invoice_settings: { default_payment_method: paymentMethodId },
  });

  const price = await stripeRequest<{ id: string }>(
    'POST',
    'prices',
    {
      unit_amount: tierCfg.priceUsdCents,
      currency: 'usd',
      recurring: { interval: 'month' },
      product_data: { name: `Arvdoul ${tier.charAt(0).toUpperCase() + tier.slice(1)}` },
    },
    `sub_price_${tier}_${tierCfg.priceUsdCents}`,
  );

  const sub = await stripeRequest<{
    id: string;
    status: string;
    current_period_end?: number;
    cancel_at_period_end?: boolean;
    latest_invoice?: string | { id?: string };
  }>(
    'POST',
    'subscriptions',
    {
      customer: customerId,
      items: [{ price: price.id }],
      payment_behavior: 'error_if_incomplete',
      metadata: { firebaseUid: caller.uid, userId: caller.uid, tier },
    },
    `sub_create_${key}`,
  );

  if (sub.status !== 'active' && sub.status !== 'trialing') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Subscription not active (status: ${sub.status}).`);
  }

  const latestInvoiceId = typeof sub.latest_invoice === 'string'
    ? sub.latest_invoice
    : (sub.latest_invoice?.id || null);
  const periodEndIso = sub.current_period_end
    ? new Date(Number(sub.current_period_end) * 1000).toISOString()
    : new Date(Date.now() + 30 * 86_400_000).toISOString();

  if (sub.status === 'active') {
    await creditPurchasedCoinPackage(supabase, {
      uid: caller.uid,
      packageId: `sub_${tier}`,
      coins: tierCfg.coinsPerMonth,
      grossUsdCents: tierCfg.priceUsdCents,
      paymentIntentId: latestInvoiceId || sub.id,
      invoiceId: latestInvoiceId,
      idempotencyKey: `sub_grant:${key}_first`,
      sourceType: 'subscription_grant',
    });

    const eligibleNetMinor = computeAllocationEligibleNetMinor(tierCfg.priceUsdCents);
    const subEcon = computeCashEconomics({
      grossUsdCents: tierCfg.priceUsdCents,
      coinsLiabilityCents: eligibleNetMinor,
    });
    await supabase.from('platform_revenue_entries').upsert({
      idempotency_key: `sub_inv_${latestInvoiceId || key}`,
      entry_type: 'subscription_invoice',
      accounting_category: 'recognized_subscription_margin',
      firebase_uid: caller.uid,
      reference_type: 'stripe_invoice',
      reference_id: latestInvoiceId || sub.id,
      currency: 'USD',
      gross_minor: tierCfg.priceUsdCents,
      stripe_fee_minor: subEcon.stripeFeeCents,
      reserve_minor: subEcon.reserveCents,
      coin_liability_minor: eligibleNetMinor,
      creator_share_minor: 0,
      net_revenue_minor: subEcon.netRevenueCents,
      net_profit_minor: subEcon.netProfitCents,
      margin_bps: subEcon.marginBps,
      metadata: { tier, subscriptionId: sub.id, billingReason: 'subscription_create' },
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
  }

  const subRow = {
    firebase_uid: caller.uid,
    tier,
    status: sub.status === 'trialing' ? 'trialing' : 'active',
    stripe_customer_id: customerId,
    stripe_subscription_id: sub.id,
    latest_invoice_id: latestInvoiceId,
    coins_per_month: tierCfg.coinsPerMonth,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    current_period_end: periodEndIso,
    updated_at: new Date().toISOString(),
  };
  await supabase.from('user_subscriptions').upsert(subRow, { onConflict: 'firebase_uid' });
  await syncUserSubscriptionFirestore(caller.uid, subRow);

  return { success: true, tier, stripeSubscriptionId: sub.id, status: subRow.status };
}

export async function handleChangeSubscriptionTier(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `sub_chg:${caller.uid}`, 5, 60);
  const targetTier = String(body.tier || '').trim();
  const tierCfg = SUBSCRIPTION_TIERS[targetTier];
  if (!tierCfg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid subscription tier.');
  const key = safeKey(body.idempotencyKey, 'sub_chg');

  const { data: subData } = await supabase
    .from('user_subscriptions')
    .select('*')
    .eq('firebase_uid', caller.uid)
    .maybeSingle();
  if (!subData || !subData.stripe_subscription_id || ['canceled', 'inactive', 'ended', 'incomplete_expired'].includes(String(subData.status || ''))) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Only an active subscription can switch tiers.');
  }
  if (subData.tier === targetTier) {
    return { success: true, tier: targetTier, unchanged: true, stripeSubscriptionId: subData.stripe_subscription_id };
  }

  const price = await stripeRequest<{ id: string }>(
    'POST',
    'prices',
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
    `subscriptions/${encodeURIComponent(String(subData.stripe_subscription_id))}`,
  );
  const firstItemId = stripeSub?.items?.data?.[0]?.id;
  if (!firstItemId) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stripe subscription item not found.');

  const updated = await stripeRequest<{ status?: string; current_period_end?: number }>(
    'POST',
    `subscriptions/${encodeURIComponent(String(subData.stripe_subscription_id))}`,
    {
      items: [{ id: firstItemId, price: price.id }],
      proration_behavior: 'create_prorations',
      cancel_at_period_end: false,
      metadata: { firebaseUid: caller.uid, userId: caller.uid, tier: targetTier },
    },
    `sub_chg_${key}`,
  );

  const nextPatch = {
    ...subData,
    tier: targetTier,
    coins_per_month: tierCfg.coinsPerMonth,
    cancel_at_period_end: false,
    status: updated.status || subData.status,
    current_period_end: updated.current_period_end
      ? new Date(Number(updated.current_period_end) * 1000).toISOString()
      : subData.current_period_end,
    updated_at: new Date().toISOString(),
  };
  await supabase.from('user_subscriptions').upsert(nextPatch, { onConflict: 'firebase_uid' });
  await syncUserSubscriptionFirestore(caller.uid, nextPatch);

  return {
    success: true,
    previousTier: subData.tier,
    tier: targetTier,
    stripeSubscriptionId: subData.stripe_subscription_id,
    coinsPerMonth: tierCfg.coinsPerMonth,
    status: nextPatch.status,
  };
}

export async function handleCancelSubscription(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  const { data: subData } = await supabase
    .from('user_subscriptions')
    .select('*')
    .eq('firebase_uid', caller.uid)
    .maybeSingle();
  if (!subData) throw new GatewayHttpError(404, 'functions/not-found', 'No active subscription.');

  const key = safeKey(body.idempotencyKey, 'sub_cancel');
  if (subData.stripe_subscription_id) {
    await stripeRequest(
      'POST',
      `subscriptions/${encodeURIComponent(String(subData.stripe_subscription_id))}`,
      { cancel_at_period_end: true },
      `sub_cancel_${key}`,
    );
  }
  const periodEndMs = subData.current_period_end ? Date.parse(String(subData.current_period_end)) : 0;
  const stillActive = (subData.status === 'active' || subData.status === 'trialing') && periodEndMs > Date.now();
  const nextStatus = stillActive ? subData.status : 'canceled';

  const patch = {
    ...subData,
    status: nextStatus,
    cancel_at_period_end: true,
    canceled_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await supabase.from('user_subscriptions').upsert(patch, { onConflict: 'firebase_uid' });
  await syncUserSubscriptionFirestore(caller.uid, patch);

  return {
    success: true,
    status: nextStatus,
    cancelAtPeriodEnd: true,
    message: 'Subscription will end at the current period.',
  };
}

// ---------------------------------------------------------------------------
// 4. Creator Cash Balance, Payout Onboarding, Payout Requests & Tax Profile
// ---------------------------------------------------------------------------
export async function handleGetCreatorCashBalance(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `cash_bal:${caller.uid}`, 30, 60);
  await supabase.rpc('arvdoul_release_due_creator_earnings', {
    p_creator_uid: caller.uid,
    p_limit: 50,
  }).catch(() => null);

  const { data: bal } = await supabase
    .from('wallet_balances')
    .select('currency, available_minor, pending_minor, held_minor, paid_minor, lifetime_earned_minor')
    .eq('firebase_uid', caller.uid)
    .eq('currency', 'USD_CENTS')
    .maybeSingle();

  return {
    success: true,
    currency: 'USD',
    pendingMinor: Math.max(0, Math.round(Number(bal?.pending_minor || 0))),
    availableMinor: Math.max(0, Math.round(Number(bal?.available_minor || 0))),
    heldMinor: Math.max(0, Math.round(Number(bal?.held_minor || 0))),
    paidMinor: Math.max(0, Math.round(Number(bal?.paid_minor || 0))),
    lifetimeEarnedMinor: Math.max(0, Math.round(Number(bal?.lifetime_earned_minor || 0))),
    minPayoutMinor: MIN_CREATOR_PAYOUT_MINOR,
    maxPayoutMinor: MAX_CREATOR_PAYOUT_MINOR,
    supportedCurrencies: CREATOR_PAYOUT_CURRENCIES,
  };
}

export async function handleGetPayoutSettings(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  const { data: s } = await supabase
    .from('payout_settings')
    .select('*')
    .eq('firebase_uid', caller.uid)
    .maybeSingle();
  return {
    success: true,
    settings: s
      ? {
          stripeAccountId: s.stripe_account_id,
          countryCode: s.country_code,
          payoutCurrency: s.payout_currency,
          railsLabel: s.rails_label,
          status: s.status,
          payoutsEnabled: Boolean(s.payouts_enabled),
          chargesEnabled: Boolean(s.charges_enabled),
          detailsSubmitted: Boolean(s.details_submitted),
          onboardingUrl: s.onboarding_url,
          taxCountry: s.tax_country,
          taxClassification: s.tax_classification,
          taxDeclarationStatus: s.tax_declaration_status,
        }
      : null,
  };
}

export async function handleCreatePayoutAccount(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `payout_acc:${caller.uid}`, 5, 60);
  const jurisdiction = validatePayoutJurisdiction(body.countryCode || 'US');
  if (!jurisdiction.allowed) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `${jurisdiction.reason} ${jurisdiction.guidance}`.trim());
  }

  const userDoc = await firestoreGetDoc(`users/${caller.uid}`, { callerToken: caller.token }).catch(() => null);
  const level = Number(userDoc?.level || 1);
  if (userDoc?.isCreator !== true && level < 10) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Withdrawals are not unlocked for this account yet.');
  }

  const { data: existing } = await supabase
    .from('payout_settings')
    .select('*')
    .eq('firebase_uid', caller.uid)
    .maybeSingle();
  let accountId = existing?.stripe_account_id ? String(existing.stripe_account_id) : '';
  if (!accountId) {
    const account = await stripeRequest<{ id: string }>(
      'POST',
      'accounts',
      {
        type: 'express',
        country: jurisdiction.code,
        ...(caller.email ? { email: caller.email } : {}),
        capabilities: { transfers: { requested: true } },
        metadata: { firebaseUid: caller.uid, userId: caller.uid, countryCode: jurisdiction.code },
      },
      `payout_account_${caller.uid}`,
    );
    accountId = account.id;
  }

  const refreshUrl = sanitizePayoutReturnUrl(body.returnUrl);
  const link = await stripeRequest<{ url: string }>(
    'POST',
    'account_links',
    {
      account: accountId,
      refresh_url: refreshUrl,
      return_url: refreshUrl,
      type: 'account_onboarding',
    },
  );

  await supabase.from('payout_settings').upsert({
    firebase_uid: caller.uid,
    stripe_account_id: accountId,
    country_code: jurisdiction.code,
    payout_currency: jurisdiction.currency,
    rails_label: jurisdiction.railsLabel,
    status: existing?.status === 'ready' ? 'ready' : 'onboarding',
    onboarding_url: link.url,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'firebase_uid' });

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
  await enforceRateLimit(supabase, `req_payout:${caller.uid}`, 3, 60);
  const amountMinor = Math.round(Number(body.amountMinor));
  const currency = String(body.currency || 'USD').toUpperCase();
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'amountMinor must be a positive integer.');
  }
  if (!CREATOR_PAYOUT_CURRENCIES.includes(currency)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', `Unsupported payout currency: ${currency}.`);
  }
  if (amountMinor < MIN_CREATOR_PAYOUT_MINOR || amountMinor > MAX_CREATOR_PAYOUT_MINOR) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      `Payout amount must be between ${MIN_CREATOR_PAYOUT_MINOR} and ${MAX_CREATOR_PAYOUT_MINOR} cents.`,
    );
  }

  const [{ data: bal }, { data: settings }] = await Promise.all([
    supabase.from('wallet_balances').select('*').eq('firebase_uid', caller.uid).eq('currency', 'USD_CENTS').maybeSingle(),
    supabase.from('payout_settings').select('*').eq('firebase_uid', caller.uid).maybeSingle(),
  ]);
  if (bal?.payout_hold) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Payouts are on hold while a dispute or refund shortfall is reviewed.');
  }
  if (!settings?.stripe_account_id || settings.payouts_enabled !== true || settings.status !== 'ready') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Payout onboarding is not complete.');
  }

  const key = safeKey(body.idempotencyKey, `payout_${caller.uid}`);
  const { data: existingPayout } = await supabase
    .from('creator_payouts')
    .select('*')
    .eq('idempotency_key', key)
    .maybeSingle();
  if (existingPayout) {
    if (existingPayout.creator_uid !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Idempotency key belongs to another creator.');
    }
    return {
      success: true,
      payout: {
        id: existingPayout.id,
        creatorId: existingPayout.creator_uid,
        amountMinor: existingPayout.amount_minor,
        currency: existingPayout.currency,
        status: existingPayout.status,
        duplicate: true,
      },
    };
  }

  const avail = Math.max(0, Math.round(Number(bal?.available_minor || 0)));
  if (avail < amountMinor) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient available creator earnings.');
  }

  await supabase
    .from('wallet_balances')
    .update({
      available_minor: avail - amountMinor,
      held_minor: Math.max(0, Math.round(Number(bal?.held_minor || 0))) + amountMinor,
      updated_at: new Date().toISOString(),
    })
    .eq('firebase_uid', caller.uid)
    .eq('currency', 'USD_CENTS');

  const { data: inserted, error: insErr } = await supabase
    .from('creator_payouts')
    .insert({
      idempotency_key: key,
      creator_uid: caller.uid,
      amount_minor: amountMinor,
      currency,
      status: 'pending_review',
      provider: 'stripe',
      destination_account_id: settings.stripe_account_id,
    })
    .select('*')
    .single();
  if (insErr) throw new GatewayHttpError(500, 'functions/internal', insErr.message);

  return {
    success: true,
    payout: {
      id: inserted.id,
      creatorId: inserted.creator_uid,
      amountMinor: inserted.amount_minor,
      currency: inserted.currency,
      status: inserted.status,
      requestedAt: inserted.requested_at,
    },
  };
}

export async function handleGetCreatorPayouts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `get_payouts:${caller.uid}`, 30, 60);
  const limit = Math.min(Math.max(Number(body.limit) || 25, 1), 100);
  const { data } = await supabase
    .from('creator_payouts')
    .select('*')
    .eq('creator_uid', caller.uid)
    .order('created_at', { ascending: false })
    .limit(limit);
  return {
    success: true,
    payouts: (data || []).map((row) => ({
      id: row.id,
      creatorId: row.creator_uid,
      amountMinor: Number(row.amount_minor || 0),
      currency: row.currency,
      status: row.status,
      provider: row.provider,
      providerTransferId: row.provider_transfer_id,
      rejectionReason: row.rejection_reason,
      requestedAt: row.requested_at,
      paidAt: row.paid_at,
      createdAt: row.created_at,
    })),
  };
}

export async function handleAdminListCreatorPayouts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 200);
  const status = String(body.status || 'awaiting');
  let query = supabase.from('creator_payouts').select('*').order('created_at', { ascending: false }).limit(limit);
  if (status === 'awaiting') {
    query = query.in('status', ['pending', 'pending_review']);
  } else if (status !== 'all') {
    query = query.eq('status', status);
  }
  const { data } = await query;
  return {
    success: true,
    payouts: (data || []).map((row) => ({
      id: row.id,
      creatorId: row.creator_uid,
      amountMinor: Number(row.amount_minor || 0),
      currency: row.currency,
      status: row.status,
      destinationAccountId: row.destination_account_id,
      requestedAt: row.requested_at,
      createdAt: row.created_at,
    })),
  };
}

export async function handleApproveCreatorPayout(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  const payoutId = String(body.payoutId || '').trim();
  if (!payoutId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'payoutId is required.');

  const { data: payout } = await supabase.from('creator_payouts').select('*').eq('id', payoutId).maybeSingle();
  if (!payout) throw new GatewayHttpError(404, 'functions/not-found', 'Payout not found.');
  if (payout.creator_uid === caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Separation of duties: admins cannot approve their own payout.');
  }
  if (payout.status === 'paid') return { success: true, payoutId, providerTransferId: payout.provider_transfer_id };
  if (!['pending', 'pending_review', 'processing'].includes(String(payout.status))) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Payout is ${payout.status}.`);
  }

  const transfer = await stripeRequest<{ id: string }>(
    'POST',
    'transfers',
    {
      amount: payout.amount_minor,
      currency: String(payout.currency || 'USD').toLowerCase(),
      destination: payout.destination_account_id,
      metadata: { payoutId, creatorId: payout.creator_uid },
    },
    `payout_tr_${payoutId}`,
  );

  const { data: bal } = await supabase
    .from('wallet_balances')
    .select('held_minor, paid_minor')
    .eq('firebase_uid', payout.creator_uid)
    .eq('currency', 'USD_CENTS')
    .maybeSingle();

  await supabase
    .from('wallet_balances')
    .update({
      held_minor: Math.max(0, Number(bal?.held_minor || 0) - Number(payout.amount_minor || 0)),
      paid_minor: Number(bal?.paid_minor || 0) + Number(payout.amount_minor || 0),
      updated_at: new Date().toISOString(),
    })
    .eq('firebase_uid', payout.creator_uid)
    .eq('currency', 'USD_CENTS');

  await supabase
    .from('creator_payouts')
    .update({
      status: 'paid',
      provider_transfer_id: transfer.id,
      approved_by: caller.uid,
      paid_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', payoutId);

  return { success: true, payoutId, providerTransferId: transfer.id };
}

export async function handleRejectCreatorPayout(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
  }
  const payoutId = String(body.payoutId || '').trim();
  if (!payoutId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'payoutId is required.');
  const reason = String(body.reason || '').trim().slice(0, 500);

  const { data: payout } = await supabase.from('creator_payouts').select('*').eq('id', payoutId).maybeSingle();
  if (!payout) throw new GatewayHttpError(404, 'functions/not-found', 'Payout not found.');
  if (payout.creator_uid === caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Separation of duties: admins cannot reject their own payout.');
  }
  if (payout.status === 'paid') throw new GatewayHttpError(409, 'functions/failed-precondition', 'A paid payout cannot be rejected.');
  if (payout.status === 'rejected') return { success: true, payoutId };

  const { data: bal } = await supabase
    .from('wallet_balances')
    .select('available_minor, held_minor')
    .eq('firebase_uid', payout.creator_uid)
    .eq('currency', 'USD_CENTS')
    .maybeSingle();

  await supabase
    .from('wallet_balances')
    .update({
      held_minor: Math.max(0, Number(bal?.held_minor || 0) - Number(payout.amount_minor || 0)),
      available_minor: Number(bal?.available_minor || 0) + Number(payout.amount_minor || 0),
      updated_at: new Date().toISOString(),
    })
    .eq('firebase_uid', payout.creator_uid)
    .eq('currency', 'USD_CENTS');

  await supabase
    .from('creator_payouts')
    .update({
      status: 'rejected',
      rejected_by: caller.uid,
      rejection_reason: reason || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', payoutId);

  return { success: true, payoutId };
}

export async function handleUpdateCreatorTaxProfile(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `tax_profile:${caller.uid}`, 10, 60);
  if ('ssn' in body || 'tin' in body || 'ein' in body || 'taxId' in body || 'passportNumber' in body) {
    throw new GatewayHttpError(
      400,
      'functions/invalid-argument',
      'Raw government tax identification numbers are never stored in Arvdoul. Complete tax verification directly through Stripe Connect.',
    );
  }
  const jurisdiction = validatePayoutJurisdiction(body.countryCode || body.taxCountry);
  if (!jurisdiction.code) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid 2-letter ISO country code is required.');
  }
  const classification = String(body.classification || '').trim();
  if (!VALID_TAX_CLASSIFICATIONS.has(classification)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid creator tax classification is required.');
  }
  const taxFormStatus = String(body.taxFormStatus || 'declared').trim();
  if (!VALID_TAX_STATUSES.has(taxFormStatus)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid tax declaration status.');
  }
  const legalEntityName = String(body.legalEntityName || '').trim().slice(0, 120);
  const nowIso = new Date().toISOString();

  await Promise.all([
    supabase.from('creator_tax_profiles').upsert({
      firebase_uid: caller.uid,
      tax_country: jurisdiction.code,
      classification,
      tax_form_status: taxFormStatus,
      legal_entity_name: legalEntityName,
      payout_jurisdiction_supported: jurisdiction.allowed,
      payout_currency: jurisdiction.currency,
      jurisdiction_guidance: jurisdiction.guidance,
      updated_at: nowIso,
    }, { onConflict: 'firebase_uid' }),
    supabase.from('payout_settings').upsert({
      firebase_uid: caller.uid,
      country_code: jurisdiction.code,
      payout_currency: jurisdiction.currency,
      tax_country: jurisdiction.code,
      tax_classification: classification,
      tax_declaration_status: taxFormStatus,
      updated_at: nowIso,
    }, { onConflict: 'firebase_uid' }),
  ]);

  return {
    success: true,
    creatorTaxProfile: {
      userId: caller.uid,
      taxCountry: jurisdiction.code,
      classification,
      taxFormStatus,
      legalEntityName,
      payoutJurisdictionSupported: jurisdiction.allowed,
      payoutCurrency: jurisdiction.currency,
      jurisdictionGuidance: jurisdiction.guidance,
      updatedAt: nowIso,
    },
    jurisdiction,
  };
}

export async function handleGetCreatorEarningsLedger(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `earnings_ledger:${caller.uid}`, 30, 60);
  await supabase.rpc('arvdoul_release_due_creator_earnings', { p_creator_uid: caller.uid, p_limit: 50 }).catch(() => null);
  const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
  const [{ data: entries }, { data: bal }] = await Promise.all([
    supabase
      .from('creator_earnings_entries')
      .select('*')
      .eq('creator_uid', caller.uid)
      .order('created_at', { ascending: false })
      .limit(limit),
    supabase
      .from('wallet_balances')
      .select('*')
      .eq('firebase_uid', caller.uid)
      .eq('currency', 'USD_CENTS')
      .maybeSingle(),
  ]);

  return {
    success: true,
    summary: {
      currency: 'USD',
      pendingMinor: Number(bal?.pending_minor || 0),
      availableMinor: Number(bal?.available_minor || 0),
      heldMinor: Number(bal?.held_minor || 0),
      totalPaidCents: Number(bal?.paid_minor || 0),
      lifetimeEarnedMinor: Number(bal?.lifetime_earned_minor || 0),
    },
    entries: (entries || []).map((e) => ({
      id: e.id,
      sourceType: e.source_type,
      sourceId: e.source_id,
      grossValueMinor: Number(e.gross_value_minor || 0),
      eligibleNetValueMinor: Number(e.eligible_net_value_minor || 0),
      amountMinor: Number(e.creator_amount_minor || 0),
      platformAmountMinor: Number(e.platform_amount_minor || 0),
      creatorShareRate: Number(e.creator_share_rate || CREATOR_SHARE_RATE),
      status: e.status,
      availableAt: e.available_at,
      createdAt: e.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------
// 5. User Billing History (Coin allocations, Stripe receipts, Invoices, Tax)
// ---------------------------------------------------------------------------
export async function handleGetUserBillingHistory(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `billing_hist:${caller.uid}`, 30, 60);
  const [
    { data: coinBal },
    { data: allocRows },
    { data: subRow },
    { data: revRows },
    { data: taxRow },
    { data: ppvRows },
    { data: orderRows },
  ] = await Promise.all([
    supabase.from('wallet_balances').select('available_minor').eq('firebase_uid', caller.uid).eq('currency', 'COIN').maybeSingle(),
    supabase.from('coin_allocations').select('remaining_coins, remaining_value_minor').eq('firebase_uid', caller.uid).gt('remaining_coins', 0),
    supabase.from('user_subscriptions').select('*').eq('firebase_uid', caller.uid).maybeSingle(),
    supabase.from('platform_revenue_entries').select('*').eq('firebase_uid', caller.uid).order('created_at', { ascending: false }).limit(50),
    supabase.from('creator_tax_profiles').select('*').eq('firebase_uid', caller.uid).maybeSingle(),
    supabase.from('ppv_unlocks').select('*').eq('viewer_uid', caller.uid).order('created_at', { ascending: false }).limit(30),
    supabase.from('marketplace_orders').select('*').eq('buyer_uid', caller.uid).order('created_at', { ascending: false }).limit(30),
  ]);

  const totalCoins = Math.max(0, Math.round(Number(coinBal?.available_minor || 0)));
  let purchasedAllocatedCoins = 0;
  let purchasedRemainingValueMinor = 0;
  for (const row of allocRows || []) {
    purchasedAllocatedCoins += Math.max(0, Math.round(Number(row.remaining_coins || 0)));
    purchasedRemainingValueMinor += Math.max(0, Math.round(Number(row.remaining_value_minor || 0)));
  }

  const paymentOrders = (revRows || [])
    .filter((r) => r.entry_type === 'coin_purchase_deferred')
    .map((r) => ({
      id: r.reference_id || r.id,
      productId: (r.metadata as Record<string, unknown>)?.packageId || null,
      productType: 'coin_package',
      provider: 'stripe',
      storefront: 'web',
      currency: r.currency || 'USD',
      amountMinor: Number(r.gross_minor || 0),
      feeMinor: Number(r.stripe_fee_minor || 0),
      netSettledMinor: Number(r.net_revenue_minor || 0),
      status: 'succeeded',
      createdAt: r.created_at,
      verifiedAt: r.created_at,
    }));

  const subscriptionInvoices = (revRows || [])
    .filter((r) => r.entry_type === 'subscription_invoice')
    .map((r) => ({
      id: r.id,
      invoiceId: r.reference_id || r.id,
      tier: (r.metadata as Record<string, unknown>)?.tier || null,
      currency: r.currency || 'USD',
      grossCents: Number(r.gross_minor || 0),
      taxCents: 0,
      billingReason: (r.metadata as Record<string, unknown>)?.billingReason || null,
      createdAt: r.created_at,
    }));

  const contentPurchases = [
    ...(ppvRows || []).map((p) => ({
      id: p.id,
      kind: 'spark',
      title: 'Paid Spark',
      amountCoins: Number(p.coins_paid || 0),
      status: 'unlocked',
      createdAt: p.created_at,
      href: `/sparks/${p.target_id}`,
    })),
    ...(orderRows || []).map((o) => ({
      id: o.id,
      kind: 'marketplace',
      title: o.product_title || 'Marketplace purchase',
      amountCoins: Number(o.coins_paid || 0),
      status: o.status || 'Completed',
      createdAt: o.created_at,
      href: '/marketplace',
    })),
  ].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  return {
    success: true,
    walletBreakdown: {
      totalCoins,
      lockedCoins: 0,
      spendableCoins: totalCoins,
      purchasedAllocatedCoins,
      purchasedRemainingValueMinor,
      promotionalOrUnallocatedCoins: Math.max(0, totalCoins - purchasedAllocatedCoins),
    },
    subscription: subRow
      ? {
          status: subRow.status,
          tier: subRow.tier,
          cancelAtPeriodEnd: Boolean(subRow.cancel_at_period_end),
          currentPeriodEnd: subRow.current_period_end,
          lastFailedInvoice: subRow.last_failed_invoice,
          lastPaymentFailedAt: subRow.last_payment_failed_at,
        }
      : null,
    paymentOrders,
    subscriptionInvoices,
    contentPurchases,
    creatorTaxProfile: taxRow
      ? {
          taxCountry: taxRow.tax_country,
          classification: taxRow.classification,
          taxFormStatus: taxRow.tax_form_status,
          legalEntityName: taxRow.legal_entity_name,
          payoutJurisdictionSupported: Boolean(taxRow.payout_jurisdiction_supported),
          payoutCurrency: taxRow.payout_currency,
          updatedAt: taxRow.updated_at,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// 6. Affiliates, Promo Codes, Pay-Per-View, Spark Tip, Marketplace, Ads
// ---------------------------------------------------------------------------
export async function handleCreateAffiliateLink(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `aff_link:${caller.uid}`, 20, 60);
  const destinationUrl = String(body.destinationUrl || '').trim();
  if (!/^https?:\/\//i.test(destinationUrl)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid http(s) destinationUrl is required.');
  }
  const { data, error } = await supabase
    .from('affiliate_links')
    .insert({
      creator_uid: caller.uid,
      post_id: body.postId ? String(body.postId).slice(0, 128) : null,
      label: String(body.label || 'Featured product').trim().slice(0, 160),
      destination_url: destinationUrl.slice(0, 1000),
      commission_rate_pct: Math.max(0, Math.min(Number(body.commissionRatePct) || 10, 80)),
    })
    .select('id')
    .single();
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
  return { success: true, linkId: data.id };
}

export async function handleCreatePromoCode(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `promo_code:${caller.uid}`, 20, 60);
  const cleanCode = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 48);
  if (!cleanCode) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid promo code is required.');
  const { data, error } = await supabase
    .from('promo_codes')
    .insert({
      creator_uid: caller.uid,
      code: cleanCode,
      discount_text: String(body.discountText || '').trim().slice(0, 120),
      expires_at: body.expiresAt ? String(body.expiresAt).slice(0, 40) : null,
    })
    .select('id')
    .single();
  if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
  return { success: true, promoId: data.id, code: cleanCode };
}

export async function handleListCreatorAffiliateAssets(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `list_aff:${caller.uid}`, 60, 60);
  const [{ data: links }, { data: codes }] = await Promise.all([
    supabase.from('affiliate_links').select('*').eq('creator_uid', caller.uid).eq('is_deleted', false).order('created_at', { ascending: false }).limit(30),
    supabase.from('promo_codes').select('*').eq('creator_uid', caller.uid).order('created_at', { ascending: false }).limit(30),
  ]);
  return {
    success: true,
    affiliateLinks: (links || []).map((l) => ({
      id: l.id,
      creatorId: l.creator_uid,
      postId: l.post_id,
      label: l.label,
      destinationUrl: l.destination_url,
      commissionRatePct: Number(l.commission_rate_pct || 0),
      clicks: Number(l.clicks || 0),
      conversions: Number(l.conversions || 0),
      createdAt: l.created_at,
    })),
    promoCodes: (codes || []).map((c) => ({
      id: c.id,
      creatorId: c.creator_uid,
      code: c.code,
      discountText: c.discount_text,
      expiresAt: c.expires_at,
      redemptions: Number(c.redemptions || 0),
      createdAt: c.created_at,
    })),
  };
}

export async function handleTrackAffiliateConversion(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `track_aff:${caller.uid}`, 60, 60);
  const linkId = String(body.linkId || '').trim();
  const eventType = String(body.eventType || 'click').trim();
  if (!linkId || !['click', 'conversion'].includes(eventType)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid linkId and eventType required.');
  }
  const { data: link } = await supabase.from('affiliate_links').select('*').eq('id', linkId).maybeSingle();
  if (!link) throw new GatewayHttpError(404, 'functions/not-found', 'Affiliate link not found.');
  if (!link.is_active || link.is_deleted) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Affiliate link is inactive.');
  if (link.creator_uid === caller.uid) throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot track affiliate events on your own link.');

  const dateKey = new Date().toISOString().slice(0, 10);
  const dedupeKey = `${caller.uid}_${linkId}_${eventType}_${dateKey}`;
  const { data: inserted } = await supabase
    .from('affiliate_events')
    .upsert({
      dedupe_key: dedupeKey,
      link_id: linkId,
      creator_uid: link.creator_uid,
      viewer_uid: caller.uid,
      event_type: eventType,
      date_key: dateKey,
    }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    .select('id')
    .maybeSingle();

  if (inserted?.id) {
    await supabase
      .from('affiliate_links')
      .update({
        ...(eventType === 'conversion'
          ? { conversions: Number(link.conversions || 0) + 1 }
          : { clicks: Number(link.clicks || 0) + 1 }),
        updated_at: new Date().toISOString(),
      })
      .eq('id', linkId);
  }
  return { success: true, linkId, eventType, deduplicated: !inserted?.id };
}

export async function handlePayPerView(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `ppv:${caller.uid}`, 5, 60);
  const targetId = String(body.postId || body.videoId || '').trim();
  if (!targetId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId or postId required.');

  const docData = await firestoreGetDoc(`posts/${targetId}`, { callerToken: caller.token })
    || await firestoreGetDoc(`videos/${targetId}`, { callerToken: caller.token });
  if (!docData) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');

  const creatorUid = String(docData.authorId || docData.userId || '');
  if (!creatorUid) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Spark owner missing.');
  if (creatorUid === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot unlock your own Spark.');
  if (await checkBlockedPairServer(caller.uid, creatorUid, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot unlock blocked creator content.');
  }

  const monetization = (docData.monetization as Record<string, unknown>) || {};
  const priceCoins = Math.floor(Number(monetization.price || 0));
  if (!Number.isInteger(priceCoins) || priceCoins <= 0 || priceCoins > 100_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'This Spark has no valid PPV coin price.');
  }

  const key = safeKey(body.idempotencyKey, `ppv_${caller.uid}_${targetId}`);
  const settlement = await spendPurchasedCoinsAndCreditCreator(supabase, {
    idempotencyKey: `ppv_${key}`,
    senderUid: caller.uid,
    creatorUid,
    coinUnits: priceCoins,
    sourceType: 'pay_per_view',
    sourceId: targetId,
    metadata: { targetId },
  });

  await supabase.from('ppv_unlocks').upsert({
    idempotency_key: key,
    viewer_uid: caller.uid,
    creator_uid: creatorUid,
    target_id: targetId,
    coins_paid: priceCoins,
    value_minor: settlement.eligibleValueMinor,
    creator_earnings_minor: settlement.creatorShareMinor,
    platform_revenue_minor: settlement.platformShareMinor,
  }, { onConflict: 'viewer_uid,target_id', ignoreDuplicates: true });

  if (getFirebaseAdminAvailability().configured) {
    await firestorePatchDoc(
      `video_purchases/${caller.uid}_${targetId}`,
      {
        userId: caller.uid,
        videoId: targetId,
        creatorId: creatorUid,
        price: priceCoins,
        createdAt: new Date(),
      },
      { useAdmin: true },
    ).catch(() => null);
  }

  return {
    success: true,
    unlocked: true,
    targetId,
    newBalance: settlement.newBalance,
    creatorEarningsMinor: settlement.creatorShareMinor,
    currency: 'USD',
  };
}

export async function handleSendSparkTip(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `spark_tip:${caller.uid}`, 10, 60);
  const targetId = String(body.postId || body.videoId || '').trim();
  const amount = Math.floor(Number(body.amount));
  if (!targetId || !Number.isFinite(amount) || amount <= 0 || amount > 100_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'videoId and positive amount required.');
  }
  const docData = await firestoreGetDoc(`posts/${targetId}`, { callerToken: caller.token })
    || await firestoreGetDoc(`videos/${targetId}`, { callerToken: caller.token });
  if (!docData) throw new GatewayHttpError(404, 'functions/not-found', 'Spark not found.');

  const creatorUid = String(docData.authorId || docData.userId || '');
  if (!creatorUid) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Spark owner missing.');
  if (creatorUid === caller.uid) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot tip yourself.');
  if (await checkBlockedPairServer(caller.uid, creatorUid, caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Transactions blocked between accounts.');
  }

  const key = safeKey(body.idempotencyKey, `sparktip_${caller.uid}_${targetId}`);
  const settlement = await spendPurchasedCoinsAndCreditCreator(supabase, {
    idempotencyKey: `sparktip_${key}`,
    senderUid: caller.uid,
    creatorUid,
    coinUnits: amount,
    sourceType: 'creator_tip',
    sourceId: targetId,
    metadata: { targetId, message: String(body.message || '').slice(0, 300) },
  });

  return {
    success: true,
    postId: targetId,
    newBalance: settlement.newBalance,
    creatorEarningsMinor: settlement.creatorShareMinor,
    platformRevenueMinor: settlement.platformShareMinor,
  };
}

export async function handlePurchaseMarketplaceItem(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `mp_buy:${caller.uid}`, 10, 60);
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
  const priceCoins = Math.floor(Number(product.priceCoins || 0));
  if (!Number.isInteger(priceCoins) || priceCoins <= 0 || priceCoins > 100_000) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Product has no valid coin price.');
  }
  const sellerId = String(product.creatorId || '');
  if (!sellerId || sellerId === caller.uid) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Cannot purchase your own listing.');
  }

  const key = safeKey(body.idempotencyKey || body.orderId, `mp_${caller.uid}_${productId}`);
  const settlement = await spendPurchasedCoinsAndCreditCreator(supabase, {
    idempotencyKey: `mp_${key}`,
    senderUid: caller.uid,
    creatorUid: sellerId,
    coinUnits: priceCoins,
    sourceType: 'marketplace_purchase',
    sourceId: productId,
    metadata: { productId, productTitle: product.title || '' },
  });

  const { data: order } = await supabase
    .from('marketplace_orders')
    .upsert({
      idempotency_key: key,
      product_id: productId,
      product_title: String(product.title || ''),
      buyer_uid: caller.uid,
      seller_uid: sellerId,
      coins_paid: priceCoins,
      amount_paid_minor: settlement.eligibleValueMinor,
      seller_earnings_minor: settlement.creatorShareMinor,
      platform_revenue_minor: settlement.platformShareMinor,
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true })
    .select('*')
    .single();

  return {
    success: true,
    order: {
      id: order?.id || key,
      productId,
      productTitle: product.title || '',
      buyerId: caller.uid,
      sellerId,
      amountPaidCoins: priceCoins,
      status: 'Completed',
      downloadUrl: product.downloadUrl || null,
    },
    newBalance: settlement.newBalance,
  };
}

// ---------------------------------------------------------------------------
// 7. Ad Serving, Non-Coin Watch Recording, Impressions, Reports & Search Ads
// ---------------------------------------------------------------------------
export async function handleGetAd(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `get_ad:${caller.uid}`, 30, 60);
  const placement = String(body.placement || '').trim();
  if (!placement) throw new GatewayHttpError(400, 'functions/invalid-argument', 'placement is required.');
  const nowIso = new Date().toISOString();

  const { data } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('status', 'active')
    .contains('placements', [placement])
    .neq('owner_uid', caller.uid)
    .order('bid_cpm_minor', { ascending: false })
    .limit(5);

  const valid = (data || []).find((c) => {
    const budget = Number(c.budget_total_minor || 0);
    const spent = Number(c.spent_minor || 0);
    const started = !c.starts_at || String(c.starts_at) <= nowIso;
    const notEnded = !c.ends_at || String(c.ends_at) >= nowIso;
    return started && notEnded && spent < budget;
  });

  if (!valid) return { success: true, ad: null, cacheTTL: 300 };

  return {
    success: true,
    ad: {
      id: valid.id,
      type: valid.creative_type || 'card',
      media: valid.media_url,
      link: valid.destination_url,
      title: valid.headline || valid.name,
      cta: valid.cta_label || 'Learn More',
      advertiserId: valid.owner_uid,
    },
    cacheTTL: 300,
  };
}

export async function handleWatchAd(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `watch_ad:${caller.uid}`, MAX_ADS_PER_USER_PER_DAY, 86_400);
  const adId = String(body.adId || '').trim();
  const placement = String(body.placement || 'home').trim();
  const seconds = Number(body.watchDurationSeconds);
  if (!adId || !placement || !Number.isFinite(seconds) || seconds < 5) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'adId, placement, and watchDurationSeconds >= 5 required.');
  }

  const key = safeKey(body.idempotencyKey, `watch_${caller.uid}_${adId}`);
  const { data: camp } = await supabase.from('ad_campaigns').select('*').eq('id', adId).maybeSingle();
  if (camp && camp.status === 'active' && camp.owner_uid !== caller.uid) {
    const charge = Math.max(MIN_AD_IMPRESSION_CENTS, Math.round(Number(camp.bid_cpm_minor || 150) * 0.04));
    const remaining = Math.max(0, Number(camp.budget_total_minor || 0) - Number(camp.spent_minor || 0));
    if (remaining >= charge) {
      await supabase
        .from('ad_campaigns')
        .update({ spent_minor: Number(camp.spent_minor || 0) + charge, impressions: Number(camp.impressions || 0) + 1 })
        .eq('id', adId);
      const proc = Math.max(1, Math.ceil(charge * 0.03));
      const resv = Math.max(1, Math.ceil(charge * 0.06));
      await supabase.from('platform_revenue_entries').upsert({
        idempotency_key: `watch_rev_${key}`,
        entry_type: 'ad_reward_non_cash',
        accounting_category: 'ad_delivery',
        firebase_uid: caller.uid,
        reference_type: 'ad_campaign',
        reference_id: adId,
        currency: 'USD',
        gross_minor: charge,
        stripe_fee_minor: proc,
        reserve_minor: resv,
        net_revenue_minor: charge,
        net_profit_minor: Math.max(0, charge - proc - resv),
        margin_bps: charge > 0 ? Math.round(((charge - proc - resv) * 10000) / charge) : 0,
        metadata: { placement, watchDurationSeconds: Math.min(seconds, 120) },
      }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
    }
  }

  // Rewarded ads NEVER mint coins or XP
  return { success: true, coinsAdded: 0, rewardCoins: 0, xpAwarded: 0, rewardType: 'none' };
}

export async function handleRecordAdImpression(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  const adId = String(body.adId || '').trim();
  const placement = String(body.placement || 'home').trim();
  if (!adId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'adId is required.');
  await enforceRateLimit(supabase, `ad_imp:${caller.uid}`, 60, 60);
  await supabase.from('ad_delivery_events').upsert({
    idempotency_key: `imp:${adId}:${caller.uid}:${Math.floor(Date.now() / 60_000)}`,
    campaign_id: adId,
    viewer_uid: caller.uid,
    event_type: 'impression',
    placement,
    billed_minor: 0,
  }, { onConflict: 'idempotency_key', ignoreDuplicates: true }).catch(() => null);
  return { success: true };
}

export async function handleReportAd(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  const adId = String(body.adId || '').trim();
  if (!adId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'adId is required.');
  await enforceRateLimit(supabase, `rep_ad:${caller.uid}`, 10, 60);
  await supabase.from('safety_reports').insert({
    reporter_uid: caller.uid,
    target_type: 'ad',
    target_id: adId,
    reason: String(body.reason || 'inappropriate').slice(0, 200),
    details: String(body.details || '').slice(0, 800),
    status: 'open',
  }).catch(() => null);
  return { success: true, adId };
}

export async function handleGetSponsoredSearchResult(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `spon_search:${caller.uid}`, 30, 60);
  const { data } = await supabase
    .from('ad_campaigns')
    .select('*')
    .eq('status', 'active')
    .contains('placements', ['search'])
    .neq('owner_uid', caller.uid)
    .order('bid_cpm_minor', { ascending: false })
    .limit(1);
  const ad = data?.[0];
  if (!ad) return { success: true, sponsoredResult: null };
  return {
    success: true,
    sponsoredResult: {
      id: ad.id,
      title: ad.headline || ad.name,
      description: ad.body || '',
      link: ad.destination_url,
      media: ad.media_url,
      cta: ad.cta_label || 'Learn More',
      advertiserId: ad.owner_uid,
      isSponsored: true,
    },
  };
}
