// supabase/functions/_shared/paystackHandlers.ts
//
// Paystack is the initial Nigerian payment rail. A client may initialize a
// checkout, but coins are credited only after the server verifies the
// transaction (and the webhook re-verifies it) against the canonical package
// table. The ledger call is idempotent on the Paystack reference.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  COIN_PACKAGES_BY_ID,
  creditPurchasedCoinPackage,
} from './stripeAndMonetization.ts';
import {
  GatewayHttpError,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';
import { getFirebaseAdminAvailability } from './firebaseAdminRest.ts';

const PAYSTACK_API = 'https://api.paystack.co';

function requireFirebaseAdminForMoney(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Financial services are not fully configured (FIREBASE_SERVICE_ACCOUNT_JSON is missing).',
    );
  }
}

export function paystackSecret(): string {
  return String(Deno.env.get('PAYSTACK_SECRET_KEY') || '').trim();
}

export function paystackNgnPerUsd(): number {
  const raw = Number(Deno.env.get('PAYSTACK_NGN_PER_USD') || 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export function paystackAmountKobo(priceUsdCents: number, ngnPerUsd: number): number {
  if (!Number.isFinite(priceUsdCents) || priceUsdCents <= 0 || !Number.isFinite(ngnPerUsd) || ngnPerUsd <= 0) {
    throw new GatewayHttpError(503, 'functions/failed-precondition', 'Paystack NGN conversion is not configured.');
  }
  return Math.max(1, Math.round((priceUsdCents / 100) * ngnPerUsd * 100));
}

function cleanKey(raw: unknown, fallback: string): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 180);
  return cleaned.length >= 3 ? cleaned : fallback;
}

async function paystackRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const secret = paystackSecret();
  if (!secret) throw new GatewayHttpError(503, 'functions/failed-precondition', 'Paystack is not configured.');
  const res = await fetch(`${PAYSTACK_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const json = await res.json().catch(() => null) as { status?: boolean; message?: string; data?: T } | null;
  if (!res.ok || json?.status === false) {
    throw new GatewayHttpError(502, 'functions/unavailable', json?.message || `Paystack request failed (${res.status}).`);
  }
  return (json?.data ?? null) as T;
}

interface PaystackTransaction {
  id?: number;
  reference?: string;
  status?: string;
  amount?: number;
  currency?: string;
  metadata?: Record<string, unknown>;
}

function readCallerEmail(caller: VerifiedCaller): string {
  const email = typeof caller.claims.email === 'string' ? caller.claims.email.trim() : '';
  if (!email || !email.includes('@')) {
    throw new GatewayHttpError(400, 'functions/failed-precondition', 'A verified account email is required for Paystack checkout.');
  }
  return email.slice(0, 254);
}

export async function handleInitializePaystackPurchase(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdminForMoney();
  await enforceRateLimit(supabase, `paystack_init:${caller.uid}`, 5, 60, true);
  const packageId = String(body.packageId || '').trim();
  const pkg = COIN_PACKAGES_BY_ID[packageId];
  if (!pkg) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid coin package.');
  const idempotencyKey = cleanKey(body.idempotencyKey, `paystack_${caller.uid}_${packageId}`);
  const amountKobo = paystackAmountKobo(pkg.priceUsdCents, paystackNgnPerUsd());
  const email = readCallerEmail(caller);
  const callbackUrl = (() => {
    const raw = String(body.callbackUrl || '').trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href.slice(0, 500) : null;
    } catch {
      return null;
    }
  })();

  const { data: existing } = await supabase
    .from('payment_events')
    .select('payload, firebase_uid, status')
    .eq('provider', 'paystack')
    .eq('provider_event_id', `init:${idempotencyKey}`)
    .maybeSingle();
  if (existing?.firebase_uid === caller.uid && existing?.status === 'initialized') {
    const cached = existing.payload as Record<string, unknown> | null;
    if (cached?.packageId === packageId && cached?.authorizationUrl) return { success: true, ...cached };
  }

  const initialized = await paystackRequest<{
    authorization_url?: string;
    access_code?: string;
    reference?: string;
  }>('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email,
      amount: amountKobo,
      currency: 'NGN',
      ...(callbackUrl ? { callback_url: callbackUrl } : {}),
      metadata: {
        firebaseUid: caller.uid,
        userId: caller.uid,
        packageId,
        coins: pkg.coins,
        idempotencyKey,
        gateway: 'supabase_paystack_purchase',
      },
    }),
  });
  if (!initialized?.authorization_url || !initialized?.reference) {
    throw new GatewayHttpError(502, 'functions/unavailable', 'Paystack did not return a checkout URL.');
  }
  const result = {
    packageId,
    coins: pkg.coins,
    amountKobo,
    currency: 'NGN',
    reference: initialized.reference,
    authorizationUrl: initialized.authorization_url,
    accessCode: initialized.access_code || null,
  };
  await supabase.from('payment_events').upsert({
    provider: 'paystack',
    provider_event_id: `init:${idempotencyKey}`,
    event_type: 'initializeCoinPurchase',
    signature_verified: false,
    status: 'initialized',
    firebase_uid: caller.uid,
    amount_minor: amountKobo,
    currency: 'NGN',
    payload: { ...result, idempotencyKey },
  }, { onConflict: 'provider,provider_event_id', ignoreDuplicates: true }).then(() => null, () => null);
  return { success: true, ...result };
}

async function verifyPaystackReference(reference: string): Promise<PaystackTransaction> {
  if (!reference || reference.length > 180) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid Paystack reference is required.');
  }
  const tx = await paystackRequest<PaystackTransaction>(`/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET' });
  if (!tx || String(tx.status || '').toLowerCase() !== 'success') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Paystack transaction is not successful.');
  }
  return tx;
}

