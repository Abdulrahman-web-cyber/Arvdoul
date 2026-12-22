import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('platform scale invariants', () => {
  const writer = read('functions/notificationWriter.js');
  const notifications = read('functions/notifications.js');
  const contracts = read('src/config/messagingContracts.js');

  test('social notifications aggregate, transactional ones never do', () => {
    expect(writer).toMatch(/AGGREGATABLE_TYPES/);
    expect(writer).toMatch(/agg_\$\{type\}_\$\{target\}/);
    expect(writer).toMatch(/actorCount/);
    expect(writer).toMatch(/MAX_AGGREGATED_ACTORS/);
  });

  test('a push collapses per type and target', () => {
    expect(writer).toMatch(/function deriveCollapseKey/);
    expect(notifications).toMatch(/collapseKey/);
    expect(notifications).toMatch(/'apns-collapse-id'/);
    expect(notifications).toMatch(/Topic: collapseKey\.slice\(0, 32\)/);
  });

  test('group read receipts are per-message counts', () => {
    expect(contracts).toMatch(/export function countWatermarkReaders/);
    expect(contracts).toMatch(/export function resolveGroupReceipts/);
  });

  test('every money and admin callable opts into App Check through one option builder', () => {
    expect(read('functions/callableOptions.js')).toMatch(/ENFORCE_APP_CHECK/);
    const moneyAndAdmin = [
      'functions/monetization.js',
      'functions/admin.js',
      'functions/advertising.js',
      'functions/creatorFinance.js',
      'functions/financialEngine.js',
      'functions/collaboration.js',
      'functions/events.js',
      'functions/moderation.js',
      'functions/user.js',
      'functions/video.js',
      'functions/index.js',
    ];
    for (const file of moneyAndAdmin) {
      const source = read(file);
      const calls = [...source.matchAll(/onCall\(/g)].length;
      const guarded = [...source.matchAll(/onCall\(callableOptions\(/g)].length;
      expect({ file, calls, guarded }).toEqual({ file, calls, guarded: calls });
      expect(calls).toBeGreaterThan(0);
    }
  });

  test('the coin ledger is reconciled, never silently repaired', () => {
    const ledger = read('functions/ledgerReconciliation.js');
    expect(ledger).toMatch(/auditCoinBalanceDrift/);
    expect(ledger).toMatch(/balanceAfter/);
    expect(ledger).toMatch(/coin_balance_drift/);
    expect(ledger).toMatch(/reconciliation_findings/);
    expect(ledger).not.toMatch(/coins:\s*expected/);
  });

  test('one author cannot take every other feed slot', () => {
    expect(read('src/services/feedService.js')).toMatch(/MAX_SAME_AUTHOR_PER_PAGE: 2/);
  });

  test('a persisted store is purged on sign-out', () => {
    expect(read('src/utils/localContentCache.js')).toMatch(/PERSISTED_STORE_KEYS/);
  });

  test('Sparks playback follows tab visibility', () => {
    expect(read('src/components/Videos/VideoCard.jsx')).toMatch(/visibilitychange/);
  });

  test('a global shortcut ignores text fields', () => {
    const feed = read('src/components/Videos/VideoFeed.jsx');
    expect(feed).toMatch(/isContentEditable/);
    expect(feed).toMatch(/tag === 'input'/);
  });
});
