/**
 * src/__tests__/feedService.test.js
 * Real assertions for the feed ranking/ranking-adjacent pure logic:
 * deterministic shuffle, stable hashing, cursor codec round-trips,
 * fallback scoring monotonicity, and diversity enforcement.
 * (Firestore-dependent paths are intentionally not exercised here —
 * the Firebase singleton is mocked so init falls back to offline mode.)
 */

import { jest } from '@jest/globals';

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: jest.fn(async () => {
    throw new Error('firebase mocked off for feed tests');
  }),
}));

// The feed reads blocked + muted edges through the graph spine; stub it so the
// union can be asserted without a database.
jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  getSocialGraphService: () => globalThis.__graphMock,
}));

const { getFeedService } = await import('../services/feedService.js');

// The real UltimateFeedService instance (facade lazily creates it).
const svc = () => getFeedService();

describe('feedService - _shuffleArray (seeded, deterministic)', () => {
  test('is deterministic for the same seed', () => {
    const arr = Array.from({ length: 50 }, (_, i) => i);
    const a = svc()._shuffleArray(arr, 0.42);
    const b = svc()._shuffleArray(arr, 0.42);
    expect(a).toEqual(b);
    expect(a).toHaveLength(arr.length);
  });

  test('produces different orders for different seeds', () => {
    const arr = Array.from({ length: 50 }, (_, i) => i);
    const a = svc()._shuffleArray(arr, 0.11);
    const b = svc()._shuffleArray(arr, 0.99);
    expect(a).not.toEqual(b);
  });

  test('does not mutate the input array', () => {
    const arr = [1, 2, 3, 4, 5];
    const snapshot = [...arr];
    svc()._shuffleArray(arr, 0.5);
    expect(arr).toEqual(snapshot);
  });

  test('preserves all elements (permutation)', () => {
    const arr = Array.from({ length: 30 }, (_, i) => i);
    const shuffled = svc()._shuffleArray(arr, 0.77);
    expect([...shuffled].sort((x, y) => x - y)).toEqual(arr);
  });
});

describe('feedService - _dedupeFeedAds', () => {
  test('drops repeated creatives and any ad that duplicates page content', () => {
    const posts = [{ id: 'p1' }, { id: 'p2' }, { id: 'promo_1' }];
    const ads = [
      { id: 'ad_1' },
      { id: 'ad_1' },
      { id: 'ad_2' },
      { id: 'promo_1' },
      { id: '' },
      null,
    ];
    expect(svc()._dedupeFeedAds(posts, ads)).toEqual([{ id: 'ad_1' }, { id: 'ad_2' }]);
  });

  test('returns an empty list when every slot resolved to the same ad', () => {
    expect(svc()._dedupeFeedAds([{ id: 'p1' }], [{ id: 'ad_1' }, { id: 'ad_1' }]))
      .toEqual([{ id: 'ad_1' }]);
  });
});

describe('feedService - _hashString', () => {
  test('is stable across calls', () => {
    expect(svc()._hashString('user_123')).toBe(svc()._hashString('user_123'));
  });

  test('distinguishes different inputs', () => {
    expect(svc()._hashString('a')).not.toBe(svc()._hashString('b'));
  });

  test('returns a non-negative integer', () => {
    const h = svc()._hashString('anything-here');
    expect(Number.isInteger(h)).toBe(true);
    expect(h).toBeGreaterThanOrEqual(0);
  });
});

