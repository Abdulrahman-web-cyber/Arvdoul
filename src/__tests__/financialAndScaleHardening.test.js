import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

describe('financial and scale hardening batch', () => {
  test('gateway creator earnings are released without the Firebase scheduler', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const release = read('supabase/functions/_shared/creatorEarningsRelease.ts');
    expect(worker).toContain('releaseDueCreatorEarnings');
    expect(release).toContain("status: 'available'");
    expect(release).toContain('pendingMinor');
    expect(release).toContain('availableMinor');
    expect(release).toContain('currentDocument: { updateTime }');
    expect(release).toContain("financial_journals/");
  });

  test('ad deposits are idempotent on both the idempotency key and PaymentIntent', () => {
    const migration = read('supabase/migrations/20261221000004_ad_deposit_idempotency.sql');
    expect(migration).toContain('stripe_payment_intent_id = p_stripe_payment_intent_id');
    expect(migration).toContain('EXCEPTION WHEN unique_violation');
    expect(migration).toContain('RETURN QUERY SELECT v_account.id, NULL::uuid, false, v_balance');
  });

  test('feed ranking does not overlay counters on discarded candidates', () => {
    const feed = read('src/services/feedService.js');
    expect(feed).not.toMatch(/await this\._overlayFeedCounters\(sources\);/);
    expect(feed).toContain('await this._overlayFeedCounters({ final: finalFeed });');
    expect(feed).toMatch(/if \(p && p\.id && !p\.isAd\) \{/);
  });

  test('public Vibe discovery shares one warm page across surfaces', () => {
    const story = read('src/services/storyService.js');
    expect(story).toContain("const cacheKey = cursor ? null : `public_${userId}_discovery`;");
    expect(story).toContain('cachedStories.slice(0, pageSize)');
    expect(story).toContain('stories[stories.length - 1].id');
  });

  test('ad watch duration is capped by the creative duration', () => {
    const fn = read('functions/monetization.js');
    const gateway = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(fn).toContain('const verifiedWatchSeconds = Math.min(seconds, maxWatchSeconds);');
    expect(gateway).toContain('const verifiedWatchSeconds = Math.min(seconds, maxWatchSeconds);');
  });

  test('background sync is a static import so the build has no dead lazy path', () => {
    const main = read('src/main.jsx');
    expect(main).toContain("import { backgroundSyncService } from './services/BackgroundSyncService.js';");
    expect(main).not.toContain("import('./services/BackgroundSyncService.js')");
  });

  test('gateway spends decrement the mirrored Firestore allocation once', () => {
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(stripe).toContain('buildFirestoreAllocationSpendWrites');
    expect(stripe).toContain('remainingCoins');
    expect(stripe).toContain('remainingValueMinor');
    expect(stripe).toContain('coin_spend_syncs/');
    expect(stripe).toContain("fieldPath: 'remainingCoins', increment: { integerValue: String(-coins) }");
  });

  test('ad delivery billing moves balance and ledger in one SQL transaction', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const migration = read('supabase/migrations/20261221000005_atomic_ad_delivery_billing.sql');
    expect(commerce).toContain("supabase.rpc('arvdoul_charge_ad_delivery'");
    expect(commerce).not.toContain("from('ad_accounts')\n    .select('id, balance_minor, total_spent_minor, currency')");
    expect(migration).toContain('FOR UPDATE');
    expect(migration).toContain('balance_minor = balance_minor - v_charge');
    expect(migration).toContain('ON CONFLICT (idempotency_key) DO NOTHING');
    expect(commerce).toContain('p_revenue_key: `ad_rev_${idempotencyKey}`');
    expect(migration).toContain('INSERT INTO public.platform_revenue_entries');
    expect(migration).toContain('v_net_profit := GREATEST(0, v_charge - v_fee - v_reserve)');
  });

  test('admin dispute refund is one SQL transaction, not a read-modify-write', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const migration = read('supabase/migrations/20261221000006_atomic_ad_dispute_resolution.sql');
    expect(commerce).toContain("supabase.rpc('arvdoul_resolve_ad_dispute'");
    expect(commerce).not.toContain('balance_minor: newBalanceCents');
    expect(migration).toContain('FOR UPDATE');
    expect(migration).toContain('balance_minor = balance_minor + v_refund');
    expect(migration).toContain('total_spent_minor = GREATEST(0, total_spent_minor - v_refund)');
    expect(migration).toContain("'ad_refund_' || p_dispute_id::text");
  });

  test('a paid boost is projected on replay when the earlier Firestore write failed', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(commerce).toContain('boostEffectMarker');
    expect(commerce).toContain('applyMoneySideEffectsOnce(boostEffectMarker');
    expect(commerce).not.toContain('if (ledger.applied && ledger.ledgerId) {');
    expect(commerce).toContain("if (!ledger.ledgerId) {");
  });

  test('daily ad budget is validated against its lifetime total, not one day of spend', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(commerce).toContain('const nextTotal = bt === \'daily\' ? nextBudget * durationDays : nextBudget;');
    expect(commerce).toContain('if (nextTotal < Number(existing.spent_minor || 0))');
    expect(commerce).not.toContain('if (nextBudget < Number(existing.spent_minor || 0))');
  });

  test('subscription refunds and chargebacks resolve the invoice-keyed payment order', () => {
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(gateway).toContain('const refundLookupId = chargeInvoiceId || providerPaymentId;');
    expect(gateway).toContain('const disputeInvoiceId = await resolveStripeChargeInvoiceId(disputeChargeId || null);');
    expect(gateway).toContain("paymentIntent: String(refundLookupId || refund.payment_intent || '')");
    expect(stripe).toContain('export async function resolveStripeChargeInvoiceId');
    expect(stripe).toContain("`/charges/${encodeURIComponent(chargeId)}`");
  });

  test('ad deposit refunds and chargebacks reverse the remaining ad balance', () => {
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    const migration = read('supabase/migrations/20261221000007_ad_deposit_reversal.sql');
    expect(gateway).toContain("supabase.rpc('arvdoul_reverse_ad_deposit'");
    expect(gateway).toContain('p_is_dispute: true');
    expect(migration).toContain('stripe_payment_intent_id = p_provider_payment_id');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS public.ad_deposit_reversals');
    expect(migration).toContain('refund row cannot repeat the deposit');
    expect(migration).toContain('WHERE reversal_key = p_reversal_key');
    expect(migration).toContain('balance_minor = GREATEST(0, balance_minor - v_claw)');
    expect(migration).toContain("status = CASE WHEN p_is_dispute OR v_unrecovered > 0 THEN 'restricted'");
    expect(gateway).toContain("supabase.rpc('arvdoul_restore_ad_deposit_reversal'");
    expect(migration).toContain('balance_minor = balance_minor + v_reversal.clawed_minor');
    expect(gateway).toContain("eventType.startsWith('charge.dispute.')");
    expect(gateway).toContain(".from('ad_billing_ledger')");
  });

  test('subscription grants do not record their invoice gross a second time', () => {
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(stripe).toContain("const isSubscriptionGrant = sourceType === 'subscription_grant';");
    expect(stripe).toContain("entry_type: isSubscriptionGrant ? 'subscription_coin_grant' : 'coin_sale'");
    expect(stripe).toContain('gross_minor: isSubscriptionGrant ? 0 : grossMinor');
  });

  test('ad delivery enforces the advertised daily frequency cap and unique daily clicks', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(commerce).toContain('const eventCap = eventType === \'click\' ? 1 : eventType === \'impression\' ? dailyCap : 1;');
    expect(commerce).toContain("reason: 'frequency_cap'");
    expect(commerce).toContain('`click:${campaignId}:${caller.uid}:${dateKey}`');
    expect(commerce).toContain('ends_at, creative\'');
  });

  test('daily ad budget is enforced in the charge transaction', () => {
    const migration = read('supabase/migrations/20261221000008_enforce_ad_daily_budget.sql');
    expect(migration).toContain("v_budget_type := lower(COALESCE(v_campaign.creative->>'budgetType', 'daily'));");
    expect(migration).toContain('COALESCE(NULLIF(v_campaign.budget_daily_minor, 0), v_campaign.budget_total_minor, 0) - v_day_spent');
    expect(migration).toContain('OR v_daily_remaining < v_charge');
  });

  test('ad invoice totals come from account aggregates, never a bounded page', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(commerce).toContain('totalRefundedCents: Number(account?.refundedCents || 0)');
    expect(commerce).toContain('totalDepositedCents: Number(account?.totalDepositedCents || 0)');
    expect(commerce).not.toContain('let totalDepositedCents = 0;');
    expect(commerce).toContain("const refundedCents = Math.max(0, Number(row.total_refunded_minor ?? 0));");
  });

  test('a retried subscription creation still grants the first month once', () => {
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(stripe).toContain('idempotencyKey: `sub_first_${activeInvoice || String(activeSub.id)}`');
    expect(stripe).toContain('const activeInvoice = typeof activeSub.latest_invoice');
  });

  test('Spark tips enforce the recipient gift policy through the shared helper', () => {
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    const sparkTip = stripe.slice(stripe.indexOf('export async function handleSendSparkTip'));
    const nextExport = sparkTip.indexOf('export async function', 10);
    const body = nextExport > 0 ? sparkTip.slice(0, nextExport) : sparkTip;
    expect(body).toContain('await assertRecipientGiftPolicy(ownerId, caller.uid, caller.token);');
  });

  test('refunds reduce reported revenue instead of adding to it', () => {
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    const migration = read('supabase/migrations/20261221000009_revenue_refund_reversals.sql');
    expect(gateway).toContain('async function recordRevenueReversal');
    expect(gateway).toContain('const refundKey = `revenue_refund_${reversalKey}`;');
    expect(gateway).toContain('idempotency_key: refundKey,');
    expect(gateway).toContain("entry_type: 'refund_restore'");
    expect(migration).toContain("WHEN entry_type IN ('refund', 'chargeback') THEN -gross_minor");
  });

  test('charge.refunded rows prefer the invoice key over the refund PaymentIntent', () => {
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    expect(gateway).toContain("paymentIntent: String(refundLookupId || refund.payment_intent || '')");
  });

  test('ad campaign edits persist the bid cap and frequency cap they expose', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const update = commerce.slice(commerce.indexOf('export async function handleUpdateAdCampaign'));
    const nextExport = update.indexOf('export async function', 10);
    const body = nextExport > 0 ? update.slice(0, nextExport) : update;
    expect(body).toContain('patch.bid_cpm_minor = nextBid;');
    expect(body).toContain('nextCreative.dailyFrequencyCap = nextFrequency;');
  });

  test('an ad refund increments the refunded aggregate exactly once', () => {
    const migration = read('supabase/migrations/20261221000007_ad_deposit_reversal.sql');
    const occurrences = (migration.match(/total_refunded_minor = total_refunded_minor \+ v_claw/g) || []).length;
    expect(occurrences).toBe(1);
  });

  test('campaign reach is an all-time distinct count, not a truncated page', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const migration = read('supabase/migrations/20261221000010_ad_campaign_reach.sql');
    expect(commerce).toContain("supabase\n    .rpc('arvdoul_ad_campaign_reach'");
    expect(commerce).not.toContain('const uniqueViewers = new Set<string>();');
    expect(migration).toContain('COUNT(DISTINCT viewer_uid)');
  });

  test('a rewarded ad view never bills a campaign without a prepaid debit', () => {
    const supabaseAd = read('supabase/functions/_shared/stripeAndMonetization.ts');
    const firebaseAd = read('functions/monetization.js');
    const supabaseWatch = supabaseAd.slice(supabaseAd.indexOf('export async function handleWatchAd'));
    const supabaseEnd = supabaseWatch.indexOf('export async function', 10);
    const supabaseBody = supabaseWatch.slice(0, supabaseEnd > 0 ? supabaseEnd : undefined);
    expect(supabaseBody).not.toContain("fieldPath: 'spentCents'");
    expect(supabaseBody).not.toContain('spentCents:');
    const firebaseWatch = firebaseAd.slice(firebaseAd.indexOf('exports.watchAd'));
    const firebaseEnd = firebaseWatch.indexOf('exports.processVideoEvent');
    const firebaseBody = firebaseWatch.slice(0, firebaseEnd > 0 ? firebaseEnd : undefined);
    expect(firebaseBody).not.toContain('spentCents:');
  });

  test('the campaign builder does not advertise targeting the Supabase feed path ignores', () => {
    const builder = read('src/screens/Advertising/CampaignBuilderScreen.jsx');
    expect(builder).not.toContain('camp-locations');
    expect(builder).not.toContain('camp-interests');
    expect(builder).not.toContain('camp-age-min');
    expect(builder).toContain('keywords: searchKeywordsText');
  });

  test('ad delivery re-checks campaign and account status under the row locks', () => {
    const migration = read('supabase/migrations/20261221000008_enforce_ad_daily_budget.sql');
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(migration).toContain("v_campaign.status <> 'active' OR v_account.status IN ('suspended', 'restricted')");
    expect(commerce).toContain("acc.status === 'restricted'");
    expect(commerce).toContain('This ad account is restricted and cannot activate delivery.');
  });

  test('repeated ad disputes cannot refund the same campaign spend twice', () => {
    const migration = read('supabase/migrations/20261221000006_atomic_ad_dispute_resolution.sql');
    expect(migration).toContain('v_campaign_refunded');
    expect(migration).toContain("entry_type = 'refund'");
    expect(migration).toContain('COALESCE(v_campaign.spent_minor, 0) - v_campaign_refunded');
  });

  test('a graph mutation drops the viewer ad feed cache', () => {
    const users = read('src/services/userService.js');
    expect(users).toContain("import('./advertisingService.js')");
    expect(users).toContain('advertisingService?.clearFeedAdsCache?.()');
  });

  test('every gateway debit decrements the mirrored Firestore allocations', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(stripe).toContain('export async function buildFirestoreAllocationSpendWrites');
    const debit = commerce.slice(commerce.indexOf('async function applyCoinDebitToLedger'));
    const debitEnd = debit.indexOf('function resolveGiftCoinCost');
    const body = debit.slice(0, debitEnd > 0 ? debitEnd : undefined);
    expect(body).toContain('buildFirestoreAllocationSpendWrites');
  });

  test('post gifts increment the sharded post counters, not the seeded stats mirror', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const gift = commerce.slice(commerce.indexOf('export async function handleSendPostGift'));
    const end = gift.indexOf('export async function', 10);
    const body = gift.slice(0, end > 0 ? end : undefined);
    expect(body).toContain("shardedCounterTransform(`posts/${postId}`, 'gifts', 1)");
    expect(body).toContain("shardedCounterTransform(`posts/${postId}`, 'giftValue', giftValue)");
    expect(body).not.toContain("fieldPath: 'stats.gifts'");
  });

  test('creator earnings are based on purchased allocation value', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    expect(commerce).toMatch(/grossMinor: ledger\.valueMinor/);
    expect(commerce).not.toMatch(/creatorEarningsMinor:\s*Math\.round\([^)]*coins[^)]*\/\s*100/);
  });
});
