/**
 * src/__tests__/cachingPreloadingAndEditorsHardening.test.js
 *
 * Regression & behavioral suite covering:
 * - CacheManager non-mutating has/peek, MRU refresh on overwrite, purgeExpired
 * - mediaCache TTL/timeout, offline/Lite Mode auto-prefetch guards, session-clear
 * - localContentCache module init (no TDZ), owner-scoped purges & removeLocalComment
 * - vibeDraftService owner draft purges & IDB resilience
 * - audioEditorService AudioContext recovery & owner-scoped project purge
 * - routePrefetcher sub-route ordering, offline guards, create-post loader preservation
 * - lazyWithRetry offline short-circuit (no infinite reload loop)
 * - Editor & loading UI hardening invariants
 */

import fs from 'node:fs';
import path from 'node:path';
import { jest } from '@jest/globals';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getStorageInstance: () => ({}),
  getFirestoreInstance: async () => ({}),
  db: {},
  auth: { currentUser: null },
  storage: {},
}));

jest.unstable_mockModule('firebase/storage', () => ({
  ref: (_s, p) => ({ path: p }),
  uploadBytes: async () => ({}),
  getDownloadURL: async () => 'https://cdn.example/test.mp3',
}));

const { CacheManager } = await import('../utils/CacheManager.js');
const {
  isImageCached,
  markImageCached,
  markImageFailed,
  clearMediaCache,
  getMediaCacheStats,
  shouldAutoPrefetchMedia,
  prefetchImages,
} = await import('../utils/mediaCache.js');
const {
  sweepStaleWarmCaches,
  saveLocalComment,
  getLocalComments,
  removeLocalComment,
  purgeVideoProjectsForOwner,
} = await import('../utils/localContentCache.js');
const {
  vibeDraftService,
  purgeVibeDraftsForOwner,
} = await import('../services/vibeDraftService.js');
const {
  getAudioEditorService,
  purgeAudioProjectsForOwner,
} = await import('../services/audioEditorService.js');
const {
  prefetchRoute,
  getPrefetchStats,
} = await import('../utils/routePrefetcher.js');
const {
  isDynamicImportError,
  lazyWithRetry,
} = await import('../utils/lazyWithRetry.js');

beforeEach(() => {
  localStorage.clear();
  clearMediaCache();
});

describe('CacheManager robustness', () => {
  test('has() and peek() are non-mutating and purge expired keys cleanly', () => {
    const cache = new CacheManager({ maxSize: 3, defaultTtlMs: 5000 });
    cache.set('ns', 'a', { v: 1 });
    cache.set('ns', 'b', { v: 2 });

    expect(cache.peek('ns', 'a')).toEqual({ v: 1 });
    expect(cache.has('ns', 'a')).toBe(true);
    expect(cache.getStats().hits).toBe(0);

    // Overwriting 'a' refreshes its MRU position so 'b' becomes LRU victim
    cache.set('ns', 'a', { v: 10 });
    cache.set('ns', 'c', { v: 3 });
    cache.set('ns', 'd', { v: 4 });

    expect(cache.get('ns', 'a')).toEqual({ v: 10 });
    expect(cache.peek('ns', 'b')).toBeNull();
  });

  test('purgeExpired() evicts expired items and increments stats.evictions', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1000);
    const cache = new CacheManager({ maxSize: 5, defaultTtlMs: 100 });
    cache.set('ns', 'short', 'x', 50);
    cache.set('ns', 'long', 'y', 5000);

    nowSpy.mockReturnValue(1200);
    const purged = cache.purgeExpired();
    expect(purged).toBe(1);
    expect(cache.has('ns', 'short')).toBe(false);
    expect(cache.has('ns', 'long')).toBe(true);
    expect(cache.getStats().evictions).toBeGreaterThanOrEqual(1);
    nowSpy.mockRestore();
  });
});

describe('mediaCache guards & session cleanup', () => {
  test('respects offline state and prefetches disabled preference cleanly', async () => {
    const onlineSpy = jest.spyOn(navigator, 'onLine', 'get');
    onlineSpy.mockReturnValue(false);
    expect(shouldAutoPrefetchMedia('always')).toBe(false);
    const results = await prefetchImages(['https://cdn.example/1.jpg'], { autoDownloadPref: 'always' });
    expect(results).toEqual([false]);
    onlineSpy.mockRestore();
  });

  test('clears loaded and failed entries on arvdoul:session-clear event', () => {
    markImageCached('https://cdn.example/ok.jpg', { width: 100, height: 100 });
    markImageFailed('https://cdn.example/bad.jpg');
    expect(isImageCached('https://cdn.example/ok.jpg')).toBe(true);
    expect(getMediaCacheStats().loadedCount).toBe(1);

    window.dispatchEvent(new CustomEvent('arvdoul:session-clear'));
    expect(getMediaCacheStats().loadedCount).toBe(0);
    expect(getMediaCacheStats().failedCount).toBe(0);
  });
});

