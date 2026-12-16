import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, test } from '@jest/globals';

/**
 * A gauge that counts the wrong status literal is a fabricated zero: the series
 * exists, the alert never fires, and the dashboard says "no open reports" while
 * the queue is full. The snapshot counted `status == 'open'` while every writer
 * stores `status: 'pending'`, and payouts only counted `pending` while the admin
 * queue treats `pending_review` as awaiting review too.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');
const observability = read('functions/observability.js');
const moderation = read('functions/moderation.js');
const monetization = read('functions/monetization.js');
const creatorFinance = read('functions/creatorFinance.js');
const admin = read('functions/admin.js');

let mod;

beforeAll(async () => {
  mod = await import('../../functions/observability.js');
});

describe('operational metric sources', () => {
  test('the report status literal matches what the writers store', () => {
    expect(moderation).toContain("status: 'pending'");
    expect(monetization).toContain("status: 'pending'");
    expect(observability).toContain("where('status', '==', 'pending')");
    expect(observability).not.toContain("where('status', '==', 'open')");
  });

  test('payouts awaiting review match the admin queue definition', () => {
    expect(creatorFinance).toContain(".where('status', 'in', ['pending', 'pending_review'])");
    expect(observability).toContain(".where('status', 'in', ['pending', 'pending_review'])");
  });

  test('every counted report collection is one the admin queue reads', () => {
    const adminCollections = [...admin.matchAll(/^\s+\w+: '([a-z_]+_reports)',$/gm)].map((m) => m[1]);
    expect(adminCollections.length).toBeGreaterThan(0);
    for (const collection of mod.REPORT_COLLECTIONS) {
      expect({ collection, known: adminCollections.includes(collection) })
        .toEqual({ collection, known: true });
    }
  });

  test('the push queue statuses match the queue writer', () => {
    const pushQueue = read('functions/pushQueue.js');
    expect(pushQueue).toContain("status: 'pending'");
    expect(observability).toContain("where('status', '==', 'pending')");
    expect(observability).toContain("where('status', '==', 'dead_letter')");
  });

  test('a failed probe never writes a zero', () => {
    // Each field is written only when its probe succeeded, and the `at`
    // watermark only advances on a fully successful run.
    expect(observability).toContain('if (pushPending.ok) patch.pushQueuePending');
    expect(observability).toContain('if (failed === 0) patch.at');
  });

  test('the snapshot document is not client-readable', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(
      rules.indexOf('match /system_metrics/{docId}'),
      rules.indexOf('match /system_health/{docId}')
    );
    expect(block).toContain('allow read, write: if false;');
  });
});
