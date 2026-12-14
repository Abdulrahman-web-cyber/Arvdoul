/**
 * Verification Suite:
 * - Warm cache schema invalidation & cross-cache post mutation/deletion sync
 * - Home feed preload coalescing, sparse-page continuation & trend velocity scoring
 * - QuestionCard & AudioCard Material C liquid glass, zero-glow & 44px touch targets
 * - Guest Copy-Link, Spark/Reel canonical getPostUrl & counted-only share mutations
 * - Search, Trending, CreatorCarousel & Rankings Vibe Rings + non-nested interactive semantics
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  LOCAL_FEED_WARM_PREFIX,
  writeWarmFeed,
  readWarmFeed,
  writeWarmProfilePosts,
  readWarmProfilePosts,
  writeWarmSaved,
  readWarmSaved,
  patchWarmFeedPost,
  removeWarmFeedPost,
} from '../utils/localContentCache.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');

const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

describe('Warm Cache Cross-Surface Sync & Schema Versioning', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('patchWarmFeedPost and removeWarmFeedPost synchronize feed, profile-posts, and saved caches', () => {
    const uid = 'uid_cache_sync_1';
    const postA = { id: 'p_1', authorId: uid, content: 'hello', stats: { likes: 2, shares: 0 } };
    const postB = { id: 'p_2', authorId: 'other_u', content: 'second', stats: { likes: 5, shares: 1 } };

    writeWarmFeed(uid, [postA, postB], 'all');
    writeWarmProfilePosts(uid, uid, { posts: [postA], postsCount: 1 });
    writeWarmSaved(uid, { items: [postA, postB], hasMore: false });

    patchWarmFeedPost(uid, 'p_1', (p) => ({
      ...p,
      stats: { ...(p.stats || {}), shares: 1 },
    }));

    const feedAfterPatch = readWarmFeed(uid, 'all');
    const profileAfterPatch = readWarmProfilePosts(uid, uid);
    expect(feedAfterPatch.find((p) => p.id === 'p_1')?.stats?.shares).toBe(1);
    expect(profileAfterPatch?.posts?.find((p) => p.id === 'p_1')?.stats?.shares).toBe(1);

    removeWarmFeedPost(uid, 'p_1');
    expect(readWarmFeed(uid, 'all').map((p) => p.id)).toEqual(['p_2']);
    expect(readWarmProfilePosts(uid, uid)?.posts).toEqual([]);
    expect(readWarmSaved(uid)?.items?.map((p) => p.id)).toEqual(['p_2']);
  });

  test('readWarmFeed drops entries below current schema version', () => {
    const staleKey = `${LOCAL_FEED_WARM_PREFIX}u_old_all`;
    localStorage.setItem(
      staleKey,
      JSON.stringify({ v: 1, ts: Date.now(), posts: [{ id: 'stale' }] })
    );
    expect(readWarmFeed('u_old', 'all')).toBeNull();
    expect(localStorage.getItem(staleKey)).toBeNull();
  });
});

describe('Home Feed Continuity & Trending Velocity Ranking', () => {
  test('HomeScreen coalesces active background preload and avoids premature caught-up state', () => {
    const home = read('src/screens/HomeScreen.jsx');
    expect(home).toContain('preloadPromiseRef');
    expect(home).toContain('hasMoreRef');
    expect(home).toContain('context.hasMore');
    expect(home).toMatch(/!reset && newPosts\.length === 0 && more/);
  });

  test('feedService & functions/feed.js blend sparse hops and breakout engagement velocity', () => {
    const feedSvc = read('src/services/feedService.js');
    const feedFn = read('functions/feed.js');
    expect(feedSvc).toContain('hops < 6');
    expect(feedSvc).toContain('Math.max(computedTrend, baseTrend)');
    expect(feedFn).toContain('saves * 3 + gifts * 4');
    expect(feedFn).toContain('velocityBoost');
  });
});

describe('QuestionCard & AudioCard Material C Liquid Glass & Zero Glow', () => {
  test('QuestionCard & AudioCard use Material C shells and forbid neon glow shadows/ping', () => {
    const qc = read('src/screens/PostCard/QuestionCard.jsx');
    const ac = read('src/screens/PostCard/AudioCard.jsx');

    for (const src of [qc, ac]) {
      expect(src).toContain('arv-glass-c');
      expect(src).toContain('html.arvdoul-lite-mode');
      expect(src).toContain('prefers-reduced-transparency: reduce');
      expect(src).not.toContain('buttonGlow');
      expect(src).not.toMatch(/0 0 (12|20)px/);
      expect(src).not.toContain('animate-ping');
      expect(src).not.toContain('focus:ring-pink-');
    }
    expect(qc).toContain('.qc-shell');
    expect(ac).toContain('.ac-shell');
  });
});

describe('Canonical Spark/Post Share Routing & Guest Copy Link', () => {
  test('PostOptionsDrawer allows guest link copying and routes sparks canonically', () => {
    const drawer = read('src/screens/PostOptionsDrawer.jsx');
    expect(drawer).not.toMatch(/handleCopyLink\s*=\s*requireAuth/);
    expect(drawer).toContain("['video', 'reel', 'spark'].includes(normalizedType)");
    expect(drawer).toContain('getPostUrl(safePost.id');
  });

  test('ProfileFeedGrid & PostDetails use canonical getPostUrl/shareUrl and broadcast arvdoul:post_mutated', () => {
    const grid = read('src/components/profile/ProfileFeedGrid.jsx');
    const details = read('src/screens/PostDetails.jsx');

    expect(grid).toContain('getPostUrl(postId');
    expect(grid).toContain('shareUrl(url');
    expect(grid).toContain('res?.counted === true');
    expect(grid).toContain("new CustomEvent('arvdoul:post_mutated'");

    expect(details).toContain('getPostUrl(post.id');
    expect(details).toContain('shareUrl(targetUrl');
    expect(details).toContain('res?.counted === true');
    expect(details).toContain("new CustomEvent('arvdoul:post_mutated'");
  });
});

describe('Discovery, Search & Rankings Vibe Story Rings & Accessible Card Semantics', () => {
  test('TrendingSection & RankingsScreen avoid nested buttons and wire ProfileAvatar Vibe rings', () => {
    const trending = read('src/components/search/TrendingSection.jsx');
    const carousel = read('src/components/search/CreatorCarousel.jsx');
    const results = read('src/components/search/SearchResults.jsx');
    const search = read('src/screens/SearchScreen.jsx');
    const rankings = read('src/screens/Rankings/RankingsScreen.jsx');

    expect(trending).not.toContain('<motion.button');
    expect(trending).toContain('hasStory={hasStory}');
    expect(carousel).toContain('hasStory={hasStory}');
    expect(results).toContain('hasStory={hasStory}');
    expect(search).toContain('getUserVibeRingStates');
    expect(search).toContain('vibeRingMap={vibeRingMap}');
    expect(rankings).not.toMatch(/<div role="listitem">\s*<button/);
    expect(rankings).toContain('getUserVibeRingStates');
    expect(rankings).toContain('<ProfileAvatar');
  });
});
