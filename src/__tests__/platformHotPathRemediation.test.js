/**
 * Platform hot-path remediation guards (2026-12-28).
 *
 * These are the root causes behind the boot/Vibes/messaging/ad reports that are
 * not captured by a single screen test: auth re-subscription on navigation,
 * duplicate Vibes fan-out, cached cursors that lose their id, ad clicks that
 * fabricate conversions, and an unread slice that silently omitted badges.
 */
import { expectSourceContains, readSource } from '../../tests/helpers/sourceRead.js';

describe('auth/profile listener ownership', () => {
  test('route changes cannot tear down and rebuild the auth/profile listeners', () => {
    const source = readSource('src/context/AuthContext.jsx');
    expect(source).toContain('const navigateRef = useRef(navigate)');
    expect(source).toContain('}, [authService, clearSessionStores]);');
    expect(source).not.toContain('}, [authService, navigate, clearSessionStores]);');
    expect(source).toContain('const unsubscribeAuth = onAuthStateChanged(auth');
    expect(source).toContain('unsubscribeAuthRef.current = unsubscribeAuth;');
  });

  test('profile listeners check mount/generation before recording milestones', () => {
    expectSourceContains('src/context/AuthContext.jsx', [
      'if (!isMounted.current || generation !== profileListenerGenerationRef.current) {',
      'A superseded listener must not emit milestones',
      'retryTimersRef.current.clear()',
    ]);
  });

  test('boot milestones are first-write-wins', () => {
    expectSourceContains('src/utils/devLoadDiagnostics.js', [
      'Boot milestones are first-write-wins',
      'if (milestones.some((m) => m.name === name)) return;',
    ]);
  });

  test('userService initialization does not block profile reads on auth persistence', () => {
    expectSourceContains('src/services/userService.js', [
      'getAuthInstance().catch(() => null)',
      '1500,',
      'primeProfileCache(userId, requesterId, profile)',
      "timeoutError: 'User fetch timeout', adaptive: false",
    ]);
    expectSourceContains('src/store/profileStore.js', [
      'Profile request timed out',
      'raceWithTimeout(',
    ]);
  });
});

describe('Vibes request lifecycle', () => {
  test('the peer-audience warmer cannot trigger its own refresh loop', () => {
    const source = readSource('src/services/storyService.js');
    const warmer = source.slice(
      source.indexOf('  _schedulePeerAudienceFullScan(viewerId'),
      source.indexOf('async _fetchPeerAudienceVibesFallback('),
    );
    expect(warmer).not.toContain("dispatchEvent(new CustomEvent('arvdoul:vibes_updated'");
    expect(warmer).toContain('self-sustaining request loop');
  });

  test('late Vibes legs warm their own cache instead of invalidating it', () => {
    const source = readSource('src/services/storyService.js');
    for (const marker of ['public-vibes-late', 'peer-audience-late', 'personalized-vibes-late']) {
      const start = source.indexOf(`source: '${marker}'`);
      expect(start).toBeGreaterThan(-1);
      const block = source.slice(Math.max(0, start - 500), start + 50);
      expect(block).toContain('_invalidateFeedPagesOnly');
      expect(block).not.toContain('_invalidateViewerFeedPages');
    }
    expect(source).toContain('_invalidateFeedPagesOnly(userId) {');
    expect(source).toContain('this.feedCache.set(pullKey, { data: deduped, timestamp: Date.now() }, STORY_CONFIG.FEED.CACHE_TTL);');
  });

  test('forced Vibes loads are joinable and the callable is shared', () => {
    expectSourceContains('src/services/storyService.js', [
      'this._personalizedCallableInflight',
      'this._inflightRequests.set(cacheKey, feedPromise);',
      'this._fetchPersonalizedCallable(userId, pageSize)',
      'this._fetchPersonalizedCallable(viewerId, pageSize)',
    ]);
  });

  test('cached cursors keep a serializable id and abort is honoured', () => {
    expectSourceContains('src/services/storyService.js', [
      'nextCursor: (snap?.docs?.length || 0) > maxRows ? { id: docs[docs.length - 1].id } : null,',
      "abortError.name = 'AbortError'",
      'ensureNotAborted();',
      'key.startsWith(`peer_${userId}`)',
    ]);
    expectSourceContains('src/services/storyService.js', [
      "this.feedCache.get(`feed_${userId}_first`)",
      'cursorExpired: Boolean(publicPage.cursorExpired)',
    ]);
    expectSourceContains('src/components/feed/InFeedStoriesModule.jsx', ['cacheFirst: true,']);
    expectSourceContains('src/screens/MessagingScreen.jsx', ['const onVibesUpdated = () => loadVibes();']);
  });
});

