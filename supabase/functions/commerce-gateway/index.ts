// supabase/functions/commerce-gateway/index.ts
//
// Server-authoritative financial ledger, payment webhook verification, and
// internal Advertising Center gateway (STRICTLY distinct from Google AdSense).
//
// Security invariants:
//   - Never trusts client-supplied balances, prices, payment success, or recipients.
//   - Verifies Stripe webhook HMAC-SHA256 signatures and replay timestamps before
//     recording payment events; returns HTTP 503 if Stripe secrets are unconfigured.
//   - Uses atomic PostgreSQL `arvdoul_apply_ledger_entry` for double-entry wallet
//     mutations so duplicate credits and overdrafts are structurally impossible.
//   - Never fabricates impressions, clicks, conversions, or revenue.
//
// Deploy with `--no-verify-jwt`.

import { buildCorsHeaders, constantTimeEqual, jsonResponse } from '../_shared/firebaseAuth.ts';
import { dispatchAuthoritativeNotification } from '../_shared/notificationPipeline.ts';
import {
  GatewayHttpError,
  assertActiveFirestoreAccount,
  authenticateFirebaseRequest,
  checkBlockedPairServer,
  checkIsAdminCaller,
  createServiceSupabaseClient,
  enforceRateLimit,
  extractFunctionSubpath,
  handleGatewayError,
} from '../_shared/supabaseClient.ts';

