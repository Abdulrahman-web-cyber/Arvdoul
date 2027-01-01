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

import { buildCorsHeaders, constantTimeEqual, jsonResponse ,
  verifyRequestAppCheck
} from '../_shared/firebaseAuth.ts';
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
  handleSendPostGift,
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
  findSubscriptionByStripeId,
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
  handleSpendCoins,
  handleTrackAffiliateConversion,
  handleUpdateCreatorTaxProfile,
  handleWatchAd,
  patchPayoutSettingsByStripeAccount,
  patchSubscriptionByStripeId,
  resolveStripeChargeInvoiceId,
} from '../_shared/stripeAndMonetization.ts';
import {
  handleInitializePaystackPurchase,
  handleVerifyPaystackPurchase,
  paystackSecret,
  settlePaystackReference,
} from '../_shared/paystackHandlers.ts';
import {
  handleAdminAdjustCoinBalance,
  handleAdminAdvanceHistoricalPnlRollup,
  handleAdminClearPayoutHold,
  handleAdminDecideWithdrawal,
  handleAdminInspectUserFinance,
  handleAdminListFinancialReconciliations,
  handleAdminQueryFinancialLedger,
  handleAdminRunFinancialReconciliation,
  handleAdminUpdateReconciliationFinding,
  handleGetEconomySummary,
} from '../_shared/adminGovernanceHandlers.ts';
import { firestorePatchDoc } from '../_shared/firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from '../_shared/notificationPipeline.ts';
import {
  GatewayHttpError,
  assertActiveFirestoreAccount,
  authenticateFirebaseRequest,
  checkIsAdminCaller,
  createServiceSupabaseClient,
  extractFunctionSubpath,
  handleGatewayError,
} from '../_shared/supabaseClient.ts';

const SERVICE_NAME = 'commerce-gateway';
const STRIPE_TOLERANCE_SEC = 300;

type GatewaySupabase = ReturnType<typeof createServiceSupabaseClient>['supabase'];

