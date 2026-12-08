import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('platform revenue ledger', () => {
  const monetization = read('functions/monetization.js');

  test('a settled coin purchase records real cash revenue in the same transaction', () => {
    expect(monetization).toMatch(/collection\('platform_revenue'\)\.doc\(`coin_\$\{key\}`\)/);
    expect(monetization).toMatch(/grossCents:\s*pkg\.priceUsdCents/);
    expect(monetization).toMatch(/stripePaymentIntentId:\s*paymentIntent\.id/);
  });

  test('subscription invoices record revenue idempotently by Stripe invoice id', () => {
    expect(monetization).toMatch(/collection\('platform_revenue'\)\.doc\(`invoice_\$\{invoice\.id\}`\)/);
    expect(monetization).toMatch(/grossCents:\s*Number\(invoice\.amount_paid \|\| 0\)/);
  });

  test('revenue records are retained, never expired by a Firestore TTL', () => {
    const marker = "collection('platform_revenue').doc(";
    const blocks = [];
    let from = 0;
    while (true) {
      const start = monetization.indexOf(marker, from);
      if (start === -1) break;
      const bodyStart = monetization.indexOf('{', start);
      let depth = 0;
      let end = bodyStart;
      for (; end < monetization.length; end += 1) {
        if (monetization[end] === '{') depth += 1;
        else if (monetization[end] === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      blocks.push(monetization.slice(bodyStart, end + 1));
      from = end + 1;
    }
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const block of blocks) {
      expect(block).not.toMatch(/expireAt/);
    }
  });

  test('clients can never read or write the revenue ledger', () => {
    const rules = read('firestore.rules');
    const block = rules.match(/match \/platform_revenue\/\{entryId\} \{[\s\S]*?\n {4}\}/);
    expect(block).toBeTruthy();
    expect(block[0]).toContain('allow read: if isAdmin();');
    expect(block[0]).toContain('allow write: if false;');
  });
});
