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
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');
const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

describe('startup and auth reliability', () => {
  test('auth services are published without waiting for the user profile module', () => {
    const src = read('src/context/AuthContext.jsx');
    const authAwait = src.indexOf('const authModule = await _eagerAuthModulePromise;');
    const userAwait = src.indexOf('const userModule = await _eagerUserModulePromise;');
    expect(authAwait).toBeGreaterThan(-1);
    expect(userAwait).toBeGreaterThan(authAwait);
    expect(src).toContain('setAuthService(resolvedAuthService);');
    expect(src).toContain('resolvedAuthService?.initialize?.()');
  });

  test('one auth listener and one profile listener per account', () => {
    const authContext = read('src/context/AuthContext.jsx');
    const bootstrap = read('src/app/AppBootstrap.jsx');
    expect(authContext).toContain('onAuthStateChanged(auth, async (firebaseUser) => {');
    expect(bootstrap).not.toMatch(/onAuthStateChanged\s*\(/);
    expect(bootstrap).toContain("window.addEventListener('arvdoul:auth_changed'");
    expect(authContext).toContain("new CustomEvent('arvdoul:auth_changed'");
    expect(authContext).toContain('profileSubscriptionUidRef.current === uid');
    expect(authContext).toContain('authResolutionMilestoneRef.current');
    expect(authContext).toContain('profileSubscriptionUidRef.current = null;');
  });

  test('auth/profile milestones are not overwritten by later auth callbacks', () => {
    const src = read('src/context/AuthContext.jsx');
    expect(src).toContain("if (!authResolutionMilestoneRef.current) {");
    expect(src).toContain("markAppMilestone('authStateResolved'");
  });
});

describe('diagnostics report observations separately from inferred hints', () => {
  test('an auth IndexedDB reason cannot become a Firestore missing-index hint', () => {
    const src = read('src/utils/devLoadDiagnostics.js');
    expect(src).not.toMatch(/reason\s*&&\s*\/index\/i\.test\(reason\)/);
    expect(src).toContain('Inferred:');
    expect(src).toContain('missing[ -]index');
    expect(src).toContain('finishMeta.error');
  });

  test('the production fallback exposes every tracker method services call', () => {
    const src = read('src/utils/devLoadDiagnostics.js');
    expect(src).toMatch(/setTarget:\s*\(\)\s*=>\s*\{\s*\}/);
    expect(src).toMatch(/setOutcome:\s*\(\)\s*=>\s*\{\s*\}/);
  });
});

describe('Vibes / feed loading is coalesced and bounded', () => {
  test('one canonical first-page fetch is shared by every mounted Vibes surface', () => {
    const src = read('src/services/storyService.js');
    expect(src).toContain('const fetchLimit = isFirstPage ? Math.max(feedLimit, 30) : feedLimit;');
    expect(src).toContain('const canonicalFirstKey = isFirstPage');
    expect(src).toContain('const inflight = this._inflightRequests.get(cacheKey)');
    expect(src).toContain('OPTIONAL_LEG_WAIT_MS');
    expect(src).toContain('peer audience Vibes exceeded the first-page budget');
  });

  test('empty Vibes pages are negatively cached briefly instead of rescanned', () => {
    const src = read('src/services/storyService.js');
    expect(src).toContain('Math.min(15000, STORY_CONFIG.FEED.CACHE_TTL)');
    expect(src).toContain('this.feedCache.set(cacheKey, { data: result');
    expect(src).toContain('this.feedCache.set(cacheKey, { data: combined');
  });

  test('personalized feed callables return the contract the client reads', () => {
    const src = read('supabase/functions/_shared/socialDiscoveryHandlers.ts');
    expect(src).toContain('Number(body.pageSize ?? body.limit ?? 40)');
    expect(src).toContain('Number(body.limit || 20)');
    expect(src).toContain('lastStoryId');
    expect(src).toContain('lastPostId');
    expect(src).toContain('feed,');
    expect(src).toContain('hasMore');
    expect(src).toContain("nextCursor: hasMore ? feed[feed.length - 1]?.id || null : null,");
  });
});

describe('account-scoped request coalescing', () => {
  test('the Edge in-flight key includes the signed-in account', () => {
    const src = read('src/services/supabaseEdgeClient.js');
    expect(src).toContain('const dedupeUid');
    expect(src).toContain('${functionName}:${dedupeUid}:${stableRpcKey(data || {})}');
  });
});
