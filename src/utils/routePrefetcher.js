// src/utils/routePrefetcher.js
//
// Ultra-performance background route and data prefetcher.
// Pre-loads code chunks and critical stores into memory during idle frames and on user intent,
// making bottom-nav, desktop-rail, and CreatePost navigation feel INSTANTANEOUS with zero suspense flickers.

const prefetchedModules = new Set();
const routePrefetchPromises = new Map();
let createPostPrefetchPromise = null;
let createPostAllPrefetchPromise = null;

const ROUTE_LOADERS = [
  { key: 'intro', match: (p) => p === '/intro', load: () => import('../screens/IntroScreen.jsx') },
  { key: 'login', match: (p) => p === '/login', load: () => import('../screens/LoginScreen.jsx') },
  { key: 'signup-verify', match: (p) => p.startsWith('/signup/verify'), load: () => import('../screens/SignupStep2VerifyContact.jsx') },
  { key: 'signup', match: (p) => p.startsWith('/signup'), load: () => import('../screens/SignupStep1Personal.jsx') },
  { key: 'verify-email', match: (p) => p.startsWith('/verify-email'), load: () => import('../screens/VerifyEmailScreen.jsx') },
  { key: 'home', match: (p) => p === '/' || p === '/home', load: () => import('../screens/HomeScreen.jsx') },
  { key: 'sparks', match: (p) => p === '/sparks' || p.startsWith('/videos'), load: () => import('../screens/VideosScreen.jsx') },
  { key: 'reels', match: (p) => p.startsWith('/reels'), load: () => import('../screens/ReelsScreen.jsx') },
  { key: 'messages', match: (p) => p === '/messages', load: () => import('../screens/MessagingScreen.jsx') },
  { key: 'chat', match: (p) => p.startsWith('/messages/') || p.startsWith('/chat'), load: () => import('../screens/ChatScreen.jsx') },
  { key: 'create-story', match: (p) => p.startsWith('/create-story'), load: () => import('../screens/CreateStory.jsx') },
  { key: 'vibes', match: (p) => p.startsWith('/vibes') || p.startsWith('/stories'), load: () => import('../screens/StoriesScreen.jsx') },
  { key: 'notifications', match: (p) => p.startsWith('/notifications') || p.startsWith('/alerts'), load: () => import('../screens/NotificationsScreen.jsx') },
  { key: 'profile', match: (p) => p === '/profile' || p === '/profile/me', load: () => import('../screens/Profile/ProfileMyScreen.jsx') },
  { key: 'profile-public', match: (p) => p.startsWith('/profile/') || p.startsWith('/user/'), load: () => import('../screens/Profile/ProfileScreen.jsx') },
  { key: 'connections', match: (p) => p.includes('/connections') || p.includes('/followers') || p.includes('/following') || p.includes('/friends'), load: () => import('../screens/Profile/ConnectionsScreen.jsx') },
  { key: 'edit-profile', match: (p) => p.startsWith('/edit-profile') || p.startsWith('/profile/edit'), load: () => import('../screens/Profile/EditProfileScreen.jsx') },
  { key: 'saved', match: (p) => p.startsWith('/saved'), load: () => import('../screens/SavedScreen.jsx') },
  { key: 'post', match: (p) => p.startsWith('/post/'), load: () => import('../screens/PostDetails.jsx') },
  { key: 'events', match: (p) => p.startsWith('/events'), load: () => import('../screens/Event/EventDiscoveryScreen.jsx') },
  { key: 'sounds', match: (p) => p.startsWith('/sounds'), load: () => import('../screens/Sounds/SoundsScreen.jsx') },
  { key: 'coins', match: (p) => p.startsWith('/coins'), load: () => import('../screens/CoinsScreen.jsx') },
  { key: 'wallet', match: (p) => p.startsWith('/wallet'), load: () => import('../screens/Economy/WalletScreen.jsx') },
  { key: 'progress', match: (p) => p.startsWith('/progress'), load: () => import('../screens/Progression/ProgressScreen.jsx') },
  { key: 'passport', match: (p) => p.startsWith('/passport'), load: () => import('../screens/Citizenship/PassportScreen.jsx') },
  { key: 'settings', match: (p) => p.startsWith('/settings'), load: () => import('../screens/SettingsScreen.jsx') },
  { key: 'search', match: (p) => p.startsWith('/search'), load: () => import('../screens/SearchScreen.jsx') },
  { key: 'community', match: (p) => p.startsWith('/community'), load: () => import('../screens/Community/CommunityDirectoryScreen.jsx') },
  { key: 'spaces', match: (p) => p.startsWith('/spaces'), load: () => import('../screens/Spaces/SpacesScreen.jsx') },
  { key: 'rankings', match: (p) => p.startsWith('/rankings'), load: () => import('../screens/Rankings/RankingsScreen.jsx') },
  { key: 'ai-studio', match: (p) => p.startsWith('/ai-studio'), load: () => import('../screens/AIStudio/AIStudioScreen.jsx') },
  { key: 'create-post', match: (p) => p.startsWith('/create-post') || p.startsWith('/edit/'), load: () => prefetchCreatePostAll() },
];

const CREATE_POST_EDITOR_LOADERS = [
  () => import('../screens/CreatePost/CreateText'),
  () => import('../screens/CreatePost/CreateImage'),
  () => import('../screens/CreatePost/CreateVideo'),
  () => import('../screens/CreatePost/CreatePoll'),
  () => import('../screens/CreatePost/CreateQuestion'),
  () => import('../screens/CreatePost/CreateLink'),
  () => import('../screens/CreatePost/CreateAudio'),
  () => import('../screens/CreatePost/CreateEvent'),
  () => import('../screens/CreatePost/sections/ComposerControlCenter.jsx'),
  () => import('../screens/CreatePost/postPublishPipeline.js'),
];

