import fs from 'node:fs';
import path from 'node:path';
import { jest } from '@jest/globals';
import { CountersManager } from '../utils/CountersManager.js';
import { writeWarmSafetyGraph, invalidateWarmSafetyGraph } from '../utils/localContentCache.js';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Platform Speed & Robustness Optimizations', () => {
  test('CountersManager.applyAll caps synchronous shard reads via maxSyncItems and serves stale L2 via SWR', async () => {
    const shardStore = new Map();
    const fetchedPaths = [];
    const mgr = new CountersManager({ shards: 2, persist: true });
    mgr._firestore = {};
    mgr._methods = {
      doc: (_fs, col, id) => ({ path: `${col}/${id}` }),
      getDoc: async (ref) => {
        fetchedPaths.push(ref.path);
        return shardStore.has(ref.path)
          ? { exists: () => true, data: () => ({ value: shardStore.get(ref.path) }) }
          : { exists: () => false };
      },
    };

    // Seed 5 items; only top 2 should be read synchronously when maxSyncItems=2
    const items = [];
    for (let i = 0; i < 5; i += 1) {
      items.push({ id: `p${i}`, likes: 0 });
      shardStore.set(`counter_shards/${mgr._shardKey(`posts/p${i}`, 'likes', 0)}`, i + 10);
    }

    // Pre-populate stale L2 cache (> 10m TTL, < 24h) for p4 to prove SWR immediate seed
    mgr._l2MemMap = {
      'posts/p4:likes': { value: 99, found: true, ts: Date.now() - 20 * 60 * 1000 },
    };

    await mgr.applyAll({
      items,
      collection: 'posts',
      fields: ['likes'],
      scope: 'top',
      maxSyncItems: 2,
      syncTimeoutMs: 1000,
    });

    // Immediate assertions right after applyAll returns:
    // Top 2 resolved directly from shards; p4 hydrated immediately from stale L2 SWR!
    expect(items[0].likes).toBe(10);
    expect(items[1].likes).toBe(11);
    expect(items[4].likes).toBe(99);
    // Sync phase only queried p0 and p1 (2 * 2 shards = 4 reads)
    expect(fetchedPaths.length).toBe(4);

    // Wait for deferred chunk flush + background SWR refresh
    await new Promise((r) => setTimeout(r, 40));
    expect(items[2].likes).toBe(12);
    expect(items[3].likes).toBe(13);
    expect(items[4].likes).toBe(99);
    expect(mgr._sumCache.get('posts/p4:likes')?.value).toBe(14);
  });

  test('socialGraphService.getHiddenAuthorIds serves warm safety graph immediately when authenticated and refreshes stale entries', async () => {
    const { getSocialGraphService } = await import('../services/socialGraphService.js');
    const svc = getSocialGraphService();
    svc.clearCache();
    svc._skipWarmAfterClear = false;
    svc.initialized = true;
    svc.firestore = {};
    svc.auth = { currentUser: { uid: 'viewer_swr' } };

    invalidateWarmSafetyGraph('viewer_swr');
    writeWarmSafetyGraph('viewer_swr', {
      blockedIds: ['bad1'],
      blockedByIds: ['bad2'],
      mutedIds: ['muted1'],
    });

    const listSpy = jest.spyOn(svc, 'listEdges').mockResolvedValue({ ids: [], hasMore: false, nextCursor: null });

    const hidden = await svc.getHiddenAuthorIds('viewer_swr');
    expect([...hidden].sort()).toEqual(['bad1', 'bad2', 'muted1']);
    // Fresh warm cache served with zero network listEdges calls
    expect(listSpy).not.toHaveBeenCalled();

    listSpy.mockRestore();
    invalidateWarmSafetyGraph('viewer_swr');
    svc.clearCache();
  });

  test('messagesService._injectConversationListAds resolves ad slots concurrently and sets empty-inventory cooldown', async () => {
    const { getMessagingService } = await import('../services/messagesService.js');
    const svc = getMessagingService();
    svc._emptyConversationAdUntil = 0;

    let activeCalls = 0;
    let maxConcurrent = 0;
    const adSpy = jest.spyOn(svc, '_fetchConversationListAd').mockImplementation(async (_m, _u, pos) => {
      activeCalls += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCalls);
      await new Promise((r) => setTimeout(r, 15));
      activeCalls -= 1;
      return { id: `ad_${pos}`, isAd: true };
    });

    const convs = Array.from({ length: 12 }, (_, i) => ({ id: `c_${i}` }));
    const withAds = await svc._injectConversationListAds(convs, 'u1', {});
    expect(maxConcurrent).toBe(2); // slots at index 4 and 9 ran concurrently
    expect(withAds.filter((c) => c.isAd).length).toBe(2);

    // Now test negative caching when ad inventory is empty
    adSpy.mockResolvedValue(null);
    const emptyPass = await svc._injectConversationListAds(convs, 'u1', {});
    expect(emptyPass).toHaveLength(12);
    expect(svc._emptyConversationAdUntil).toBeGreaterThan(Date.now());

    adSpy.mockClear();
    const cachedSkipPass = await svc._injectConversationListAds(convs, 'u1', {});
    expect(cachedSkipPass).toHaveLength(12);
    expect(adSpy).not.toHaveBeenCalled();

    adSpy.mockRestore();
    svc._emptyConversationAdUntil = 0;
  });

  test('Sparks, Search, Home, and Messaging screens preserve low-latency wiring contracts', () => {
    const searchSvc = readSrc('src/services/searchService.js');
    expect(searchSvc).toMatch(/tokens\.length === 0 \|\| typeof getDoc !== 'function'/);
    expect(searchSvc).toContain('attemptedInfoIds');
    expect(searchSvc).toContain('maxSyncItems: 8');
    expect(searchSvc).toContain('sponsoredPromise');

    const hlsSrc = readSrc('src/hooks/useHlsVideo.js');
    expect(hlsSrc).toContain("playbackPolicy === 'public'");

    const chatSrc = readSrc('src/screens/ChatScreen.jsx');
    expect(chatSrc).toContain('skipShardCounters: true');
    expect(chatSrc).toContain('const loadOutcome = await loadMessages(resolvedConv, { cacheFirst: true });');
    expect(chatSrc).not.toMatch(/syncRecentReactions\(\);\s*const timer = setInterval/);

    const msgScreenSrc = readSrc('src/screens/MessagingScreen.jsx');
    expect(msgScreenSrc).toContain('3500');

    const callableSrc = readSrc('src/services/callableService.js');
    expect(callableSrc).toContain("'getMuxPlaybackUrl'");
    expect(callableSrc).toContain("'getEligibleFeedAds'");
    expect(callableSrc).toMatch(/SOFT_CIRCUIT_FUNCTIONS\.has\(functionName\)/);
    expect(callableSrc).toMatch(/SOFT_UNAVAILABLE_TTL_MS\s*=\s*240_000/);

    const feedSvc = readSrc('src/services/feedService.js');
    expect(feedSvc).toContain('maxSyncItems: 10');
  });
});