// Refunds and chargebacks reduce the cash the platform kept, but the original
// `platform_revenue_entries` row is intentionally immutable. Record a separate
// negative reversal so the financial report does not keep counting refunded
// revenue. A won dispute writes the offsetting restore entry.
async function recordRevenueReversal(
  supabase: GatewaySupabase,
  params: { lookupId: string; reversalKey: string; amountMinor: number; restore?: boolean },
) {
  const { lookupId, reversalKey, amountMinor, restore = false } = params;
  if (!lookupId) return;
  const refundKey = `revenue_refund_${reversalKey}`;
  if (restore) {
    const { data: refundRow } = await supabase
      .from('platform_revenue_entries')
      .select('gross_minor, net_profit_minor, reference_type, reference_id')
      .eq('idempotency_key', refundKey)
      .maybeSingle();
    if (!refundRow || Number(refundRow.gross_minor || 0) <= 0) return;
    await supabase.from('platform_revenue_entries').upsert({
      idempotency_key: `revenue_restore_${reversalKey}`,
      entry_type: 'refund_restore',
      accounting_category: 'reversal_restore',
      reference_type: refundRow.reference_type || 'stripe',
      reference_id: refundRow.reference_id || lookupId,
      currency: 'USD',
      gross_minor: Number(refundRow.gross_minor || 0),
      net_profit_minor: -Number(refundRow.net_profit_minor || 0),
      metadata: { reversalKey, restored: true, source: 'stripe_webhook' },
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
    return;
  }
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) return;
  const { data: original } = await supabase
    .from('platform_revenue_entries')
    .select('gross_minor, net_profit_minor, reference_type, reference_id, firebase_uid')
    .in('entry_type', ['coin_sale', 'subscription_invoice'])
    .eq('reference_id', lookupId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  const originalGross = Number(original?.gross_minor || 0);
  if (!original || originalGross <= 0) return;
  const grossMinor = Math.min(Math.round(amountMinor), originalGross);
  const profitMinor = Math.round(
    (Number(original.net_profit_minor || 0) * grossMinor) / originalGross,
  );
  await supabase.from('platform_revenue_entries').upsert({
    idempotency_key: refundKey,
    entry_type: 'refund',
    accounting_category: 'refund_reversal',
    firebase_uid: original.firebase_uid || null,
    reference_type: original.reference_type || 'stripe',
    reference_id: original.reference_id || lookupId,
    currency: 'USD',
    gross_minor: grossMinor,
    net_profit_minor: -profitMinor,
    metadata: { reversalKey, source: 'stripe_webhook' },
  }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
}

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

async function hmacSha512Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyPaystackSignature(rawBody: string, signature: string, secret: string): Promise<boolean> {
  if (!signature || !secret) return false;
  const expected = await hmacSha512Hex(secret, rawBody);
  return constantTimeEqual(expected, signature);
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
          paystack: paystackSecret() ? 'configured' : 'unconfigured',
          internalAdPlatform: 'configured',
          adsenseBoundary: 'strictly_separate_client_only',
        },
        timestamp: new Date().toISOString(),
      }, 200, req);
    }

    const { supabase } = createServiceSupabaseClient();

    // ------------------------------------------------------------------
    // Paystack webhook (raw-body HMAC-SHA512 verification)
    // ------------------------------------------------------------------
    if (route === '/webhooks/paystack' && req.method === 'POST') {
      const paystackKey = paystackSecret();
      if (!paystackKey) {
        return jsonResponse({ success: false, error: 'PAYSTACK_SECRET_KEY is not configured.' }, 503, req);
      }
      const rawBody = await req.text();
      const signature = String(req.headers.get('x-paystack-signature') || '');
      if (!await verifyPaystackSignature(rawBody, signature, paystackKey)) {
        return jsonResponse({ success: false, error: 'Invalid Paystack webhook signature.' }, 400, req);
      }
      const evt = JSON.parse(rawBody) as { event?: string; data?: Record<string, unknown> };
      if (String(evt.event || '') !== 'charge.success') {
        return jsonResponse({ success: true, ignored: true }, 200, req);
      }
      const reference = String(evt.data?.reference || '').trim();
      if (!reference) return jsonResponse({ success: false, error: 'Missing Paystack reference.' }, 400, req);
      const result = await settlePaystackReference(supabase, reference);
      return jsonResponse({ success: true, result }, 200, req);
    }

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
      const metadataUid = typeof metadata.firebaseUid === 'string'
        ? metadata.firebaseUid
        : (typeof metadata.userId === 'string' ? metadata.userId : null);
      const providerPaymentId = String(obj.payment_intent || obj.id || '').trim();
      let resolvedUid = metadataUid;
      if (!resolvedUid && providerPaymentId) {
        const { data: orderRow } = await supabase
          .from('payment_orders')
          .select('firebase_uid')
          .eq('provider', 'stripe')
          .eq('provider_payment_id', providerPaymentId)
          .maybeSingle();
        resolvedUid = orderRow?.firebase_uid ? String(orderRow.firebase_uid) : null;
      }
      // Subscription orders are keyed by invoice, not PaymentIntent, and ad
      // deposits are not coin orders at all. Without resolving those shapes the
      // dispute/refund handler saw no uid and skipped the restoration or hold.
      if (!resolvedUid && (eventType === 'charge.refunded' || eventType.startsWith('charge.dispute.'))) {
        const eventInvoice = typeof obj.invoice === 'string'
          ? obj.invoice
          : (obj.invoice && typeof obj.invoice === 'object'
            ? String((obj.invoice as Record<string, unknown>).id || '')
            : '');
        const eventCharge = typeof obj.charge === 'string'
          ? obj.charge
          : (obj.charge && typeof obj.charge === 'object'
            ? String((obj.charge as Record<string, unknown>).id || '')
            : '');
        const invoiceId = eventInvoice || await resolveStripeChargeInvoiceId(eventCharge || null);
        const lookupId = invoiceId || providerPaymentId;
        if (lookupId) {
          const { data: orderRow } = await supabase
            .from('payment_orders')
            .select('firebase_uid')
            .eq('provider', 'stripe')
            .eq('provider_payment_id', lookupId)
            .maybeSingle();
          resolvedUid = orderRow?.firebase_uid ? String(orderRow.firebase_uid) : null;
        }
      }
      if (!resolvedUid && providerPaymentId) {
        const { data: depositRow } = await supabase
          .from('ad_billing_ledger')
          .select('ad_account_id')
          .eq('entry_type', 'deposit')
          .eq('stripe_payment_intent_id', providerPaymentId)
          .maybeSingle();
        if (depositRow?.ad_account_id) {
          const { data: adAccount } = await supabase
            .from('ad_accounts')
            .select('owner_uid')
            .eq('id', depositRow.ad_account_id)
            .maybeSingle();
          resolvedUid = adAccount?.owner_uid ? String(adAccount.owner_uid) : null;
        }
      }
      const firebaseUid = resolvedUid;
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
        const coinsToCredit = pkg
          && currency === 'USD'
          && Math.round(amountMinor) === pkg.priceUsdCents
          ? pkg.coins
          : 0;
        if (metadata.type === 'ad_account_deposit') {
          const piId = String(obj.id || eventId);
          const { error: depositErr } = await supabase.rpc('arvdoul_apply_ad_deposit', {
            p_owner_uid: firebaseUid,
            p_amount_minor: Math.round(amountMinor),
            p_idempotency_key: `ad_deposit:${piId}`,
            p_stripe_payment_intent_id: piId,
            p_metadata: { webhookEventId: eventId, source: 'stripe_webhook' },
          });
          if (depositErr) {
            throw new GatewayHttpError(500, 'functions/internal', depositErr.message);
          }
        } else if (coinsToCredit > 0 && metadata.gateway === 'supabase_coin_purchase') {
          // Only a PaymentIntent created by this gateway is credited here. The
          // legacy Firebase receiver also listens to payment_intent.succeeded;
          // without the marker a Firebase purchase would be credited twice by
          // two idempotency stores (N1009).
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
        const billingReason = String(obj.billing_reason || '');
        if (subId) {
          const subRow = await findSubscriptionByStripeId(subId);
          const tier = subRow?.tier ? String(subRow.tier) : '';
          const tierCfg = SUBSCRIPTION_TIERS[tier];
          const subscriberUid = subRow ? String(subRow.userId || '') : '';
          // A proration (`subscription_update`) is a delta, not a month. Grant
          // only a real billing cycle (or a manually issued invoice); the first
          // month is granted by `handleCreateSubscription` under
          // `sub_first_<invoice|subscription id>`.
          const grantable = billingReason === 'subscription_cycle' || billingReason === 'manual';
          const isInitialSubInvoice = billingReason === 'subscription_create';
          const grantableAmount = Math.max(0, Math.round(amountMinor));
          const shouldGrant = Boolean(subRow && subscriberUid && tierCfg && grantable && grantableAmount > 0);
          let eligibleNet = 0;
          if (shouldGrant) {
            await creditPurchasedCoinPackage(supabase, {
              uid: subscriberUid,
              packageId: `sub_${tier}`,
              coins: tierCfg.coinsPerMonth,
              grossUsdCents: grantableAmount,
              paymentIntentId: invoiceId,
              invoiceId,
              idempotencyKey: `sub_grant_inv_${invoiceId}`,
              sourceType: 'subscription_grant',
            });
            eligibleNet = computeAllocationEligibleNetMinor(grantableAmount);
          } else if (isInitialSubInvoice && subRow && subscriberUid && tierCfg && grantableAmount > 0) {
            // The initial coin allocation was already credited in
            // handleCreateSubscription (`coin_sale_*` carries 0 cash), so
            // include its liability here when computing recognized margin.
            eligibleNet = computeAllocationEligibleNetMinor(grantableAmount);
          }
          // A paid invoice is revenue even when it grants no coins: proration,
          // tax/credit adjustments, and a cycle whose tier is missing.
          if (subRow && subscriberUid && grantableAmount > 0) {
            const recognizedMargin = (shouldGrant || isInitialSubInvoice) && eligibleNet > 0;
            const subEcon = computeCashEconomics({ grossUsdCents: grantableAmount, coinsLiabilityCents: eligibleNet });
            const { error: revenueErr } = await supabase.from('platform_revenue_entries').upsert({
              idempotency_key: `sub_inv_${invoiceId}`,
              entry_type: 'subscription_invoice',
              accounting_category: recognizedMargin ? 'recognized_subscription_margin' : 'subscription_adjustment',
              firebase_uid: subscriberUid,
              reference_type: 'stripe_invoice',
              reference_id: invoiceId,
              currency: 'USD',
              gross_minor: grantableAmount,
              stripe_fee_minor: subEcon.stripeFeeCents,
              reserve_minor: subEcon.reserveCents,
              coin_liability_minor: eligibleNet,
              net_revenue_minor: subEcon.netRevenueCents,
              net_profit_minor: subEcon.netProfitCents,
              margin_bps: subEcon.marginBps,
              metadata: { tier, subscriptionId: subId, billingReason, granted: shouldGrant },
            }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
            if (revenueErr) {
              throw new GatewayHttpError(500, 'functions/internal', revenueErr.message);
            }
          }
          // A fully credit-covered renewal has amount_paid = 0 but is still a
          // successful period. Patch status outside the amount check.
          if (subRow && subscriberUid) {
            await patchSubscriptionByStripeId(subId, {
              status: 'active',
              latestInvoice: invoiceId,
              gracePeriodEndsAt: null,
            });
          }
        }
      } else if (eventType === 'invoice.payment_failed') {
        const subId = typeof obj.subscription === 'string' ? obj.subscription : null;
        if (subId) {
          await patchSubscriptionByStripeId(subId, {
            status: 'past_due',
            lastPaymentFailedAt: new Date(),
            lastFailedInvoice: String(obj.id || eventId),
            gracePeriodEndsAt: new Date(Date.now() + SUBSCRIPTION_GRACE_PERIOD_MS),
          });
        }
      } else if (eventType === 'customer.subscription.deleted' || eventType === 'customer.subscription.updated') {
        const subId = String(obj.id || '');
        if (subId) {
          const nextStatus = eventType === 'customer.subscription.deleted' ? 'canceled' : String(obj.status || 'active');
          await patchSubscriptionByStripeId(subId, {
            status: nextStatus,
            cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
            ...(obj.current_period_end
              ? { currentPeriodEnd: new Date(Number(obj.current_period_end) * 1000) }
              : {}),
          });
        }
      } else if (eventType === 'account.updated') {
        const acctId = String(obj.id || '');
        if (acctId) {
          const payoutsEnabled = Boolean(obj.payouts_enabled);
          const chargesEnabled = Boolean(obj.charges_enabled);
          const detailsSubmitted = Boolean(obj.details_submitted);
          await patchPayoutSettingsByStripeAccount(acctId, {
            payoutsEnabled,
            chargesEnabled,
            detailsSubmitted,
            status: payoutsEnabled ? 'ready' : (detailsSubmitted ? 'onboarding' : 'restricted'),
          });
        }
      } else if (eventType === 'charge.refunded') {
        const chargeInvoice = obj.invoice;
        const chargeInvoiceId = typeof chargeInvoice === 'string'
          ? chargeInvoice
          : (chargeInvoice && typeof chargeInvoice === 'object'
            ? String((chargeInvoice as Record<string, unknown>).id || '')
            : '');
        // Prefer the invoice id: subscription grants (first month and renewals)
        // are stored under it. A one-time coin purchase has no charge invoice
        // and falls back to the PaymentIntent id.
        const refundLookupId = chargeInvoiceId || providerPaymentId;
        const refunds = Array.isArray((obj.refunds as Record<string, unknown> | undefined)?.data)
          ? ((obj.refunds as { data: Array<Record<string, unknown>> }).data)
          : [];
        const rows = refunds.length > 0
          ? refunds.map((refund) => ({
            key: String(refund.id || `${eventId}_${refund.amount || 0}`),
            amount: Math.round(Number(refund.amount || 0)),
            // Subscription grants are keyed by invoice. A refund object also
            // carries a PaymentIntent, so prefer the invoice whenever the
            // charge has one; only a one-time coin purchase falls back to PI.
            paymentIntent: String(refundLookupId || refund.payment_intent || ''),
          }))
          : [{ key: eventId, amount: Math.round(Number(obj.amount_refunded || obj.amount || 0)), paymentIntent: refundLookupId }];
        for (const row of rows) {
          if (!row.paymentIntent || row.amount <= 0) continue;
          const { data: reversal, error: reversalErr } = await supabase.rpc('arvdoul_reverse_coin_purchase', {
            p_provider: 'stripe',
            p_provider_payment_id: row.paymentIntent,
            p_reversal_key: `refund_${row.key}`,
            p_reversal_amount_minor: row.amount,
            p_is_dispute: false,
            p_metadata: { eventId, eventType, source: 'stripe_webhook' },
          });
          if (reversalErr && !reversalErr.message.includes('PAYMENT_ORDER_NOT_FOUND')) {
            throw new GatewayHttpError(500, 'functions/internal', reversalErr.message);
          }
          const rev = (Array.isArray(reversal) ? reversal[0] : reversal) as Record<string, unknown> | null;
          if (reversalErr?.message.includes('PAYMENT_ORDER_NOT_FOUND')) {
            // An ad-account deposit is not a coin order. Reverse the remaining
            // ad balance instead of acknowledging the refund and leaving it
            // spendable.
            const { error: adErr } = await supabase.rpc('arvdoul_reverse_ad_deposit', {
              p_provider: 'stripe',
              p_provider_payment_id: row.paymentIntent,
              p_reversal_key: `ad_refund_${row.key}`,
              p_reversal_amount_minor: row.amount,
              p_is_dispute: false,
              p_metadata: { eventId, eventType, source: 'stripe_webhook' },
            });
            if (adErr && !adErr.message.includes('AD_DEPOSIT_NOT_FOUND')) {
              throw new GatewayHttpError(500, 'functions/internal', adErr.message);
            }
          }
          if (!reversalErr?.message.includes('PAYMENT_ORDER_NOT_FOUND')) {
            await recordRevenueReversal(supabase, {
              lookupId: row.paymentIntent,
              reversalKey: `refund_${row.key}`,
              amountMinor: row.amount,
            });
          }
          if (rev && Number(rev.unrecovered_coins) > 0 && firebaseUid) {
            await Promise.all([
              supabase.from('wallet_balances').update({ payout_hold: true, updated_at: new Date().toISOString() }).eq('firebase_uid', firebaseUid),
              firestorePatchDoc(`users_private/${firebaseUid}`, {
                payoutHold: true,
                payoutHoldReason: 'stripe_refund_shortfall',
                payoutHoldUpdatedAt: new Date(),
                updatedAt: new Date(),
              }, { useAdmin: true }).catch(() => null),
            ]);
          }
        }
      } else if (eventType === 'charge.dispute.created') {
        const disputeAmount = Math.round(Number(obj.amount || 0));
        const disputeCharge = obj.charge;
        const disputeChargeId = typeof disputeCharge === 'string'
          ? disputeCharge
          : (disputeCharge && typeof disputeCharge === 'object'
            ? String((disputeCharge as Record<string, unknown>).id || '')
            : '');
        const disputeInvoiceId = await resolveStripeChargeInvoiceId(disputeChargeId || null);
        const disputeLookupId = disputeInvoiceId || providerPaymentId;
        if (disputeLookupId && disputeAmount > 0) {
          const { data: reversal, error: reversalErr } = await supabase.rpc('arvdoul_reverse_coin_purchase', {
            p_provider: 'stripe',
            p_provider_payment_id: disputeLookupId,
            p_reversal_key: `dispute_${String(obj.id || eventId)}`,
            p_reversal_amount_minor: disputeAmount,
            p_is_dispute: true,
            p_metadata: { eventId, eventType, source: 'stripe_webhook' },
          });
          if (reversalErr && !reversalErr.message.includes('PAYMENT_ORDER_NOT_FOUND')) {
            throw new GatewayHttpError(500, 'functions/internal', reversalErr.message);
          }
          const rev = (Array.isArray(reversal) ? reversal[0] : reversal) as Record<string, unknown> | null;
          if (reversalErr?.message.includes('PAYMENT_ORDER_NOT_FOUND')) {
            const { error: adErr } = await supabase.rpc('arvdoul_reverse_ad_deposit', {
              p_provider: 'stripe',
              p_provider_payment_id: disputeLookupId,
              p_reversal_key: `ad_dispute_${String(obj.id || eventId)}`,
              p_reversal_amount_minor: disputeAmount,
              p_is_dispute: true,
              p_metadata: { eventId, eventType, source: 'stripe_webhook' },
            });
            if (adErr && !adErr.message.includes('AD_DEPOSIT_NOT_FOUND')) {
              throw new GatewayHttpError(500, 'functions/internal', adErr.message);
            }
          }
          if (!reversalErr?.message.includes('PAYMENT_ORDER_NOT_FOUND')) {
            await recordRevenueReversal(supabase, {
              lookupId: disputeLookupId,
              reversalKey: `dispute_${String(obj.id || eventId)}`,
              amountMinor: disputeAmount,
            });
          }
          if (rev && Number(rev.unrecovered_coins) > 0 && firebaseUid) {
            await firestorePatchDoc(`users_private/${firebaseUid}`, {
              payoutHoldReason: 'stripe_dispute_shortfall',
              updatedAt: new Date(),
            }, { useAdmin: true }).catch(() => null);
          }
        }
        if (firebaseUid) {
          // The payout handler reads `users_private.payoutHold`; a Supabase-only
          // flag never stopped a payout.
          await Promise.all([
            supabase.from('wallet_balances').update({ payout_hold: true, updated_at: new Date().toISOString() }).eq('firebase_uid', firebaseUid),
            firestorePatchDoc(`users_private/${firebaseUid}`, {
              payoutHold: true,
              payoutHoldReason: 'stripe_dispute',
              payoutHoldUpdatedAt: new Date(),
              updatedAt: new Date(),
            }, { useAdmin: true }).catch(() => null),
          ]);
        }
      } else if (eventType === 'charge.dispute.closed' && firebaseUid && String(obj.status || '') === 'won') {
        const disputeLookupIdForRestore = providerPaymentId;
        await supabase.rpc('arvdoul_restore_coin_reversal', {
          p_reversal_key: `dispute_${String(obj.id || eventId)}`,
          p_metadata: { eventId, eventType, source: 'stripe_webhook' },
        }).then(({ error }) => {
          if (error && !String(error.message).includes('not_found')) {
            throw new GatewayHttpError(500, 'functions/internal', error.message);
          }
        });
        await recordRevenueReversal(supabase, {
          lookupId: disputeLookupIdForRestore,
          reversalKey: `dispute_${String(obj.id || eventId)}`,
          amountMinor: 0,
          restore: true,
        });
        // An ad-deposit dispute is not a coin reversal. Restore its clawed
        // balance too, or a won chargeback leaves the account restricted.
        await supabase.rpc('arvdoul_restore_ad_deposit_reversal', {
          p_reversal_key: `ad_dispute_${String(obj.id || eventId)}`,
          p_metadata: { eventId, eventType, source: 'stripe_webhook' },
        }).then(({ error }) => {
          if (error && !String(error.message).includes('AD_REVERSAL_NOT_FOUND')) {
            throw new GatewayHttpError(500, 'functions/internal', error.message);
          }
        });
        await Promise.all([
          supabase.from('wallet_balances').update({ payout_hold: false, updated_at: new Date().toISOString() }).eq('firebase_uid', firebaseUid),
          firestorePatchDoc(`users_private/${firebaseUid}`, {
            payoutHold: false,
            payoutHoldReason: null,
            payoutHoldUpdatedAt: new Date(),
            updatedAt: new Date(),
          }, { useAdmin: true }).catch(() => null),
        ]);
      }

      await supabase
        .from('payment_events')
        .update({ status: 'processed', processed_at: new Date().toISOString() })
        .eq('provider', 'stripe')
        .eq('provider_event_id', eventId);

      return jsonResponse({ received: true, eventId }, 200, req);
    }

    if (!(await verifyRequestAppCheck(req))) {
      return jsonResponse({ success: false, error: { code: 'functions/unauthenticated', message: 'Valid Firebase App Check attestation required.' } }, 401, req);
    }
    // All RPC endpoints require verified Firebase user identity
    const caller = await authenticateFirebaseRequest(req, { requireVerified: true, checkRevocation: true });
    if (!caller) throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
    const callerDoc = await assertActiveFirestoreAccount(caller.uid, caller.token);
    const body = (req.method === 'POST' ? await req.json().catch(() => ({})) : {}) as Record<string, unknown>;
    const rpc = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');

    // ------------------------------------------------------------------
    if (rpc === 'spendCoins') {
      return jsonResponse(await handleSpendCoins(supabase, caller, body), 200, req);
    }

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
    if (rpc === 'initializePaystackPurchase') {
      return jsonResponse(await handleInitializePaystackPurchase(supabase, caller, body), 200, req);
    }
    if (rpc === 'verifyPaystackPurchase') {
      return jsonResponse(await handleVerifyPaystackPurchase(supabase, caller, body), 200, req);
    }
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
      return jsonResponse(await handleSendPostGift(supabase, caller, callerDoc, body), 200, req);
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
      const [ledgerRes, paymentRes, campaignRes, totalsRes] = await Promise.all([
        supabase.from('financial_ledger').select('id', { count: 'exact', head: true }),
        supabase.from('payment_events').select('id', { count: 'exact', head: true }),
        supabase.from('ad_campaigns').select('id', { count: 'exact', head: true }).eq('status', 'active'),
        supabase.rpc('arvdoul_financial_totals'),
      ]);
      if (ledgerRes.error || paymentRes.error || campaignRes.error || totalsRes.error) {
        throw new GatewayHttpError(
          500,
          'functions/internal',
          ledgerRes.error?.message || paymentRes.error?.message || campaignRes.error?.message || totalsRes.error?.message || 'Financial totals unavailable.',
        );
      }
      const totalsRow = (Array.isArray(totalsRes.data) ? totalsRes.data[0] : totalsRes.data) as Record<string, unknown> | null;
      return jsonResponse({
        success: true,
        report: {
          ledgerEntries: ledgerRes.count ?? 0,
          paymentEvents: paymentRes.count ?? 0,
          activeInternalCampaigns: campaignRes.count ?? 0,
          totalGrossMinor: Number(totalsRow?.gross_minor || 0),
          totalNetProfitMinor: Number(totalsRow?.net_profit_minor || 0),
          revenueEntries: Number(totalsRow?.entry_count || 0),
          stripeConfigured: stripeSecretConfigured,
          webhookConfigured: Boolean(stripeWebhookSecret),
          generatedAt: new Date().toISOString(),
        },
      }, 200, req);
    }

    // Financial administration: each handler enforces its own trusted admin/finance role.
    if (rpc === 'getEconomySummary') {
      return jsonResponse(await handleGetEconomySummary(supabase, caller), 200, req);
    }
    if (rpc === 'adminAdjustCoinBalance') {
      return jsonResponse(await handleAdminAdjustCoinBalance(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminAdvanceHistoricalPnlRollup') {
      return jsonResponse(await handleAdminAdvanceHistoricalPnlRollup(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminClearPayoutHold') {
      return jsonResponse(await handleAdminClearPayoutHold(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminDecideWithdrawal') {
      return jsonResponse(await handleAdminDecideWithdrawal(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminInspectUserFinance') {
      return jsonResponse(await handleAdminInspectUserFinance(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminListFinancialReconciliations') {
      return jsonResponse(await handleAdminListFinancialReconciliations(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminQueryFinancialLedger') {
      return jsonResponse(await handleAdminQueryFinancialLedger(supabase, caller, body), 200, req);
    }
    if (rpc === 'adminRunFinancialReconciliation') {
      return jsonResponse(await handleAdminRunFinancialReconciliation(supabase, caller), 200, req);
    }
    if (rpc === 'adminUpdateReconciliationFinding') {
      return jsonResponse(await handleAdminUpdateReconciliationFinding(supabase, caller, body), 200, req);
    }

    return jsonResponse({ success: false, error: { code: 'functions/not-found', message: `Unsupported commerce-gateway route: ${route}` } }, 404, req);
  } catch (err) {
    return handleGatewayError(err, req, SERVICE_NAME);
  }
});
