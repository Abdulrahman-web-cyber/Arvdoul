/**
 * Startup / authentication / data-loading reliability guards.
 *
 * Phase 3 findings:
 * - AuthContext waited for the large userService module before it could start
 *   Firebase auth and attach the listener.
 * - Repeated auth callbacks re-created the profile snapshot listener for the
 *   same account, producing duplicate profile reads.
 * - The dev diagnostics blamed an IndexedDB auth reason on a missing Firestore
 *   index and presented inferred hints as measured facts.
 * - The Vibes strip used a limit-keyed first-page cache, so six surfaces
 *   mounted six independent multi-leg scans. Empty results were never cached.
 * - The Supabase Edge personalizeFeed / getPersonalizedFeedML handlers returned
 *   a different shape and ignored the client's pageSize/last id, so the
 *   callables looked empty and the client silently fell back.
 * - Edge RPC coalescing was keyed only by payload, not by account.
 */
import { expectSourceContains, readSource } from '../../tests/helpers/sourceRead.js';

describe('startup and auth reliability', () => {
  test('auth services are published without waiting for the user profile module', () => {
    expectSourceContains('src/context/AuthContext.jsx', [
      'const authModule = await _eagerAuthModulePromise;',
      'const userModule = await _eagerUserModulePromise;',
      'setAuthService(resolvedAuthService);',
      'resolvedAuthService?.initialize?.()',
    ]);
    const source = readSource('src/context/AuthContext.jsx');
    expect(source.indexOf('const authModule = await _eagerAuthModulePromise;'))
      .toBeLessThan(source.indexOf('const userModule = await _eagerUserModulePromise;'));
  });

  test('one auth listener and one profile listener per account', () => {
    expectSourceContains('src/context/AuthContext.jsx', [
      'onAuthStateChanged(auth, async (firebaseUser) => {',
      "new CustomEvent('arvdoul:auth_changed'",
      'profileSubscriptionUidRef.current === uid',
      'authResolutionMilestoneRef.current',
      'profileSubscriptionUidRef.current = null;',
    ]);
    expectSourceContains('src/app/AppBootstrap.jsx', [
      "window.addEventListener('arvdoul:auth_changed'",
    ]);
    expect(readSource('src/app/AppBootstrap.jsx')).not.toMatch(/onAuthStateChanged\s*\(/);
  });

  test('auth/profile milestones are not overwritten by later auth callbacks', () => {
    expectSourceContains('src/context/AuthContext.jsx', [
      'if (!authResolutionMilestoneRef.current) {',
      "markAppMilestone('authStateResolved'",
    ]);
  });
});

describe('diagnostics report observations separately from inferred hints', () => {
  test('an auth IndexedDB reason cannot become a Firestore missing-index hint', () => {
    expectSourceContains('src/utils/devLoadDiagnostics.js', [
      'Inferred:',
      'missing[ -]index',
      'finishMeta.error',
    ]);
    expect(readSource('src/utils/devLoadDiagnostics.js')).not.toMatch(/reason\s*&&\s*\/index\/i\.test\(reason\)/);
  });

  test('the production fallback exposes every tracker method services call', () => {
    expectSourceContains('src/utils/devLoadDiagnostics.js', [
      'setTarget: () => {}',
      'setOutcome: () => {}',
    ]);
  });
});

describe('Vibes / feed loading is coalesced and bounded', () => {
  test('one canonical first-page fetch is shared by every mounted Vibes surface', () => {
    expectSourceContains('src/services/storyService.js', [
      'const fetchLimit = isFirstPage ? Math.max(feedLimit, 30) : feedLimit;',
      'const canonicalFirstKey = isFirstPage',
      'const inflight = this._inflightRequests.get(cacheKey)',
      'OPTIONAL_LEG_WAIT_MS',
      'peer audience Vibes exceeded the first-page budget',
    ]);
  });

  test('empty Vibes pages are negatively cached briefly instead of rescanned', () => {
    expectSourceContains('src/services/storyService.js', [
      'Math.min(15000, STORY_CONFIG.FEED.CACHE_TTL)',
      'this.feedCache.set(cacheKey, { data: result',
      'this.feedCache.set(cacheKey, { data: combined',
    ]);
  });

  test('personalized feed callables return the contract the client reads', () => {
    expectSourceContains('supabase/functions/_shared/socialDiscoveryHandlers.ts', [
      'Number(body.pageSize ?? body.limit ?? 40)',
      'Number(body.limit || 20)',
      'lastStoryId',
      'lastPostId',
      'feed,',
      'hasMore',
      'nextCursor: hasMore ? feed[feed.length - 1]?.id || null : null,',
    ]);
  });
});

describe('account-scoped request coalescing', () => {
  test('the Edge in-flight key includes the signed-in account', () => {
    expectSourceContains('src/services/supabaseEdgeClient.js', [
      'const dedupeUid',
      '${functionName}:${dedupeUid}:${stableRpcKey(data || {})}',
    ]);
  });
});
