import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Platform-wide performance, caching, and low-end optimization guards', () => {
  test('searchService LocalTTLCache enforces LRU max 50 and clears on clearCache()', async () => {
    const { getSearchService } = await import('../services/searchService.js');
    const svc = getSearchService();
    svc.clearCache();

    for (let i = 0; i < 60; i++) {
      await svc.ttlCache.set(`k_${i}`, { i }, 300);
    }
    expect(svc.ttlCache.store.size).toBeLessThanOrEqual(50);
    // Oldest entries (0..9) should be evicted; newest (59) kept
    expect(await svc.ttlCache.get('k_0')).toBeNull();
    expect(await svc.ttlCache.get('k_59')).toEqual({ i: 59 });

    svc.clearCache();
    expect(svc.ttlCache.store.size).toBe(0);
  });

  test('videoStore.setSignedUrl caps signedUrlCache at 60 entries and clears on clearSession()', async () => {
    const { useVideoStore } = await import('../store/videoStore.js');
    useVideoStore.getState().clearSession();

    for (let i = 0; i < 68; i++) {
      useVideoStore.getState().setSignedUrl(`vid_${i}`, { url: `https://cdn.example/${i}.m3u8` });
    }
    const cacheKeys = Object.keys(useVideoStore.getState().signedUrlCache || {});
    expect(cacheKeys.length).toBeLessThanOrEqual(60);
    expect(useVideoStore.getState().signedUrlCache.vid_67).toBeTruthy();
    expect(useVideoStore.getState().signedUrlCache.vid_0).toBeUndefined();

    useVideoStore.getState().clearSession();
    expect(Object.keys(useVideoStore.getState().signedUrlCache || {}).length).toBe(0);
  });

  test('CommentsDrawer enforces bounded LRU cache and resets on arvdoul:session-clear', () => {
    const src = read('src/screens/CommentsDrawer.jsx');
    expect(src).toMatch(/MAX_CACHED_COMMENT_POSTS\s*=\s*10/);
    expect(src).toMatch(/function\s+pruneCommentsByPost/);
    expect(src).toMatch(/safeCommentsStorage/);
    expect(src).toMatch(/arvdoul:session-clear/);
    expect(src).toMatch(/useCommentsStore\.getState\(\)\.clearSession\(\)/);
  });

  test('AuthContext clearSessionStores broadcasts session-clear and clears counters, search, and feed caches', () => {
    const src = read('src/context/AuthContext.jsx');
    expect(src).toMatch(/new CustomEvent\(['"]arvdoul:session-clear['"]\)/);
    expect(src).toMatch(/CountersManager\.js[\s\S]*clearCache/);
    expect(src).toMatch(/searchService\.js[\s\S]*clearCache/);
    expect(src).toMatch(/feedService\.js[\s\S]*clearCache/);
  });

  test('VideoFeed windows VideoCard mounts and VideoCard enables stream decoder only when active', () => {
    const feedSrc = read('src/components/Videos/VideoFeed.jsx');
    const cardSrc = read('src/components/Videos/VideoCard.jsx');
    expect(feedSrc).toMatch(/Math\.abs\(index\s*-\s*safeIndex\)\s*<=\s*windowRadius/);
    expect(cardSrc).toMatch(/enabled:\s*Boolean\(video\s*&&\s*isActive\)/);
    expect(cardSrc).toMatch(/preload=\{isActive\s*\?\s*['"]auto['"]\s*:\s*['"]none['"]\}/);
  });

  test('PostCard VideoCard FeedScheduler avoids global window scroll listener and gates preload on adaptive network/Lite Mode', () => {
    const src = read('src/screens/PostCard/VideoCard.jsx');
    expect(src).not.toMatch(/window\.addEventListener\(['"]scroll['"]/);
    expect(src).toMatch(/_canPreload\(\)/);
    expect(src).toMatch(/video\.preload\s*=\s*preloadType\s*===\s*['"]auto['"]\s*\?\s*['"]metadata['"]\s*:\s*preloadType/);
  });

  test('AppBootstrap defers secondary startup work, AppRoutes lazy-loads MainLayout, and HomeScreen hoists Virtuoso header/footer', () => {
    const bootSrc = read('src/app/AppBootstrap.jsx');
    const routesSrc = read('src/routes/AppRoutes.jsx');
    const homeSrc = read('src/screens/HomeScreen.jsx');

    expect(bootSrc).toMatch(/IncomingCallBannerGate/);
    expect(bootSrc).toMatch(/requestIdleCallback/);
    expect(routesSrc).toMatch(/lazyWithRetry\(\(\)\s*=>\s*import\(["']\.\.\/layouts\/MainLayout\.jsx["']\)/);
    expect(homeSrc).toMatch(/const HOME_VIRTUOSO_COMPONENTS\s*=/);
    expect(homeSrc).toMatch(/components=\{HOME_VIRTUOSO_COMPONENTS\}/);
  });

  test('ConnectionsScreen uses deferred search filtering and StorageService adapts image compression threshold on constrained networks', () => {
    const connSrc = read('src/screens/Profile/ConnectionsScreen.jsx');
    const storageSrc = read('src/services/storageService.js');
    const chatSrc = read('src/screens/ChatScreen.jsx');
    const msgSrc = read('src/screens/MessagingScreen.jsx');

    expect(connSrc).toMatch(/useDeferredValue\(searchQuery\)/);
    expect(storageSrc).toMatch(/350\s*\*\s*1024/);
    expect(chatSrc).toMatch(/30000\s*:\s*15000/);
    expect(msgSrc).toMatch(/maxTypingWatch\s*=.*\?\s*4\s*:\s*10/);
  });
});
