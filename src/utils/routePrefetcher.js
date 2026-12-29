import { logger as __log } from './Logger.js';
import { logIgnored } from './logIgnored.js';
// src/utils/routePrefetcher.js
//
// Ultra-performance background route and data prefetcher.
// Pre-loads code chunks and critical stores into memory during idle frames and on user intent,
// making bottom-nav, desktop-rail, and CreatePost navigation feel INSTANTANEOUS with zero suspense flickers.

const prefetchedModules = new Set();
const routePrefetchPromises = new Map();
let createPostPrefetchPromise = null;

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
  { key: 'new-conversation', match: (p) => p === '/messages/new', load: () => import('../screens/NewConversationScreen.jsx') },
  { key: 'chat', match: (p) => p.startsWith('/messages/') || p.startsWith('/chat'), load: () => import('../screens/ChatScreen.jsx') },
  { key: 'create-story', match: (p) => p.startsWith('/create-story'), load: () => import('../screens/CreateStory.jsx') },
  { key: 'vibes', match: (p) => p.startsWith('/vibes') || p.startsWith('/stories'), load: () => import('../screens/StoriesScreen.jsx') },
  { key: 'notifications', match: (p) => p.startsWith('/notifications') || p.startsWith('/alerts'), load: () => import('../screens/NotificationsScreen.jsx') },
  { key: 'edit-profile', match: (p) => p.startsWith('/edit-profile') || p.startsWith('/profile/edit'), load: () => import('../screens/Profile/EditProfileScreen.jsx') },
  { key: 'profile', match: (p) => p === '/profile' || p === '/profile/me', load: () => import('../screens/Profile/ProfileMyScreen.jsx') },
  { key: 'profile-public', match: (p) => p.startsWith('/profile/') || p.startsWith('/user/'), load: () => import('../screens/Profile/ProfileScreen.jsx') },
  { key: 'connections', match: (p) => p.includes('/connections') || p.includes('/followers') || p.includes('/following') || p.includes('/friends'), load: () => import('../screens/Profile/ConnectionsScreen.jsx') },
  { key: 'saved', match: (p) => p.startsWith('/saved'), load: () => import('../screens/SavedScreen.jsx') },
  { key: 'post', match: (p) => p.startsWith('/post/'), load: () => import('../screens/PostDetails.jsx') },
  { key: 'events', match: (p) => p.startsWith('/events'), load: () => import('../screens/Event/EventDiscoveryScreen.jsx') },
  { key: 'sounds', match: (p) => p.startsWith('/sounds'), load: () => import('../screens/Sounds/SoundsScreen.jsx') },
  { key: 'coins', match: (p) => p.startsWith('/coins'), load: () => import('../screens/CoinsScreen.jsx') },
  { key: 'wallet', match: (p) => p.startsWith('/wallet'), load: () => import('../screens/Economy/WalletScreen.jsx') },
  { key: 'progress', match: (p) => p.startsWith('/progress'), load: () => import('../screens/Progression/ProgressScreen.jsx') },
  { key: 'passport', match: (p) => p.startsWith('/passport'), load: () => import('../screens/Citizenship/PassportScreen.jsx') },
  { key: 'settings', match: (p) => p.startsWith('/settings'), load: () => import('../screens/SettingsScreen.jsx') },
  { key: 'explore', match: (p) => p.startsWith('/explore'), load: () => import('../screens/ExploreScreen.jsx') },
  { key: 'search', match: (p) => p.startsWith('/search'), load: () => import('../screens/SearchScreen.jsx') },
  { key: 'community', match: (p) => p.startsWith('/community'), load: () => import('../screens/Community/CommunityDirectoryScreen.jsx') },
  { key: 'spaces', match: (p) => p.startsWith('/spaces'), load: () => import('../screens/Spaces/SpacesScreen.jsx') },
  { key: 'rankings', match: (p) => p.startsWith('/rankings'), load: () => import('../screens/Rankings/RankingsScreen.jsx') },
  { key: 'ai-studio', match: (p) => p.startsWith('/ai-studio'), load: () => import('../screens/AIStudio/AIStudioScreen.jsx') },
  { key: 'video-editor', match: (p) => p.startsWith('/video-editor'), load: () => import('../screens/VideoEditor/VideoEditorScreen.jsx') },
  { key: 'audio-editor', match: (p) => p.startsWith('/audio-editor'), load: () => import('../screens/AudioEditor/AudioEditorScreen.jsx') },
  { key: 'thumbnail-designer', match: (p) => p.startsWith('/thumbnail-designer'), load: () => import('../screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx') },
  { key: 'create-post', match: (p) => p.startsWith('/create-post') || p.startsWith('/edit/'), load: () => prefetchCreatePost() },
];

import { getAdaptiveTuning } from './deviceCapabilities.js';

