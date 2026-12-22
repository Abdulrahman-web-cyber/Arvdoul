import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(process.cwd(), 'functions/retention.js'), 'utf8');

const EXPECTED = ['push_queue', 'notification_dedupe', 'system_load_shards', 'answer_idempotency'];
const EVIDENCE = ['moderation_logs', 'user_reports', 'coin_transactions', 'creator_payouts', 'counter_shards', 'users'];

describe('operational retention sweep', () => {
  test('every ephemeral collection is swept by expireAt', () => {
    for (const collection of EXPECTED) {
      expect(source).toContain(`'${collection}'`);
      expect(source).toMatch(new RegExp(`drainExpiredByField\\(\\s*'${collection}',\\s*'expireAt'`));
    }
  });

  test('evidence and ledger collections are never purged', () => {
    const purged = [...source.matchAll(/drainExpiredByField\(\s*'([^']+)'/g)].map((match) => match[1]);
    for (const collection of EVIDENCE) {
      expect(purged).not.toContain(collection);
    }
  });

  test('a pending push is never deleted by the age filter', () => {
    expect(source).toMatch(/status === 'pending' \|\| status === 'processing'/);
    expect(source).toMatch(/return false/);
  });

  test('the sweep is bounded per run', () => {
    expect(source).toMatch(/MAX_PAGES_PER_COLLECTION/);
    expect(source).toMatch(/RETENTION_BATCH = \d+/);
  });

  test('writers stamp the expireAt the sweep queries', () => {
    const notifications = fs.readFileSync(path.join(process.cwd(), 'functions/notifications.js'), 'utf8');
    const pushQueue = fs.readFileSync(path.join(process.cwd(), 'functions/pushQueue.js'), 'utf8');
    expect(notifications).toMatch(/expireAt: new Date\(now \+ 120000\)/);
    expect(notifications).toMatch(/expireAt: new Date\(Date\.now\(\) \+ 7 \* 24 \* 60 \* 60 \* 1000\)/);
    expect(pushQueue).toMatch(/expireAt: new Date\(Date\.now\(\) \+ 7 \* 24 \* 60 \* 60 \* 1000\)/);
  });

  test('a rate-limit parent is deleted with its shard subcollection', () => {
    const index = fs.readFileSync(path.join(process.cwd(), 'functions/index.js'), 'utf8');
    expect(index).toMatch(/doc\.ref\.collection\('shards'\)\.limit\(25\)\.get\(\)/);
    expect(index).toMatch(/shards\.forEach\(\(shard\) => batch\.delete\(shard\.ref\)\)/);
  });
});