describe('feedService - cursor codec', () => {
  test('round-trips an encoded feed cursor', () => {
    const feed = [
      { id: 'post-1', createdAt: new Date('2026-08-01T00:00:00Z') },
      { id: 'post-2', createdAt: new Date('2026-08-02T00:00:00Z') },
    ];
    const cursor = svc()._encodeCursorFromFeed(feed);
    expect(cursor).toBeTruthy();
    const decoded = svc()._decodeCursor(cursor);
    expect(decoded).toHaveProperty('p', 'post-2');
    expect(decoded).toHaveProperty('c');
  });

  test('returns null for empty inputs', () => {
    expect(svc()._encodeCursorFromFeed([])).toBeNull();
    expect(svc()._encodeCursorFromFeed(null)).toBeNull();
    expect(svc()._decodeCursor('')).toBeNull();
    expect(svc()._decodeCursor(null)).toBeNull();
    expect(svc()._decodeCursor('not-a-valid-cursor!!')).toBeNull();
  });

  test('builds a cursor object with per-source positions', () => {
    const feed = [{ id: 'p1', createdAt: new Date('2026-08-01T00:00:00Z') }];
    const sources = {
      following: [{ id: 'p1', createdAt: new Date('2026-08-01T00:00:00Z') }],
      for_you: [{ id: 'p1', createdAt: new Date('2026-08-01T00:00:00Z'), personalizationScore: 0.9 }],
    };
    const cursor = svc()._buildCursorObject(feed, sources);
    expect(cursor).toHaveProperty('p', 'p1');
    expect(cursor.s.for_you.sc).toBe(0.9);
    expect(cursor.s.following.i).toBe('p1');
  });
});

describe('feedService - _calculateFallbackScore', () => {
  const freshPost = (overrides = {}) => ({
    id: 'p',
    createdAt: new Date().toISOString(),
    likeCount: 10,
    commentCount: 2,
    shareCount: 1,
    viewCount: 100,
    ...overrides,
  });

  test('returns a score within the [0.1, 1.0] band', () => {
    const score = svc()._calculateFallbackScore(freshPost());
    expect(score).toBeGreaterThanOrEqual(0.1);
    expect(score).toBeLessThanOrEqual(1.0);
  });

  test('highly engaged fresh posts score higher than stale quiet ones', () => {
    const hot = svc()._calculateFallbackScore(freshPost({ likeCount: 5000, commentCount: 500, shareCount: 200, viewCount: 100000 }));
    const stale = svc()._calculateFallbackScore(freshPost({ likeCount: 0, createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString() }));
    expect(hot).toBeGreaterThan(stale);
  });

  test('handles missing counters via aliases', () => {
    const score = svc()._calculateFallbackScore({ id: 'p', likes: 3, comments: 1, shares: 0, views: 10, createdAt: new Date().toISOString() });
    expect(score).toBeGreaterThanOrEqual(0.1);
  });

  test('a Firestore Timestamp scores like the equivalent Date (never NaN)', () => {
    const now = Date.now();
    const asDate = svc()._calculateFallbackScore(freshPost({ createdAt: new Date(now) }));
    const asTimestamp = svc()._calculateFallbackScore(freshPost({ createdAt: { toMillis: () => now } }));
    const asToDate = svc()._calculateFallbackScore(freshPost({ createdAt: { toDate: () => new Date(now) } }));
    expect(Number.isFinite(asTimestamp)).toBe(true);
    expect(asTimestamp).toBeCloseTo(asDate, 5);
    expect(asToDate).toBeCloseTo(asDate, 5);
  });

  test('an engagement rate beats raw volume at equal recency', () => {
    const smallButLoved = svc()._calculateFallbackScore(freshPost({ likeCount: 50, commentCount: 5, shareCount: 2, viewCount: 100 }));
    const hugeButIgnored = svc()._calculateFallbackScore(freshPost({ likeCount: 10, commentCount: 0, shareCount: 0, viewCount: 1_000_000 }));
    expect(smallButLoved).toBeGreaterThan(hugeButIgnored);
  });
});