function isConstrainedEnvironment() {
  if (typeof navigator === 'undefined') return false;
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn?.saveData) return true;
    const effectiveType = String(conn?.effectiveType || '').toLowerCase();
    if (effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g') return true;
  } catch (error) { logIgnored('src/utils/routePrefetcher.js:62')(error);
    /* ignore */
  }
  try {
    const tuning = getAdaptiveTuning();
    if (tuning.isLiteMode || tuning.isLowEndDevice) return true;
  } catch (error) { logIgnored('src/utils/routePrefetcher.js:67')(error);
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
      __log.warn('CreatePost prefetch failed', err?.message);
    });
  }
  return createPostPrefetchPromise;
};

let commentsDrawerPrefetchPromise = null;

/**
 * Eagerly prefetch the CommentsDrawer chunk on user hover/focus/touch intent
 */
export const prefetchCommentsDrawer = () => {
  if (typeof window === 'undefined') return Promise.resolve();
  if (!commentsDrawerPrefetchPromise) {
    commentsDrawerPrefetchPromise = import('../screens/CommentsDrawer.jsx').catch((err) => {
      commentsDrawerPrefetchPromise = null;
      __log.warn('CommentsDrawer prefetch failed', err?.message);
    });
  }
  return commentsDrawerPrefetchPromise;
};

/**
 * Warm only the CreatePost shell on navigation intent. Editors are large,
 * format-specific chunks and must load when a format is selected (or hovered),
 * not merely because the launcher was opened.
 */
export const prefetchCreatePostAll = () => prefetchCreatePost();

/**
 * Prefetch the module backing any internal route path on pointer/touch/focus intent.
 */
export const prefetchRoute = (path) => {
  if (typeof window === 'undefined' || typeof path !== 'string' || !path) {
    return Promise.resolve();
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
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
      __log.warn(`Route prefetch failed (${entry.key}):`, err?.message);
    });
  routePrefetchPromises.set(entry.key, p);
  return p;
};

export const getPrefetchStats = () => ({
  prefetchedRoutes: [...prefetchedModules].filter((v) => typeof v === 'string'),
  pendingCount: routePrefetchPromises.size,
});

/**
 * Prefetch an array of dynamic import loaders without saturating Vite dev transforms.
 */
export const prefetchRoutesIdle = (importFns = []) => {
  if (typeof window === 'undefined') return;
  const isDev = typeof import.meta !== 'undefined' && Boolean(import.meta.env?.DEV);
  if (isDev) {
    // Stagger route prefetches in dev mode so on-demand user navigations always win the transform queue.
    let chain = Promise.resolve();
    importFns.forEach((fn, index) => {
      chain = chain
        .then(() => Promise.resolve(fn()))
        .then(() => { prefetchedModules.add(index); })
        .catch(logIgnored('src/utils/routePrefetcher.js:stagger'))
        .then(() => new Promise((r) => setTimeout(r, 380)));
    });
    return;
  }
  Promise.allSettled(
    importFns.map((fn, index) =>
      Promise.resolve()
        .then(() => fn())
        .then(() => {
          prefetchedModules.add(index);
        })
        .catch(logIgnored('src/utils/routePrefetcher.js:151'))
    )
  ).catch(logIgnored('src/utils/routePrefetcher.js:153'));
};

let backgroundPrefetchStarted = false;

/**
 * Initiates adaptive, route- and auth-aware background prefetching of high-frequency
 * destinations without competing with boot IO or compiling unauthenticated app shells.
 */
export const initAppBackgroundPrefetch = () => {
  if (typeof window === 'undefined' || backgroundPrefetchStarted) return;
  backgroundPrefetchStarted = true;

  if (isConstrainedEnvironment()) {
    return;
  }

  let currentPath = '/';
  let hasSession = false;
  try {
    currentPath = String(window.location?.pathname || '/').toLowerCase();
    hasSession = Boolean(
      window.localStorage?.getItem('arvdoul_has_session') === 'true' ||
      window.localStorage?.getItem('arvdoul_uid') ||
      window._arvdoul_auth?.currentUser?.uid
    );
  } catch {
    hasSession = false;
  }

  const scheduleIdle = (fn, timeoutMs) => {
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(fn, { timeout: timeoutMs });
    } else {
      setTimeout(fn, Math.min(timeoutMs, 2400));
    }
  };

  if (!hasSession) {
    // Guest flow: warm only login/signup instead of authenticated tabs
    if (currentPath === '/intro') {
      scheduleIdle(() => {
        if (!isConstrainedEnvironment()) {
          prefetchRoute('/login');
          prefetchRoute('/signup');
        }
      }, 1400);
    }
    return;
  }

  // Signed-in session: warm /home immediately if not already on /home
  if (currentPath !== '/home' && currentPath !== '/') {
    prefetchRoute('/home');
  }

  // Wave 2: Primary navigation tabs; secondary routes prefetch on hover/pointer/focus intent
  const currentTab = currentPath.split('/')[1] || '';
  const candidates = ['/sparks', '/messages', '/notifications', '/profile'].filter(
    (route) => !route.startsWith(`/${currentTab}`)
  );
  scheduleIdle(() => {
    if (isConstrainedEnvironment()) return;
    prefetchRoutesIdle(candidates.map((route) => () => prefetchRoute(route)));
  }, 2400);
};

export default initAppBackgroundPrefetch;
