import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, test } from '@jest/globals';

/**
 * Operational collections only had a *documented* TTL policy (a comment listing
 * console settings), so a project that never applied them kept every push
 * payload and device token forever. `functions/retention.js` is the in-code
 * sweep. The dangerous failure modes are: deleting work in progress, deleting
 * evidence (moderation logs, ledgers), and an unbounded query.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

const NOW = Date.parse('2026-12-15T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const makeDoc = (id, data) => ({
  id,
  data: () => data,
  ref: { path: `${id}` },
});

const fakeDatabase = (rowsByCollection, deleted) => ({
  collection: (name) => ({
    where: () => ({
      limit: () => ({
        get: async () => ({
          size: (rowsByCollection[name] || []).length,
          docs: rowsByCollection[name] || [],
        }),
      }),
    }),
  }),
  batch: () => {
    const staged = [];
    return {
      delete: (ref) => staged.push(ref.path),
      commit: async () => { deleted.push(...staged); },
    };
  },
});

let retention;

beforeAll(async () => {
  retention = await import('../../functions/retention.js');
});

describe('retention sweep', () => {
  test('evidence collections are never in the policy table', () => {
    const names = retention.RETENTION_POLICIES.map((p) => p.collection);
    for (const forbidden of [
      'moderation_logs',
      'post_reports',
      'comment_reports',
      'user_reports',
      'creator_earnings_ledger',
      'platform_revenue',
      'counter_shards',
      'users',
    ]) {
      expect({ forbidden, listed: names.includes(forbidden) }).toEqual({ forbidden, listed: false });
    }
  });

  test('the sweep is bounded and index-free', () => {
    const source = read('functions/retention.js');
    expect(source).toContain('.limit(BATCH_LIMIT)');
    expect(source).not.toContain('orderBy');
    for (const policy of retention.RETENTION_POLICIES) {
      expect(typeof policy.field).toBe('string');
    }
  });

  test('a queued push is never deleted, a terminal one is', async () => {
    const deleted = [];
    const { runRetentionSweep } = retention.createRetentionSweep({
      database: fakeDatabase({
        push_queue: [
          makeDoc('pending-push', { status: 'pending' }),
          makeDoc('processing-push', { status: 'processing' }),
          makeDoc('sent-push', { status: 'sent' }),
          makeDoc('unknown-push', { status: 'mystery' }),
        ],
      }, deleted),
      now: () => NOW,
    });

    const results = await runRetentionSweep([retention.RETENTION_POLICIES[0]]);
    expect(results[0]).toEqual({ collection: 'push_queue', deleted: 1, scanned: 4 });
    expect(deleted).toEqual(['sent-push']);
  });

  test('a collection without statuses is swept entirely', async () => {
    const deleted = [];
    const { runRetentionSweep } = retention.createRetentionSweep({
      database: fakeDatabase({
        notification_dedupe: [makeDoc('a', {}), makeDoc('b', {})],
      }, deleted),
      now: () => NOW,
    });

    const policy = retention.RETENTION_POLICIES.find((p) => p.collection === 'notification_dedupe');
    const results = await runRetentionSweep([policy]);
    expect(results[0].deleted).toBe(2);
    expect(deleted.sort()).toEqual(['a', 'b']);
  });

  test('one failing collection does not stop the sweep', async () => {
    const errors = [];
    const failing = {
      collection: () => ({
        where: () => ({
          limit: () => ({
            get: async () => { throw new Error('missing index'); },
          }),
        }),
      }),
      batch: () => ({ delete: () => {}, commit: async () => {} }),
    };
    const { runRetentionSweep } = retention.createRetentionSweep({
      database: failing,
      log: { error: (msg, ctx) => errors.push({ msg, ctx }) },
      now: () => NOW,
    });

    const results = await runRetentionSweep([
      { collection: 'broken', field: 'createdAt', maxAgeMs: DAY },
      { collection: 'broken_too', field: 'createdAt', maxAgeMs: DAY },
    ]);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.error === 'missing index')).toBe(true);
    expect(errors).toHaveLength(2);
  });

  test('the sweep is scheduled and merged into the deploy', () => {
    const source = read('functions/retention.js');
    expect(source).toContain("schedule('every 24 hours')");
    const index = read('functions/index.js');
    expect(index).toContain("merge(require('./retention.js'))");
  });

  test('dead letters get a longer window than sent pushes', () => {
    const sent = retention.RETENTION_POLICIES.find(
      (p) => p.collection === 'push_queue' && p.terminalStatuses.includes('sent')
    );
    const dead = retention.RETENTION_POLICIES.find(
      (p) => p.collection === 'push_queue' && p.terminalStatuses.includes('dead_letter')
    );
    expect(dead.maxAgeMs).toBeGreaterThan(sent.maxAgeMs);
  });
});