const SERVICE_NAME = 'commerce-gateway';
const STRIPE_TOLERANCE_SEC = 300;

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)),
  );
  return Array.from(sig).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyStripeSignature(rawBody: string, sigHeader: string, secret: string): Promise<boolean> {
  if (!rawBody || !sigHeader || !secret) return false;
  const parts = Object.fromEntries(
    sigHeader.split(',').map((pair) => {
      const [k, ...v] = pair.trim().split('=');
      return [k, v.join('=')];
    }),
  );
  const timestamp = Number(parts.t || 0);
  const signature = String(parts.v1 || '').trim();
  if (!timestamp || !signature) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > STRIPE_TOLERANCE_SEC) return false;
  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return constantTimeEqual(expected, signature);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }

  const route = extractFunctionSubpath(req.url, SERVICE_NAME);

  try {
    const stripeSecretConfigured = Boolean(String(Deno.env.get('STRIPE_SECRET_KEY') || '').trim());
    const stripeWebhookSecret = String(Deno.env.get('STRIPE_WEBHOOK_SECRET') || '').trim();

    if (route === '/health' && req.method === 'GET') {
      return jsonResponse({
        success: true,
        service: SERVICE_NAME,
        status: 'ok',
        components: {
          ledger: 'postgresql_atomic',
          stripeApi: stripeSecretConfigured ? 'configured' : 'unconfigured',
          stripeWebhook: stripeWebhookSecret ? 'configured' : 'unconfigured',
          internalAdPlatform: 'configured',
          adsenseBoundary: 'strictly_separate_client_only',
        },
        timestamp: new Date().toISOString(),
      }, 200, req);
    }

    const { supabase } = createServiceSupabaseClient();

    // ------------------------------------------------------------------
    // Stripe webhook (raw-body HMAC verification, NEVER Firebase bearer)
    // ------------------------------------------------------------------
    if (route === '/webhooks/stripe' && req.method === 'POST') {
      if (!stripeWebhookSecret) {
        return jsonResponse({ success: false, error: 'STRIPE_WEBHOOK_SECRET is not configured.' }, 503, req);
      }
      const rawBody = await req.text();
      const sigHeader = req.headers.get('stripe-signature') || '';
      const valid = await verifyStripeSignature(rawBody, sigHeader, stripeWebhookSecret);
      if (!valid) {
        return jsonResponse({ success: false, error: 'Invalid webhook signature.' }, 400, req);
      }
      const evt = JSON.parse(rawBody) as {
        id?: string;
        type?: string;
        data?: { object?: Record<string, unknown> };
      };
      const eventId = String(evt.id || '').trim();
      const eventType = String(evt.type || '').trim();
      if (!eventId || !eventType) {
        return jsonResponse({ success: false, error: 'Malformed webhook event.' }, 400, req);
      }
      const obj = evt.data?.object || {};
      const metadata = (obj.metadata as Record<string, unknown>) || {};
      const firebaseUid = typeof metadata.firebaseUid === 'string' ? metadata.firebaseUid : null;
      const amountMinor = Number(obj.amount_received || obj.amount || 0);
      const currency = String(obj.currency || 'usd').toUpperCase();

      const { error: insertErr } = await supabase.from('payment_events').upsert(
        {
          provider: 'stripe',
          provider_event_id: eventId,
          event_type: eventType,
          signature_verified: true,
          status: 'received',
          firebase_uid: firebaseUid,
          amount_minor: Number.isFinite(amountMinor) ? Math.max(0, Math.round(amountMinor)) : null,
          currency,
          payload: { id: eventId, type: eventType, metadata },
        },
        { onConflict: 'provider,provider_event_id', ignoreDuplicates: true },
      );
      if (insertErr) {
        throw new GatewayHttpError(500, 'functions/internal', insertErr.message);
      }

      if (eventType === 'payment_intent.succeeded' && firebaseUid && amountMinor > 0) {
        const coinsToCredit = Math.max(0, Math.floor(Number(metadata.coins || 0)));
        if (coinsToCredit > 0) {
          const { error: ledgerErr } = await supabase.rpc('arvdoul_apply_ledger_entry', {
            p_idempotency_key: `stripe_pi_${eventId}`,
            p_entry_type: 'coin_purchase',
            p_currency: 'COIN',
            p_debit_uid: 'provider:stripe',
            p_credit_uid: firebaseUid,
            p_amount_minor: coinsToCredit,
            p_actor_uid: firebaseUid,
            p_reference_type: 'stripe_payment_intent',
            p_reference_id: String(obj.id || eventId),
            p_provider: 'stripe',
            p_provider_event_id: eventId,
            p_metadata: { amountMinor, currency },
          });
          if (ledgerErr) {
            await supabase
              .from('payment_events')
              .update({ status: 'failed', last_error: ledgerErr.message.slice(0, 300) })
              .eq('provider', 'stripe')
              .eq('provider_event_id', eventId);
            throw new GatewayHttpError(500, 'functions/internal', ledgerErr.message);
          }
          await dispatchAuthoritativeNotification(supabase, {
            recipientId: firebaseUid,
            type: 'payment_received',
            title: 'Coin purchase completed',
            message: `${coinsToCredit.toLocaleString()} coins have been added to your wallet.`,
            actionUrl: '/coins',
            metadata: { eventId, coins: coinsToCredit },
            idempotencyKey: `stripe_notif_${eventId}`,
          }).catch(() => null);
        }
      }

      await supabase
        .from('payment_events')
        .update({ status: 'processed', processed_at: new Date().toISOString() })
        .eq('provider', 'stripe')
        .eq('provider_event_id', eventId);

      return jsonResponse({ received: true, eventId }, 200, req);
    }

    // All RPC endpoints require verified Firebase user identity
    const caller = await authenticateFirebaseRequest(req, { requireVerified: true, checkRevocation: true });
    if (!caller) throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
    await assertActiveFirestoreAccount(caller.uid, caller.token);
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const rpc = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');

    // ------------------------------------------------------------------
    // Payments fail closed when provider secrets are absent
    // ------------------------------------------------------------------
    if (rpc === 'purchaseCoins' || rpc === 'confirmCoinPurchaseIntent' || rpc === 'fundAdAccount') {
      if (!stripeSecretConfigured) {
        throw new GatewayHttpError(
          503,
          'functions/failed-precondition',
          'Live payments are disabled until Stripe provider credentials and webhooks are configured.',
        );
      }
      throw new GatewayHttpError(
        503,
        'functions/unimplemented',
        'Payment settlement requires verified webhook confirmation from the payment provider.',
      );
    }

    // ------------------------------------------------------------------
    // Atomic coin transfers, gifts, spending, withdrawals
    // ------------------------------------------------------------------
    if (rpc === 'transferCoins' || rpc === 'sendGift') {
      await enforceRateLimit(supabase, `wallet_tx:${caller.uid}`, 20, 60);
      const recipientUid = String(body.recipientId || body.toUserId || '').trim();
      const amount = Math.floor(Number(body.amount || body.coinCost || 0));
      const idempotencyKey = String(body.idempotencyKey || `${rpc}:${caller.uid}:${recipientUid}:${crypto.randomUUID()}`).slice(0, 180);
      if (!recipientUid || recipientUid === caller.uid) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid recipientId distinct from caller is required.');
      }
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Amount must be a positive integer within limits.');
      }
      if (await checkBlockedPairServer(caller.uid, recipientUid, caller.token)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Transaction blocked between these accounts.');
      }
      const { data, error } = await supabase.rpc('arvdoul_apply_ledger_entry', {
        p_idempotency_key: idempotencyKey,
        p_entry_type: rpc === 'sendGift' ? 'gift' : 'coin_transfer',
        p_currency: 'COIN',
        p_debit_uid: caller.uid,
        p_credit_uid: recipientUid,
        p_amount_minor: amount,
        p_actor_uid: caller.uid,
        p_reference_type: rpc,
        p_reference_id: typeof body.postId === 'string' ? body.postId : (typeof body.giftId === 'string' ? body.giftId : null),
        p_provider: 'internal',
        p_provider_event_id: null,
        p_metadata: { note: typeof body.note === 'string' ? body.note.slice(0, 200) : '' },
      });
      if (error) {
        if (error.message.includes('INSUFFICIENT_BALANCE')) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'Insufficient coin balance.');
        }
        throw new GatewayHttpError(500, 'functions/internal', error.message);
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (row?.applied) {
        await dispatchAuthoritativeNotification(supabase, {
          recipientId: recipientUid,
          type: rpc === 'sendGift' ? 'gift_received' : 'coins_earned',
          title: rpc === 'sendGift' ? 'You received a gift' : 'Coins received',
          message: `You received ${amount.toLocaleString()} coins.`,
          senderId: caller.uid,
          actionUrl: '/coins',
          metadata: { amount, ledgerId: row.ledger_id },
          idempotencyKey: `tx_notif_${row.ledger_id}`,
        }).catch(() => null);
      }
      return jsonResponse({
        success: true,
        ledgerId: row?.ledger_id || null,
        applied: Boolean(row?.applied),
        balanceAfter: row?.debit_balance_after ?? null,
      }, 200, req);
    }

    if (rpc === 'getCreatorCashBalance') {
      const { data } = await supabase
        .from('wallet_balances')
        .select('currency, available_minor, pending_minor, lifetime_earned_minor, lifetime_spent_minor, payout_hold')
        .eq('firebase_uid', caller.uid);
      return jsonResponse({ success: true, balances: data || [] }, 200, req);
    }

    // ------------------------------------------------------------------
    // Internal Advertising Center (distinct from Google AdSense)
    // ------------------------------------------------------------------
    if (rpc === 'getOrCreateAdAccount') {
      const { data: existing } = await supabase
        .from('ad_accounts')
        .select('*')
        .eq('owner_uid', caller.uid)
        .maybeSingle();
      if (existing) return jsonResponse({ success: true, adAccount: existing }, 200, req);
      const { data: created, error } = await supabase
        .from('ad_accounts')
        .insert({ owner_uid: caller.uid, business_name: typeof body.businessName === 'string' ? body.businessName.slice(0, 120) : null })
        .select('*')
        .single();
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      return jsonResponse({ success: true, adAccount: created }, 200, req);
    }

    if (rpc === 'listAdCampaigns') {
      const { data, error } = await supabase
        .from('ad_campaigns')
        .select('*')
        .eq('owner_uid', caller.uid)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      return jsonResponse({ success: true, campaigns: data || [] }, 200, req);
    }

    if (rpc === 'getEligibleFeedAds') {
      const nowMs = Date.now();
      const { data, error } = await supabase
        .from('ad_campaigns')
        .select('id, owner_uid, name, objective, creative, targeting, budget_total_minor, spent_minor, bid_cpm_minor, starts_at, ends_at')
        .eq('status', 'active')
        .order('bid_cpm_minor', { ascending: false })
        .limit(50);
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      const maxAds = Math.min(Math.max(1, Number(body.limit || 5)), 10);
      const eligible = (data || []).filter((c) => {
        if (Number(c.spent_minor || 0) >= Number(c.budget_total_minor || 0)) return false;
        if (c.starts_at && Date.parse(String(c.starts_at)) > nowMs) return false;
        if (c.ends_at && Date.parse(String(c.ends_at)) < nowMs) return false;
        return true;
      }).slice(0, maxAds);
      return jsonResponse({ success: true, ads: eligible }, 200, req);
    }

    if (rpc === 'recordAdDeliveryEvent') {
      await enforceRateLimit(supabase, `ad_evt:${caller.uid}`, 120, 60);
      const campaignId = String(body.campaignId || '').trim();
      const eventType = String(body.eventType || '').toLowerCase();
      const idempotencyKey = String(body.idempotencyKey || `${eventType}:${campaignId}:${caller.uid}:${Math.floor(Date.now() / 60000)}`).slice(0, 180);
      if (!campaignId || !['impression', 'click', 'conversion'].includes(eventType)) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid campaignId and eventType required.');
      }
      const { error } = await supabase.from('ad_delivery_events').upsert(
        {
          idempotency_key: idempotencyKey,
          campaign_id: campaignId,
          viewer_uid: caller.uid,
          event_type: eventType,
          placement: String(body.placement || 'feed').slice(0, 40),
          billed_minor: 0,
        },
        { onConflict: 'idempotency_key', ignoreDuplicates: true },
      );
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      return jsonResponse({ success: true, recorded: true, idempotencyKey }, 200, req);
    }

    if (rpc === 'getAdBillingLedger') {
      const { data: account } = await supabase
        .from('ad_accounts')
        .select('id')
        .eq('owner_uid', caller.uid)
        .maybeSingle();
      if (!account) return jsonResponse({ success: true, entries: [] }, 200, req);
      const { data, error } = await supabase
        .from('ad_billing_ledger')
        .select('*')
        .eq('ad_account_id', account.id)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      return jsonResponse({ success: true, entries: data || [] }, 200, req);
    }

    // ------------------------------------------------------------------
    // Admin financial health report (real PostgreSQL aggregates)
    // ------------------------------------------------------------------
    if (rpc === 'getFinancialHealthReport') {
      if (!(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
      }
      const [{ count: ledgerCount }, { count: paymentEventCount }, { count: activeCampaignCount }] = await Promise.all([
        supabase.from('financial_ledger').select('id', { count: 'exact', head: true }),
        supabase.from('payment_events').select('id', { count: 'exact', head: true }),
        supabase.from('ad_campaigns').select('id', { count: 'exact', head: true }).eq('status', 'active'),
      ]);
      return jsonResponse({
        success: true,
        report: {
          ledgerEntries: ledgerCount ?? 0,
          paymentEvents: paymentEventCount ?? 0,
          activeInternalCampaigns: activeCampaignCount ?? 0,
          stripeConfigured: stripeSecretConfigured,
          webhookConfigured: Boolean(stripeWebhookSecret),
          generatedAt: new Date().toISOString(),
        },
      }, 200, req);
    }

    return jsonResponse({ success: false, error: { code: 'functions/not-found', message: `Unsupported commerce-gateway route: ${route}` } }, 404, req);
  } catch (err) {
    return handleGatewayError(err, req, SERVICE_NAME);
  }
});