import { getAdaptiveTuning } from './deviceCapabilities.js';

function isConstrainedEnvironment() {
  if (typeof navigator === 'undefined') return false;
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn?.saveData) return true;
    const effectiveType = String(conn?.effectiveType || '').toLowerCase();
    if (effectiveType === 'slow-2g' || effectiveType === '2g') return true;
  } catch {
    /* ignore */
  }
  try {
    if (getAdaptiveTuning().isLiteMode) return true;
  } catch {
    /* ignore */
  }
  return false;
}

/**
 * Eagerly prefetch the CreatePost screen chunk on user intent (hover/touch/focus)
 */
export const prefetchCreatePost = () => {
  if (typeof window === 'undefined') return Promise.resolve();
  if (!createPostPrefetchPromise) {
    createPostPrefetchPromise = import('../screens/CreatePost.jsx').catch((err) => {
      createPostPrefetchPromise = null;
      console.warn('CreatePost prefetch failed', err?.message);
    });
  }
  return createPostPrefetchPromise;
};

/**
 * Prefetch CreatePost along with all post type editors, Step 3 Control Center,
 * and publish pipeline unless the device/network is constrained (Save-Data / 2G / Lite).
 */
export const prefetchCreatePostAll = () => {
  if (typeof window === 'undefined') return Promise.resolve();
  if (isConstrainedEnvironment()) {
    return prefetchCreatePost();
  }
  if (!createPostAllPrefetchPromise) {
    createPostAllPrefetchPromise = prefetchCreatePost().then(() => {
      Promise.allSettled(CREATE_POST_EDITOR_LOADERS.map((loader) => loader())).catch(() => {});
    });
  }
  return createPostAllPrefetchPromise;
};

/**
 * Prefetch the module backing any internal route path on pointer/touch/focus intent.
 */
export const prefetchRoute = (path) => {
  if (typeof window === 'undefined' || typeof path !== 'string' || !path) {
    return Promise.resolve();
  }
  const cleanPath = path.split('?')[0].split('#')[0].toLowerCase();
  const entry = ROUTE_LOADERS.find((item) => item.match(cleanPath));
  if (!entry) return Promise.resolve();

  const existing = routePrefetchPromises.get(entry.key);
  if (existing) return existing;

  const p = Promise.resolve()
    .then(() => entry.load())
    .then(() => {
      prefetchedModules.add(entry.key);
    })
    .catch((err) => {
      routePrefetchPromises.delete(entry.key);
      console.warn(`Route prefetch failed (${entry.key}):`, err?.message);
    });
  routePrefetchPromises.set(entry.key, p);
  return p;
};

/**
 * Prefetch an array of dynamic import loaders in parallel batches without blocking startup.
 */
export const prefetchRoutesIdle = (importFns = []) => {
  if (typeof window === 'undefined') return;
  Promise.allSettled(
    importFns.map((fn, index) =>
      Promise.resolve()
        .then(() => fn())
        .then(() => {
          prefetchedModules.add(index);
        })
        .catch(() => {})
    )
  ).catch(() => {});
};

let backgroundPrefetchStarted = false;

/**
 * Initiates adaptive background prefetching of primary screens and secondary idle routes.
 */
export const initAppBackgroundPrefetch = () => {
  if (typeof window === 'undefined' || backgroundPrefetchStarted) return;
  backgroundPrefetchStarted = true;

  if (isConstrainedEnvironment()) {
    // On Save-Data, 2G, or Lite Mode, only warm the primary shell and Home chunk.
    prefetchRoutesIdle([
      () => import('../layouts/MainLayout.jsx'),
      () => import('../screens/HomeScreen.jsx'),
    ]);
    return;
  }

  // Tier 1: Core destination & navigation shell chunks
  prefetchRoutesIdle([
    () => import('../layouts/MainLayout.jsx'),
    () => import('../screens/HomeScreen.jsx'),
    () => import('../screens/IntroScreen.jsx'),
    () => import('../screens/LoginScreen.jsx'),
    () => import('../screens/VideosScreen.jsx'),
    () => import('../screens/ReelsScreen.jsx'),
    () => import('../screens/MessagingScreen.jsx'),
    () => import('../screens/ChatScreen.jsx'),
    () => import('../screens/NotificationsScreen.jsx'),
    () => import('../screens/StoriesScreen.jsx'),
    () => import('../screens/Profile/ProfileScreen.jsx'),
    () => import('../screens/Profile/ProfileMyScreen.jsx'),
    () => import('../screens/Profile/ConnectionsScreen.jsx'),
    () => import('../screens/SettingsScreen.jsx'),
  ]);

  // Tier 2: Secondary creator, progression & economy routes warmed during browser idle
  const loadTier2 = () => {
    if (isConstrainedEnvironment()) return;
    prefetchRoutesIdle([
      () => prefetchCreatePostAll(),
      () => import('../screens/CreateStory.jsx'),
      () => import('../screens/SavedScreen.jsx'),
      () => import('../screens/PostDetails.jsx'),
      () => import('../screens/CoinsScreen.jsx'),
      () => import('../screens/Economy/WalletScreen.jsx'),
      () => import('../screens/Progression/ProgressScreen.jsx'),
      () => import('../screens/Citizenship/PassportScreen.jsx'),
      () => import('../screens/Profile/EditProfileScreen.jsx'),
      () => import('../screens/SearchScreen.jsx'),
      () => import('../screens/Profile/HighlightsScreen.jsx'),
    ]);
  };

  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(loadTier2, { timeout: 600 });
  } else {
    setTimeout(loadTier2, 200);
  }
};

export default initAppBackgroundPrefetch;