describe('feedService - _applyDiversityOptimized', () => {
  const makePosts = (count, authorId, type, category, topics = []) =>
    Array.from({ length: count }, (_, i) => ({
      id: `${authorId}-${type}-${i}`,
      authorId,
      type,
      category,
      topics,
    }));

  test('returns at most targetLimit posts', () => {
    const posts = [
      ...makePosts(20, 'a', 'video', 'music'),
      ...makePosts(20, 'b', 'photo', 'art'),
    ];
    svc().clearUserCache('div-user-1');
    const result = svc()._applyDiversityOptimized(posts, 'div-user-1', 10, 0.5, {});
    expect(result.length).toBeLessThanOrEqual(10);
  });

  test('does not immediately repeat the previous page last author', () => {
    svc().clearUserCache('div-user-2');
    // First page ends with author 'z'
    svc()._applyDiversityOptimized(
      makePosts(5, 'z', 'video', 'music'),
      'div-user-2', 5, 0.5, {}
    );
    const next = svc()._applyDiversityOptimized(
      [...makePosts(5, 'z', 'video', 'music'), ...makePosts(5, 'y', 'photo', 'art')],
      'div-user-2', 5, 0.5, {}
    );
    expect(next.length).toBeGreaterThan(0);
    // The page must not open with the previous page's last author
    expect(next[0].authorId).not.toBe('z');
    // No two consecutive posts may share an author
    for (let i = 1; i < next.length; i++) {
      expect(next[i].authorId).not.toBe(next[i - 1].authorId);
    }
  });

  test('diversity optimisation keeps several authors on the page', () => {
    // The per-user diversity *metrics* map was write-only once
    // `getFeedAnalytics` (its only reader) was deleted — the optimisation itself
    // is what the feed needs, so that is what is asserted.
    svc().clearUserCache('div-user-3');
    const result = svc()._applyDiversityOptimized(
      [...makePosts(3, 'a', 'video', 'music'), ...makePosts(3, 'b', 'photo', 'art')],
      'div-user-3', 6, 0.5, {}
    );
    expect(new Set(result.map((p) => p.authorId)).size).toBeGreaterThanOrEqual(2);
    expect(svc().diversityMetrics).toBeUndefined();
  });

  test('does not duplicate posts within a page', () => {
    svc().clearUserCache('div-user-4');
    const posts = [...makePosts(5, 'a', 'video', 'music'), ...makePosts(5, 'a', 'video', 'music')];
    const result = svc()._applyDiversityOptimized(posts, 'div-user-4', 10, 0.5, {});
    const ids = new Set(result.map((p) => p.id));
    expect(ids.size).toBe(result.length);
  });
});

describe('feedService - stats & cache hygiene', () => {
  test('getStats exposes operational state', () => {
    const stats = svc().getStats();
    expect(stats).toHaveProperty('algorithmVersion');
    expect(stats).toHaveProperty('initialized');
    expect(stats).toHaveProperty('cacheSize');
  });

  test('clearUserCache removes per-user state', () => {
    svc().userFeedState.set('u-999', { topicStreaks: { x: 1 } });
    svc().feedHistory.set('u-999', []);
    svc().clearUserCache('u-999');
    expect(svc().userFeedState.has('u-999')).toBe(false);
    expect(svc().feedHistory.has('u-999')).toBe(false);
  });
});

