/**
 * src/__tests__/top10AuditFixes.test.js
 *
 * Regression & behavior tests for the Top-10 platform-wide upgrades:
 * 1. Home feed pagination buffer, cursor continuation, & seen-post soft ranking
 * 2. Server feed cursor slicing without skipping filtered/blocked docs
 * 3. Warm cache retention for subcards, commercial disclosure & reposts + HomeScreen idle gating
 * 4. Compact EventCard layout, PollCard CSS isolation, & stronger liquid glass surfaces
 * 5. PostCard inline follow placement, frame-1 counter hydration, normalized links & share dedup
 * 6. Search speedups, parallel Firestore fallback queries, & filtered pagination hasMore
 * 7. Ad destination/media URL security validation & email header/SSRF hardening
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { jest } from '@jest/globals';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {} },
  OfflineQueue: class {},
}));

const { getSearchService } = await import('../services/searchService.js');
const { getFeedService } = await import('../services/feedService.js');
const { writeWarmFeed, readWarmFeed } = await import('../utils/localContentCache.js');
const { countersManager } = await import('../utils/CountersManager.js');

describe('Top-10 Upgrade 1 & 2: Feed Pagination, Buffers, and Warm Cache Parity', () => {
  test('feedService._fetchWithBuffer retains leftover filtered items for subsequent pages without losing posts', async () => {
    const svc = getFeedService();
    svc.clearCache();

    const now = Date.now();
    const allItems = Array.from({ length: 15 }, (_, i) => ({
      id: `post_${i}`,
      createdAt: new Date(now - i * 1000),
      score: 100 - i,
    }));
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          visibleItems: allItems,
          rawCount: allItems.length,
          rawHasMore: true,
          boundaryCursor: { t: new Date(now - 14000).toISOString(), ids: ['post_14'] },
        };
      }
      return { visibleItems: [], rawCount: 0, rawHasMore: false, boundaryCursor: null };
    };

    const page1 = await svc._fetchWithBuffer({ bufferKey: 'test:user_1', limit: 5, lastDoc: null, fetcher });
    expect(page1.map((p) => p.id)).toEqual(['post_0', 'post_1', 'post_2', 'post_3', 'post_4']);
    expect(page1._hasMore).toBe(true);

    const page2 = await svc._fetchWithBuffer({ bufferKey: 'test:user_1', limit: 5, lastDoc: page1._rawCursor, fetcher });
    expect(page2.map((p) => p.id)).toEqual(['post_5', 'post_6', 'post_7', 'post_8', 'post_9']);
    expect(page2._hasMore).toBe(true);
    expect(calls).toBe(1);
  });

  test('feedService._scoreAndRankPostsOptimized softly downweights seen posts instead of dropping them on deeper pages', () => {
    const svc = getFeedService();
    const now = Date.now();
    const sources = {
      discover: [
        { id: 'seen_1', authorId: 'a1', type: 'text', createdAt: now - 1000, stats: { likes: 10 } },
        { id: 'fresh_1', authorId: 'a2', type: 'text', createdAt: now - 1000, stats: { likes: 10 } },
      ],
    };
    const ranked = svc._scoreAndRankPostsOptimized(
      sources,
      'viewer',
      { discover: 1.0 },
      'seed-1',
      new Set(),
      new Set(['seen_1']),
      {
        allowSeenFallback: true,
        targetLimit: 10,
      }
    );
    expect(ranked.map((p) => p.id)).toEqual(['fresh_1', 'seen_1']);
  });

  test('localContentCache warm feed retains link, event, audio, disclosure, and repost fields', () => {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.clear();
    writeWarmFeed('viewer_cache', [
      {
        id: 'p_subcards',
        type: 'event',
        authorId: 'u1',
        authorName: 'Citizen One',
        content: 'Join tonight',
        createdAt: Date.now(),
        link: { url: 'https://arvdoul.com', title: 'Arvdoul' },
        event: { id: 'ev_1', title: 'Town Hall', startDate: Date.now() + 86400000 },
        audio: { url: 'https://cdn.example/a.mp3', title: 'Voice Note' },
        commercialDisclosure: { type: 'paid_partnership', brandPartnerName: 'Acme' },
        isSponsored: true,
        adCampaignId: 'camp_1',
        originalPostId: 'orig_1',
        stats: { likes: 12, comments: 3, shares: 2 },
      },
    ], 'for_you');
    const warm = readWarmFeed('viewer_cache', 'for_you');
    expect(warm).toHaveLength(1);
    expect(warm[0].link).toEqual({ url: 'https://arvdoul.com', title: 'Arvdoul' });
    expect(warm[0].event?.title).toBe('Town Hall');
    expect(warm[0].audio?.title).toBe('Voice Note');
    expect(warm[0].commercialDisclosure?.brandPartnerName).toBe('Acme');
    expect(warm[0].isSponsored).toBe(true);
    expect(warm[0].adCampaignId).toBe('camp_1');
    expect(warm[0].originalPostId).toBe('orig_1');
  });

  test('HomeScreen gates caught-up idle copy on initialNetworkSyncDone and includes Check for newer posts CTA', () => {
    const homeSrc = read('src/screens/HomeScreen.jsx');
    expect(homeSrc).toMatch(/initialNetworkSyncDone/);
    expect(homeSrc).toMatch(/Check for newer posts/);
    expect(homeSrc).toMatch(/trimPostForCache/);
  });

  test('functions/feed.js paginates exact visible slices with lastConsumedDoc cursor', () => {
    const serverFeed = read('functions/feed.js');
    expect(serverFeed).toMatch(/lastConsumedDoc/);
    expect(serverFeed).toMatch(/const nextCursor = hasMore \? lastConsumedDoc\.id : null/);
  });
});

describe('Top-10 Upgrade 3: Compact EventCard, Isolated PollCard, Liquid Glass & PostCard Reliability', () => {
  test('EventCard uses compact horizontal thumbnail layout without banned fabricated strings', () => {
    const evSrc = read('src/screens/PostCard/EventCard.jsx');
    expect(evSrc).toMatch(/\.ev-thumb/);
    expect(evSrc).toMatch(/backdrop-filter:\s*blur\(var\(--arv-glass-blur-heavy\)\)\s*saturate\(var\(--arv-glass-saturate\)\)/);
    expect(evSrc).toMatch(/brandRgba/);
    expect(evSrc).not.toMatch(/['"]TBD['"]/);
    expect(evSrc).not.toMatch(/Unknown host/);
  });

  test('PollCard isolates its CSS under .plc / --plc-* / plc-rot so it never collides with PostCard .pc-* rules', () => {
    const pollSrc = read('src/screens/PostCard/PollCard.jsx');
    expect(pollSrc).toMatch(/\.plc\s*\{/);
    expect(pollSrc).toMatch(/--plc-text/);
    expect(pollSrc).toMatch(/@keyframes plc-rot/);
    expect(pollSrc).not.toMatch(/\.pc-head/);
    expect(pollSrc).not.toMatch(/--pc-text/);
  });

  test('PostCard places Follow button before Sponsored inside .pc-name-row, hydrates cached counters on frame 1, normalizes string links, and deduplicates repeat shares', () => {
    const pcSrc = read('src/screens/PostCard.jsx');
    const nameRowIdx = pcSrc.indexOf('<div className="pc-name-row">');
    const followIdx = pcSrc.indexOf('className="pc-follow"', nameRowIdx);
    const sponsoredIdx = pcSrc.indexOf('{isSponsored && <span className="pc-tag">Sponsored</span>}', nameRowIdx);
    expect(nameRowIdx).toBeGreaterThan(-1);
    expect(followIdx).toBeGreaterThan(nameRowIdx);
    expect(sponsoredIdx).toBeGreaterThan(followIdx);

    expect(pcSrc).toMatch(/initialSeededStats/);
    expect(pcSrc).toMatch(/countersManager\?\.hydrateFromCache/);
    expect(pcSrc).toMatch(/normalizedLink/);
    expect(pcSrc).toMatch(/<div className="pc-subcard">/);
    expect(pcSrc).toMatch(/sharedOnceRef\.current\s*=\s*true/);
  });

  test('CountersManager.hydrateFromCache synchronously overlays cached stats for Frame-1 counts', () => {
    countersManager.clearCache();
    countersManager.seedCachedCounts({
      docPath: 'posts/p_frame1',
      stats: { likes: 42, comments: 7, shares: 9 },
    });
    const base = { id: 'p_frame1', stats: {} };
    countersManager.hydrateFromCache({
      items: [base],
      collection: 'posts',
      fields: ['likes', 'comments', 'shares'],
      scope: 'stats',
    });
    expect(base.stats).toEqual({ likes: 42, comments: 7, shares: 9 });
  });

  test('PostDetails and firestoreService enforce single per-viewer share increments and offline resilience', () => {
    const detailsSrc = read('src/screens/PostDetails.jsx');
    expect(detailsSrc).toMatch(/sharedOnceRef/);
    expect(detailsSrc).toMatch(/hasUserSharedPost/);

    const fsSrc = read('src/services/firestoreService.js');
    expect(fsSrc).toMatch(/if\s*\(this\._hasLocalSharedPost\(postId,\s*userId\)\)/);
    expect(fsSrc).toMatch(/navigator\.onLine\s*===\s*false/);
  });

  test('Global liquid glass utilities keep a restrained depth and Lite Mode fallbacks', () => {
    const cssSrc = read('src/styles/tailwind.css');
    expect(cssSrc).toMatch(/\.arv-glass-a/);
    expect(cssSrc).toMatch(/blur\(var\(--arv-glass-blur\)\)\s*saturate\(var\(--arv-glass-saturate\)\)/);
    expect(cssSrc).toMatch(/html\.arvdoul-lite-mode\s+:where\(\.arv-glass-a/);
  });
});

describe('Top-10 Upgrade 4: Fast Search & Unblocked Filtered Pagination', () => {
  test('searchService keeps hasMore true when hits were filtered below hitsPerPage while remaining hits or cursor exist', async () => {
    const svc = getSearchService();
    svc.client = {
      multipleQueries: jest.fn(async (requests) => ({
        results: requests.map((r) => {
          const { page = 0, hitsPerPage = 20 } = r.params;
          const start = page * hitsPerPage;
          const total = 120;
          const available = Math.max(0, Math.min(hitsPerPage, total - start));
          const hits = Array.from({ length: available }, (_, i) => ({
            objectID: `hit_${start + i}`,
            // Make 5 hits on page 4 belong to a private author so page 4 has < 20 items
            authorId: start + i >= 80 && start + i < 85 ? 'priv_author' : 'pub_author',
            authorIsPrivate: start + i >= 80 && start + i < 85,
            _rankingScore: 1,
          }));
          return { hits, nbHits: total, page, hitsPerPage };
        }),
      })),
    };
    svc.indices = {};
    svc.firestore = {};

    const page4 = await svc.search('design', { indices: ['posts'], hitsPerPage: 20, page: 4, cache: false });
    const ids = page4.items.map((i) => i.id);
    // The private authors are dropped...
    for (const privateId of ['hit_80', 'hit_81', 'hit_82', 'hit_83', 'hit_84']) {
      expect(ids).not.toContain(privateId);
    }
    // ...and the larger fused window refills the page from subsequent hits.
    expect(ids.length).toBe(20);
    // `hasMore` must come from the provider's real total, not the page length.
    expect(page4.hasMore).toBe(true);
    expect(page4.nextCursor).toBe('5');
  });

  test('useSearch, searchService, and SearchResults wire fast debounce, warm search results, parallel queries, and Load more CTA', () => {
    const svcSrc = read('src/services/searchService.js');
    expect(svcSrc).toMatch(/DEBOUNCE_MS:\s*180/);
    expect(svcSrc).toMatch(/Promise\.allSettled\(primaryQueries\)/);
    expect(svcSrc).toMatch(/Promise\.allSettled\(videoPrimaryTasks\)/);

    const hookSrc = read('src/hooks/useSearch.js');
    expect(hookSrc).toMatch(/180\s*\)/);
    expect(hookSrc).toMatch(/readWarmSearch\(warmScopeKey,\s*warmScope\)/);
    expect(hookSrc).toMatch(/writeWarmSearch\(warmScopeKey,\s*warmScope/);

    const resultsSrc = read('src/components/search/SearchResults.jsx');
    expect(resultsSrc).toMatch(/Load more results/);
  });
});

describe('Top-10 Upgrade 5: Ad URL & Server Email/SSRF Hardening', () => {
  function extractAssertSafeAdUrl() {
    const adSrc = read('functions/advertising.js');
    const start = adSrc.indexOf('const assertSafeAdUrl');
    const end = adSrc.indexOf('exports.assertSafeAdUrl', start);
    const snippet = adSrc.slice(start, end);
    class HttpsError extends Error {
      constructor(code, message) {
        super(message);
        this.code = code;
      }
    }
    const sandbox = {
      URL,
      cleanText: (val, maxLen = 200) => (typeof val === 'string' ? val.trim().slice(0, maxLen) : ''),
      functions: { https: { HttpsError } },
    };
    vm.runInNewContext(`${snippet}; this.assertSafeAdUrl = assertSafeAdUrl;`, sandbox);
    return sandbox.assertSafeAdUrl;
  }

  test('assertSafeAdUrl permits https/http and internal single-slash paths while rejecting javascript:/data:/credentials', () => {
    const assertSafeAdUrl = extractAssertSafeAdUrl();
    expect(assertSafeAdUrl('https://arvdoul.com/promo?x=1', 'destinationUrl')).toBe('https://arvdoul.com/promo?x=1');
    expect(assertSafeAdUrl('/marketplace/item-1', 'destinationUrl')).toBe('/marketplace/item-1');
    expect(assertSafeAdUrl('', 'destinationUrl')).toBe('');

    expect(() => assertSafeAdUrl('javascript:alert(1)', 'destinationUrl')).toThrow(/http or https/i);
    expect(() => assertSafeAdUrl('data:text/html,<script>alert(1)</script>', 'mediaUrl')).toThrow(/http or https/i);
    expect(() => assertSafeAdUrl('//evil.example/phish', 'destinationUrl')).toThrow(/valid http\(s\) URL/i);
    expect(() => assertSafeAdUrl('https://user:pass@evil.example/', 'destinationUrl')).toThrow(/embedded credentials/i);
  });

  test('functions/index.js strips header newlines in sendEmailNotification and blocks embedded credentials in scrapeLink', () => {
    const idxSrc = read('functions/index.js');
    expect(idxSrc).toMatch(/rawSubject\.replace\(\/\[\\r\\n\]\+\/g,\s*['"]\s['"]\)/);
    expect(idxSrc).toMatch(/parsed\.username \|\| parsed\.password/);
    expect(idxSrc).not.toMatch(/Email send failed: \$\{err\.message\}/);
  });
});
