/**
 * React Query ownership guard.
 *
 * Server state must be keyed by the signed-in uid so an account switch cannot
 * replay the previous viewer's cached analytics. Sign-out clears the cache.
 *
 * @jest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryClient, queryKeys, clearUserQueries } from '../lib/queryClient.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('React Query cache ownership', () => {
  afterEach(() => queryClient.clear());

  test('query keys are scoped by uid and range', () => {
    expect(queryKeys.videoAnalytics('alice', '7d')).toEqual(['videoAnalytics', 'alice', '7d']);
    expect(queryKeys.videoAnalytics('bob', '7d')).not.toEqual(queryKeys.videoAnalytics('alice', '7d'));
    expect(queryKeys.videoAnalytics('alice', '30d')).not.toEqual(queryKeys.videoAnalytics('alice', '7d'));
  });

  test('clearing one user leaves another user cached', async () => {
    queryClient.setQueryData(queryKeys.videoAnalytics('alice', '7d'), { views: 1 });
    queryClient.setQueryData(queryKeys.videoAnalytics('bob', '7d'), { views: 2 });

    clearUserQueries('alice');

    expect(queryClient.getQueryData(queryKeys.videoAnalytics('alice', '7d'))).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.videoAnalytics('bob', '7d'))).toEqual({ views: 2 });
  });

  test('sign-out clears the whole query cache', () => {
    const auth = fs.readFileSync(path.join(root, 'src/context/AuthContext.jsx'), 'utf8');
    expect(auth).toContain("import('../lib/queryClient.js')");
    expect(auth).toContain('queryClient.clear()');
  });

  test('the analytics screen reads through the account-scoped key', () => {
    const screen = fs.readFileSync(path.join(root, 'src/screens/VideoAnalyticsScreen.jsx'), 'utf8');
    expect(screen).toContain('queryKeys.videoAnalytics(user?.uid, timeRange)');
    expect(screen).toContain('enabled: Boolean(user?.uid)');
  });
});
