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

  test('Vibe publishing returns after the authoritative write instead of waiting on XP/achievements or settings', () => {
    const storiesFn = read('functions/stories.js');
    const start = storiesFn.indexOf('exports.publishVibe');
    const end = storiesFn.indexOf('exports.deleteVibe', start);
    const body = storiesFn.slice(start, end);
    expect(body).not.toContain('evaluateAchievementsForUser(uid)');
    expect(body).not.toContain('setTimeout(resolve, 2500)');
    expect(body).toContain("awardXpSafe(uid, 'story_created'");

    const storySvc = read('src/services/storyService.js');
    expect(storySvc).toContain('settingsService.getCachedSettings(currentUser.uid)');
    expect(storySvc).not.toMatch(/Promise\.race\(\[\s*settingsService\.getSettings/);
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

  test('PostCard renders the Follow control inside the author name row, not under it', () => {
    const card = read('src/screens/PostCard.jsx');
    const nameRow = card.indexOf('pc-name-row');
    const follow = card.indexOf('className="pc-follow"');
    const rowClose = card.indexOf('</div>', follow);
    expect(nameRow).toBeGreaterThan(-1);
    expect(follow).toBeGreaterThan(nameRow);
    expect(rowClose).toBeGreaterThan(follow);
    expect(card).not.toMatch(/pc-head-actions[\s\S]{0,400}pc-follow/);
  });

  test('Warm-cache sweep covers account-scoped settings/graph/call entries and viewer-state reads are coalesced', () => {
    const lcc = read('src/utils/localContentCache.js');
    expect(lcc).toMatch(/LOCAL_SETTINGS_WARM_PREFIX[\s\S]{0,120}LOCAL_GRAPH_WARM_PREFIX[\s\S]{0,120}LOCAL_CALLS_WARM_PREFIX/);
    const fsSvc = read('src/services/firestoreService.js');
    expect(fsSvc).toMatch(/this\.viewerStateCache = new Map\(\)/);
    expect(fsSvc).toMatch(/this\.viewerStateInflight = new Map\(\)/);
    expect(fsSvc).toMatch(/_patchViewerState\(postId, userId, \{ liked: true \}\)/);
    expect(fsSvc).toMatch(/_patchViewerState\(postId, userId, \{ saved: false \}\)/);
  });

  test('Call teardown preserves the server outcome and the screen tolerates transient disconnects', () => {
    const callSvc = read('src/services/callService.js');
    expect(callSvc).toMatch(/if \(!serverTransitioned && !terminalOutcomeRejected\)[\s\S]{0,1200}await this\.endCall/);
    const callScreen = read('src/screens/CallScreen.jsx');
    expect(callScreen).toMatch(/reconnectTimerRef/);
    expect(callScreen).toMatch(/pc\.connectionState === 'disconnected'/);
    expect(callScreen).toMatch(/remoteRef\.current\.play\?\.\(\)/);
    expect(callScreen).not.toMatch(/toast\.error\([^\n]*\);[\s\n]*toast\.error\(/);
  });

  test('ConnectionsScreen defers search and active chats avoid recurring reaction reads', () => {
    const connSrc = read('src/screens/Profile/ConnectionsScreen.jsx');
    const storageSrc = read('src/services/storageService.js');
    const chatSrc = read('src/screens/ChatScreen.jsx');
    const msgSrc = read('src/screens/MessagingScreen.jsx');

    expect(connSrc).toMatch(/useDeferredValue\(searchQuery\)/);
    expect(storageSrc).toMatch(/350\s*\*\s*1024/);
    expect(chatSrc).toContain('syncRecentReactions();');
    expect(chatSrc).not.toMatch(/syncRecentReactions\(\);\s*const timer = setInterval/);
    expect(chatSrc).not.toContain('pollIntervalMs');
    expect(msgSrc).toMatch(/maxTypingWatch\s*=.*\?\s*4\s*:\s*10/);
  });

  test('HLS media-error recovery is bounded instead of retrying forever', () => {
    const hls = read('src/hooks/useHlsVideo.js');
    expect(hls).toMatch(/mediaRecoveryAttemptsRef/);
    expect(hls).toMatch(/MEDIA_ERROR\s*&&\s*mediaRecoveryAttemptsRef\.current\s*<\s*2/);
  });

  test('media prefetch reads the real adaptive capability names', async () => {
    const src = read('src/utils/mediaCache.js');
    expect(src).toMatch(/isLiteModeEnabled\(\)/);
    expect(src).toMatch(/networkQuality\s*===\s*['"]good['"]/);
    expect(src).not.toMatch(/caps\?\.liteMode/);
    expect(src).not.toMatch(/caps\?\.slowNetwork/);

    const { shouldAutoPrefetchMedia } = await import('../utils/mediaCache.js');
    expect(shouldAutoPrefetchMedia('never')).toBe(false);
  });

  test('Sparks autoplay honors Save-Data/Lite Mode/constrained-network tuning', () => {
    const feed = read('src/components/Videos/VideoFeed.jsx');
    expect(feed).toMatch(/autoplayVideo\s*\}/);
    expect(feed).toMatch(/&& autoplayVideo/);
    const adaptive = read('src/hooks/useAdaptiveMaterial.js');
    expect(adaptive).toContain('autoplayVideo: tuning.autoplayVideo');
  });

  test('HLS playback shrinks buffers and retries on constrained devices/networks', () => {
    const hls = read('src/hooks/useHlsVideo.js');
    expect(hls).toMatch(/function isConstrainedPlayback\(\)/);
    expect(hls).toMatch(/backBufferLength:\s*constrainedPlayback\s*\?\s*8\s*:\s*30/);
    expect(hls).toMatch(/maxBufferLength:\s*constrainedPlayback\s*\?\s*8\s*:\s*20/);
    expect(hls).toMatch(/maxBufferSize:\s*constrainedPlayback\s*\?\s*20\s*\*\s*1000\s*\*\s*1000/);
    expect(hls).toMatch(/abrBandWidthFactor:\s*constrainedPlayback/);
  });

  test('Social share preview and critical origins are declared in the shell', () => {
    const html = read('index.html');
    expect(html).toMatch(/property="og:image" content="https:\/\/arvdoul-8057b\.web\.app\/icons\/icon-512\.png"/);
    expect(html).toContain('name="twitter:image"');
    expect(html).toContain('rel="preconnect" href="https://firestore.googleapis.com"');
    expect(html).toContain('rel="preconnect" href="https://identitytoolkit.googleapis.com"');
  });

  test('The document starts with the doctype before any comment', () => {
    const html = read('index.html');
    expect(html.trimStart().startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('viewport-fit=cover');
  });

  test('Theme-color is synced by the pre-paint script', () => {
    const html = read('index.html');
    expect(html).toContain("var meta = document.querySelector('meta[name=\"theme-color\"]');");
    expect(html).toContain("if (meta) meta.setAttribute('content', bg);");
  });

  test('System theme is resolved before the first theme commit', () => {
    const provider = read('src/context/ThemeProvider.jsx');
    expect(provider).toMatch(/const \[systemTheme, setSystemTheme\] = useState\(\(\) => \{/);
    expect(provider).toContain("matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'");
  });

  test('Adaptive material classes are applied before the first React commit', () => {
    const main = read('src/main.jsx');
    const syncAt = main.indexOf('syncAdaptiveDocumentAttributes();');
    const renderAt = main.indexOf('root.render(');
    expect(syncAt).toBeGreaterThan(-1);
    expect(renderAt).toBeGreaterThan(syncAt);
  });

  test('Background route prefetch backs off on 3g and low-end devices', () => {
    const prefetch = read('src/utils/routePrefetcher.js');
    expect(prefetch).toContain("effectiveType === '3g'");
    expect(prefetch).toContain('tuning.isLowEndDevice');
    expect(prefetch).toContain('tuning.isLiteMode');
  });

  test('The entry graph is preloaded, without route-only heavy vendors', () => {
    const vite = read('vite.config.js');
    expect(vite).not.toMatch(/modulePreload:\s*false/);
    expect(vite).toMatch(/modulePreload:\s*\{/);
    expect(vite).toMatch(/resolveDependencies/);
    expect(vite).toMatch(/konva-vendor/);
    expect(vite).toMatch(/ImageEditor/);
  });

  test('Lite mode restricts transition-all to cheap paint properties', () => {
    const css = read('src/styles/tailwind.css');
    expect(css).toMatch(/html\.arvdoul-lite-mode\s+\.transition-all\s*\{[^}]*transition-property:\s*color,/);
    expect(css).toMatch(/html\.arvdoul-lite-mode\s+\.transition-all\s*\{[^}]*transition-duration:\s*120ms/);
  });

  test('Lite mode removes large decorative blur filters as well as backdrop blur', () => {
    const css = read('src/styles/tailwind.css');
    expect(css).toMatch(/html\.arvdoul-lite-mode\s+:where\(\.blur-2xl,\s*\.blur-3xl,\s*\.blur-heavy\)\s*\{\s*filter:\s*none/);
  });

  test('Audio card display clock reads the latest time without resetting its interval', () => {
    const audio = read('src/screens/PostCard/AudioCard.jsx');
    expect(audio).toContain('currentTimeRef.current = currentTime');
    expect(audio).toMatch(/setDisplayTime\(currentTimeRef\.current\)/);
    expect(audio).toMatch(/\}, \[\]\);\n+\s{2}\/\/ Smart preload/);
  });

  test('Live elapsed clock ticks in an isolated label, not the whole screen', () => {
    const live = read('src/screens/LiveScreen.jsx');
    expect(live).toContain('const LiveElapsed = memo');
    expect(live).not.toContain('setDuration');
    expect(live).not.toContain('durationRef');
    expect(live).toMatch(/<LiveElapsed startedAt=\{myStream\?\.startedAt\}/);
  });

  test('Vibes progress clock does not re-render the full viewer at 10Hz', () => {
    const stories = read('src/screens/StoriesScreen.jsx');
    expect(stories).not.toContain('setStoryProgress');
    expect(stories).toContain('storyProgressRef');
    expect(stories).toContain('currentProgressFillRef');
    expect(stories).toMatch(/currentProgressFillRef\.current\.style\.width/);
  });

  test('Vibes countdown ticker is isolated and keeps one stable deadline', () => {
    const stories = read('src/screens/StoriesScreen.jsx');
    expect(stories).toContain('const CountdownSticker = memo');
    expect(stories).not.toContain('setCountdownNow');
    expect(stories).toMatch(/const \[endsAt\] = useState\(\(\) => data\.endsAt \|\|/);
    expect(stories).toMatch(/<CountdownSticker sticker=\{countdownSticker\}/);
  });

  test('Vibes scroll persistence writes at lifecycle boundaries, not on every scroll tick', () => {
    const stories = read('src/screens/StoriesScreen.jsx');
    expect(stories).not.toMatch(/addEventListener\(['"]scroll['"]/);
    expect(stories).toMatch(/addEventListener\(['"]pagehide['"],\s*writeScroll/);
    expect(stories).toMatch(/visibilityState\s*===\s*['"]hidden['"]/);
  });

  test('Hot screens avoid whole-store subscriptions that repaint on unrelated state', () => {
    expect(read('src/hooks/useAnalytics.js')).not.toMatch(/useAnalyticsStore\(\)/);
    expect(read('src/screens/Profile/CreatorDashboardScreen.jsx')).not.toMatch(/useAnalyticsStore\(\)/);
    expect(read('src/screens/Profile/ConnectionsScreen.jsx')).not.toMatch(/useProfileStore\(\)/);
    expect(read('src/screens/Profile/AboutScreen.jsx')).not.toMatch(/useProfileStore\(\)/);
  });

  test('Spark player subscriptions are narrowed to the fields each surface reads', () => {
    const card = read('src/components/Videos/VideoCard.jsx');
    const screen = read('src/screens/VideosScreen.jsx');
    expect(card).toMatch(/useVideoStore\(useShallow/);
    expect(card).not.toMatch(/useVideoStore\(\)/);
    expect(screen).toMatch(/useVideoStore\(useShallow/);
    expect(screen).not.toMatch(/useVideoStore\(\)/);
  });

  test('author standing and inbox hydration never pay for follower counter shards', () => {
    expect(read('src/hooks/useAuthorStanding.js')).toMatch(/withCounts:\s*false/);
    for (const file of ['src/screens/MessagingScreen.jsx', 'src/screens/ChatScreen.jsx']) {
      expect(read(file)).not.toMatch(/hydrateProfiles\([^)]*withCounts:\s*true/);
    }
  });

  test('VideoCard isolates 4Hz video time updates so playback does not repaint the whole player', () => {
    const card = read('src/components/Videos/VideoCard.jsx');
    const scrubberStart = card.indexOf('const VideoProgressScrubber');
    const scrubber = card.slice(scrubberStart);
    const cardBody = card.slice(0, scrubberStart);

    expect(scrubberStart).toBeGreaterThan(-1);
    expect(card).not.toMatch(/onTimeUpdate=/);
    expect(cardBody).not.toMatch(/setProgress|setBuffered|setCurrentTime/);
    expect(scrubber).toMatch(/addEventListener\(['"]timeupdate['"]/);
    expect(scrubber).toMatch(/removeEventListener\(['"]timeupdate['"]/);
    expect(scrubber).toMatch(/requestAnimationFrame/);
  });
});