describe('localContentCache TDZ fix & owner cleanup', () => {
  test('sweepStaleWarmCaches runs cleanly with analytics warm entries (no TDZ error)', () => {
    localStorage.setItem(
      'arvdoul_analytics_warm_userA',
      JSON.stringify({ v: 2, ts: Date.now() - 10 * 60 * 1000, data: { views: 5 } })
    );
    expect(() => sweepStaleWarmCaches({ currentUid: 'userA' })).not.toThrow();
    expect(localStorage.getItem('arvdoul_analytics_warm_userA')).toBeNull();
  });

  test('removeLocalComment removes matching comment id cleanly', () => {
    saveLocalComment('post_1', { id: 'c_1', text: 'first', createdAt: new Date().toISOString() });
    saveLocalComment('post_1', { id: 'c_2', text: 'second', createdAt: new Date().toISOString() });
    expect(getLocalComments('post_1')).toHaveLength(2);
    removeLocalComment('post_1', 'c_1');
    const remaining = getLocalComments('post_1');
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('c_2');
  });

  test('purgeVideoProjectsForOwner clears scoped and owned legacy video projects while keeping other accounts', async () => {
    localStorage.setItem(
      'arvdoul_video_projects_v1_userA',
      JSON.stringify([{ id: 'p1', ownerUid: 'userA', mediaKeys: [] }])
    );
    localStorage.setItem(
      'arvdoul_video_projects_v1_userB',
      JSON.stringify([{ id: 'p2', ownerUid: 'userB', mediaKeys: [] }])
    );
    const removed = await purgeVideoProjectsForOwner('userA');
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(localStorage.getItem('arvdoul_video_projects_v1_userA')).toBeNull();
    expect(localStorage.getItem('arvdoul_video_projects_v1_userB')).toBeTruthy();
  });
});

describe('vibeDraftService & audioEditorService owner isolation', () => {
  test('purgeVibeDraftsForOwner removes departing user drafts and preserves others', async () => {
    await vibeDraftService.saveDraft('u1', { id: 'd1', caption: 'mine' });
    await vibeDraftService.saveDraft('u2', { id: 'd2', caption: 'theirs' });

    const purged = await purgeVibeDraftsForOwner('u1');
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await vibeDraftService.listDrafts('u1')).toEqual([]);
    expect(await vibeDraftService.listDrafts('u2')).toHaveLength(1);
  });

  test('purgeAudioProjectsForOwner clears only departed owner projects and play() recovers closed AudioContext', async () => {
    const svc = getAudioEditorService();
    const p1 = svc.createProject({ name: 'U1 Track' });
    svc.saveProject('u1');
    const p2 = svc.createProject({ name: 'U2 Track' });
    svc.saveProject('u2');

    expect(purgeAudioProjectsForOwner('u1')).toBe(1);
    expect(() => svc.loadProjectFromStorage(p1.id, 'u1')).toThrow(/not found/i);
    expect(svc.loadProjectFromStorage(p2.id, 'u2').name).toBe('U2 Track');

    // Closed AudioContext recovery in play()
    const createdContexts = [];
    class MockAudioContext {
      constructor() {
        this.state = 'running';
        this.destination = {};
        createdContexts.push(this);
      }
      resume = async () => {};
      createBufferSource = () => ({ buffer: null, connect() {}, start() {}, stop() {} });
      createGain = () => ({ gain: { value: 1 }, connect() {} });
      createStereoPanner = () => ({ pan: { value: 0 }, connect() {} });
    }
    const prevCtx = window.AudioContext;
    window.AudioContext = MockAudioContext;
    try {
      svc.audioBuffer = { duration: 5, sampleRate: 44100, numberOfChannels: 2 };
      svc.currentProject.duration = 5;
      svc.currentProject.trimStart = 0;
      svc.currentProject.trimEnd = 5;
      svc.audioContext = { state: 'closed' };
      await svc.play();
      expect(createdContexts).toHaveLength(1);
      expect(svc.audioContext).toBe(createdContexts[0]);
    } finally {
      window.AudioContext = prevCtx;
    }
  });
});

