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
      'profileSetupInFlightRef.current === uid',
      'authResolutionMilestoneRef.current',
      'profileSubscriptionUidRef.current = null;',
    ]);
    expectSourceContains('src/app/AppBootstrap.jsx', [
      "window.addEventListener('arvdoul:auth_changed'",
    ]);
    expect(readSource('src/app/AppBootstrap.jsx')).not.toMatch(/onAuthStateChanged\s*\(/);
  });

  test('warm boot does not hold the auth callback open for Firestore listener setup', () => {
    expectSourceContains('src/context/AuthContext.jsx', [
      'const profileSetup = setupRealtimeProfileRef.current(firebaseUser.uid, firebaseUser);',
      'if (canWarmBoot) {',
      'void profileSetup.catch',
      'await profileSetup;',
    ]);
  });

  test.each([
    ['warm session does not fabricate verification', [
      "email: '',",
      'emailVerified: warmProfile.emailVerified === true || providerProvesVerification,',
      "const providerProvesVerification = /google|apple|phone/i.test(warmProvider);",
    ]],
    ['null ID-token event signs out instead of no-oping', [
      'const currentUser = currentAuth.currentUser;',
      'if (currentUser) {',
      'await currentUser.getIdToken(true);',
      "logger.warn('auth token expired or account disabled; signing out');",
    ]],
    ['warm session never paints a different Firebase-persisted account', [
      "key.startsWith('firebase:authUser:')",
      'if (persistedUids.length > 0 && !persistedUids.includes(uid)) return null;',
    ]],
    ['warm session is demoted when a live session cannot be verified online', [
      'warmSessionDemoted = true;',
      "setAuthError('Your session could not be verified. Please sign in again.');",
      "localStorage.removeItem('arvdoul_has_session');",
    ]],
  ])('%s', (_label, snippets) => {
    expectSourceContains('src/context/AuthContext.jsx', snippets);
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

  test('elapsed time uses a monotonic clock and reset invalidates old spans', () => {
    expectSourceContains('src/utils/devLoadDiagnostics.js', [
      'function perfNow()',
      'startedAtPerf',
      'currentPerf - entry.startedAtPerf',
      'diagnosticsEpoch',
      'activeMap.clear()',
      'deltaMs: previous ? Math.max(0, elapsed - previous.elapsedMs) : elapsed',
      'DIAGNOSTICS_SCHEMA_VERSION',
      'finishSpan.markStage',
    ]);
    expectSourceContains('src/app/DevLoadInspector.jsx', ['span.stages.map', 'schemaVersion: snapshot.schemaVersion']);
  });

  test('profile attach span closes on timeout instead of remaining active', () => {
    expectSourceContains('src/context/AuthContext.jsx', [
      'let finishProfileSubSpan = null;',
      'const closeProfileSubSpan = (meta) => {',
      'Profile already resolved from warm/auth identity before listener attach',
      'finishProfileSubSpan?.markStage?.',
      'profileSetupInFlightRef.current = null;',
    ]);
    const source = readSource('src/context/AuthContext.jsx');
    const fallback = source.slice(
      source.indexOf('const resolveWithAuthFallback'),
      source.indexOf('fallbackTimer = setTimeout', source.indexOf('const resolveWithAuthFallback')),
    );
    expect(fallback).toContain('closeProfileSubSpan({');
    const warmReturn = fallback.indexOf('initialProfileLoaded.current) {');
    expect(warmReturn).toBeGreaterThan(-1);
    expect(fallback.indexOf('closeProfileSubSpan({', warmReturn)).toBeGreaterThan(warmReturn);
  });

  test('Sparks feed abort stops downstream work and releases its controller', () => {
    expectSourceContains('src/services/videoService.js', [
      'const assertActive = () => {',
      'assertActive();',
      'err?.name === \'AbortError\' || controller.signal.aborted',
      'this.activeAbortControllers.delete(feedUserKey)',
      'signal.addEventListener(\'abort\', () => controller.abort(), { once: true })',
    ]);
  });

  test('the Home feed forwards its abort signal and does not turn an abort into a fallback page', () => {
    expectSourceContains('src/services/feedService.js', [
      'signal: options?.signal',
      'const signal = options.signal || null',
      'const assertActive = () => {',
      "if (error?.name === 'AbortError') throw error",
      'assertActive();',
      'feedSources = await this._fetchOptimizedSources',
    ]);
    expectSourceContains('src/screens/HomeScreen.jsx', [
      'signal,',
    ]);
  });

  test('long-running feed reads are cancelled when the surface is torn down', () => {
    expectSourceContains('src/hooks/useSparksFeed.js', [
      'activeLoadAbortRef',
      'signal: loadController.signal',
      'loadController.abort()',
    ]);
    expectSourceContains('src/services/storyService.js', [
      'signal: options?.signal',
    ]);
    expectSourceContains('src/screens/StoriesScreen.jsx', [
      'const abortController = new AbortController()',
      'abortController.abort()',
    ]);
    expectSourceContains('src/services/supabaseEdgeClient.js', [
      '_inflightReadRpcStarts',
      'startedAtPerf',
    ]);
  });

  test('timeout races clear their timers instead of retaining closed-over work', () => {
    for (const file of [
      'src/context/AuthContext.jsx',
      'src/services/userService.js',
      'src/app/AppBootstrap.jsx',
      'src/services/firestoreService.js',
      'src/services/searchService.js',
      'src/services/storageService.js',
    ]) {
      expectSourceContains(file, ['raceWithTimeout']);
    }
    expect(readSource('src/utils/raceWithTimeout.js')).toContain('clearTimeout(timerId)');
    expect(readSource('src/context/AuthContext.jsx')).not.toContain('new Promise((_, reject) =>\n          setTimeout(() => reject(new Error(\'UserService');
    expect(readSource('src/services/storageService.js')).not.toContain('new Promise((_, reject) => {\n      setTimeout(() => reject(new Error(\'Operation timeout\'))');
  });

  test('poll-vote secondary effects run after the committed response', () => {
    expectSourceContains('supabase/functions/_shared/interactiveHandlers.ts', [
      'const postVoteEffects',
      'edgeRuntime.waitUntil(postVoteEffects)',
      'await postVoteEffects',
    ]);
  });

  test('the production fallback exposes every tracker method services call', () => {
    expectSourceContains('src/utils/devLoadDiagnostics.js', [
      'setTarget: () => {}',
      'setOutcome: () => {}',
      'markStage: () => {}',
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
      'const publicPageForPage = new Promise',
      'public Vibes leg exceeded the first-page budget',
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

describe('personalizeFeed route contract', () => {
  test('fallback paths are aliases the social gateway actually maps', () => {
    const client = readSource('src/services/supabaseEdgeClient.js');
    const gateway = readSource('supabase/functions/social-gateway/index.ts');
    expect(client).toContain("personalizeFeed: ['/rpc/getPersonalizedVibes']");
    expect(client).not.toContain("'/rpc/personalizedFeed'");
    expect(gateway).toContain("getPersonalizedVibes: 'personalizeFeed'");
    expect(gateway).toContain("if (rpc === 'personalizeFeed')");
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
