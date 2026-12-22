import fs from 'fs';
import path from 'path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('financial integrity hardening', () => {
  const migration = read('supabase/migrations/20261221000001_financial_integrity_hardening.sql');
  const gateway = read('supabase/functions/commerce-gateway/index.ts');
  const monetization = read('supabase/functions/_shared/stripeAndMonetization.ts');
  const commerce = read('supabase/functions/_shared/commerceHandlers.ts');

  test('ad deposits are one atomic idempotent transaction', () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.arvdoul_apply_ad_deposit/);
    expect(migration).toMatch(/ON CONFLICT \(idempotency_key\) DO NOTHING/);
    expect(migration).toMatch(/FOR UPDATE/);
    expect(gateway).toMatch(/arvdoul_apply_ad_deposit/);
    expect(monetization).toMatch(/arvdoul_apply_ad_deposit/);
    // Handler and webhook must settle the same PaymentIntent under one key.
    expect(monetization).toMatch(/p_idempotency_key: `ad_deposit:\$\{pi\.id\}`/);
    expect(gateway).toMatch(/p_idempotency_key: `ad_deposit:\$\{piId\}`/);
    // The old read-then-update path must not come back.
    expect(monetization).not.toMatch(/const nextBal = Math\.max\(0, Number\(acc\.balance_minor/);
  });

  test('ad ledger columns and revenue table exist in a migration', () => {
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS external_ref/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS stripe_payment_intent_id/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.platform_revenue_entries/);
    expect(migration).toMatch(/creator_share_minor/);
    expect(migration).toMatch(/arvdoul_financial_totals/);
  });

  test('ad delivery pricing is one atomic SQL operation', () => {
    expect(commerce).toContain("supabase.rpc('arvdoul_charge_ad_delivery'");
    expect(commerce).toContain('p_idempotency_key: `ad_spend_${idempotencyKey}`');
    expect(commerce).not.toMatch(/if \(spendLedgerErr\)/);
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261221000005_atomic_ad_delivery_billing.sql'), 'utf8');
    expect(migration).toContain('balance_minor = balance_minor - v_charge');
    expect(migration).toContain('FOR UPDATE');
  });

  test('subscription webhooks use the authoritative Firestore subscription document', () => {
    expect(gateway).not.toMatch(/from\('user_subscriptions'\)/);
    expect(gateway).not.toMatch(/from\('payout_settings'\)/);
    expect(gateway).toMatch(/findSubscriptionByStripeId/);
    expect(gateway).toMatch(/patchSubscriptionByStripeId/);
    expect(gateway).toMatch(/patchPayoutSettingsByStripeAccount/);
  });

  test('prorations never grant a full month of coins', () => {
    expect(gateway).toMatch(/billingReason === 'subscription_cycle' \|\| billingReason === 'manual'/);
    expect(gateway).not.toMatch(/String\(obj\.billing_reason \|\| ''\) !== 'subscription_create'/);
  });

  test('financial totals are exact and a read failure is not zero', () => {
    expect(gateway).toMatch(/arvdoul_financial_totals/);
    expect(gateway).toMatch(/Financial totals unavailable/);
    expect(gateway).not.toMatch(/totalGrossMinor \+= Number\(r\.gross_minor/);
  });

  test('gift policy fails closed when the recipient settings cannot be read', () => {
    const giftPolicy = read('supabase/functions/_shared/giftPolicyServer.ts');
    expect(giftPolicy).toMatch(/user_settings\/\$\{recipientUid\}`, \{ useAdmin: true \}/);
    expect(giftPolicy).toMatch(/Gift policy could not be verified/);
    expect(giftPolicy).not.toMatch(/user_settings\/\$\{recipientUid\}`, \{ callerToken \}\)\.catch\(\(\) => null\)/);
  });

  test('post gifts resolve the author, price the gift server-side and check policy', () => {
    expect(gateway).toMatch(/handleSendPostGift/);
    expect(commerce).toMatch(/export async function handleSendPostGift/);
    expect(commerce).toMatch(/resolveGiftCoinCost\(body\.giftType\)/);
    expect(commerce).toMatch(/assertRecipientGiftPolicy\(authorId, caller\.uid, caller\.token\)/);
    // The old inline route trusted a client amount.
    expect(gateway).not.toMatch(/body\.amount \|\| body\.coinCost/);
  });

  test('a payout reject cannot drive the held balance negative', () => {
    const rejectStart = monetization.indexOf('export async function handleRejectCreatorPayout');
    expect(rejectStart).toBeGreaterThan(-1);
    const body = monetization.slice(rejectStart, rejectStart + 5000);
    expect(body).toMatch(/Number\(bal\?\.heldMinor \|\| 0\) < amountMinor/);
    expect(body).toMatch(/Payout amount is invalid/);
  });

  test('creator payout holds use an updateTime precondition against concurrent overdraw', () => {
    expect(monetization).toMatch(/__updateTime/);
    expect(monetization).toMatch(/currentDocument: \{ updateTime \}/);
    expect(monetization).toMatch(/for \(let attempt = 0; attempt < 4/);
    expect(monetization).toMatch(/Number\(bal\.heldMinor \|\| 0\) < amountMinor/);
    expect(monetization).toMatch(/currentDocument: \{ updateTime: String\(payout\.__updateTime\) \}/);
    expect(monetization).toMatch(/duplicate: true/);
  });

  test('marketplace stock cannot be oversold and a stock conflict refunds the buyer', () => {
    expect(monetization).toMatch(/product\.__updateTime/);
    expect(monetization).toMatch(/mp_refund_\$\{key\}/);
    expect(monetization).toMatch(/stock_conflict/);
  });

  test('a Stripe dispute sets the Firestore payout hold the payout handler reads', () => {
    expect(gateway).toMatch(/charge\.dispute\.created/);
    expect(gateway).toMatch(/users_private\/\$\{firebaseUid\}/);
    expect(gateway).toMatch(/payoutHold: true/);
    expect(gateway).toMatch(/charge\.dispute\.closed/);
    expect(gateway).toMatch(/payoutHold: false/);
  });

  test('a reused idempotency key cannot be replayed onto a different gift target', () => {
    expect(commerce).toMatch(/const operationKey = safeKey\(`\$\{key\}_\$\{postId\}_\$\{giftType\}`/);
    expect(commerce).toMatch(/idempotencyKey: `post_gift:\$\{operationKey\}`/);
    expect(commerce).toMatch(/const operationKey = safeKey\(`\$\{key\}_\$\{vibeId\}_\$\{giftType\}`/);
    expect(commerce).toMatch(/const operationKey = safeKey\(`\$\{key\}_\$\{streamId\}_\$\{giftType\}_\$\{recipientUid\}`/);
    expect(commerce).not.toMatch(/idempotencyKey: `post_gift:\$\{key\}`/);
  });

  test('every Supabase gift path credits gift XP to sender and receiver', () => {
    const giftXpSends = commerce.match(/'gift_sent', \{ source:/g) || [];
    const giftXpReceives = commerce.match(/'gift_received', \{ source:/g) || [];
    expect(giftXpSends.length).toBeGreaterThanOrEqual(4);
    expect(giftXpReceives.length).toBeGreaterThanOrEqual(4);
  });

  test('gift, tip, PPV and marketplace value goes to creator cash, not coins', () => {
    const commerce = read('supabase/functions/_shared/commerceHandlers.ts');
    const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
    const helper = read('supabase/functions/_shared/creatorEarnings.ts');
    expect(helper).toMatch(/creator_earnings_ledger/);
    expect(helper).toMatch(/pendingMinor/);
    expect(helper).toMatch(/amountMinor: creatorShare/);
    expect(helper).toMatch(/availableAt: now/);
    expect(helper).toMatch(/platform_revenue_entries/);
    for (const block of commerce.split('applyCoinDebitToLedger(supabase, {').slice(1)) {
      expect(block.slice(0, 900)).not.toMatch(/creditUid: (recipientUid|authorId|creatorUid|recipientId)/);
    }
    expect(commerce.match(/creditCreatorCashEarnings\(/g)?.length || 0).toBeGreaterThanOrEqual(5);
    expect(stripe).toMatch(/creditCreatorCashEarnings\(/);
    expect(stripe).not.toMatch(/creditUid: ownerId/);
    expect(stripe).not.toMatch(/creditUid: sellerId/);
  });

  test('a money callable is never replayed on the other backend after a 500', () => {
    const callable = read('src/services/callableService.js');
    expect(callable).toMatch(/FINANCIAL_FUNCTIONS/);
    expect(callable).toMatch(/edgeStatus === 500 && FINANCIAL_FUNCTIONS\.has\(functionName\)/);
    expect(callable).toMatch(/functions\/failed-precondition/);
    expect(callable).toMatch(/'purchaseCoins'/);
    expect(callable).toMatch(/'purchaseMarketplaceItem'/);
  });

  test('device sessions are capped and a revoke reports the real state', () => {
    const privacy = read('supabase/functions/_shared/sessionAndPrivacyHandlers.ts');
    expect(privacy).toMatch(/MAX_DEVICE_SESSIONS = 20/);
    expect(privacy).toMatch(/sorted\.slice\(MAX_DEVICE_SESSIONS - 1\)/);
    const revoke = privacy.slice(privacy.indexOf('export async function handleRevokeDeviceSession'), privacy.indexOf('export async function handleRevokeAllSessions'));
    expect(revoke).toMatch(/revoked: true/);
    expect(revoke).not.toMatch(/revoked: false/);
  });

  test('a data export never reports complete after a failed read', () => {
    const privacy = read('supabase/functions/_shared/sessionAndPrivacyHandlers.ts');
    const start = privacy.indexOf('async function collectWhere');
    const end = privacy.indexOf('export async function handleExportUserData');
    expect(start).toBeGreaterThan(-1);
    expect(privacy.slice(start, end)).not.toMatch(/catch\(\(\) => \[\]\)/);
    expect(privacy.slice(end, end + 2500)).not.toMatch(/users_private\/\$\{uid\}`[^\n]*\.catch/);
  });

  test('admin authority is the admins document, not a stale claim', () => {
    const client = read('supabase/functions/_shared/supabaseClient.ts');
    const block = client.slice(client.indexOf('export async function checkIsAdminCaller'));
    expect(block).toMatch(/admins\/\$\{caller\.uid\}/);
    expect(block.slice(0, block.indexOf('return firestoreDocExists'))).not.toMatch(/claims\?\.admin === true\) return true/);
  });

  test('a creator tip deep-links to the content it was sent on', () => {
    expect(commerce).toMatch(/tipActionUrl/);
    expect(commerce).toMatch(/`\/sparks\/\$\{contextId\}`/);
    expect(commerce).toMatch(/`\/post\/\$\{contextId\}`/);
    expect(commerce).not.toMatch(/actionUrl: '\/coins',\n\s+metadata: \{ tipId, amount, contextType \}/);
  });

  test('every gift path refuses a blocked pair', () => {
    const giftPolicy = read('supabase/functions/_shared/giftPolicyServer.ts');
    const blocks = `${commerce}\n${giftPolicy}`.match(/Transactions are blocked between these accounts/g) || [];
    expect(blocks.length).toBeGreaterThanOrEqual(6);
    expect(commerce).not.toMatch(/displayName \|\| callerDoc\?\.username \|\| 'Someone'/);
  });

  test('a retry after a failed projection repairs it instead of skipping it', () => {
    expect(commerce).toMatch(/async function applyMoneySideEffectsOnce/);
    expect(commerce).toMatch(/const postGiftApplied = await applyMoneySideEffectsOnce/);
    expect(commerce).toMatch(/const vibeGiftApplied = await applyMoneySideEffectsOnce/);
    expect(commerce).toMatch(/const messageGiftApplied = await applyMoneySideEffectsOnce/);
    expect(commerce).toMatch(/await applyMoneySideEffectsOnce\(liveGiftMarker/);
    expect(commerce).toMatch(/await applyMoneySideEffectsOnce\(liveTipMarker/);
    // A mirror failure must be retryable, not swallowed into a stale balance.
    expect(commerce).not.toMatch(/firestoreCommitWrites\(writes\)\.catch\(\(\) => null\)/);
    expect(monetization).not.toMatch(/firestoreCommitWrites\(writes\)\.catch\(\(\) => null\)/);
    expect(monetization).toMatch(/Coin balance projection failed\. Please retry\./);
    // Coin purchases repair the allocation on a ledger replay too.
    expect(monetization).toMatch(/if \(row\?\.ledger_id && getFirebaseAdminAvailability\(\)\.configured\)/);
  });

  test('a paid Spark retry still writes the entitlement', () => {
    expect(monetization).toMatch(/if \(ledger\.ledgerId\) \{/);
    expect(monetization).not.toMatch(/transactionId: ledger\.ledgerId,\s*createdAt: new Date\(\),\s*\}, \{ useAdmin: true \}\)\.catch/);
  });

  test('marketplace purchase holds coins in escrow until stock commits', () => {
    expect(monetization).toMatch(/system:marketplace_escrow/);
    expect(monetization).toMatch(/idempotencyKey: `mp_settle_\$\{key\}`/);
    expect(monetization).toMatch(/idempotencyKey: `mp_refund_\$\{key\}`/);
    expect(monetization).toMatch(/senderUid: ESCROW_UID/);
  });

  test('ad selection never serves a blocked advertiser', () => {
    expect(monetization).toMatch(/specificBlocked/);
    expect(monetization).toMatch(/let eligible: Record<string, unknown> \| null = null;/);
    expect(monetization).toMatch(/await checkBlockedPairServer\(caller\.uid, advertiser, caller\.token\)/);
  });

  test('a replayed watchAd impression cannot bill the campaign twice', () => {
    expect(monetization).toMatch(/ad_impressions\/watch_\$\{key\}/);
    expect(monetization).toMatch(/currentDocument: \{ exists: false \}/);
  });

  test('ad dispute resolution claims the dispute before moving money', () => {
    expect(commerce).toMatch(/\.eq\('status', 'disputed'\)/);
    expect(commerce).toMatch(/Dispute has already been resolved/);
    expect(commerce).toMatch(/supabase\.rpc\('arvdoul_resolve_ad_dispute'/);
    expect(commerce).toMatch(/DISPUTE_ALREADY_RESOLVED/);
  });

  test('every ad ledger insert supplies the NOT NULL idempotency key', () => {
    expect(commerce).toMatch(/idempotency_key: `ad_dispute_\$\{caller\.uid\}_\$\{crypto\.randomUUID\(\)\}`/);
    const migration = read('supabase/migrations/20261221000006_atomic_ad_dispute_resolution.sql');
    expect(migration).toMatch(/'ad_refund_' \|\| p_dispute_id::text/);
  });

  test('ad delivery dedupe key is server-owned, not client-chosen', () => {
    expect(commerce).toMatch(/const idempotencyKey = eventType === 'conversion'/);
    expect(commerce).not.toMatch(/body\.idempotencyKey \|\| defaultKey/);
  });

  test('Supabase ad campaign creation validates the authorization, not just a code string', () => {
    expect(commerce).toMatch(/collectionId: 'ad_authorizations'/);
    expect(commerce).toMatch(/fieldPath: 'authCode'/);
    expect(commerce).toMatch(/This authorization code is scoped to another partner/);
    expect(commerce).toMatch(/Ad authorization has expired/);
  });

  test('ad campaign serialization returns a defined spend value', () => {
    expect(commerce).toMatch(/spentCents: spendCents/);
    expect(commerce).not.toMatch(/^\s*spentCents,\s*$/m);
  });

  test('a retry cannot open a second Stripe subscription', () => {
    expect(monetization).toMatch(/status=active&limit=1/);
    expect(monetization).toMatch(/alreadyActive: true/);
    expect(monetization).toMatch(/activeTier !== tier/);
  });

  test('money handlers fail closed without Firebase Admin credentials', () => {
    expect(commerce).toMatch(/function requireFirebaseAdminForMoney/);
    expect(monetization).toMatch(/function requireFirebaseAdminForMoney/);
    for (const fn of ['handlePurchaseCoins', 'handleCreateSubscription', 'handleFundAdAccount', 'handleRequestCreatorPayout']) {
      expect(monetization).toMatch(new RegExp(`export async function ${fn}\\([\\s\\S]{0,240}requireFirebaseAdminForMoney\\(\\)`));
    }
    for (const fn of ['handleSendPostGift', 'handleSendCreatorTip', 'handleBoostPost']) {
      expect(commerce).toMatch(new RegExp(`export async function ${fn}\\([\\s\\S]{0,240}requireFirebaseAdminForMoney\\(\\)`));
    }
  });
});