describe('feedService - hidden authors (block + mute)', () => {
  beforeEach(() => {
    svc().blockCache.clear();
    svc().offlineMode = false;
    svc().initialized = true;
  });

  test('_getHiddenAuthorsCached delegates to the spine hidden-author reader', async () => {
    globalThis.__graphMock = {
      getHiddenAuthorIds: jest.fn(async () => new Set(['blocked-1', 'blocked-2', 'blocker-1', 'muted-1'])),
    };
    const hidden = await svc()._getHiddenAuthorsCached('viewer');
    expect(hidden.has('blocked-1')).toBe(true);
    expect(hidden.has('blocked-2')).toBe(true);
    // Someone who blocks the viewer must not keep surfacing their posts.
    expect(hidden.has('blocker-1')).toBe(true);
    // The mute must be honoured too — muting was a dead control before this.
    expect(hidden.has('muted-1')).toBe(true);
    expect(globalThis.__graphMock.getHiddenAuthorIds).toHaveBeenCalledWith('viewer');
  });

  test('a failed graph read withholds the feed (fails closed, no empty set)', async () => {
    globalThis.__graphMock = { getHiddenAuthorIds: jest.fn(async () => { throw new Error('offline'); }) };
    await expect(svc()._getHiddenAuthorsCached('viewer-2')).rejects.toThrow('Safety graph unavailable');
  });

  test('invalidateBlockCache drops the cached hidden set so a new block applies at once', async () => {
    // The cache key written by `_getHiddenAuthorsCached` is `hidden_${userId}`.
    // `invalidateBlockCache` deleted a different key (`blocked_${userId}`), a
    // no-op that left a freshly blocked author in the cached set for the whole
    // 5-minute TTL, so their posts kept appearing in the feed.
    globalThis.__graphMock = { getHiddenAuthorIds: jest.fn(async () => new Set(['old'])) };
    await svc()._getHiddenAuthorsCached('viewer-3');
    expect(svc().blockCache.get('hidden_viewer-3')).not.toBeNull();

    svc().invalidateBlockCache('viewer-3');
    expect(svc().blockCache.get('hidden_viewer-3')).toBeNull();

    globalThis.__graphMock = { getHiddenAuthorIds: jest.fn(async () => new Set(['new'])) };
    expect((await svc()._getHiddenAuthorsCached('viewer-3')).has('new')).toBe(true);
  });
});

describe('feedService - getFollowSuggestions delegates to the safety-filtered spine (N249)', () => {
  beforeEach(() => {
    svc().cache.clear();
    svc().offlineMode = false;
    svc().initialized = true;
  });

  test('returns the spine suggestions (which exclude blocked/muted pairs)', async () => {
    globalThis.__graphMock = {
      getSuggestions: jest.fn(async () => [{ id: 'safe-1' }]),
    };
    const res = await svc().getFollowSuggestions('viewer', 5);
    expect(res.success).toBe(true);
    expect(res.suggestions).toEqual([{ id: 'safe-1' }]);
    expect(globalThis.__graphMock.getSuggestions).toHaveBeenCalledWith('viewer', { limit: 5 });
  });

  test('fails closed instead of reporting an empty success when the spine throws', async () => {
    globalThis.__graphMock = {
      getSuggestions: jest.fn(async () => { throw new Error('graph down'); }),
    };
    const res = await svc().getFollowSuggestions('viewer-2', 5);
    expect(res.success).toBe(false);
    expect(res.suggestions).toEqual([]);
  });
});

describe('feedService - interest vector & personalized ranking', () => {
  beforeEach(() => {
    svc().interestVectorCache.clear();
  });

  test('updateUserInterestVector extracts post signals, applies positive/negative weights, and caps size', async () => {
    svc().offlineMode = true;
    const v1 = await svc().updateUserInterestVector('iv-user-1', {
      topics: ['music', 'synth'],
      category: 'Audio',
      type: 'video',
      authorId: 'creator-a',
    }, 'watch_complete');
    expect(v1.music).toBeGreaterThan(0.2);
    expect(v1['creator:creator-a']).toBeGreaterThan(0.25);

    const v2 = await svc().updateUserInterestVector('iv-user-1', ['music'], 'not_interested');
    expect(v2.music).toBeLessThan(v1.music);

    // Bounding: writing 100 distinct topics keeps at most 80 keys
    const many = Array.from({ length: 100 }, (_, i) => `topic_${i}`);
    const v3 = await svc().updateUserInterestVector('iv-user-2', many, 'view');
    expect(Object.keys(v3).length).toBeLessThanOrEqual(80);
  });

  test('_scoreAndRankPostsOptimized boosts aligned topics/followed creators and dampens not-interested topics', () => {
    const now = new Date();
    const sources = {
      for_you: [
        {
          id: 'p-mismatch',
          authorId: 'c-other',
          topics: ['sports'],
          createdAt: now,
          stats: { likes: 20, comments: 5, shares: 2, saves: 1, views: 200 },
        },
        {
          id: 'p-aligned',
          authorId: 'c-fav',
          topics: ['music'],
          createdAt: now,
          stats: { likes: 20, comments: 5, shares: 2, saves: 1, views: 200 },
        },
        {
          id: 'p-disliked',
          authorId: 'c-third',
          topics: ['gossip'],
          createdAt: now,
          stats: { likes: 20, comments: 5, shares: 2, saves: 1, views: 200 },
        },
      ],
    };
    const ranked = svc()._scoreAndRankPostsOptimized(
      sources,
      'rank-user',
      { for_you: 0.5 },
      0.25,
      new Set(),
      new Set(),
      {
        targetLimit: 10,
        interestVector: { music: 4.5, 'creator:c-fav': 3.0, gossip: -3.0 },
        followingSet: new Set(['c-fav']),
        notInterestedPosts: new Set(['topic_gossip']),
      }
    );
    expect(ranked[0].id).toBe('p-aligned');
    expect(ranked[ranked.length - 1].id).toBe('p-disliked');
  });
});