describe('routePrefetcher & lazyWithRetry loading guarantees', () => {
  test('routePrefetcher skips offline prefetching and routes sub-paths properly', async () => {
    const onlineSpy = jest.spyOn(navigator, 'onLine', 'get');
    onlineSpy.mockReturnValue(false);
    await prefetchRoute('/profile/edit');
    expect(getPrefetchStats().prefetchedRoutes).not.toContain('edit-profile');
    onlineSpy.mockRestore();

    const src = read('src/utils/routePrefetcher.js');
    const editIdx = src.indexOf("key: 'edit-profile'");
    const pubIdx = src.indexOf("key: 'profile-public'");
    expect(editIdx).toBeGreaterThan(-1);
    expect(pubIdx).toBeGreaterThan(editIdx);
    expect(src).toContain("key: 'video-editor'");
    expect(src).toContain("key: 'audio-editor'");
    expect(src).toContain("key: 'thumbnail-designer'");
    expect(src).toContain("key: 'explore'");
    expect(src).toContain("key: 'create-post'");
  });

  test('lazyWithRetry does not loop or call reload when offline', async () => {
    expect(isDynamicImportError(new Error('Failed to fetch dynamically imported module'))).toBe(true);
    expect(isDynamicImportError(new Error('Failed to load module script'))).toBe(true);

    const onlineSpy = jest.spyOn(navigator, 'onLine', 'get');
    onlineSpy.mockReturnValue(false);

    let attempts = 0;
    const LazyComp = lazyWithRetry(() => {
      attempts += 1;
      return Promise.reject(new Error('Failed to fetch dynamically imported module'));
    }, 'offline-test');

    try {
      LazyComp._init(LazyComp._payload);
    } catch (thenable) {
      if (thenable && typeof thenable.then === 'function') {
        await thenable.catch(() => null);
      }
    }
    expect(() => LazyComp._init(LazyComp._payload)).toThrow(/Failed to fetch/);
    expect(attempts).toBe(1);
    onlineSpy.mockRestore();
  });
});

describe('Editors, progress bar & skeleton hardening invariants', () => {
  test('RouteProgressBar & Skeleton respect reduced motion and offline image recovery exists', () => {
    const rpb = read('src/components/Navigation/RouteProgressBar.jsx');
    expect(rpb).toContain('motion-safe:animate-pulse');
    expect(rpb).toContain('aria-live="polite"');

    const sk = read('src/components/UI/Skeleton.jsx');
    expect(sk).toContain('export function DiscoverySkeleton');
    expect(sk).toContain('export function EditorSkeleton');

    const lazyImg = read('src/components/Shared/LazyImage.jsx');
    expect(lazyImg).toContain("addEventListener('online'");
    expect(lazyImg).toContain('setRetryTick');
    expect(lazyImg).toMatch(/\[[^\]]*retryTick[^\]]*\]/);
    expect(lazyImg).toContain('fetchPriority={priority');
  });

  test('Media, story, post, and profile editors guard timers, streams, and touch hit areas', () => {
    const ca = read('src/screens/CreatePost/CreateAudio.jsx');
    expect(ca).toContain('navigator.mediaDevices?.getUserMedia');
    expect(ca).toContain('recorder.onerror');

    const cv = read('src/screens/CreatePost/CreateVideo.jsx');
    expect(cv).toContain('setTimeout(() => done(0), 6000)');

    const ce = read('src/screens/CreatePost/CreateEvent.jsx');
    expect(ce).toContain('locationBlurTimerRef');
    expect(ce).toContain('FALLBACK_TIMEZONES');

    const cp = read('src/screens/CreatePost.jsx');
    expect(cp).not.toMatch(/sticky bottom-\[calc\(76px\+env\(safe-area-inset-bottom,0px\)\)\] lg:bottom-0 z-20 relative/);

    const cs = read('src/screens/CreateStory.jsx');
    expect(cs).toContain('abortControllerRef.current?.abort()');
    expect(cs).toContain("navigate('/stories', { replace: true })");

    const ep = read('src/screens/Profile/EditProfileScreen.jsx');
    expect(ep).toContain('.epf-toggle::before{content:\'\';position:absolute;inset:-8px -4px}');
    expect(ep).toContain("navigate('/profile/me', { replace: true })");
  });
});