export async function settlePaystackReference(
  supabase: SupabaseClient,
  reference: string,
): Promise<Record<string, unknown>> {
  requireFirebaseAdminForMoney();
  const tx = await verifyPaystackReference(reference);
  const metadata = tx.metadata && typeof tx.metadata === 'object' ? tx.metadata : {};
  const uid = String(metadata.firebaseUid || metadata.userId || '');
  const packageId = String(metadata.packageId || '');
  const pkg = COIN_PACKAGES_BY_ID[packageId];
  if (!uid || !pkg) throw new GatewayHttpError(403, 'functions/permission-denied', 'Paystack metadata does not match a coin package.');
  const expectedKobo = paystackAmountKobo(pkg.priceUsdCents, paystackNgnPerUsd());
  if (Number(tx.amount) !== expectedKobo || String(tx.currency || '').toUpperCase() !== 'NGN') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Paystack amount or currency mismatch.');
  }
  const referenceValue = String(tx.reference || reference);

  const credit = await creditPurchasedCoinPackage(supabase, {
    uid,
    packageId,
    coins: pkg.coins,
    grossUsdCents: pkg.priceUsdCents,
    paymentIntentId: referenceValue,
    idempotencyKey: `paystack_coin:${referenceValue}`,
    sourceType: 'coin_purchase',
    provider: 'paystack',
    providerFeeMinor: 0,
  });

  const result = {
    success: true,
    packageId,
    coinsAdded: pkg.coins,
    newBalance: credit.newBalance,
    transactionId: credit.ledgerId,
    reference: referenceValue,
    provider: 'paystack',
  };
  await supabase.from('payment_events').upsert({
    provider: 'paystack',
    provider_event_id: `charge:${referenceValue}`,
    event_type: 'charge.success',
    signature_verified: true,
    status: 'processed',
    firebase_uid: uid,
    amount_minor: expectedKobo,
    currency: 'NGN',
    payload: { result, txId: tx.id ?? null },
    processed_at: new Date().toISOString(),
  }, { onConflict: 'provider,provider_event_id', ignoreDuplicates: true }).then(() => null, () => null);
  return result;
}

export async function handleVerifyPaystackPurchase(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `paystack_verify:${caller.uid}`, 10, 60, true);
  const tx = await verifyPaystackReference(String(body.reference || ''));
  const metadata = tx.metadata && typeof tx.metadata === 'object' ? tx.metadata : {};
  if (String(metadata.firebaseUid || metadata.userId || '') !== caller.uid) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Paystack transaction does not belong to this account.');
  }
  return settlePaystackReference(supabase, String(tx.reference || body.reference));
}