describe('ads and messaging money/data integrity', () => {
  test('a click is one delivery event, not a fabricated conversion', () => {
    const source = readSource('src/services/adDecisionEngine.js');
    const click = source.slice(source.indexOf('export async function recordAdClick'), source.indexOf('export async function', source.indexOf('export async function recordAdClick') + 10));
    expect(click).toContain("eventType: 'click'");
    expect(click).not.toMatch(/trackAdConversion\s*\(/);
  });

  test('inbox unread hydration covers the whole 100-row page and uses one shard read', () => {
    expectSourceContains('src/services/messagesService.js', [
      'The old 60-id slice',
      '.slice(0, 100);',
      'this.fs.limit(pageSize + 1)',
      'this.fs.collection(this.firestore, \'user_unread_totals\', userId, \'shards\')',
      'shardSnap = await this.fs.getDocs(',
    ]);
  });

  test('one RPC failure cannot open the whole edge gateway', () => {
    expectSourceContains('src/services/supabaseEdgeClient.js', [
      'function edgeCircuitKey(fnName, functionName)',
      'const circuitKey = edgeCircuitKey(route.fn, functionName)',
      'readGatewayCircuit(circuitKey)',
      'recordTransientFailure(circuitKey',
      'clearGatewayCircuit(circuitKey)',
    ]);
  });

  test('the audio blob cache is cleared when the session ends', () => {
    expectSourceContains('src/screens/PostCard/AudioCard.jsx', [
      "addEventListener('arvdoul:session-clear'",
      "db.clear('audio')",
    ]);
  });

  test('AI usage logs are purged on an account switch', () => {
    expectSourceContains('src/utils/localContentCache.js', [
      "'arvdoul_ai_usage_logs_',",
      "'arvdoul:chat:recent_reactions:',",
    ]);
  });

  test('audio library cache key includes the requested page size', () => {
    expectSourceContains('src/services/videoService.js', [
      'const maxTracks = Number(options.limit) || 50;',
      'const cacheKey = `audio_library_${maxTracks}`;',
    ]);
  });

  test('AI usage is estimated when the callable omits token metadata', () => {
    expectSourceContains('src/services/aiStudioService.js', [
      '_estimateUsage(prompt, content)',
      'usage = data?.usage || this._estimateUsage(prompt, content);',
      'usage: data?.usage || this._estimateUsage(callablePrompt, text)',
    ]);
  });

  test('Edge AI route honors the ai.studio flag and daily request cap', () => {
    expectSourceContains('supabase/functions/_shared/socialDiscoveryHandlers.ts', [
      "feature_flags/ai.studio",
      'AI Studio is not enabled for this deployment.',
      'AI_DAILY_REQUEST_CAP',
      'generateAIContentDaily',
    ]);
  });

  test('Spark like/save in-flight locks are viewer-scoped', () => {
    expectSourceContains('src/hooks/useSparkInteractions.js', [
      'const likeKey = `${viewerUid}:${video.id}`;',
      'inFlightLikes.has(likeKey)',
      'inFlightLikes.add(likeKey)',
      'inFlightLikes.delete(likeKey)',
      'const saveKey = `${viewerUid}:${video.id}`;',
      'inFlightSaves.has(saveKey)',
      'inFlightSaves.add(saveKey)',
      'inFlightSaves.delete(saveKey)',
    ]);
  });

  test('AI prompt cache is scoped to the signed-in account', () => {
    const source = readSource('src/services/aiStudioService.js');
    const fn = source.slice(
      source.indexOf('async _callOpenAI'),
      source.indexOf('const executeRequest = async () =>', source.indexOf('async _callOpenAI')),
    );
    expect(fn).toContain('this._ensureOwnerScope();');
    expect(fn.indexOf('this._ensureOwnerScope();')).toBeLessThan(fn.indexOf('this.promptCache.has(cacheKey)'));
  });

  test('AI Co-Pilot has a real transport on static hosting', () => {
    const source = readSource('src/services/aiStudioService.js');
    const stream = source.slice(
      source.indexOf('async streamChatCoPilot'),
      source.indexOf('const reader = response.body.getReader()', source.indexOf('async streamChatCoPilot')),
    );
    expect(stream).toContain('callableFallback');
    expect(stream).toContain('FUNCTIONS.GENERATE_AI_CONTENT');
    expect(stream).toContain('Firebase Hosting answers an unknown relative /api/* path');
    expect(stream).toContain('const streamUrl = gatewayBase');
    expect(source).toContain("gatewayBase ? `${gatewayBase}/api/ai/tts` : '/api/ai/tts'");
    expect(source).toContain("gatewayBase ? `${gatewayBase}/api/ai/transcribe` : '/api/ai/transcribe'");
  });

  test('a captured referral is retried after boot, not only at signup', () => {
    expectSourceContains('src/app/AppBootstrap.jsx', [
      'const ReferralAttributionRetry',
      'recordReferralIfEligible(uid, { force: true })',
      '<ReferralAttributionRetry />',
    ]);
  });
});
