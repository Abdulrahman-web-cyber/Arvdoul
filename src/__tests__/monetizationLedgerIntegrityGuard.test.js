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
    const start = fn.indexOf('const lockSnapshot = await t.get(');
    expect(start).toBeGreaterThan(-1);
    const txBody = fn.slice(start, start + 14000);
    expect(txBody).toContain("status: 'settled'");
    expect(txBody).toContain('lockSnapshot.forEach');
  });
});

describe('stripe customers', () => {
  const fn = read('functions/monetization.js');

  test('customer creation is idempotent per user (T07)', () => {
    expect(fn).toMatch(/idempotencyKey: `cust_\$\{uid\}`/);
  });
});