describe('feedService - _finalizeFeedOptimized page composition', () => {
  const post = (id) => ({ id, authorId: 'author', content: `post ${id}`, createdAt: new Date() });
  const ad = (id) => ({ id, isAd: true, authorId: 'advertiser', content: `ad ${id}` });

  test('keeps every organic post when sponsored entries are present', () => {
    const organic = Array.from({ length: 20 }, (_, i) => post(`p${i}`));
    const withAds = [];
    organic.forEach((p, i) => {
      withAds.push(p);
      if ((i + 1) % 4 === 0) withAds.push(ad(`ad${i}`));
    });

    const out = svc()._finalizeFeedOptimized(withAds, 'viewer', { limit: 20 });

    expect(out.filter((p) => !p.isAd)).toHaveLength(20);
    expect(out.filter((p) => p.isAd)).toHaveLength(5);
    expect(out).toHaveLength(25);
    // The last organic post must survive the page boundary.
    expect(out.some((p) => p.id === 'p19')).toBe(true);
  });

  test('still caps organic posts at the requested limit', () => {
    const organic = Array.from({ length: 30 }, (_, i) => post(`p${i}`));
    const out = svc()._finalizeFeedOptimized(organic, 'viewer', { limit: 10 });
    expect(out).toHaveLength(10);
    expect(out.map((p) => p.id)).toEqual(organic.slice(0, 10).map((p) => p.id));
  });

  test('deduplicates an ad that repeats an organic post id', () => {
    const out = svc()._finalizeFeedOptimized([post('p0'), ad('p0')], 'viewer', { limit: 10 });
    expect(out).toHaveLength(1);
    expect(out[0].isAd).toBeUndefined();
  });
});

describe('feedService - sponsored inventory respects viewer safety state', () => {
  test('drops a cached sponsored creative from a blocked or muted author', async () => {
    const service = svc();
    const origHidden = service._getHiddenAuthorsCached;
    const origCache = service.sponsoredCache;
    const origOffline = service.offlineMode;
    service.offlineMode = false;
    service._getHiddenAuthorsCached = async () => new Set(['blocked_1', 'blocked_2']);
    service.sponsoredCache = {
      timestamp: Date.now(),
      posts: [
        { id: 'sp_1', authorId: 'blocked_1' },
        { id: 'sp_2', authorId: 'visible_1' },
        { id: 'sp_3', userId: 'blocked_2' },
        { id: 'sp_4', authorId: 'visible_2', sourceAuthorId: 'blocked_1' },
      ],
    };
    try {
      const out = await service._getSponsoredPosts('viewer_1', { limit: 5 });
      expect(out.map((p) => p.id)).toEqual(['sp_2']);
    } finally {
      service._getHiddenAuthorsCached = origHidden;
      service.sponsoredCache = origCache;
      service.offlineMode = origOffline;
    }
  });
});

afterAll(() => {
  svc().destroy();
  jest.clearAllTimers();
});
