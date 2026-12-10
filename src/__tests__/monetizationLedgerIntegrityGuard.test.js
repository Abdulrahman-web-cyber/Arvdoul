/**
 * Coin-ledger integrity guards (T03, T06, T07).
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('subscription grants', () => {
  const fn = read('functions/monetization.js');

  test('the first invoice is not credited a second time by the webhook (T03)', () => {
    // Only renewal/manual invoices grant; subscription_create is handled by the
    // callable that charged it.
    expect(fn).toContain("billingReason === 'subscription_cycle'");
    expect(fn).toContain("billingReason === 'manual'");
    expect(fn).not.toMatch(/billingReason === 'subscription_create'/);
  });

  test('grants dedupe on the invoice id, not the (redelivered) event id (T03)', () => {
    expect(fn).toContain('const invoiceKey = `invoice_${invoice.id}`;');
    expect(fn).not.toMatch(/idempotencyKey: `webhook_\$\{event\.id\}`/);
  });
});

describe('withdrawals', () => {
  const fn = read('functions/withdrawalSettlement.js');

  test('a completed payout settles its lock rows (T06)', () => {
    const start = fn.indexOf('async function settleWithdrawal');
    expect(start).toBeGreaterThan(-1);
    const txBody = fn.slice(start, start + 20000);
    expect(txBody).toContain("status: 'settled'");
    expect(txBody).toContain('lockSnapshot.forEach');
  });
});

describe('coin purchases', () => {
  const fn = read('functions/monetization.js');

  test('refund intent is recorded before Stripe moves money (crash-safe)', () => {
    const fnText = read('functions/monetization.js');
    const start = fnText.indexOf('async function refundUncreditedCoinPurchase');
    const body = fnText.slice(start, start + 4000);
    expect(body.indexOf("status: 'refund_pending'")).toBeGreaterThan(-1);
    expect(body.indexOf("status: 'refund_pending'")).toBeLessThan(body.indexOf('stripe.refunds.create({'));
    const ad = read('functions/advertising.js');
    expect(ad.indexOf("status: 'refund_pending'")).toBeLessThan(ad.indexOf('stripe.refunds.create({'));
  });

  test('an authorized but unsettled charge is canceled or reconciled', () => {
    const fnText = read('functions/monetization.js');
    const start = fnText.indexOf('exports.purchaseCoins');
    const body = fnText.slice(start, start + 18000);
    expect(body).toContain('cancelUnsettledPaymentIntent({');
    expect(body.indexOf('cancelUnsettledPaymentIntent({')).toBeLessThan(body.indexOf("Payment not completed (status:"));
    const ad = read('functions/advertising.js');
    expect(ad).toContain('cancelUnsettledAdPayment({');
  });

  test('a settled charge whose credit fails is refunded, not silently kept (T05)', () => {
    const start = fn.indexOf('exports.purchaseCoins');
    expect(start).toBeGreaterThan(-1);
    const body = fn.slice(start, start + 16000);
    expect(body).toContain('let result;');
    expect(body).toContain('catch (grantErr)');
    expect(body).toContain('refundUncreditedCoinPurchase({');
    expect(fn).toContain('stripe.refunds.create({');
    expect(fn).toContain("idempotencyKey: `refund_${key}`");
    expect(fn).toContain("status: 'refund_failed'");
  });
});

describe('stripe customers', () => {
  const fn = read('functions/monetization.js');

  test('customer creation is idempotent per user (T07)', () => {
    expect(fn).toMatch(/idempotencyKey: `cust_\$\{uid\}`/);
  });
});
