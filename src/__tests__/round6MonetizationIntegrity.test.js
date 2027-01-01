import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const monetization = read('functions/monetization.js');
const stripe = read('supabase/functions/_shared/stripeAndMonetization.ts');
const sharedConfig = read('src/shared/levelConfig.cjs');
const functionsConfig = read('functions/levelConfig.cjs');

describe('Round 6 — monetization integrity', () => {
  test('Stripe reversal resolves the owning uid before writing', () => {
    expect(monetization).toContain('resolveReversalUserId');
    expect(monetization).toContain('const userId = await resolveReversalUserId');
  });

  test('confirming a coin intent verifies the stored owner and the caller', () => {
    expect(monetization).toContain("paymentIntent.metadata?.userId !== uid");
    expect(monetization).toContain("paymentIntent.metadata?.packageId !== packageId");
    expect(monetization).toContain("paymentIntent.metadata?.gateway === 'supabase_coin_purchase'");
  });

  test('a coin grant replay is blocked by durable allocation/order markers', () => {
    expect(monetization).toContain('collection(\'coin_allocations\').doc(`alloc_${key}`)');
    expect(monetization).toContain('collection(\'payment_orders\').doc(`po_${key}`)');
    expect(monetization).toContain('allocationSnap.exists || orderSnap.exists');
    expect(monetization).toContain('Purchase record belongs to another user.');
  });

  test('marketplace sales obey the same gift/block policy as other transfers', () => {
    expect(monetization).toContain('await assertGiftPolicyAllowed(sellerId, uid, {');
  });

  test('ads require active status and a live date window', () => {
    expect(monetization).toContain("ad.active !== true");
    expect(monetization).toContain("ad.startDate");
    expect(monetization).toContain("ad.endDate");
  });

  test('a private author post cannot be boosted', () => {
    expect(monetization).toContain("boostPostData.authorIsPrivate !== false");
    expect(monetization).toContain('Posts from private accounts cannot be promoted.');
  });

  test('Supabase coin credit is gateway-owned and package-cache safe', () => {
    expect(stripe).toContain("pi.metadata?.gateway !== 'supabase_coin_purchase'");
    expect(stripe).toContain('PaymentIntent was not created by this gateway.');
    expect(stripe).toContain("cached as Record<string, unknown>).packageId !== packageId");
  });

  test('ad funding is USD-only and PPV price changes fail closed', () => {
    expect(stripe).toContain('Ad account funding is supported in USD only.');
    expect(stripe).toContain('expectedPrice');
    expect(stripe).toContain('This Spark price changed.');
  });

  test('billing history reads the coin wallet row and both order owner fields', () => {
    expect(stripe).toContain(".select('available_minor')");
    expect(stripe).toContain(".eq('currency', 'COIN')");
    expect(stripe).toContain("fieldPath: 'userId'");
    expect(stripe).toContain("fieldPath: 'uid'");
    expect(stripe).toContain("order.productType === 'subscription_grant'");
    expect(stripe).toContain('subscriptionInvoices,');
  });

  test('max coin operation is shared with the client', () => {
    expect(sharedConfig).toContain('const MAX_COIN_OPERATION = 10000;');
    expect(functionsConfig).toContain('const MAX_COIN_OPERATION = 10000;');
    expect(read('src/services/marketplaceService.js')).toContain('MAX_COIN_OPERATION');
  });

  test('event tickets invalidate the wallet cache and report unknown balances', () => {
    const events = read('src/services/eventService.js');
    expect(events).toContain('_invalidateBalanceCache');
    expect(events).toContain("arvdoul:balance_updated");
    const wallet = read('src/services/walletService.js');
    expect(wallet).toContain('spendablePurchasedCoins');
    expect(wallet).toContain('Math.min(purchasedCoins, availableCoins)');
  });

  test('tips gate on purchased spendable coins, not the total balance', () => {
    expect(read('src/components/profile/ProfileTipModal.jsx')).toContain('walletService.getWalletOverview(currentUserId)');
  });

  test('admin economy never fabricates a clean reconciliation', () => {
    const admin = read('src/screens/Admin/AdminEconomyScreen.jsx');
    expect(admin).not.toContain("id: 'live_snapshot'");
    expect(admin).toContain('No automated reconciliation run is available.');
    expect(admin).toContain('callerRoles.length > 0');
    expect(admin).toContain('processingPayoutId');
  });

  test('creator payout does not relabel coin ledger debits as cash payouts', () => {
    const screen = read('src/screens/CreatorPayoutScreen.jsx');
    expect(screen).not.toContain('histRes');
    expect(screen).toContain('Payout history could not be loaded');
    expect(screen).toContain("estimatedUsd == null ? '—'");
  });

  test('a Stripe redirect is not reported as a completed purchase', () => {
    const svc = read('src/services/monetizationService.js');
    expect(svc).toContain('redirecting: true');
    expect(svc).not.toContain('return { success: true, stripeRedirect: true };');
    expect(read('src/screens/CoinsScreen.jsx')).toContain('res?.redirecting');
  });

  test('checkout keeps one idempotency key per payment attempt', () => {
    expect(read('src/screens/CoinsScreen.jsx')).toContain('purchaseKeyRef');
    expect(read('src/screens/Economy/WalletScreen.jsx')).toContain('purchaseKeyRef');
  });
});
