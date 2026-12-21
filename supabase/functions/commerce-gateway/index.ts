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
import {
  handleAdminResolveAdDispute,
  handleBoostPost,
  handleCreateAdCampaign,
  handleGetAdBillingLedger,
  handleGetAdCampaignAnalytics,
  handleGetEligibleFeedAds,
  handleGetOrCreateAdAccount,
  handleListAdCampaigns,
  handleListAdInvoices,
  handleListAdModerationQueue,
  handleRecordAdDeliveryEvent,
  handleRequestAdRefundOrDispute,
  handleReviewAdCampaign,
  handleSendCreatorTip,
  handleSendLiveGift,
  handleSendLiveTip,
  handleSendMessageGift,
  handleSendVibeGift,
  handleSetAdCampaignStatus,
  handleSubmitAdCampaignForReview,
  handleTrackAdConversion,
  handleUpdateAdCampaign,
} from '../_shared/commerceHandlers.ts';
import {
  COIN_PACKAGES_BY_ID,
  SUBSCRIPTION_GRACE_PERIOD_MS,
  SUBSCRIPTION_TIERS,
  computeAllocationEligibleNetMinor,
  computeCashEconomics,
  creditPurchasedCoinPackage,
  handleAdminListCreatorPayouts,
  handleApproveCreatorPayout,
  handleCancelSubscription,
  handleChangeSubscriptionTier,
  handleConfirmCoinPurchaseIntent,
  handleCreateAffiliateLink,
  handleCreatePayoutAccount,
  handleCreatePromoCode,
  handleCreateSubscription,
  handleFundAdAccount,
  handleGetAd,
  handleGetCreatorCashBalance,
  handleGetCreatorEarningsLedger,
  handleGetCreatorPayouts,
  handleGetPayoutSettings,
  handleGetSponsoredSearchResult,
  handleGetSubscriptionStatus,
  handleGetUserBillingHistory,
  handleListCreatorAffiliateAssets,
  handlePayPerView,
  handlePurchaseCoins,
  handlePurchaseMarketplaceItem,
  handleRecordAdImpression,
  handleRejectCreatorPayout,
  handleReportAd,
  handleRequestCreatorPayout,
  handleSendSparkTip,
  handleTrackAffiliateConversion,
  handleUpdateCreatorTaxProfile,
  handleWatchAd,
} from '../_shared/stripeAndMonetization.ts';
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
      const firebaseUid = typeof metadata.firebaseUid === 'string'
        ? metadata.firebaseUid
        : (typeof metadata.userId === 'string' ? metadata.userId : null);
      const amountMinor = Number(obj.amount_received || obj.amount_paid || obj.amount || 0);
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
        const pkgId = typeof metadata.packageId === 'string' ? metadata.packageId : '';
        const pkg = COIN_PACKAGES_BY_ID[pkgId];
        const coinsToCredit = pkg ? pkg.coins : Math.max(0, Math.floor(Number(metadata.coins || 0)));
        if (metadata.type === 'ad_account_deposit') {
          const piId = String(obj.id || eventId);
          const { data: existingDep } = await supabase
            .from('ad_billing_ledger')
            .select('id')
            .eq('stripe_payment_intent_id', piId)
            .maybeSingle();
          if (!existingDep) {
            let { data: acc } = await supabase.from('ad_accounts').select('*').eq('owner_uid', firebaseUid).maybeSingle();
            if (!acc) {
              const { data: inserted } = await supabase
                .from('ad_accounts')
                .insert({ owner_uid: firebaseUid, currency: 'USD_CENTS', verification_status: 'verified' })
                .select('*')
                .single();
              acc = inserted;
            }
            if (acc) {
              const nextBal = Number(acc.balance_minor || 0) + Math.round(amountMinor);
              await supabase.from('ad_accounts').update({ balance_minor: nextBal, updated_at: new Date().toISOString() }).eq('id', acc.id);
              await supabase.from('ad_billing_ledger').insert({
                ad_account_id: acc.id,
                entry_type: 'deposit',
                amount_minor: Math.round(amountMinor),
                currency: 'USD_CENTS',
                stripe_payment_intent_id: piId,
                status: 'settled',
                metadata: { webhookEventId: eventId, balanceAfterCents: nextBal },
              });
            }
          }
        } else if (coinsToCredit > 0) {
          const key = typeof metadata.idempotencyKey === 'string' && metadata.idempotencyKey
            ? `coin_purchase:${metadata.idempotencyKey}`
            : `stripe_pi_${eventId}`;
          await creditPurchasedCoinPackage(supabase, {
            uid: firebaseUid,
            packageId: pkgId || 'stripe_pkg',
            coins: coinsToCredit,
            grossUsdCents: Math.round(amountMinor),
            paymentIntentId: String(obj.id || eventId),
            idempotencyKey: key,
            sourceType: 'coin_purchase',
          });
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
      } else if (eventType === 'invoice.payment_succeeded') {
        const subId = typeof obj.subscription === 'string' ? obj.subscription : null;
        const invoiceId = String(obj.id || eventId);
        if (subId && amountMinor > 0) {
          const { data: subRow } = await supabase
            .from('user_subscriptions')
            .select('*')
            .eq('stripe_subscription_id', subId)
            .maybeSingle();
          const tierCfg = subRow?.tier ? SUBSCRIPTION_TIERS[String(subRow.tier)] : null;
          if (subRow && tierCfg && String(obj.billing_reason || '') !== 'subscription_create') {
            await creditPurchasedCoinPackage(supabase, {
              uid: subRow.firebase_uid,
              packageId: `sub_${subRow.tier}`,
              coins: tierCfg.coinsPerMonth,
              grossUsdCents: Math.round(amountMinor),
              paymentIntentId: invoiceId,
              invoiceId,
              idempotencyKey: `sub_grant_inv_${invoiceId}`,
              sourceType: 'subscription_grant',
            });
            const eligibleNet = computeAllocationEligibleNetMinor(Math.round(amountMinor));
            const subEcon = computeCashEconomics({ grossUsdCents: Math.round(amountMinor), coinsLiabilityCents: eligibleNet });
            await supabase.from('platform_revenue_entries').upsert({
              idempotency_key: `sub_inv_${invoiceId}`,
              entry_type: 'subscription_invoice',
              accounting_category: 'recognized_subscription_margin',
              firebase_uid: subRow.firebase_uid,
              reference_type: 'stripe_invoice',
              reference_id: invoiceId,
              currency: 'USD',
              gross_minor: Math.round(amountMinor),
              stripe_fee_minor: subEcon.stripeFeeCents,
              reserve_minor: subEcon.reserveCents,
              coin_liability_minor: eligibleNet,
              net_revenue_minor: subEcon.netRevenueCents,
              net_profit_minor: subEcon.netProfitCents,
              margin_bps: subEcon.marginBps,
              metadata: { tier: subRow.tier, subscriptionId: subId, billingReason: obj.billing_reason || 'subscription_cycle' },
            }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
          }
          if (subRow) {
            await supabase.from('user_subscriptions').update({
              status: 'active',
              latest_invoice_id: invoiceId,
              grace_period_ends_at: null,
              updated_at: new Date().toISOString(),
            }).eq('firebase_uid', subRow.firebase_uid);
          }
        }
      } else if (eventType === 'invoice.payment_failed') {
        const subId = typeof obj.subscription === 'string' ? obj.subscription : null;
        if (subId) {
          const graceEnds = new Date(Date.now() + SUBSCRIPTION_GRACE_PERIOD_MS).toISOString();
          await supabase.from('user_subscriptions').update({
            status: 'past_due',
            last_payment_failed_at: new Date().toISOString(),
            last_failed_invoice: String(obj.id || eventId),
            grace_period_ends_at: graceEnds,
            updated_at: new Date().toISOString(),
          }).eq('stripe_subscription_id', subId);
        }
      } else if (eventType === 'customer.subscription.deleted' || eventType === 'customer.subscription.updated') {
        const subId = String(obj.id || '');
        if (subId) {
          const nextStatus = eventType === 'customer.subscription.deleted' ? 'canceled' : String(obj.status || 'active');
          await supabase.from('user_subscriptions').update({
            status: nextStatus,
            cancel_at_period_end: Boolean(obj.cancel_at_period_end),
            current_period_end: obj.current_period_end ? new Date(Number(obj.current_period_end) * 1000).toISOString() : undefined,
            updated_at: new Date().toISOString(),
          }).eq('stripe_subscription_id', subId);
        }
      } else if (eventType === 'account.updated') {
        const acctId = String(obj.id || '');
        if (acctId) {
          const payoutsEnabled = Boolean(obj.payouts_enabled);
          const chargesEnabled = Boolean(obj.charges_enabled);
          const detailsSubmitted = Boolean(obj.details_submitted);
          await supabase.from('payout_settings').update({
            payouts_enabled: payoutsEnabled,
            charges_enabled: chargesEnabled,
            details_submitted: detailsSubmitted,
            status: payoutsEnabled ? 'ready' : (detailsSubmitted ? 'onboarding' : 'restricted'),
            updated_at: new Date().toISOString(),
          }).eq('stripe_account_id', acctId);
        }
      } else if (eventType === 'charge.dispute.created' && firebaseUid) {
        await supabase.from('wallet_balances').update({ payout_hold: true, updated_at: new Date().toISOString() }).eq('firebase_uid', firebaseUid);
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
    const callerDoc = await assertActiveFirestoreAccount(caller.uid, caller.token);
    const body = (req.method === 'POST' ? await req.json().catch(() => ({})) : {}) as Record<string, unknown>;
    const rpc = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');

    // ------------------------------------------------------------------
    // Disabled legacy coin-inflation / cash-arbitrage RPCs (parity with monetization.js)
    // ------------------------------------------------------------------
    if (rpc === 'addCoins') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Free coin rewards are disabled. Coins are available only through a verified purchase.');
    }
    if (rpc === 'transferCoins') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Coin transfers are disabled. Send a gift/tip to support a creator.');
    }
    if (rpc === 'requestWithdrawal') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Coin withdrawals are disabled. Creator payouts are requested from your cash earnings balance.');
    }

    // ------------------------------------------------------------------
    // Stripe PaymentIntents & Subscriptions
    // ------------------------------------------------------------------
    if (rpc === 'purchaseCoins') {
      return jsonResponse(await handlePurchaseCoins(supabase, caller, body), 200, req);
    }
    if (rpc === 'confirmCoinPurchaseIntent') {
      return jsonResponse(await handleConfirmCoinPurchaseIntent(supabase, caller, body), 200, req);
    }
    if (rpc === 'fundAdAccount') {
      return jsonResponse(await handleFundAdAccount(supabase, caller, body), 200, req);
    }
    if (rpc === 'getSubscriptionStatus') {
      return jsonResponse(await handleGetSubscriptionStatus(supabase, caller), 200, req);
    }
    if (rpc === 'createSubscription') {
      return jsonResponse(await handleCreateSubscription(supabase, caller, body), 200, req);
    }
    if (rpc === 'changeSubscriptionTier') {
      return jsonResponse(await handleChangeSubscriptionTier(supabase, caller, body), 200, req);
    }
    if (rpc === 'cancelSubscription') {
      return jsonResponse(await handleCancelSubscription(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Gifts, Tips, Boosts, PPV & Marketplace
    // ------------------------------------------------------------------
    if (rpc === 'sendGift') {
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
        p_entry_type: 'gift',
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
          type: 'gift_received',
          title: 'You received a gift',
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

    if (rpc === 'sendCreatorTip') {
      return jsonResponse(await handleSendCreatorTip(supabase, caller, body), 200, req);
    }
    if (rpc === 'sendMessageGift') {
      return jsonResponse(await handleSendMessageGift(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'sendVibeGift') {
      return jsonResponse(await handleSendVibeGift(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'sendLiveGift') {
      return jsonResponse(await handleSendLiveGift(supabase, caller, body), 200, req);
    }
    if (rpc === 'sendLiveTip') {
      return jsonResponse(await handleSendLiveTip(supabase, caller, body), 200, req);
    }
    if (rpc === 'boostPost') {
      return jsonResponse(await handleBoostPost(supabase, caller, body), 200, req);
    }
    if (rpc === 'payPerView') {
      return jsonResponse(await handlePayPerView(supabase, caller, body), 200, req);
    }
    if (rpc === 'sendTip') {
      return jsonResponse(await handleSendSparkTip(supabase, caller, body), 200, req);
    }
    if (rpc === 'purchaseMarketplaceItem') {
      return jsonResponse(await handlePurchaseMarketplaceItem(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Creator Cash Balance, Payouts, Tax Profiles, Billing History & Affiliates
    // ------------------------------------------------------------------
    if (rpc === 'getCreatorCashBalance') {
      return jsonResponse(await handleGetCreatorCashBalance(supabase, caller), 200, req);
    }
    if (rpc === 'getPayoutSettings') {
      return jsonResponse(await handleGetPayoutSettings(supabase, caller), 200, req);
    }
    if (rpc === 'createPayoutAccount') {
      return jsonResponse(await handleCreatePayoutAccount(supabase, caller, body), 200, req);
    }
    if (rpc === 'requestCreatorPayout') {
      return jsonResponse(await handleRequestCreatorPayout(supabase, caller, body), 200, req);
    }
    if (rpc === 'getCreatorPayouts') {
      return jsonResponse(await handleGetCreatorPayouts(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminListCreatorPayouts') {
      return jsonResponse(await handleAdminListCreatorPayouts(supabase, caller, body), 200, req);
    }
    if (rpc === 'approveCreatorPayout') {
      return jsonResponse(await handleApproveCreatorPayout(supabase, caller, body), 200, req);
    }
    if (rpc === 'rejectCreatorPayout') {
      return jsonResponse(await handleRejectCreatorPayout(supabase, caller, body), 200, req);
    }
    if (rpc === 'updateCreatorTaxProfile') {
      return jsonResponse(await handleUpdateCreatorTaxProfile(supabase, caller, body), 200, req);
    }
    if (rpc === 'getCreatorEarningsLedger') {
      return jsonResponse(await handleGetCreatorEarningsLedger(supabase, caller, body), 200, req);
    }
    if (rpc === 'getUserBillingHistory') {
      return jsonResponse(await handleGetUserBillingHistory(supabase, caller), 200, req);
    }
    if (rpc === 'createAffiliateLink') {
      return jsonResponse(await handleCreateAffiliateLink(supabase, caller, body), 200, req);
    }
    if (rpc === 'createPromoCode') {
      return jsonResponse(await handleCreatePromoCode(supabase, caller, body), 200, req);
    }
    if (rpc === 'listCreatorAffiliateAssets') {
      return jsonResponse(await handleListCreatorAffiliateAssets(supabase, caller), 200, req);
    }
    if (rpc === 'trackAffiliateConversion') {
      return jsonResponse(await handleTrackAffiliateConversion(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Internal Advertising Center & Non-Coin Watch/Impression/Report Endpoints
    // ------------------------------------------------------------------
    if (rpc === 'getAd') {
      return jsonResponse(await handleGetAd(supabase, caller, body), 200, req);
    }
    if (rpc === 'watchAd') {
      return jsonResponse(await handleWatchAd(supabase, caller, body), 200, req);
    }
    if (rpc === 'recordAdImpression') {
      return jsonResponse(await handleRecordAdImpression(supabase, caller, body), 200, req);
    }
    if (rpc === 'reportAd') {
      return jsonResponse(await handleReportAd(supabase, caller, body), 200, req);
    }
    if (rpc === 'getSponsoredSearchResult') {
      return jsonResponse(await handleGetSponsoredSearchResult(supabase, caller, body), 200, req);
    }
    if (rpc === 'getOrCreateAdAccount') {
      return jsonResponse(await handleGetOrCreateAdAccount(supabase, caller, body), 200, req);
    }
    if (rpc === 'createAdCampaign') {
      return jsonResponse(await handleCreateAdCampaign(supabase, caller, body), 200, req);
    }
    if (rpc === 'updateAdCampaign') {
      return jsonResponse(await handleUpdateAdCampaign(supabase, caller, body), 200, req);
    }
    if (rpc === 'setAdCampaignStatus') {
      return jsonResponse(await handleSetAdCampaignStatus(supabase, caller, body), 200, req);
    }
    if (rpc === 'submitAdCampaignForReview') {
      return jsonResponse(await handleSubmitAdCampaignForReview(supabase, caller, body), 200, req);
    }
    if (rpc === 'listAdCampaigns') {
      return jsonResponse(await handleListAdCampaigns(supabase, caller, body), 200, req);
    }
    if (rpc === 'getEligibleFeedAds') {
      return jsonResponse(await handleGetEligibleFeedAds(supabase, caller, body), 200, req);
    }
    if (rpc === 'getAdCampaignAnalytics') {
      return jsonResponse(await handleGetAdCampaignAnalytics(supabase, caller, body), 200, req);
    }
    if (rpc === 'recordAdDeliveryEvent') {
      return jsonResponse(await handleRecordAdDeliveryEvent(supabase, caller, body), 200, req);
    }
    if (rpc === 'trackAdConversion') {
      return jsonResponse(await handleTrackAdConversion(supabase, caller, body), 200, req);
    }
    if (rpc === 'getAdBillingLedger') {
      return jsonResponse(await handleGetAdBillingLedger(supabase, caller, body), 200, req);
    }
    if (rpc === 'listAdInvoices') {
      return jsonResponse(await handleListAdInvoices(supabase, caller, body), 200, req);
    }
    if (rpc === 'requestAdRefundOrDispute') {
      return jsonResponse(await handleRequestAdRefundOrDispute(supabase, caller, body), 200, req);
    }
    if (rpc === 'listAdModerationQueue') {
      return jsonResponse(await handleListAdModerationQueue(supabase, caller, body), 200, req);
    }
    if (rpc === 'reviewAdCampaign') {
      return jsonResponse(await handleReviewAdCampaign(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminResolveAdDispute') {
      return jsonResponse(await handleAdminResolveAdDispute(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Admin financial health report (real PostgreSQL aggregates)
    // ------------------------------------------------------------------
    if (rpc === 'getFinancialHealthReport') {
      if (!(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin privileges required.');
      }
      const [{ count: ledgerCount }, { count: paymentEventCount }, { count: activeCampaignCount }, { data: revRows }] = await Promise.all([
        supabase.from('financial_ledger').select('id', { count: 'exact', head: true }),
        supabase.from('payment_events').select('id', { count: 'exact', head: true }),
        supabase.from('ad_campaigns').select('id', { count: 'exact', head: true }).eq('status', 'active'),
        supabase.from('platform_revenue_entries').select('gross_minor, net_profit_minor').limit(500),
      ]);
      let totalGrossMinor = 0;
      let totalNetProfitMinor = 0;
      for (const r of revRows || []) {
        totalGrossMinor += Number(r.gross_minor || 0);
        totalNetProfitMinor += Number(r.net_profit_minor || 0);
      }
      return jsonResponse({
        success: true,
        report: {
          ledgerEntries: ledgerCount ?? 0,
          paymentEvents: paymentEventCount ?? 0,
          activeInternalCampaigns: activeCampaignCount ?? 0,
          totalGrossMinor,
          totalNetProfitMinor,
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
