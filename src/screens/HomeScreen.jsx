// src/screens/HomeScreen.jsx

import { logIgnored } from '../utils/logIgnored.js';
import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
import { logger as __log } from '../utils/Logger.js';
import React, { Suspense, useState, useEffect, useCallback, useRef, useReducer, useContext, createContext, useMemo } from 'react';
import {
  LOCAL_POSTS_KEY,
  readWarmFeed,
  writeWarmFeed,
  sweepStaleWarmCaches,
  patchWarmFeedPost,
  removeWarmFeedPost,
  invalidateWarmFeedsForAuthor,
} from '../utils/localContentCache.js';
import { countersManager } from '../utils/CountersManager.js';
import { isPostExpired } from '../utils/postLifecycle.js';
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { RefreshCw, Compass, ChevronDown, ChevronUp, Coins, Check, Trophy, Radio, Wand2, Film, Headphones, Image as ImageIcon, ArrowRight } from "lucide-react";
import { Virtuoso } from 'react-virtuoso';
import feedService from '../services/feedService';
import userService from '../services/userService';
import { getBalance } from '../services/monetizationService.js';
import { trackAnalyticsEvent } from '../services/analyticsService';
import PostCard from './PostCard';
import { ErrorBoundary } from '../components/ErrorBoundary';
import EmptyState from '../design-system/EmptyState.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import Button from '../design-system/Button.jsx';

import { lazyWithRetry } from '../utils/lazyWithRetry.js';

const CommentsDrawer = lazyWithRetry(() => import('./CommentsDrawer'), 'HomeCommentsDrawer');
const PostOptionsDrawer = lazyWithRetry(() => import('./PostOptionsDrawer'), 'HomePostOptionsDrawer');
import { triggerHaptic } from '../utils/haptics';
import { metricsService } from '../services/metricsService.js';
import LoadingSpinner from '../components/Shared/LoadingSpinner';
import { LazyImage } from '../components/Shared/LazyImage';
import { openDB } from 'idb';
import InFeedStoriesModule from '../components/feed/InFeedStoriesModule';
import SponsoredPostCard from '../components/Ads/SponsoredPostCard';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { deriveHandle, resolveActorName } from '../services/profileReadModel';
import { TopAppLoadingBanner } from '../components/Navigation/RouteProgressBar.jsx';
import { FeedSkeleton } from '../components/UI/Skeleton.jsx';
import { getAdaptiveTuning } from '../utils/deviceCapabilities.js';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useAuthorStanding } from '../hooks/useAuthorStanding';
import { useFeedCardHydration } from '../hooks/useFeedCardHydration';
import PullToRefresh from '../components/Shared/PullToRefresh';
import { scheduleIdleTask, cancelIdleTask } from '../performance/optimizer.js';
import { isSafeFeedItem } from '../utils/contentSafety.js';

const cn = (...classes) => classes.filter(Boolean).join(' ');

const RETRY_MAX = 3;
const RETRY_BASE_DELAY = 1000;
const SAFETY_TIMEOUT_MS = 12000;
const ACTIVE_FEED_LIMIT = 500;
const WARM_FEED_LIMIT = 500;
const MAX_PENDING_NEW_POSTS = 50;
const PENDING_POSTS_TTL_MS = 30000;
const PRELOAD_REMAINING_THRESHOLD = 5;
const DB_VERSION = 4;
const CACHE_VERSION = 6;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const OBSERVER_THRESHOLD = 0.5;
const VISIBILITY_HYSTERESIS_MS = 500;
const MAX_OPTIMISTIC_QUEUE_SIZE = 100;
const OPTIMISTIC_QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PRELOAD_IMAGES = 8;
const MAX_PRELOAD_VIDEOS = 2;
const MAX_TRACKED_MEDIA = 1000;
const ONLINE_REFRESH_DEBOUNCE_MS = 2000;
const CACHE_WRITE_DEBOUNCE_MS = 3000;
const CREATOR_FREQUENCY_CAP = 3;
const DIVERSITY_WINDOW = 20;

const STATUS = {
  LOADING: 'loading',
  SUCCESS: 'success',
  ERROR: 'error',
  REFRESHING: 'refreshing',
  LOADING_MORE: 'loading_more',
  PRELOADING: 'preloading',
};

function getDevicePerformanceTier() {
  if (typeof navigator === 'undefined') return 'mid';
  const memory = navigator.deviceMemory || 4;
  const cores = navigator.hardwareConcurrency || 4;
  if (memory <= 2 || cores <= 2) return 'low';
  if (memory >= 8 && cores >= 8) return 'high';
  return 'mid';
}

function getRetryDelay(attempt) {
  const base = RETRY_BASE_DELAY * Math.pow(2, attempt - 1);
  const jitter = Math.random() * 200;
  return Math.min(base + jitter, 30000);
}

let dbPromise = null;
function getCacheDB() {
  if (dbPromise) return dbPromise;
  dbPromise = openDB('ArvdoulFeedCache', DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1 && !db.objectStoreNames.contains('feed')) {
        const feedStore = db.createObjectStore('feed', { keyPath: 'userId' });
        feedStore.createIndex('timestamp', 'timestamp');
      }
      if (oldVersion < 2 && !db.objectStoreNames.contains('optimisticQueue')) {
        db.createObjectStore('optimisticQueue', { keyPath: 'id' });
      }
      if (oldVersion < 3) {
        if (!db.objectStoreNames.contains('feedSnapshot')) {
          db.createObjectStore('feedSnapshot', { keyPath: 'userId' });
        }
        if (!db.objectStoreNames.contains('scrollPosition')) {
          db.createObjectStore('scrollPosition', { keyPath: 'userId' });
        }
      }
      if (oldVersion < 4 && db.objectStoreNames.contains('feed') && typeof transaction?.objectStore === 'function') {
        const feedStore = transaction.objectStore('feed');
        if (!feedStore.indexNames.contains('version')) {
          feedStore.createIndex('version', 'version');
        }
      }
    },
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function trimPostForCache(post) {
  return {
    id: post.id,
    type: post.type,
    content: post.content,
    title: post.title || null,
    description: post.description || null,
    thumbnailUrl: post.thumbnailUrl || null,
    videoUrl: post.videoUrl || null,
    muxPlaybackId: post.muxPlaybackId || null,
    playbackPolicy: post.playbackPolicy || null,
    canonicalPostId: post.canonicalPostId || null,
    media: Array.isArray(post.media)
      ? post.media.slice(0, 4).map(m => ({
          type: m.type,
          url: m.url,
          thumbnail: m.thumbnail,
          aspectRatio: m.aspectRatio,
          width: m.width,
          height: m.height,
          duration: m.duration,
        }))
      : [],
    authorId: post.authorId || post.userId || null,
    userId: post.userId || post.authorId || null,
    authorName: post.authorName,
    authorUsername: post.authorUsername,
    authorPhoto: post.authorPhoto,
    authorIsPrivate: Boolean(post.authorIsPrivate),
    visibility: post.visibility || 'public',
    isVerified: Boolean(post.isVerified),
    isCreator: Boolean(post.isCreator),
    stats: {
      likes: post.stats?.likes,
      comments: post.stats?.comments,
      shares: post.stats?.shares,
      saves: post.stats?.saves,
      gifts: post.stats?.gifts,
      giftValue: post.stats?.giftValue,
      views: post.stats?.views,
      pollVotes: post.stats?.pollVotes,
    },
    poll: post.poll || null,
    question: post.question || null,
    link: post.link || null,
    event: post.event || null,
    audio: post.audio || null,
    hashtags: Array.isArray(post.hashtags) ? post.hashtags.slice(0, 12) : undefined,
    location: post.location || null,
    repostData: post.repostData || null,
    quotedPost: post.quotedPost || null,
    originalPostId: post.originalPostId || null,
    originalAuthorId: post.originalAuthorId || null,
    originalAuthorName: post.originalAuthorName || null,
    originalContent: post.originalContent || null,
    originalMedia: post.originalMedia || null,
    commercialDisclosure: post.commercialDisclosure || null,
    partnership: post.partnership || null,
    safetyAccessibility: post.safetyAccessibility || null,
    isSponsored: Boolean(post.isSponsored),
    isAd: Boolean(post.isAd),
    campaignId: post.campaignId || null,
    adCampaignId: post.adCampaignId || null,
    cta: post.cta || null,
    ctaText: post.ctaText || null,
    ctaLink: post.ctaLink || null,
    pinned: Boolean(post.pinned),
    pinnedCommentId: post.pinnedCommentId || null,
    engagementControls: post.engagementControls || null,
    isBoosted: Boolean(post.isBoosted || post.boostData),
    createdAt: post.createdAt,
    rankingMetadata: post.rankingMetadata,
  };
}

async function pruneExpiredFeedCache() {
  try {
    const db = await getCacheDB();
    const now = Date.now();
    if (db.objectStoreNames.contains('feed')) {
      const feedEntries = await db.getAll('feed');
      for (const entry of feedEntries) {
        if (
          !entry ||
          entry.version !== CACHE_VERSION ||
          (now - (entry.timestamp || 0)) >= CACHE_TTL_MS
        ) {
          if (entry?.userId) await db.delete('feed', entry.userId);
        }
      }
    }
    if (db.objectStoreNames.contains('feedSnapshot')) {
      const snapEntries = await db.getAll('feedSnapshot');
      for (const snap of snapEntries) {
        if (!snap || (now - (snap.timestamp || 0)) >= 7 * 24 * 60 * 60 * 1000) {
          if (snap?.userId) await db.delete('feedSnapshot', snap.userId);
        }
      }
    }
  } catch (e) {
    __log.warn('[Home] IDB auto-cache prune skipped:', e?.message);
  }
}

async function getCachedFeed(userId) {
  try {
    const db = await getCacheDB();
    const entry = await db.get('feed', userId);
    if (entry && entry.version === CACHE_VERSION && (Date.now() - entry.timestamp) < CACHE_TTL_MS) {
      return entry.data;
    }
    return null;
  } catch { return null; }
}

async function setCachedFeed(userId, data, maxItems = 100) {
  try {
    const db = await getCacheDB();
    const trimmed = data.slice(0, maxItems).map(trimPostForCache);
    await db.put('feed', {
      userId,
      version: CACHE_VERSION,
      timestamp: Date.now(),
      data: trimmed,
    });
  } catch (e) { __log.warn('Cache write failed', e); }
}

async function saveFeedSnapshot(userId, feed) {
  try {
    const db = await getCacheDB();
    await db.put('feedSnapshot', {
      userId,
      feed: feed.slice(0, 50).map(trimPostForCache),
      timestamp: Date.now(),
    });
  } catch (e) { __log.warn('Snapshot save failed', e); }
}

async function getFeedSnapshot(userId) {
  try {
    const db = await getCacheDB();
    const snap = await db.get('feedSnapshot', userId);
    if (snap && (Date.now() - snap.timestamp) < 7 * 24 * 60 * 60 * 1000) return snap.feed;
    return null;
  } catch { return null; }
}

async function saveScrollPosition(userId, scrollTop) {
  try {
    const db = await getCacheDB();
    await db.put('scrollPosition', { userId, scrollTop, timestamp: Date.now() });
  } catch (e) {
    __log.warn('[Home] scroll position persist failed', e);
  }
}
async function getScrollPosition(userId) {
  try {
    const db = await getCacheDB();
    const pos = await db.get('scrollPosition', userId);
    if (pos && (Date.now() - pos.timestamp) < 30 * 60 * 1000) return pos.scrollTop;
    return null;
  } catch { return null; }
}

let optimisticQueue = [];
let isProcessingQueue = false;
let queueLoaded = false;

async function loadOptimisticQueue() {
  if (queueLoaded) return;
  try {
    const db = await getCacheDB();
    const all = await db.getAll('optimisticQueue');
    const now = Date.now();
    optimisticQueue = all.filter(item => now - item.timestamp < OPTIMISTIC_QUEUE_TTL_MS).slice(0, MAX_OPTIMISTIC_QUEUE_SIZE);
    queueLoaded = true;
  } catch (e) { __log.warn('Failed to load optimistic queue', e); optimisticQueue = []; }
}

async function persistOptimisticQueue() {
  try {
    const db = await getCacheDB();
    const tx = db.transaction('optimisticQueue', 'readwrite');
    await tx.store.clear();
    for (const item of optimisticQueue) {
      await tx.store.add(item);
    }
    await tx.done;
  } catch (e) { __log.warn('Failed to persist queue', e); }
}

async function _addOptimisticAction(action, postId, userId, metadata = {}) {
  await loadOptimisticQueue();
  const item = {
    id: `${userId}_${action}_${postId}_${Date.now()}_${Math.random().toString(36)}`,
    action,
    postId,
    userId,
    timestamp: Date.now(),
    ...metadata,
  };
  optimisticQueue.push(item);
  if (optimisticQueue.length > MAX_OPTIMISTIC_QUEUE_SIZE) optimisticQueue.shift();
  await persistOptimisticQueue();
  processOptimisticQueue(userId);
}

async function processOptimisticQueue(userId) {
  if (isProcessingQueue || !userId) return;
  isProcessingQueue = true;
  let changed = false;
  for (let i = 0; i < optimisticQueue.length; i++) {
    const item = optimisticQueue[i];
    if (item.userId !== userId) continue;
    try {
      if (item.action === 'like') {
        await feedService.likePost?.(item.postId, userId);
      } else if (item.action === 'unlike') {
        await feedService.unlikePost?.(item.postId, userId);
      } else if (item.action === 'save') {
        await feedService.savePost?.(item.postId, userId);
      } else if (item.action === 'unsave') {
        await feedService.unsavePost?.(item.postId, userId);
      }
      optimisticQueue.splice(i, 1);
      i--;
      changed = true;
    } catch (err) {
      // Kept in the queue for the next drain, but a permanently failing action
      // (e.g. a rules denial) would otherwise retry forever in silence.
      __log.warn('[Home] queued action replay failed; will retry', { action: item.action, postId: item.postId, error: err?.message });
    }
  }
  if (changed) await persistOptimisticQueue();
  isProcessingQueue = false;
}

const feedReducer = (state, action) => {
  switch (action.type) {
    case 'SET_FEED': {
      const byId = {};
      const order = [];
      for (const post of action.payload) {
        byId[post.id] = post;
        order.push(post.id);
      }
      return { byId, order };
    }
    case 'APPEND_FEED': {
      const newById = { ...state.byId };
      const newOrder = [...state.order];
      for (const post of action.payload) {
        if (!newById[post.id]) {
          newById[post.id] = post;
          newOrder.push(post.id);
        }
      }
      if (newOrder.length > ACTIVE_FEED_LIMIT) {
        const overflowCount = newOrder.length - ACTIVE_FEED_LIMIT;
        const removed = newOrder.splice(0, overflowCount);
        for (const id of removed) delete newById[id];
      }
      return { byId: newById, order: newOrder };
    }
    case 'PREPEND_FEED': {
      const newById = { ...state.byId };
      const existingIds = new Set(state.order);
      // sort new posts before insertion
      const sortedNew = [...action.payload].sort((a, b) => {
        const aTime = a.createdAt?.getTime?.() || a.createdAt?.toDate?.()?.getTime() || 0;
        const bTime = b.createdAt?.getTime?.() || b.createdAt?.toDate?.()?.getTime() || 0;
        return bTime - aTime;
      });
      const uniqueNew = sortedNew.filter(p => !existingIds.has(p.id));
      const newOrder = [...uniqueNew.map(p => p.id), ...state.order];
      for (const post of uniqueNew) {
        if (!newById[post.id]) newById[post.id] = post;
      }
      if (newOrder.length > ACTIVE_FEED_LIMIT) {
        const removed = newOrder.splice(ACTIVE_FEED_LIMIT);
        for (const id of removed) delete newById[id];
      }
      return { byId: newById, order: newOrder };
    }
    case 'UPDATE_POST': {
      const { postId, updates } = action.payload;
      if (!state.byId[postId]) return state;
      return {
        byId: { ...state.byId, [postId]: { ...state.byId[postId], ...updates } },
        order: state.order,
      };
    }
    case 'ADJUST_POST_STAT': {
      const { postId, field, delta } = action.payload || {};
      const existing = state.byId[postId];
      if (!existing || !field || typeof delta !== 'number') return state;
      const currentVal = existing.stats?.[field] ?? 0;
      const nextVal = Math.max(0, currentVal + delta);
      return {
        byId: {
          ...state.byId,
          [postId]: {
            ...existing,
            stats: { ...(existing.stats || {}), [field]: nextVal },
          },
        },
        order: state.order,
      };
    }
    case 'REMOVE_POST': {
      const { postId, authorId } = action.payload || {};
      if (!postId && !authorId) return state;
      const newById = { ...state.byId };
      const newOrder = [];
      for (const id of state.order) {
        const item = newById[id];
        if (!item) continue;
        const removeMatch =
          (postId && id === postId) ||
          (authorId && (item.authorId === authorId || item.userId === authorId || item.ownerId === authorId));
        if (removeMatch) {
          delete newById[id];
        } else {
          newOrder.push(id);
        }
      }
      return { byId: newById, order: newOrder };
    }
    case 'REPLACE_POST_ID': {
      const { oldId, newId } = action.payload;
      if (!oldId || !newId || !state.byId[oldId]) return state;
      const byId = { ...state.byId };
      byId[newId] = { ...byId[oldId], id: newId };
      delete byId[oldId];
      return { byId, order: state.order.map(id => (id === oldId ? newId : id)) };
    }
    case 'CLEAR':
      return { byId: {}, order: [] };
    default:
      return state;
  }
};

class FeedSessionEngine {
  constructor() {
    this.history = []; // stores { postId, authorId, type, timestamp }
    this.creatorCounts = new Map();
    this.typeCounts = new Map();
    this.windowSize = DIVERSITY_WINDOW;
  }

  canAddPost(post) {
    const creatorCount = this.creatorCounts.get(post.authorId) || 0;
    if (creatorCount >= CREATOR_FREQUENCY_CAP) return false;
    const type = post.type || 'text';
    const typeCount = this.typeCounts.get(type) || 0;
    if (typeCount > Math.ceil(this.windowSize / 3)) return false;
    return true;
  }

  addPost(post) {
    this.history.push({
      postId: post.id,
      authorId: post.authorId,
      type: post.type || 'text',
      timestamp: Date.now(),
    });
    this.creatorCounts.set(post.authorId, (this.creatorCounts.get(post.authorId) || 0) + 1);
    const type = post.type || 'text';
    this.typeCounts.set(type, (this.typeCounts.get(type) || 0) + 1);
    if (this.history.length > this.windowSize) {
      const removed = this.history.shift();
      this.creatorCounts.set(removed.authorId, (this.creatorCounts.get(removed.authorId) || 0) - 1);
      this.typeCounts.set(removed.type, (this.typeCounts.get(removed.type) || 0) - 1);
    }
  }

  reset() {
    this.history = [];
    this.creatorCounts.clear();
    this.typeCounts.clear();
  }
}

function hydratePost(post) {
  // Honest identity: a missing name renders a neutral label, never the
  // invented person "Arvdoul User"; a missing handle stays empty so the card
  // omits the `@handle` rather than showing a synthetic `user_<uid>`.
  const authorId = post.authorId || post.userId || '';
  const authorName = resolveActorName([post.authorName, post.authorUsername], authorId);
  const hydrated = {
    ...post,
    authorName,
    authorUsername: deriveHandle(post.authorUsername) || '',
    authorPhoto: getSafeAvatarUrl(post.authorPhoto, authorName, authorId),
    content: post.content || '',
    media: post.media || [],
    // Absent stats stay absent (the card renders '—'), never a fabricated
    // measured { likes: 0, comments: 0, shares: 0 }.
    stats: post.stats ? { ...post.stats } : {},
    // A post with no createdAt has an unknown posting time; leave it null so the
    // card omits the label rather than defaulting to "now" (a fabricated "just
    // now" on every post that lost its timestamp).
    createdAt: post.createdAt?.toDate?.() || post.createdAt || null,
    // No consumer reads a fabricated { score: 0, reason: 'algorithm' } — an
    // absent ranking is left absent.
    rankingMetadata: post.rankingMetadata ?? null,
  };
  countersManager.hydrateFromCache({
    items: [hydrated],
    collection: 'posts',
    fields: ['likes', 'comments', 'shares', 'saves', 'gifts', 'giftValue', 'views'],
    scope: 'stats',
  });
  return hydrated;
}

function isPostVisibleForFeed(post, viewerUid, hiddenIds = null, options = {}) {
  if (!post || typeof post !== 'object' || !post.id) return false;
  if (post.isDeleted === true) return false;
  if (isPostExpired(post)) return false;
  if (post.status && post.status !== 'published') return false;
  if (post.visibility === 'community') return false;
  const authorId = post.authorId || post.userId;
  if (!authorId) return false;
  if (hiddenIds?.has?.(authorId)) return false;
  const allowPrivateFollowed = Boolean(
    options?.allowPrivateFollowed ||
    post._source === 'following' ||
    post._source === 'friends' ||
    options?.followedAuthorIds?.has?.(authorId)
  );
  if (post.authorIsPrivate === true && authorId !== viewerUid && !allowPrivateFollowed) return false;
  if (post.visibility && !['public', 'followers', 'friends'].includes(post.visibility) && authorId !== viewerUid) {
    return false;
  }
  if ((post.visibility === 'followers' || post.visibility === 'friends') && authorId !== viewerUid && !allowPrivateFollowed) {
    return false;
  }
  return isSafeFeedItem(post);
}

class MediaPreloader {
  constructor() {
    this.loadedUrls = new Map();
    this.preloadLinks = new Set();
    this.imageCount = 0;
    this.videoCount = 0;
  }

  resetBatchCounters() {
    this.imageCount = 0;
    this.videoCount = 0;
  }

  preload(post) {
    if (!post) return;
    const media = post.media || [];
    for (const m of media) {
      if (!m.url) continue;
      if (this.loadedUrls.has(m.url)) continue;
      if (m.type === 'video') {
        if (this.videoCount >= MAX_PRELOAD_VIDEOS) continue;
        const link = document.createElement('link');
        link.rel = 'preload';
        link.as = 'video';
        link.href = m.url;
        document.head.appendChild(link);
        this.preloadLinks.add(link);
        this.loadedUrls.set(m.url, Date.now());
        this.videoCount++;
        setTimeout(() => {
          if (link.parentNode) link.parentNode.removeChild(link);
          this.preloadLinks.delete(link);
        }, 30000);
      } else if (m.type === 'image') {
        if (this.imageCount >= MAX_PRELOAD_IMAGES) continue;
        const img = new Image();
        img.src = m.url;
        this.loadedUrls.set(m.url, Date.now());
        this.imageCount++;
      }
    }
    this._evictIfNeeded();
  }

  preloadNext(feed, currentIndex) {
    this.resetBatchCounters();
    const nextPost = feed[currentIndex + 1];
    if (nextPost) this.preload(nextPost);
    const nextNext = feed[currentIndex + 2];
    if (nextNext) this.preload(nextNext);
  }

  _evictIfNeeded() {
    if (this.loadedUrls.size <= MAX_TRACKED_MEDIA) return;
    const sorted = Array.from(this.loadedUrls.entries()).sort((a, b) => a[1] - b[1]);
    const toEvict = sorted.slice(0, this.loadedUrls.size - MAX_TRACKED_MEDIA);
    for (const [url] of toEvict) this.loadedUrls.delete(url);
  }

  clear() {
    for (const link of this.preloadLinks) {
      if (link.parentNode) link.parentNode.removeChild(link);
    }
    this.preloadLinks.clear();
    this.loadedUrls.clear();
    this.imageCount = 0;
    this.videoCount = 0;
  }
}

// Feed-load timing already existed but only reached `console.log`, so the numbers
// were unreadable in production. `report()` pushes them to `metricsService`
// (recordHistogram), which the admin metrics surface exports; the local copy is
// reset afterwards so a second feed load does not reuse stale timestamps.
class FeedTelemetry {
  constructor() {
    this.metrics = { feedLoadStart: 0, feedLoadEnd: 0, firstPostRender: 0 };
  }
  startFeedLoad() { this.metrics.feedLoadStart = performance.now(); }
  endFeedLoad() { this.metrics.feedLoadEnd = performance.now(); }
  recordFirstPost() { this.metrics.firstPostRender = performance.now(); }
  report() {
    const { feedLoadStart, feedLoadEnd, firstPostRender } = this.metrics;
    this.metrics = { feedLoadStart: 0, feedLoadEnd: 0, firstPostRender: 0 };
    if (!feedLoadStart) return;
    if (feedLoadEnd >= feedLoadStart) {
      metricsService.recordHistogram('feed_ms_to_loaded', Math.round(feedLoadEnd - feedLoadStart));
    }
    if (firstPostRender >= feedLoadStart) {
      metricsService.recordHistogram('feed_ms_to_first_post', Math.round(firstPostRender - feedLoadStart));
    }
  }
}

const VisibilityContext = createContext({
  register: () => {},
  unregister: () => {},
});

function VisibilityProvider({ children, root }) {
  const callbacksRef = useRef(new Map());
  const observerRef = useRef(null);
  const visibilityTimers = useRef(new Map());
  const pendingRegistrations = useRef([]);

  useEffect(() => {
    // disconnect old observer before creating new one
    if (observerRef.current) {
      observerRef.current.disconnect();
      observerRef.current = null;
    }
    if (!root) return; // ✅ correct: null = not ready

    observerRef.current = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const cb = callbacksRef.current.get(entry.target);
          if (!cb) return;
          if (entry.isIntersecting) {
            if (visibilityTimers.current.has(entry.target)) return;
            const timer = setTimeout(() => {
              cb(true);
              visibilityTimers.current.delete(entry.target);
            }, VISIBILITY_HYSTERESIS_MS);
            visibilityTimers.current.set(entry.target, timer);
          } else {
            const timer = visibilityTimers.current.get(entry.target);
            if (timer) {
              clearTimeout(timer);
              visibilityTimers.current.delete(entry.target);
            }
            cb(false);
          }
        });
      },
      { threshold: OBSERVER_THRESHOLD, root, rootMargin: '200px' }
    );

    for (const [el, cb] of pendingRegistrations.current) {
      callbacksRef.current.set(el, cb);
      observerRef.current.observe(el);
    }
    pendingRegistrations.current = [];

    return () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
    };
  }, [root]);

  const register = useCallback((element, callback) => {
    if (!element) return;
    if (observerRef.current) {
      callbacksRef.current.set(element, callback);
      observerRef.current.observe(element);
    } else {
      pendingRegistrations.current.push([element, callback]);
    }
  }, []);

  const unregister = useCallback((element) => {
    if (!element) return;
    const timer = visibilityTimers.current.get(element);
    if (timer) clearTimeout(timer);
    visibilityTimers.current.delete(element);
    if (observerRef.current) observerRef.current.unobserve(element);
    callbacksRef.current.delete(element);
    pendingRegistrations.current = pendingRegistrations.current.filter(([el]) => el !== element);
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      for (const [el] of callbacksRef.current.entries()) {
        if (!el.isConnected) {
          if (observerRef.current) observerRef.current.unobserve(el);
          callbacksRef.current.delete(el);
        }
      }
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  return (
    <VisibilityContext.Provider value={{ register, unregister }}>
      {children}
    </VisibilityContext.Provider>
  );
}

const MemoizedPostCard = React.memo(PostCard);

const PostWithTracking = React.memo(({
  post,
  currentUser,
  onOpenComments,
  onOpenOptions,
  onRetry,
  navigate,
  authorStanding,
  viewerState,
  initialFollowState,
  initialIsFollower,
  vibeRing,
  deferViewerHydration,
}) => {
  const { register, unregister } = useContext(VisibilityContext);
  const [isVisible, setIsVisible] = useState(false);
  const ref = useRef(null);
  const dwellStartRef = useRef(null);
  const dwellReportedRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const flushDwell = () => {
      if (!dwellStartRef.current || dwellReportedRef.current) return;
      const elapsedSec = (Date.now() - dwellStartRef.current) / 1000;
      dwellStartRef.current = null;
      if (elapsedSec >= 2.5 && currentUser?.uid && post?.id) {
        dwellReportedRef.current = true;
        const signal = elapsedSec >= 12 ? 'watch_complete' : 'dwell';
        feedService.updateUserInterestVector?.(currentUser.uid, post, signal)?.catch?.(() => {});
      }
    };
    const handleVisibility = (visible) => {
      if (visible) {
        if (!dwellStartRef.current && !dwellReportedRef.current) {
          dwellStartRef.current = Date.now();
        }
      } else {
        flushDwell();
      }
      setIsVisible(prev => (prev !== visible ? visible : prev));
    };
    register(el, handleVisibility);
    return () => {
      flushDwell();
      unregister(el);
    };
  }, [register, unregister, currentUser?.uid, post]);

  return (
    <div ref={ref} id={`post-${post.id}`} className="w-full min-w-0">
      <ErrorBoundary
        fallback={<div className="text-[var(--arv-error)] p-4 text-center">Failed to load post</div>}
        onError={(error) => __log.error('[FeedCrash]', { postId: post.id, error: error.message })}
      >
        <MemoizedPostCard
          post={post}
          currentUser={currentUser}
          onOpenComments={onOpenComments}
          onOpenOptions={onOpenOptions}
          onRetry={onRetry}
          navigate={navigate}
          isVisible={isVisible}
          authorStanding={authorStanding}
          viewerState={viewerState}
          initialFollowState={initialFollowState}
          initialIsFollower={initialIsFollower}
          vibeRing={vibeRing}
          deferViewerHydration={deferViewerHydration}
        />
      </ErrorBoundary>
    </div>
  );
});

const FeedLoadingBanner = ({ isDark }) => (
  <div className="h-full overflow-y-auto">
    <TopAppLoadingBanner isAnimating={true} label="Loading feed..." />
    <FeedSkeleton isDark={isDark} />
  </div>
);

const HomeVirtuosoHeader = React.memo(({ context }) => {
  if (!context) return null;
  const {
    tuning,
    activeCategoryObj,
    isFilterShelfOpen,
    setIsFilterShelfOpen,
    userCoins,
    navigate,
    FEED_CATEGORIES,
    activeFeedTab,
    setActiveFeedTab,
    onRefresh,
    refreshBusy,
  } = context;

  return (
    <div className="pt-2 pb-2 space-y-2">
      {/* Compact Collapsible Filter & Monetization Control Bar */}
      <div className="px-4">
        <div className="arv-glass-c flex items-center justify-between gap-2 p-1.5 rounded-2xl">
          {/* Active Tab Indicator & Arrow Toggle Button */}
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setIsFilterShelfOpen(prev => !prev);
            }}
            className="min-h-[44px] flex items-center gap-2 px-3.5 py-2 rounded-xl bg-arvdoul-purple/10 dark:bg-arvdoul-purple/20 border border-arvdoul-purple/30 text-[var(--arv-brand-violet)] font-bold text-xs transition-all hover:border-arvdoul-purple/50 cursor-pointer"
          >
            <span className="truncate max-w-[130px]">{activeCategoryObj.label}</span>
            <motion.span
              animate={{ rotate: isFilterShelfOpen ? 180 : 0 }}
              transition={{ duration: tuning.enableComplexMotion ? 0.2 : 0 }}
              className="text-[var(--arv-brand-violet)]"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </motion.span>
          </button>

          {/* Quick actions: refresh + coins live beside the feed selector, not
              floating over the first post. */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onRefresh?.();
              }}
              disabled={refreshBusy}
              aria-label="Refresh feed"
              title="Refresh feed"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] border border-arv-line text-arv-ink-secondary transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <RefreshCw className={cn('w-4 h-4', refreshBusy && tuning.enableComplexMotion && 'animate-spin')} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                navigate('/coins');
              }}
              className="min-h-[44px] flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] text-xs font-bold tabular-nums transition-colors cursor-pointer"
              title="Arvdoul Golden Coins Balance"
            >
              <Coins className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
              <span>{userCoins === null ? '—' : userCoins.toLocaleString()}</span>
            </button>
          </div>
        </div>

        {/* Collapsible Categories Shelf (Animated) */}
        <AnimatePresence>
          {isFilterShelfOpen && (
            <motion.div
              key="feed-filter-shelf"
              initial={tuning.enableComplexMotion ? { opacity: 0, height: 0, y: -6 } : false}
              animate={{ opacity: 1, height: 'auto', y: 0 }}
              exit={tuning.enableComplexMotion ? { opacity: 0, height: 0, y: -6 } : { opacity: 1 }}
              transition={{ duration: tuning.enableComplexMotion ? 0.22 : 0, ease: 'easeOut' }}
              className="overflow-hidden mt-2"
            >
              <div className="arv-glass-c p-3 rounded-2xl space-y-2">
                <div className="flex items-center justify-between pb-1 border-b border-arv-line">
                  <span className="text-[11px] font-semibold text-arv-ink-muted">
                    Select Feed View
                  </span>
                  <button
                    type="button"
                    aria-label="Close feed view selector"
                    onClick={() => setIsFilterShelfOpen(false)}
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center text-arv-ink-muted hover:text-arv-ink rounded-xl cursor-pointer transition-colors"
                  >
                    <ChevronUp className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {FEED_CATEGORIES.map((cat) => {
                    const isSelected = activeFeedTab === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          if (cat.action) {
                            cat.action();
                          } else {
                            setActiveFeedTab(cat.id);
                          }
                          setIsFilterShelfOpen(false);
                        }}
                        className={cn(
                          "min-h-[44px] flex flex-col items-start justify-center p-2.5 rounded-xl text-left transition-all cursor-pointer",
                          isSelected
                            ? "bg-arvdoul-gradient text-onmedia shadow-md"
                            : "bg-arv-surface-inset border border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                        )}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span className="text-xs font-bold">{cat.label}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-onmedia" />}
                        </div>
                        <span className={cn(
                          "text-[10px] mt-0.5 line-clamp-1",
                          isSelected ? "text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]" : "text-arv-ink-muted"
                        )}>
                          {cat.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});

const HomeVirtuosoFooter = React.memo(({ context }) => {
  if (!context) return null;
  if (context.status === STATUS.ERROR && context.hasFeed) {
    return (
      <div className="flex flex-col items-center gap-2 py-6 px-4 text-center">
        <p className="text-xs font-medium text-arv-ink-muted">
          Could not load more posts
        </p>
        {typeof context.onRetryMore === 'function' && (
          <button
            type="button"
            onClick={context.onRetryMore}
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold text-onmedia bg-arvdoul-gradient shadow-sm hover:opacity-95 transition-opacity inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Tap to retry</span>
          </button>
        )}
      </div>
    );
  }
  if (context.status === STATUS.LOADING_MORE || context.status === STATUS.PRELOADING) {
    return (
      <div className="flex items-center justify-center gap-2 py-6">
        <LoadingSpinner size="md" color="purple" />
        <span className="text-xs font-medium text-arv-ink-muted">
          Loading more posts...
        </span>
      </div>
    );
  }
  if (context.hasMore) {
    return (
      <div className="flex justify-center py-6 px-4">
        <button
          type="button"
          onClick={context.onLoadMore}
          className="min-h-[44px] px-5 py-2.5 rounded-2xl text-xs font-semibold text-[var(--arv-brand-violet)] bg-[var(--arv-surface-selected)] hover:bg-[var(--arv-surface-hover)] border border-arv-line-strong transition-colors inline-flex items-center gap-2 cursor-pointer"
        >
          <ChevronDown className="w-4 h-4" aria-hidden="true" />
          <span>Load more posts</span>
        </button>
      </div>
    );
  }
  if (context.isTrulyIdle && !context.hasMore) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 px-4 text-center">
        <p className="text-arv-ink-secondary text-sm font-medium">
          You're all caught up
        </p>
        {typeof context.onRefresh === 'function' && (
          <button
            type="button"
            onClick={context.onRefresh}
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold text-[var(--arv-brand-violet)] bg-[var(--arv-surface-selected)] hover:bg-[var(--arv-surface-hover)] transition-colors inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Check for newer posts</span>
          </button>
        )}
      </div>
    );
  }
  return null;
});

const HOME_VIRTUOSO_COMPONENTS = {
  Header: HomeVirtuosoHeader,
  Footer: HomeVirtuosoFooter,
};

// The feed owns its Virtuoso scroller, so the shell's scroll restoration cannot
// see it. Keep one offset per history entry across Home unmounts.
const HOME_SCROLL_POSITIONS = new Map();

export default function HomeScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { user, isAuthenticated, loading: authLoading, authInitialized } = useAuth();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const theme = isDark ? 'dark' : 'light';
  const deviceTier = useMemo(() => getDevicePerformanceTier(), []);
  // Adaptive tuning (Lite Mode / low-end device) - the canonical device heuristics
  // module owns the thresholds; re-read when the preference changes at runtime.
  const [tuning, setTuning] = useState(() => getAdaptiveTuning());
  useEffect(() => {
    const refresh = () => setTuning(getAdaptiveTuning());
    window.addEventListener('arvdoul-litemode-change', refresh);
    return () => window.removeEventListener('arvdoul-litemode-change', refresh);
  }, []);

  // Consolidated runtime refs (single source of truth)
  const feedRuntimeRef = useRef({
    feed: [],
    seenIds: new Set(),
    insertedIds: new Set(),
    blockedIds: new Set(),
  });

  const initialCacheUid = useMemo(() => {
    try {
      return user?.uid || localStorage.getItem('arvdoul_uid') || localStorage.getItem('uid') || null;
    } catch {
      return user?.uid || null;
    }
  }, [user?.uid]);

  const [searchParams] = useSearchParams();
  const requestedFeedTab = searchParams.get('tab');
  const isKnownFeedTab = (tab) => ['foryou', 'following', 'discover', 'trending', 'media'].includes(tab);
  const [activeFeedTab, setActiveFeedTab] = useState(() => (isKnownFeedTab(requestedFeedTab) ? requestedFeedTab : 'foryou'));

  useEffect(() => {
    if (isKnownFeedTab(requestedFeedTab)) setActiveFeedTab(requestedFeedTab);
  }, [requestedFeedTab]);

  const [feedState, dispatchFeed] = useReducer(feedReducer, initialCacheUid, (uidSeed) => {
    const warm = uidSeed ? readWarmFeed(uidSeed, 'foryou') : null;
    if (!Array.isArray(warm) || warm.length === 0) return { byId: {}, order: [] };
    const byId = {};
    const order = [];
    for (const p of warm) {
      if (!isPostVisibleForFeed(p, uidSeed)) continue;
      byId[p.id] = hydratePost(p);
      order.push(p.id);
    }
    return { byId, order };
  });
  const feed = useMemo(() => feedState.order.map(id => feedState.byId[id]), [feedState.order, feedState.byId]);
  // Resolve each visible author's verified/creator/premium standing in one
  // bounded batch so PostCard can render real badges instead of the dead
  // `post.authorLevel`/`post.isVerified` reads.
  const authorStanding = useAuthorStanding(feed);
  const { viewerStatesByPostId, followStateByAuthorId, isFollowerByAuthorId, vibeRingByAuthorId, hydrating: feedHydrationPending } = useFeedCardHydration(feed, user?.uid || null);
  const feedRef = useRef([]);
  useEffect(() => { feedRef.current = feed; }, [feed]);
  useEffect(() => { feedRuntimeRef.current.feed = feed; }, [feed]);
  useEffect(() => {
    feedRuntimeRef.current.seenIds = new Set(feedState.order);
  }, [feedState.order]);

  const [status, setStatus] = useState(() => (feedState.order.length > 0 ? STATUS.SUCCESS : STATUS.LOADING));
  const [error, setError] = useState(null);
  const [fallbackMode, setFallbackMode] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const hasMoreRef = useRef(false);
  useEffect(() => { hasMoreRef.current = hasMore; }, [hasMore]);
  const [initialNetworkSyncDone, setInitialNetworkSyncDone] = useState(false);
  const nextCursorRef = useRef(null);
  const feedLiveErrorShownRef = useRef(false);

  const preloadLockRef = useRef(false);
  const preloadPromiseRef = useRef(null);
  const idleCallbackIdRef = useRef(null);
  const activeRequestKeyRef = useRef(null);
  const pendingRequestPromisesRef = useRef(new Map());

  const abortControllerRef = useRef(null);
  const requestIdRef = useRef(0);
  const sessionIdRef = useRef(Date.now()); // ✅ session token for stale guards
  const isLoadingRef = useRef(false);
  const retryCountRef = useRef(0);
  const mountedRef = useRef(true);
  const loadMoreLockRef = useRef(false);
  const emptyAdvanceCountRef = useRef(0);
  const safetyTimeoutRef = useRef(null);
  const retryTimersRef = useRef([]);
  const cacheWriteDebounceRef = useRef(null);

  const unsubscribeRef = useRef(null);
  const [newPostsCount, setNewPostsCount] = useState(0);
  const pendingNewPostIdsRef = useRef([]);
  const pendingNewPostsMapRef = useRef(new Map());
  const flushTimerRef = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.dispatchEvent(new CustomEvent('arvdoul:home_feed_new_posts', {
      detail: { count: newPostsCount },
    }));
    return undefined;
  }, [newPostsCount]);

  const [activePost, setActivePost] = useState(null);
  const [showComments, setShowComments] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const activePostRef = useRef(null);
  const showCommentsRef = useRef(false);
  const activeFeedTabRef = useRef(activeFeedTab);
  useEffect(() => { activePostRef.current = activePost; }, [activePost]);
  useEffect(() => { showCommentsRef.current = showComments; }, [showComments]);
  useEffect(() => { activeFeedTabRef.current = activeFeedTab; }, [activeFeedTab]);

  // Monetization & Categories State
  const [isFilterShelfOpen, setIsFilterShelfOpen] = useState(false);
  const [userCoins, setUserCoins] = useState(() => {
    try {
      const cached = localStorage.getItem(`arvdoul_coins_${user?.uid || 'guest'}`);
      if (cached === null || cached === '') return null;
      const parsed = Number(cached);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      return null;
    }
  });
  const FEED_CATEGORIES = useMemo(() => [
    { id: 'foryou', label: 'For You', desc: 'Recommended posts tailored to you' },
    { id: 'following', label: 'Following', desc: 'Posts exclusively from creators you follow' },
    { id: 'discover', label: 'Discover', desc: 'Explore trending voices and viral creators' },
    { id: 'trending', label: 'Trending', desc: 'Top momentum posts across Arvdoul' },
    { id: 'media', label: 'Media & Clips', desc: 'High-res photos and video sparks' },
    { id: 'spaces', label: 'Live Spaces', desc: 'Real-time live audio rooms and podcasts', action: () => navigate('/spaces') },
  ], [navigate]);

  const activeCategoryObj = useMemo(() => {
    return FEED_CATEGORIES.find(c => c.id === activeFeedTab) || FEED_CATEGORIES[0];
  }, [FEED_CATEGORIES, activeFeedTab]);

  // Coins balance sync with 5-minute client cache + live arvdoul:balance_updated listener
  useEffect(() => {
    if (!user?.uid) {
      setUserCoins(null);
      return undefined;
    }
    let isMounted = true;
    const fetchBalance = async ({ force = false } = {}) => {
      try {
        if (!force) {
          const cached = localStorage.getItem(`arvdoul_coins_${user.uid}`);
          const lastFetch = localStorage.getItem(`arvdoul_coins_ts_${user.uid}`);
          if (cached && lastFetch && (Date.now() - parseInt(lastFetch, 10) < 5 * 60 * 1000)) {
            setUserCoins(parseInt(cached, 10));
            return;
          }
        }
        const bal = await getBalance(user.uid);
        if (isMounted && typeof bal === 'number') {
          setUserCoins(bal);
          localStorage.setItem(`arvdoul_coins_${user.uid}`, String(bal));
          localStorage.setItem(`arvdoul_coins_ts_${user.uid}`, String(Date.now()));
        }
      } catch (err) {
        // Keep the last known balance, but record that it is stale.
        __log.warn('[Home] coin balance refresh failed; showing cached value', { error: err?.message });
      }
    };
    const onBalanceUpdated = (evt) => {
      const detail = evt?.detail;
      if (detail?.userId && detail.userId !== user.uid) return;
      if (typeof detail?.balance === 'number' && isMounted) {
        setUserCoins(detail.balance);
        try {
          localStorage.setItem(`arvdoul_coins_${user.uid}`, String(detail.balance));
          localStorage.setItem(`arvdoul_coins_ts_${user.uid}`, String(Date.now()));
        } catch (error) { logIgnored('src/screens/HomeScreen.jsx:1225')(error);
          /* ignore */
        }
        return;
      }
      fetchBalance({ force: true });
    };
    fetchBalance();
    window.addEventListener('arvdoul:balance_updated', onBalanceUpdated);
    return () => {
      isMounted = false;
      window.removeEventListener('arvdoul:balance_updated', onBalanceUpdated);
    };
  }, [user?.uid]);

  const virtuosoRef = useRef(null);
  const scrollerRef = useRef(null);
  // The scroller element is owned by Virtuoso, which mounts after the first
  // render. The visibility observer needs it as its IntersectionObserver root;
  // keeping it in state re-runs the provider effect once it is attached.
  const [scrollerRootEl, setScrollerRootEl] = useState(null);
  const scrollerReady = Boolean(scrollerRootEl);

  useEffect(() => {
    if (!scrollerRootEl) return undefined;
    const positions = HOME_SCROLL_POSITIONS;
    const key = location.key;
    let latest = scrollerRootEl.scrollTop || 0;
    const handleScroll = () => { latest = scrollerRootEl.scrollTop || 0; };
    scrollerRootEl.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      positions.set(key, latest);
      scrollerRootEl.removeEventListener('scroll', handleScroll);
    };
  }, [location.key, scrollerRootEl]);

  useEffect(() => {
    if (navigationType !== 'POP' || !scrollerRootEl) return undefined;
    const target = HOME_SCROLL_POSITIONS.get(location.key);
    if (!target || target <= 0) return undefined;
    let cancelled = false;
    let attempts = 0;
    let timer = null;
    const apply = () => {
      if (cancelled || !scrollerRootEl) return;
      scrollerRootEl.scrollTop = target;
      if (Math.abs(scrollerRootEl.scrollTop - target) > 1 && attempts < 12) {
        attempts += 1;
        timer = setTimeout(apply, 150);
      }
    };
    const frame = requestAnimationFrame(() => requestAnimationFrame(apply));
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [location.key, navigationType, scrollerRootEl]);

  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const onlineRefreshDebounceRef = useRef(null);

  // Blocked users cache (5 min TTL)
  const blockedCacheRef = useRef({ ids: new Set(), lastFetched: 0 });
  const BLOCKED_CACHE_TTL = 5 * 60 * 1000;

  // Session engine
  const sessionEngineRef = useRef(new FeedSessionEngine());
  const telemetryRef = useRef(new FeedTelemetry());
  const mediaPreloaderRef = useRef(new MediaPreloader());

  const statusRef = useRef(status);
  useEffect(() => { statusRef.current = status; }, [status]);

  // Helper: get blocked + muted author IDs with cache
  const getBlockedUserIds = useCallback(async () => {
    const now = Date.now();
    if (blockedCacheRef.current.lastFetched && (now - blockedCacheRef.current.lastFetched) < BLOCKED_CACHE_TTL) {
      return blockedCacheRef.current.ids;
    }
    try {
      // Single graph reader: `getHiddenAuthorIds` already unions blocked +
      // blocked_by + muted with an internal cache, avoiding duplicate queries.
      let ids;
      if (user?.uid) {
        try {
          const { getSocialGraphService } = await import('../services/socialGraphService.js');
          ids = await getSocialGraphService().getHiddenAuthorIds(user.uid);
        } catch (graphErr) {
          __log.warn('socialGraphService hidden author read failed, falling back:', graphErr?.message);
          const blockedRes = await userService.getBlockedUserIds?.(user.uid).catch(() => ({ ids: [] }));
          ids = new Set(blockedRes?.ids || []);
        }
      } else {
        ids = new Set();
      }
      if (!(ids instanceof Set)) ids = new Set(ids || []);
      blockedCacheRef.current = { ids, lastFetched: now };
      feedRuntimeRef.current.blockedIds = ids;
      return ids;
    } catch (e) {
      __log.warn('getBlockedUserIds failed:', e?.message);
      return new Set();
    }
  }, [user?.uid, BLOCKED_CACHE_TTL]);

  // Mount / true unmount lifecycle & Smart Auto-Cache Sweep
  useEffect(() => {
    const mediaPreloader = mediaPreloaderRef.current;
    mountedRef.current = true;
    telemetryRef.current.startFeedLoad();
    loadOptimisticQueue();
    const sweepIdleId = scheduleIdleTask(() => {
      sweepStaleWarmCaches({ currentUid: user?.uid || initialCacheUid || null });
      pruneExpiredFeedCache();
    });
    return () => {
      cancelIdleTask(sweepIdleId);
      mountedRef.current = false;
      if (safetyTimeoutRef.current) clearTimeout(safetyTimeoutRef.current);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (unsubscribeRef.current) unsubscribeRef.current();
      if (idleCallbackIdRef.current) cancelIdleTask(idleCallbackIdRef.current);
      if (onlineRefreshDebounceRef.current) clearTimeout(onlineRefreshDebounceRef.current);
      if (cacheWriteDebounceRef.current) clearTimeout(cacheWriteDebounceRef.current);
      mediaPreloader?.clear();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Restore & persist Virtuoso scroll position cleanly without toggling mountedRef
  useEffect(() => {
    if (!user?.uid || !scrollerReady) return undefined;
    let active = true;
    getScrollPosition(user.uid).then(scrollTop => {
      if (active && scrollTop && scrollerRef.current) {
        requestAnimationFrame(() => {
          if (scrollerRef.current) scrollerRef.current.scrollTop = scrollTop;
        });
      }
    });
    const uidToSave = user.uid;
    return () => {
      active = false;
      if (uidToSave && scrollerRef.current) {
        saveScrollPosition(uidToSave, scrollerRef.current.scrollTop);
      }
    };
  }, [user?.uid, scrollerReady]);

  // Cache shell (non-blocking, shows IDB cached posts immediately on cold localStorage)
  const idbHydratedUidRef = useRef(null);
  useEffect(() => {
    const cacheUid = initialCacheUid;
    if (!cacheUid || idbHydratedUidRef.current === cacheUid) return;
    idbHydratedUidRef.current = cacheUid;
    getCachedFeed(cacheUid).then(cached => {
      if (cached?.length && mountedRef.current && feedRef.current.length === 0) {
        const hydrated = cached
          .filter(p => isPostVisibleForFeed(p, cacheUid, blockedCacheRef.current.ids))
          .map(p => hydratePost(p));
        if (hydrated.length > 0) {
          dispatchFeed({ type: 'SET_FEED', payload: hydrated });
          setFallbackMode(true);
          setStatus(STATUS.SUCCESS);
          telemetryRef.current.endFeedLoad();
        }
      }
    });
  }, [initialCacheUid]);

  // Core loader with all fixes
  const loadFeed = useCallback(
    async (reset = false, skipCache = false, isPreload = false, silent = false) => {
      const effectiveUserId = user?.uid || localStorage.getItem('arvdoul_uid') || localStorage.getItem('uid') || 'guest_user';
      if (isLoadingRef.current && !isPreload && !reset) return;
      if (isPreload && (preloadLockRef.current || isLoadingRef.current)) return;

      const currentSession = sessionIdRef.current;
      const cursorKey = reset
        ? 'first'
        : (typeof nextCursorRef.current === 'string'
            ? nextCursorRef.current
            : JSON.stringify(nextCursorRef.current || null));
      const requestKey = `${activeFeedTab}-${reset}-${cursorKey}`;
      if (!reset && activeRequestKeyRef.current === requestKey) {
        const existingActive = pendingRequestPromisesRef.current.get(requestKey);
        if (existingActive) return existingActive;
      }
      const existingPromise = !reset ? pendingRequestPromisesRef.current.get(requestKey) : null;
      if (existingPromise) return existingPromise;

      if (reset) {
        for (const timer of retryTimersRef.current) clearTimeout(timer);
        retryTimersRef.current = [];
        if (abortControllerRef.current) abortControllerRef.current.abort();
        retryCountRef.current = 0;
        isLoadingRef.current = false;
        loadMoreLockRef.current = false;
        preloadLockRef.current = false;
        preloadPromiseRef.current = null;
        sessionEngineRef.current.reset();
        feedRuntimeRef.current.insertedIds.clear();
      }

      let acquiredLoadLock = false;
      let acquiredPreloadLock = false;
      if (!isPreload) {
        isLoadingRef.current = true;
        acquiredLoadLock = true;
      } else {
        preloadLockRef.current = true;
        acquiredPreloadLock = true;
      }

      const localAbortController = new AbortController();
      abortControllerRef.current = localAbortController;
      const signal = localAbortController.signal;
      const requestId = ++requestIdRef.current;

      if (!isPreload) {
        if (safetyTimeoutRef.current) clearTimeout(safetyTimeoutRef.current);
        safetyTimeoutRef.current = setTimeout(() => {
          if (!mountedRef.current || requestId !== requestIdRef.current) return;
          if (statusRef.current === STATUS.LOADING && feedRef.current.length === 0) {
            localAbortController.abort();
            setError('Loading timeout. Please check your connection.');
            setStatus(STATUS.ERROR);
            setFallbackMode(false);
            isLoadingRef.current = false;
          } else if (statusRef.current === STATUS.LOADING_MORE) {
            // A stalled next-page read must release the load lock and turn the
            // footer into the retry state instead of spinning forever.
            localAbortController.abort();
            setError('Loading more posts timed out. Tap to retry.');
            setStatus(STATUS.ERROR);
          }
        }, adaptiveTimeoutMs(SAFETY_TIMEOUT_MS));
      }

      if (reset) {
        setError(null);
        setFallbackMode(false);
        emptyAdvanceCountRef.current = 0;
        nextCursorRef.current = null;
        if (silent && feedRef.current.length > 0) {
          setStatus(STATUS.SUCCESS);
        } else {
          setStatus(feedRef.current.length > 0 ? STATUS.REFRESHING : STATUS.LOADING);
        }
      } else if (!isPreload && !reset) {
        setError(null);
        setStatus(STATUS.LOADING_MORE);
        loadMoreLockRef.current = true;
      } else if (isPreload && statusRef.current === STATUS.SUCCESS) {
        setStatus(STATUS.PRELOADING);
      }

      const promise = (async () => {
        try {
          const [result, blockedIds] = await Promise.all([
            feedService.getSmartFeed(effectiveUserId, {
              limit: tuning.feedPageSize,
              lastDoc: reset ? null : nextCursorRef.current,
              forceRefresh: skipCache,
              feedType: activeFeedTab,
              signal,
            }),
            getBlockedUserIds(),
          ]);

          // Session guard
          if (currentSession !== sessionIdRef.current || requestId !== requestIdRef.current || signal.aborted || !mountedRef.current) return null;

          let newPosts = Array.isArray(result.feed) ? result.feed : [];
          newPosts = newPosts.map(p => hydratePost(p));
          newPosts = newPosts.filter((p) => {
            const aid = p.authorId || p.userId;
            const allowPrivateFollowed = activeFeedTab === 'following' || activeFeedTab === 'friends' || p._source === 'following' || p._source === 'friends';
            if (!aid || blockedIds.has(aid) || !isPostVisibleForFeed(p, effectiveUserId, blockedIds, { allowPrivateFollowed })) {
              return false;
            }
            if (!reset && feedRuntimeRef.current.seenIds.has(p.id)) {
              return false;
            }
            return true;
          });

          // Preserve diversity ordering at the head of the page without dropping
          // valid overflow posts returned by feedService.
          const diverse = [];
          const overflow = [];
          for (const post of newPosts) {
            if (sessionEngineRef.current.canAddPost(post)) {
              diverse.push(post);
              sessionEngineRef.current.addPost(post);
            } else {
              overflow.push(post);
            }
          }
          for (const post of overflow) {
            if (diverse.length >= Math.min(newPosts.length, tuning.feedPageSize)) break;
            diverse.push(post);
          }
          newPosts = diverse;

          if (result.success) {
            setError(null);
            if (reset) {
              // Merge local posts (e.g. freshly published) at the very top of the feed
              let localPosts = [];
              try {
                const raw = localStorage.getItem(LOCAL_POSTS_KEY);
                if (raw) localPosts = JSON.parse(raw);
              } catch (e) {
                __log.warn('Local post cache read failed', e?.message);
              }
              if (Array.isArray(localPosts) && localPosts.length > 0) {
                const existingIds = new Set(newPosts.map(p => p.id));
                const freshLocal = localPosts
                  .filter(p => p && p.id && p.authorId === effectiveUserId && p.visibility !== 'community'
                    && !existingIds.has(p.id) && !blockedIds.has(p.authorId) && isSafeFeedItem(p))
                  .map(p => hydratePost(p));
                newPosts = [...freshLocal, ...newPosts];
              }

              // Silent background sync must never wipe an already-populated feed
              // with an empty response and dump the reader onto an empty state.
              if (silent && newPosts.length === 0 && feedRef.current.length > 0) {
                if (!isPreload) setStatus(STATUS.SUCCESS);
                return result;
              }

              dispatchFeed({ type: 'SET_FEED', payload: newPosts });
              feedRuntimeRef.current.seenIds = new Set(newPosts.map(p => p.id));
              feedRuntimeRef.current.insertedIds.clear();
              newPosts.forEach(p => feedRuntimeRef.current.insertedIds.add(p.id));
              if (!skipCache && newPosts.length && effectiveUserId !== 'guest_user') {
                if (activeFeedTab === 'foryou') {
                  setCachedFeed(effectiveUserId, newPosts, 100);
                }
                writeWarmFeed(effectiveUserId, newPosts, activeFeedTab);
                sweepStaleWarmCaches({ currentUid: effectiveUserId });
              }
              if (effectiveUserId !== 'guest_user') {
                Promise.resolve(saveFeedSnapshot(effectiveUserId, newPosts)).catch((snapErr) => {
                  __log.warn('Feed IDB snapshot write failed:', snapErr?.message);
                });
              }
              setFallbackMode(false);
            } else {
              if (newPosts.length > 0) {
                emptyAdvanceCountRef.current = 0;
                newPosts.forEach(p => feedRuntimeRef.current.seenIds.add(p.id));
                dispatchFeed({ type: 'APPEND_FEED', payload: newPosts });
                if (!skipCache && effectiveUserId !== 'guest_user' && feedRef.current.length + newPosts.length > ACTIVE_FEED_LIMIT) {
                  if (cacheWriteDebounceRef.current) clearTimeout(cacheWriteDebounceRef.current);
                  cacheWriteDebounceRef.current = setTimeout(() => {
                    setCachedFeed(effectiveUserId, feedRef.current, WARM_FEED_LIMIT);
                  }, CACHE_WRITE_DEBOUNCE_MS);
                }
              }
            }
            // hasMore: prioritise nextCursor
            const more = result.hasMore === true && Boolean(result.nextCursor);
            hasMoreRef.current = more;
            setHasMore(more);
            setInitialNetworkSyncDone(true);
            nextCursorRef.current = result.nextCursor || (!reset ? nextCursorRef.current : null);
            if (!isPreload) setStatus(STATUS.SUCCESS);
            retryCountRef.current = 0;
            telemetryRef.current.endFeedLoad();
            if (!reset && newPosts.length === 0 && more && mountedRef.current && emptyAdvanceCountRef.current < 3) {
              emptyAdvanceCountRef.current += 1;
              setTimeout(() => {
                if (mountedRef.current && hasMoreRef.current && !isLoadingRef.current && !preloadLockRef.current) {
                  loadFeedRef.current?.(false, false, isPreload);
                }
              }, 30);
            }
            return result;
          } else {
            throw new Error(result.error || 'Failed to load feed');
          }
        } catch (err) {
          if (err.name === 'AbortError' || signal.aborted) return null;
          if (requestId !== requestIdRef.current || currentSession !== sessionIdRef.current) return null;
          if (!isPreload) {
            if (!isOnline) {
              const snapshot = effectiveUserId !== 'guest_user' ? await getFeedSnapshot(effectiveUserId) : null;
              const safeSnapshot = Array.isArray(snapshot)
                ? snapshot.filter(p => isPostVisibleForFeed(p, effectiveUserId, blockedCacheRef.current.ids, {
                    allowPrivateFollowed: activeFeedTab === 'following' || activeFeedTab === 'friends' || p?._source === 'following' || p?._source === 'friends',
                  }))
                : [];
              if (safeSnapshot.length && feedRef.current.length === 0) {
                const hydrated = safeSnapshot.map(p => hydratePost(p));
                dispatchFeed({ type: 'SET_FEED', payload: hydrated });
                setHasMore(false);
                setStatus(STATUS.SUCCESS);
                setFallbackMode(true);
                isLoadingRef.current = false;
                return null;
              }
              if (feedRef.current.length > 0) {
                setError(null);
                setStatus(STATUS.SUCCESS);
                setFallbackMode(true);
                toast.info('Showing your saved feed while offline.');
              } else {
                setError('You are offline and no cached feed is available.');
                setStatus(STATUS.ERROR);
                setFallbackMode(false);
              }
            } else if (retryCountRef.current < RETRY_MAX) {
              retryCountRef.current++;
              const delay = getRetryDelay(retryCountRef.current);
              const retryReset = reset;
              const retrySkip = skipCache;
              const timer = setTimeout(() => {
                if (mountedRef.current) loadFeedRef.current?.(retryReset, retrySkip);
              }, delay);
              retryTimersRef.current.push(timer);
              return null;
            } else if (feedRef.current.length > 0) {
              // A refresh failed, but the feed on screen is still valid. Do not
              // switch to the load-more footer: its retry fetches page 2, not
              // the refresh the viewer asked for.
              setError(null);
              setStatus(STATUS.SUCCESS);
              setFallbackMode(true);
              retryCountRef.current = 0;
              toast.error('Could not refresh the feed. Showing what you already have.');
            } else {
              setError(err.message || 'Something went wrong');
              setStatus(STATUS.ERROR);
              setFallbackMode(false);
              retryCountRef.current = 0;
            }
          }
          return null;
        } finally {
          pendingRequestPromisesRef.current.delete(requestKey);
          if (requestId === requestIdRef.current) {
            activeRequestKeyRef.current = null;
            if (!isPreload && safetyTimeoutRef.current) clearTimeout(safetyTimeoutRef.current);
            if (isPreload && statusRef.current === STATUS.PRELOADING) {
              setStatus(STATUS.SUCCESS);
            }
          }
          // A reset can start a newer request while this one is still
          // unwinding. Only the request that still owns the current id may
          // release the shared load/preload lock; otherwise the stale finally
          // clears the new request's lock and a duplicate page starts.
          if (acquiredLoadLock && requestId === requestIdRef.current) {
            isLoadingRef.current = false;
            loadMoreLockRef.current = false;
          }
          if (acquiredPreloadLock && requestId === requestIdRef.current) {
            preloadLockRef.current = false;
          }
        }
      })();

      // promise cleanup in .finally
      const wrappedPromise = promise.finally(() => {
        if (pendingRequestPromisesRef.current.get(requestKey) === wrappedPromise) {
          pendingRequestPromisesRef.current.delete(requestKey);
        }
        if (isPreload && preloadPromiseRef.current === wrappedPromise) {
          preloadPromiseRef.current = null;
        }
      });
      if (isPreload) {
        preloadPromiseRef.current = wrappedPromise;
      }
      pendingRequestPromisesRef.current.set(requestKey, wrappedPromise);
      activeRequestKeyRef.current = requestKey;
      return await wrappedPromise;
    },
    [user?.uid, isOnline, getBlockedUserIds, tuning.feedPageSize, activeFeedTab]
  );

  const loadFeedRef = useRef(loadFeed);
  loadFeedRef.current = loadFeed;

  // Predictive preload via Virtuoso rangeChanged (disabled in Lite Mode / Save-Data / poor network)
  const handleRangeChanged = useCallback((range) => {
    if (!virtuosoRef.current || !hasMore || preloadLockRef.current || isLoadingRef.current) return;
    const { endIndex } = range;
    const total = feed.length;
    if (total === 0) return;
    const nearEnd = total <= 4
      ? endIndex >= total - 1
      : endIndex >= total - PRELOAD_REMAINING_THRESHOLD;
    if (
      nearEnd &&
      !preloadLockRef.current &&
      !isLoadingRef.current &&
      !tuning.saveData &&
      tuning.networkQuality !== 'poor'
    ) {
      if (idleCallbackIdRef.current) cancelIdleTask(idleCallbackIdRef.current);
      idleCallbackIdRef.current = scheduleIdleTask(() => {
        loadFeedRef.current?.(false, false, true);
      }, 180);
    }
    if (!tuning.isLiteMode && !tuning.saveData && endIndex < total - 1) {
      mediaPreloaderRef.current.preloadNext(feed, endIndex);
    }
  }, [hasMore, feed, tuning.isLiteMode, tuning.saveData, tuning.networkQuality]);

  // A first page that does not fill the viewport never fires `rangeChanged`
  // near its end, so the user could hit the bottom before the next page even
  // started loading. Warm one page in the background as soon as the first page
  // is short.
  useEffect(() => {
    if (!hasMore || status !== STATUS.SUCCESS || feed.length === 0) return undefined;
    if (feed.length >= Math.min(6, tuning.feedPageSize)) return undefined;
    if (isLoadingRef.current || preloadLockRef.current || tuning.saveData || tuning.networkQuality === 'poor') return undefined;
    const timer = setTimeout(() => {
      if (mountedRef.current) loadFeedRef.current?.(false, false, true);
    }, 500);
    return () => clearTimeout(timer);
  }, [hasMore, feed.length, status, tuning.feedPageSize, tuning.saveData, tuning.networkQuality]);

  // Realtime updates with separate insertedIds tracking
  useEffect(() => {
    if (!user?.uid || !isOnline) return;
    if (unsubscribeRef.current) unsubscribeRef.current();
    feedLiveErrorShownRef.current = false;

    const unsub = feedService.subscribeToFeedUpdates(user.uid, (event) => {
      if (!mountedRef.current) return;
      if (event.type === 'error') {
        if (!feedLiveErrorShownRef.current) {
          feedLiveErrorShownRef.current = true;
          toast.error('Live feed updates are paused. Pull to refresh.');
        }
        return;
      }
      if (event.type === 'feed_updated' && event.feed?.length) {
        const uniqueNew = event.feed.filter((p) => (
          !feedRuntimeRef.current.insertedIds.has(p.id)
          && !feedRuntimeRef.current.seenIds.has(p.id)
        ));
        if (uniqueNew.length === 0) return;
        const now = Date.now();
        for (const p of uniqueNew) {
          if (!pendingNewPostIdsRef.current.includes(p.id)) {
            pendingNewPostIdsRef.current.push(p.id);
            pendingNewPostsMapRef.current.set(p.id, { post: hydratePost(p), receivedAt: now });
          }
        }
        // evict stale
        const staleIds = [];
        for (const [id, { receivedAt }] of pendingNewPostsMapRef.current.entries()) {
          if (now - receivedAt > PENDING_POSTS_TTL_MS) staleIds.push(id);
        }
        for (const id of staleIds) {
          const idx = pendingNewPostIdsRef.current.indexOf(id);
          if (idx !== -1) pendingNewPostIdsRef.current.splice(idx, 1);
          pendingNewPostsMapRef.current.delete(id);
        }
        if (pendingNewPostIdsRef.current.length > MAX_PENDING_NEW_POSTS) {
          const overflow = pendingNewPostIdsRef.current.splice(0, pendingNewPostIdsRef.current.length - MAX_PENDING_NEW_POSTS);
          overflow.forEach(id => pendingNewPostsMapRef.current.delete(id));
        }
        if (!flushTimerRef.current) {
          flushTimerRef.current = setTimeout(() => {
            setNewPostsCount(pendingNewPostIdsRef.current.length);
            flushTimerRef.current = null;
          }, 500);
        }
      }
    }, { limit: 10 });
    unsubscribeRef.current = unsub;
    return () => {
      if (unsubscribeRef.current) unsubscribeRef.current();
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    };
  }, [user?.uid, isOnline]);

  const insertNewPosts = useCallback(() => {
    if (pendingNewPostIdsRef.current.length === 0) return;
    let newPosts = pendingNewPostIdsRef.current
      .map(id => pendingNewPostsMapRef.current.get(id)?.post)
      .filter(Boolean);
    // sort before insertion
    newPosts.sort((a, b) => {
      const aTime = a.createdAt?.getTime?.() || a.createdAt?.toDate?.()?.getTime() || 0;
      const bTime = b.createdAt?.getTime?.() || b.createdAt?.toDate?.()?.getTime() || 0;
      return bTime - aTime;
    });
    for (const p of newPosts) {
      feedRuntimeRef.current.insertedIds.add(p.id);
    }
    pendingNewPostIdsRef.current = [];
    pendingNewPostsMapRef.current.clear();
    setNewPostsCount(0);
    dispatchFeed({ type: 'PREPEND_FEED', payload: newPosts });
    triggerHaptic('light');
    toast.success(`${newPosts.length} new post(s) added`);
  }, []);

  const handleRefresh = useCallback(async () => {
    if (status === STATUS.REFRESHING) return;
    setStatus(STATUS.REFRESHING);
    triggerHaptic('medium');
    sessionIdRef.current = Date.now(); // invalidate ongoing requests
    await loadFeedRef.current?.(true, true);
  }, [status]);

  const handleEndReached = useCallback(async () => {
    if (!hasMoreRef.current && !preloadLockRef.current) return;
    if (isLoadingRef.current || loadMoreLockRef.current) return;
    if (preloadLockRef.current && preloadPromiseRef.current) {
      const beforeLen = feedRef.current.length;
      setStatus(STATUS.LOADING_MORE);
      try {
        await preloadPromiseRef.current;
      } catch (error) { logIgnored('src/screens/HomeScreen.jsx:1767')(error); /* fallback below */ }
      if (!mountedRef.current || !hasMoreRef.current || isLoadingRef.current || loadMoreLockRef.current) return;
      if (feedRef.current.length > beforeLen) {
        setStatus(STATUS.SUCCESS);
        return;
      }
    }
    loadFeedRef.current?.(false);
  }, []);

  const handleRetry = useCallback(() => {
    isLoadingRef.current = false;
    loadMoreLockRef.current = false;
    preloadLockRef.current = false;
    sessionIdRef.current = Date.now();
    setStatus(STATUS.LOADING);
    loadFeedRef.current?.(true, true);
  }, []);

  const handleRetryLoadMore = useCallback(() => {
    if (isLoadingRef.current) return;
    loadMoreLockRef.current = false;
    preloadLockRef.current = false;
    setError(null);
    retryCountRef.current = 0;
    setStatus(STATUS.LOADING_MORE);
    loadFeedRef.current?.(false, true);
  }, []);

  const hasFeed = feed.length > 0;
  const isInitialLoading = !hasFeed && status !== STATUS.SUCCESS && status !== STATUS.ERROR;
  const showEmptyState = !hasFeed && status === STATUS.SUCCESS && !error;
  const showErrorState = !hasFeed && !!error && !fallbackMode;
  const hasPendingRealtime = pendingNewPostIdsRef.current.length > 0;
  const hasPendingPreload = preloadLockRef.current;
  const isTrulyIdle = initialNetworkSyncDone && !hasMore && !isLoadingRef.current && feed.length > 0 && !hasPendingRealtime && !hasPendingPreload && status === STATUS.SUCCESS;

  // Native pull-to-refresh on the Virtuoso scroller. `handleRefresh` already
  // guards re-entry (status === REFRESHING) and shows its own toast.
  const { pull, isRefreshing, threshold } = usePullToRefresh({
    element: scrollerRootEl,
    onRefresh: handleRefresh,
    enabled: !isInitialLoading && status !== STATUS.LOADING,
  });

  // Listen for realtime locally published posts
  useEffect(() => {
    const handleNewPost = (e) => {
      const newPost = e.detail;
      if (newPost) {
        const hydrated = hydratePost(newPost);
        dispatchFeed({ type: 'PREPEND_FEED', payload: [hydrated] });
        setStatus(STATUS.SUCCESS);
        feedRuntimeRef.current.seenIds.add(hydrated.id);
        feedRuntimeRef.current.insertedIds.add(hydrated.id);
        try {
          virtuosoRef.current?.scrollToIndex({ index: 0, align: 'start', behavior: 'smooth' });
        } catch (error) { logIgnored('src/screens/HomeScreen.jsx:1824')(error);
          /* the list may not be measured yet; the item is still prepended */
        }
      }
    };
    window.addEventListener('arvdoul:new_post_published', handleNewPost);
    return () => window.removeEventListener('arvdoul:new_post_published', handleNewPost);
  }, []);

  // Smooth scroll-to-top when TopAppBar brand is tapped
  useEffect(() => {
    const handleScrollTop = () => {
      try {
        virtuosoRef.current?.scrollToIndex({ index: 0, align: 'start', behavior: 'smooth' });
      } catch {
        scrollerRootEl?.scrollTo?.({ top: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('arvdoul:scroll_top', handleScrollTop);
    return () => window.removeEventListener('arvdoul:scroll_top', handleScrollTop);
  }, [scrollerRootEl]);

  const persistTimerRef = useRef(null);
  const pendingFeedToPersistRef = useRef(null);
  useEffect(() => () => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
      const pending = pendingFeedToPersistRef.current;
      if (pending?.uid && Array.isArray(pending.feed)) {
        setCachedFeed(pending.uid, pending.feed);
        saveFeedSnapshot(pending.uid, pending.feed);
        writeWarmFeed(pending.uid, pending.feed, pending.tab);
      }
    }
  }, []);

  const persistFeedCaches = useCallback((nextFeed) => {
    const cacheUid = user?.uid || initialCacheUid;
    if (!cacheUid || cacheUid === 'guest_user' || !Array.isArray(nextFeed)) return;
    pendingFeedToPersistRef.current = { uid: cacheUid, feed: nextFeed, tab: activeFeedTabRef.current };
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      const pending = pendingFeedToPersistRef.current;
      if (!pending) return;
      pendingFeedToPersistRef.current = null;
      setCachedFeed(pending.uid, pending.feed);
      saveFeedSnapshot(pending.uid, pending.feed);
      writeWarmFeed(pending.uid, pending.feed, pending.tab);
    }, 250);
  }, [user?.uid, initialCacheUid]);

  const pendingDrawerCommentOpsRef = useRef(new Map());

  // Cross-surface live mutation & author-hidden sync (updates UI, IDB, warm cache & feedService)
  useEffect(() => {
    const cacheUid = user?.uid || initialCacheUid;

    const handlePostMutated = (e) => {
      const detail = e?.detail;
      if (!detail || !detail.postId) return;
      const { type, postId } = detail;

      if (type === 'deleted' || type === 'hidden') {
        dispatchFeed({ type: 'REMOVE_POST', payload: { postId } });
        setActivePost((prev) => (prev?.id === postId ? null : prev));
        removeWarmFeedPost(cacheUid, postId);
        feedService.removeCachedPost?.(postId);
        const nextList = feedRef.current.filter((p) => p && p.id !== postId);
        persistFeedCaches(nextList);
        return;
      }

      if (type === 'comment_added') {
        const pendingEntry = pendingDrawerCommentOpsRef.current.get(postId);
        if (pendingEntry && pendingEntry.added > 0 && Date.now() - pendingEntry.at < 30000) {
          pendingEntry.added -= 1;
          if (pendingEntry.added <= 0) pendingDrawerCommentOpsRef.current.delete(postId);
          return;
        }
      }

      const applyPatch = (post) => {
        if (!post) return post;
        const stats = { ...(post.stats || {}) };
        if (detail.action === 'gift' && detail.stats && typeof detail.stats === 'object') {
          return { ...post, stats: { ...stats, ...detail.stats } };
        }
        if (type === 'updated' && detail.updates) {
          return { ...post, ...detail.updates };
        }
        if (type === 'pinned_comment') {
          return { ...post, pinnedCommentId: detail.pinnedCommentId ?? null };
        }
        if (type === 'poll_voted' && detail.poll) {
          return {
            ...post,
            poll: { ...(post.poll || {}), ...detail.poll },
          };
        }
        if (type === 'shared') {
          return { ...post, stats: { ...stats, shares: (stats.shares ?? 0) + 1 } };
        }
        if (type === 'liked') {
          return { ...post, stats: { ...stats, likes: (stats.likes ?? 0) + 1 } };
        }
        if (type === 'unliked') {
          return { ...post, stats: { ...stats, likes: Math.max(0, (stats.likes ?? 1) - 1) } };
        }
        if (type === 'comment_added') {
          return { ...post, stats: { ...stats, comments: (stats.comments ?? 0) + 1 } };
        }
        if (type === 'comment_deleted') {
          return { ...post, stats: { ...stats, comments: Math.max(0, (stats.comments ?? 1) - 1) } };
        }
        return post;
      };

      const isDrawerHandlingComments =
        (type === 'comment_added' || type === 'comment_deleted') &&
        showCommentsRef.current &&
        activePostRef.current?.id === postId;

      if (!isDrawerHandlingComments) {
        if (detail.action === 'gift' && detail.stats && typeof detail.stats === 'object') {
          const existing = feedRef.current.find((p) => p.id === postId);
          dispatchFeed({
            type: 'UPDATE_POST',
            payload: { postId, updates: { stats: { ...(existing?.stats || {}), ...detail.stats } } },
          });
        } else if (type === 'updated' && detail.updates) {
          dispatchFeed({ type: 'UPDATE_POST', payload: { postId, updates: detail.updates } });
        } else if (type === 'pinned_comment') {
          dispatchFeed({ type: 'UPDATE_POST', payload: { postId, updates: { pinnedCommentId: detail.pinnedCommentId ?? null } } });
        } else if (type === 'poll_voted' && detail.poll) {
          const existing = feedRef.current.find((p) => p.id === postId);
          dispatchFeed({ type: 'UPDATE_POST', payload: { postId, updates: { poll: { ...(existing?.poll || {}), ...detail.poll } } } });
        } else if (type === 'shared') {
          dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId, field: 'shares', delta: 1 } });
        } else if (type === 'liked') {
          dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId, field: 'likes', delta: 1 } });
        } else if (type === 'unliked') {
          dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId, field: 'likes', delta: -1 } });
        } else if (type === 'comment_added') {
          dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId, field: 'comments', delta: 1 } });
        } else if (type === 'comment_deleted') {
          dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId, field: 'comments', delta: -1 } });
        }
        setActivePost((prev) => (prev && prev.id === postId ? applyPatch(prev) : prev));
      }

      if (!detail._warmPatched) {
        patchWarmFeedPost(cacheUid, postId, applyPatch);
      }
      feedService.patchCachedPost?.(postId, applyPatch);
      const patchedList = feedRef.current.map((p) => (p?.id === postId ? applyPatch(p) : p));
      persistFeedCaches(patchedList);
    };

    const handlePostStatsSynced = (e) => {
      const { postId, stats } = e?.detail || {};
      if (!postId || !stats || typeof stats !== 'object') return;
      const existing = feedRef.current.find((p) => p?.id === postId);
      if (!existing) return;
      const prevStats = existing.stats || {};
      const nextStats = { ...prevStats };
      let changed = false;
      for (const field of ['likes', 'comments', 'shares', 'saves', 'gifts', 'giftValue', 'views']) {
        const val = stats[field];
        if (typeof val === 'number' && Number.isFinite(val) && val >= 0 && prevStats[field] !== val) {
          nextStats[field] = val;
          changed = true;
        }
      }
      if (!changed) return;
      dispatchFeed({ type: 'UPDATE_POST', payload: { postId, updates: { stats: nextStats } } });
      patchWarmFeedPost(cacheUid, postId, (p) => ({
        ...p,
        stats: { ...(p.stats || {}), ...nextStats },
      }));
      feedService.patchCachedPost?.(postId, (p) => ({
        ...p,
        stats: { ...(p.stats || {}), ...nextStats },
      }));
      const updatedList = feedRef.current.map((p) => (p?.id === postId ? { ...p, stats: nextStats } : p));
      persistFeedCaches(updatedList);
    };

    const handleAuthorHidden = (e) => {
      const authorId = e?.detail?.authorId || e?.detail?.targetId;
      const action = e?.detail?.action;
      if (!authorId) return;
      if (action === 'unblock' || action === 'unmute') {
        blockedCacheRef.current = { ids: new Set(), lastFetched: 0 };
        feedRuntimeRef.current.blockedIds.delete(authorId);
        feedService.invalidateViewerFeed?.(user?.uid || cacheUid);
        return;
      }
      blockedCacheRef.current.ids.add(authorId);
      feedRuntimeRef.current.blockedIds.add(authorId);
      dispatchFeed({ type: 'REMOVE_POST', payload: { authorId } });
      setActivePost((prev) => (prev?.authorId === authorId ? null : prev));
      invalidateWarmFeedsForAuthor(cacheUid, authorId);
      feedService.removeCachedPost?.(null, authorId);
      feedService.invalidateViewerFeed?.(user?.uid || cacheUid);
      const nextList = feedRef.current.filter((p) => p && p.authorId !== authorId && p.userId !== authorId);
      persistFeedCaches(nextList);
    };

    window.addEventListener('arvdoul:post_mutated', handlePostMutated);
    window.addEventListener('arvdoul:post_stats_synced', handlePostStatsSynced);
    window.addEventListener('arvdoul:author_hidden', handleAuthorHidden);
    return () => {
      window.removeEventListener('arvdoul:post_mutated', handlePostMutated);
      window.removeEventListener('arvdoul:post_stats_synced', handlePostStatsSynced);
      window.removeEventListener('arvdoul:author_hidden', handleAuthorHidden);
    };
  }, [user?.uid, initialCacheUid, persistFeedCaches]);

  // Online/offline with debounced refresh. Connection banners are owned by the
  // global `OfflineIndicator` / `TopAppBar`; the screen only re-syncs the feed.
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      sweepStaleWarmCaches({ currentUid: user?.uid || initialCacheUid || null });
      pruneExpiredFeedCache();
      if (onlineRefreshDebounceRef.current) clearTimeout(onlineRefreshDebounceRef.current);
      onlineRefreshDebounceRef.current = setTimeout(() => {
        if (user?.uid) {
          sessionIdRef.current = Date.now();
          loadFeedRef.current?.(true, true, false, feedRef.current.length > 0);
          processOptimisticQueue(user.uid);
        }
      }, ONLINE_REFRESH_DEBOUNCE_MS);
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [user?.uid, initialCacheUid]);

  // Background refresh on app resume (60s cooldown)
  const lastResumeSyncRef = useRef(0);
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && user?.uid && authInitialized && !isLoadingRef.current) {
        const now = Date.now();
        if (now - lastResumeSyncRef.current < 60000) return;
        lastResumeSyncRef.current = now;
        sessionIdRef.current = now;
        loadFeedRef.current?.(true, true, false, feedRef.current.length > 0);
        processOptimisticQueue(user.uid);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [user?.uid, authInitialized]);

  // Tab switch reload (instantly swap to cached tab slice if warm, else show clean loading state)
  const prevTabRef = useRef(activeFeedTab);
  useEffect(() => {
    if (prevTabRef.current !== activeFeedTab) {
      prevTabRef.current = activeFeedTab;
      nextCursorRef.current = null;
      setHasMore(false);
      setInitialNetworkSyncDone(false);
      sessionEngineRef.current.reset();
      feedRuntimeRef.current.insertedIds.clear();
      let swappedWarm = false;
      if (initialCacheUid) {
        const warmTabPosts = readWarmFeed(initialCacheUid, activeFeedTab);
        const visibleWarm = Array.isArray(warmTabPosts)
          ? warmTabPosts.filter(p => isPostVisibleForFeed(p, initialCacheUid, blockedCacheRef.current.ids, {
              allowPrivateFollowed: activeFeedTab === 'following' || activeFeedTab === 'friends' || p?._source === 'following' || p?._source === 'friends',
            }))
          : [];
        if (visibleWarm.length > 0) {
          dispatchFeed({ type: 'SET_FEED', payload: visibleWarm.map(p => hydratePost(p)) });
          setStatus(STATUS.SUCCESS);
          swappedWarm = true;
        }
      }
      if (!swappedWarm) {
        dispatchFeed({ type: 'CLEAR' });
        setStatus(STATUS.LOADING);
      }
      if (authInitialized) {
        sessionIdRef.current = Date.now();
        loadFeedRef.current?.(true, false, false, swappedWarm);
      }
    }
  }, [activeFeedTab, user?.uid, initialCacheUid, authInitialized]);

  // Initial load & account switch isolation: immediately clear prior account feed state on uid change
  const initialSyncUidRef = useRef(null);
  useEffect(() => {
    const syncKey = user?.uid || (authInitialized ? '__anon__' : '__pending__');
    if (initialSyncUidRef.current === syncKey) return;
    if (!user?.uid && !authInitialized) return;
    const prevKey = initialSyncUidRef.current;
    initialSyncUidRef.current = syncKey;
    if (prevKey && prevKey !== syncKey) {
      blockedCacheRef.current = { ids: new Set(), lastFetched: 0 };
      feedRuntimeRef.current.blockedIds = new Set();
      feedRuntimeRef.current.insertedIds.clear();
      feedRuntimeRef.current.seenIds.clear();
      nextCursorRef.current = null;
      setHasMore(false);
      setInitialNetworkSyncDone(false);
      pendingNewPostIdsRef.current = [];
      pendingNewPostsMapRef.current.clear();
      setNewPostsCount(0);
      sessionEngineRef.current.reset();
      sessionIdRef.current = Date.now();
      const nextWarm = user?.uid ? readWarmFeed(user.uid, activeFeedTabRef.current) : null;
      const safeWarm = Array.isArray(nextWarm)
        ? nextWarm.filter(p => isPostVisibleForFeed(p, user?.uid, null, {
            allowPrivateFollowed: activeFeedTabRef.current === 'following' || activeFeedTabRef.current === 'friends' || p?._source === 'following' || p?._source === 'friends',
          })).map(p => hydratePost(p))
        : [];
      dispatchFeed(safeWarm.length > 0 ? { type: 'SET_FEED', payload: safeWarm } : { type: 'CLEAR' });
      setStatus(safeWarm.length > 0 ? STATUS.SUCCESS : STATUS.LOADING);
    }
    if (!isLoadingRef.current) {
      loadFeedRef.current?.(true, false, false, feedRef.current.length > 0);
    }
  }, [user?.uid, authInitialized]);

  // Record first post render
  useEffect(() => {
    if (feed.length > 0 && telemetryRef.current.metrics.firstPostRender === 0) {
      telemetryRef.current.recordFirstPost();
      telemetryRef.current.report();
    }
  }, [feed.length]);

  // Auth redirect
  useEffect(() => {
    if (!authLoading && !isAuthenticated) navigate('/login', { replace: true });
  }, [authLoading, isAuthenticated, navigate]);

  const openComments = useCallback((post) => { setActivePost(post); setShowComments(true); }, []);
  const openOptions = useCallback((post) => { setActivePost(post); setShowOptions(true); }, []);

  // Desktop discovery rail data (bounded one-shot reads, no listeners)
  const [topCreators, setTopCreators] = useState([]);
  const [liveSpaces, setLiveSpaces] = useState([]);
  const [discoveryLoaded, setDiscoveryLoaded] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1280) {
      return undefined;
    }
    let cancelled = false;
    let discoveryTimeout = null;
    const idleId = scheduleIdleTask(async () => {
      // Side-rail data is an enhancement, never a reason to leave a spinner
      // forever. A stalled service stops the skeleton after a bounded wait.
      discoveryTimeout = setTimeout(() => {
        if (!cancelled) setDiscoveryLoaded(true);
      }, 4000);
      try {
        const [{ getRankingService }, spacesMod] = await Promise.all([
          import('../services/rankingService.js'),
          import('../services/spacesService.js'),
        ]);
        const spacesSvc = spacesMod.spacesService || spacesMod.default;
        const [creatorsRes, spacesRes] = await Promise.allSettled([
          getRankingService().getCreatorRankings('engagement', 'month', 0, user?.uid ?? null),
          spacesSvc.getActiveSpaces('All', user?.uid ?? null),
        ]);
        if (cancelled) return;
        const creatorsList = creatorsRes.status === 'fulfilled'
          ? (Array.isArray(creatorsRes.value) ? creatorsRes.value : creatorsRes.value?.rankings || [])
          : [];
        const spacesList = spacesRes.status === 'fulfilled' && Array.isArray(spacesRes.value)
          ? spacesRes.value
          : [];
        setTopCreators(creatorsList.slice(0, 5));
        setLiveSpaces(spacesList.slice(0, 4));
      } catch (error) { logIgnored('src/screens/HomeScreen.jsx:2200')(error);
        // Non-fatal side rail failure
      } finally {
        if (discoveryTimeout) clearTimeout(discoveryTimeout);
        if (!cancelled) setDiscoveryLoaded(true);
      }
    }, 1200);
    return () => {
      cancelled = true;
      if (discoveryTimeout) clearTimeout(discoveryTimeout);
      cancelIdleTask(idleId);
    };
  }, [user?.uid]);

  if (authLoading && feed.length === 0) {
    return (
      <div className="arv-page flex h-full min-h-0 w-full max-w-6xl flex-col overflow-hidden px-4 py-6">
        <FeedLoadingBanner isDark={isDark} />
      </div>
    );
  }

  // Derived feed-state booleans are declared above `usePullToRefresh` so hooks read live values without TDZ.

  return (
    <VisibilityProvider root={scrollerRootEl}>
      <div className="arv-page mx-auto grid h-full min-h-0 w-full max-w-6xl overflow-hidden xl:grid-cols-[minmax(0,640px)_320px] xl:justify-center xl:gap-8">
        <div className="h-full min-h-0 w-full flex flex-col overflow-hidden max-w-2xl mx-auto xl:mx-0">
          {/* Banners */}
          <div className="relative flex-shrink-0 z-10">
            <AnimatePresence mode="wait">
              {status === STATUS.REFRESHING && (
                <motion.div
                  key="feed-refreshing-banner"
                  initial={{ opacity: 0, y: -20 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -20 }}
                  className="absolute top-0 left-1/2 -translate-x-1/2 z-50 bg-arvdoul-purple text-onmedia px-4 py-1 rounded-full text-xs shadow-lg flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3 animate-spin" /> Refreshing...
                </motion.div>
              )}
            </AnimatePresence>
            <AnimatePresence mode="wait">
              {newPostsCount > 0 && (
                <motion.button
                  key="feed-new-posts-banner"
                  type="button"
                  initial={{ opacity: 0, y: -20 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -20 }}
                  className="absolute top-12 left-1/2 -translate-x-1/2 z-50 min-h-[44px] cursor-pointer bg-arvdoul-gradient text-onmedia py-2 px-5 rounded-2xl text-xs font-semibold shadow-lg backdrop-blur-sm"
                  aria-live="polite"
                  aria-atomic="true"
                  onClick={insertNewPosts}
                >
                  {newPostsCount} new post{newPostsCount > 1 ? 's' : ''} – tap to refresh
                </motion.button>
              )}
            </AnimatePresence>
          </div>

          {/* Feed container */}
          <div className="relative flex-1 min-h-0 w-full">
            <PullToRefresh pull={pull} threshold={threshold} isRefreshing={isRefreshing} />
            {/* The Virtuoso header normally owns the feed selector. Empty,
                error and initial-loading states replace Virtuoso, so keep the
                selector visible above them instead of trapping the user. */}
            {!hasFeed && (
              <div className="shrink-0">
                <HomeVirtuosoHeader
                  context={{
                    tuning,
                    activeCategoryObj,
                    isFilterShelfOpen,
                    setIsFilterShelfOpen,
                    userCoins,
                    navigate,
                    FEED_CATEGORIES,
                    activeFeedTab,
                    setActiveFeedTab,
                    onRefresh: handleRefresh,
                    refreshBusy: status === STATUS.REFRESHING || isInitialLoading,
                  }}
                />
              </div>
            )}
            {showErrorState ? (
              <div className="flex min-h-[60vh] items-center justify-center px-4">
                <ErrorState
                  title="Connection error"
                  message={error}
                  onRetry={handleRetry}
                />
              </div>
            ) : showEmptyState ? (
              <div className="flex min-h-[60vh] items-center justify-center px-4">
                <EmptyState
                  title={activeFeedTab === 'following' ? "No posts from following creators" : "No posts found yet"}
                  description={activeFeedTab === 'following'
                    ? "Creators you follow will show up here. Switch to For You or create your own post."
                    : "Be the first to share a post, thought, photo, or vibe with the community."}
                  icon={Compass}
                  action={(
                    <div className="flex flex-wrap justify-center gap-3">
                      <Button type="button" variant="primary" size="md" onClick={() => navigate('/create-post')}>
                        Create Post
                      </Button>
                      {activeFeedTab !== 'foryou' && (
                        <Button type="button" variant="secondary" size="md" onClick={() => setActiveFeedTab('foryou')}>
                          View For You
                        </Button>
                      )}
                    </div>
                  )}
                />
              </div>
          ) : isInitialLoading ? (
            <div className="h-full flex flex-col overflow-hidden">
              <FeedLoadingBanner isDark={isDark} />
            </div>
          ) : (
            <ErrorBoundary
              fallback={({ reset }) => (
                <div className="text-center p-8">
                  <p className="text-[var(--arv-error)] mb-4">Feed crashed</p>
                  <button type="button" onClick={reset} className="min-h-[44px] px-5 py-2.5 bg-arvdoul-gradient text-onmedia font-semibold rounded-2xl cursor-pointer">Retry</button>
                </div>
              )}
            >
              <Virtuoso
                ref={virtuosoRef}
                scrollerRef={(ref) => {
                  scrollerRef.current = ref;
                  setScrollerRootEl((prev) => (prev === ref ? prev : ref));
                }}
                data={feed}
                endReached={handleEndReached}
                rangeChanged={handleRangeChanged}
                overscan={Math.max(tuning.overscanPx ?? 0, deviceTier === 'low' ? 140 : 280)}
                style={{ height: '100%', width: '100%' }}
                computeItemKey={(_index, item) => item.id}
                context={{
                  tuning,
                  activeCategoryObj,
                  isFilterShelfOpen,
                  setIsFilterShelfOpen,
                  userCoins,
                  navigate,
                  FEED_CATEGORIES,
                  activeFeedTab,
                  setActiveFeedTab,
                  status,
                  hasMore,
                  hasFeed,
                  error,
                  isTrulyIdle,
                  onRefresh: handleRefresh,
                  refreshBusy: status === STATUS.REFRESHING || isInitialLoading,
                  onRetryMore: handleRetryLoadMore,
                  onLoadMore: () => loadFeedRef.current?.(false),
                }}
                itemContent={(index, post) => (
                  <div className="px-4 pb-4">
                    {index === 1 && <InFeedStoriesModule />}
                    {index > 0 && index % 5 === 3 && (
                      <SponsoredPostCard
                        placement="feed"
                        neighbors={[feed[index - 1], post, feed[index + 1]].filter(Boolean)}
                      />
                    )}
                    {post?.isGoogleAd ? (
                      <SponsoredPostCard
                        placement="feed"
                        adData={post}
                        subjectItem={post}
                        neighbors={[feed[index - 1], feed[index + 1]].filter(Boolean)}
                      />
                    ) : (() => {
                      const postAuthorId = post.authorId || post.userId || post.author?.id || post.creatorId;
                      return (
                        <PostWithTracking
                          post={post}
                          currentUser={user}
                          onOpenComments={openComments}
                          onOpenOptions={openOptions}
                          onRetry={handleRetry}
                          navigate={navigate}
                          authorStanding={authorStanding[postAuthorId]}
                          viewerState={viewerStatesByPostId[post.id]}
                          initialFollowState={followStateByAuthorId[postAuthorId]}
                          initialIsFollower={isFollowerByAuthorId[postAuthorId]}
                          vibeRing={vibeRingByAuthorId[postAuthorId]}
                          deferViewerHydration={feedHydrationPending}
                        />
                      );
                    })()}
                  </div>
                )}
                components={HOME_VIRTUOSO_COMPONENTS}
              />
            </ErrorBoundary>
          )}
        </div>

        {showComments && activePost && (
          <Suspense fallback={null}>
            <CommentsDrawer
              isOpen={showComments}
              onClose={() => setShowComments(false)}
              post={activePost}
              currentUser={user}
              theme={theme}
              onCommentAdded={(targetPostId, commentObj) => {
                if (commentObj?.id?.startsWith?.('temp_')) {
                  const cur = pendingDrawerCommentOpsRef.current.get(targetPostId) || { added: 0, at: 0 };
                  pendingDrawerCommentOpsRef.current.set(targetPostId, { added: cur.added + 1, at: Date.now() });
                }
                dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId: targetPostId, field: 'comments', delta: 1 } });
                setActivePost((prev) =>
                  prev && prev.id === targetPostId
                    ? { ...prev, stats: { ...(prev.stats || {}), comments: (prev.stats?.comments ?? 0) + 1 } }
                    : prev
                );
                const cacheUid = user?.uid || initialCacheUid;
                const patchFn = (p) => ({ ...p, stats: { ...(p.stats || {}), comments: (p.stats?.comments ?? 0) + 1 } });
                patchWarmFeedPost(cacheUid, targetPostId, patchFn);
                feedService.patchCachedPost?.(targetPostId, patchFn);
                persistFeedCaches(feedRef.current.map((p) => (p?.id === targetPostId ? patchFn(p) : p)));
              }}
              onCommentDeleted={(targetPostId, commentId) => {
                if (commentId?.startsWith?.('temp_')) {
                  const cur = pendingDrawerCommentOpsRef.current.get(targetPostId);
                  if (cur && cur.added > 0) {
                    cur.added -= 1;
                    if (cur.added <= 0) pendingDrawerCommentOpsRef.current.delete(targetPostId);
                  }
                }
                dispatchFeed({ type: 'ADJUST_POST_STAT', payload: { postId: targetPostId, field: 'comments', delta: -1 } });
                setActivePost((prev) =>
                  prev && prev.id === targetPostId
                    ? { ...prev, stats: { ...(prev.stats || {}), comments: Math.max(0, (prev.stats?.comments ?? 1) - 1) } }
                    : prev
                );
                const cacheUid = user?.uid || initialCacheUid;
                const patchFn = (p) => ({ ...p, stats: { ...(p.stats || {}), comments: Math.max(0, (p.stats?.comments ?? 1) - 1) } });
                patchWarmFeedPost(cacheUid, targetPostId, patchFn);
                feedService.patchCachedPost?.(targetPostId, patchFn);
                persistFeedCaches(feedRef.current.map((p) => (p?.id === targetPostId ? patchFn(p) : p)));
              }}
            />
          </Suspense>
        )}
        {showOptions && activePost && (
          <Suspense fallback={null}>
            <PostOptionsDrawer
              isOpen={showOptions}
              onClose={() => setShowOptions(false)}
              post={activePost}
              currentUser={user}
              theme={theme}
              onAnalytics={trackAnalyticsEvent}
              onPostDeleted={(postId) => {
                dispatchFeed({ type: 'REMOVE_POST', payload: { postId } });
                setActivePost((prev) => (prev?.id === postId ? null : prev));
                const cacheUid = user?.uid || initialCacheUid;
                removeWarmFeedPost(cacheUid, postId);
                feedService.removeCachedPost?.(postId);
                persistFeedCaches(feedRef.current.filter((p) => p && p.id !== postId));
              }}
              onPostRemoved={(postId, meta) => {
                dispatchFeed({ type: 'REMOVE_POST', payload: { postId, authorId: meta?.authorId } });
                setActivePost((prev) => (prev?.id === postId ? null : prev));
                const cacheUid = user?.uid || initialCacheUid;
                if (meta?.authorId) {
                  blockedCacheRef.current.ids.add(meta.authorId);
                  feedRuntimeRef.current.blockedIds.add(meta.authorId);
                  invalidateWarmFeedsForAuthor(cacheUid, meta.authorId);
                  feedService.removeCachedPost?.(postId, meta.authorId);
                } else {
                  removeWarmFeedPost(cacheUid, postId);
                  feedService.removeCachedPost?.(postId);
                }
                persistFeedCaches(
                  feedRef.current.filter((p) => p && p.id !== postId && (!meta?.authorId || p.authorId !== meta.authorId))
                );
              }}
              onPostRestored={(restoredPost) => {
                if (restoredPost?.id) {
                  const hydrated = hydratePost(restoredPost);
                  dispatchFeed({ type: 'PREPEND_FEED', payload: [hydrated] });
                  setActivePost(restoredPost);
                  persistFeedCaches([hydrated, ...feedRef.current.filter((p) => p?.id !== hydrated.id)]);
                }
              }}
              onPostUpdated={(postId, updates) => {
                dispatchFeed({ type: 'UPDATE_POST', payload: { postId, updates } });
                setActivePost((prev) => (prev && prev.id === postId ? { ...prev, ...updates } : prev));
                const cacheUid = user?.uid || initialCacheUid;
                patchWarmFeedPost(cacheUid, postId, updates);
                feedService.patchCachedPost?.(postId, updates);
                persistFeedCaches(feedRef.current.map((p) => (p?.id === postId ? { ...p, ...updates } : p)));
              }}
            />
          </Suspense>
        )}

        </div>

        {/* Desktop Discovery Rail */}
        <aside
          aria-label="Discover creators and live audio"
          className="hidden xl:flex flex-col gap-5 py-4 pr-2 min-h-0 overflow-y-auto"
        >
          {/* Top Creators */}
          <section className={cn(
            'rounded-2xl border p-4 space-y-3',
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/10' : 'bg-arv-surface-raised border-arv-line shadow-sm'
          )}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
                <h2 className="text-sm font-bold text-arv-ink">Top Creators</h2>
              </div>
              <button
                type="button"
                onClick={() => navigate('/rankings')}
                className="min-h-[44px] px-2.5 rounded-lg text-xs font-semibold text-[var(--arv-brand-violet)] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>Leaderboard</span>
                <ArrowRight className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>

            {topCreators.length > 0 ? (
              <div className="space-y-1.5">
                {topCreators.map((entry) => {
                  const u = entry.user || {};
                  const creatorName = resolveActorName(
                    [u.displayName, u.name],
                    entry.userId
                  );
                  const creatorHandle = deriveHandle(u.username || u.email || creatorName);
                  const avatar = getSafeAvatarUrl(u.photoURL || u.avatar, creatorName, entry.userId);
                  return (
                    <button
                      key={entry.userId || entry.rank}
                      type="button"
                      onClick={() => entry.userId && navigate(`/profile/${entry.userId}`)}
                      className={cn(
                        'w-full min-h-[44px] flex items-center justify-between gap-2.5 p-2 rounded-xl text-left transition-colors cursor-pointer',
                        isDark ? 'hover:bg-[var(--arv-surface-hover)]' : 'hover:bg-[var(--arv-surface-hover)]'
                      )}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-5 text-xs font-bold tabular-nums text-arv-ink-muted text-center shrink-0">
                          {entry.rank}
                        </span>
                        <LazyImage
                          src={avatar}
                          alt={creatorName}
                          className="w-8 h-8 rounded-full object-cover shrink-0 border border-white/10"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold truncate text-arv-ink">{creatorName}</p>
                          {creatorHandle && (
                            <p className="text-[11px] truncate text-arv-ink-secondary">@{creatorHandle}</p>
                          )}
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold tabular-nums text-arv-ink-secondary shrink-0">
                        {entry.score == null ? '—' : Number(entry.score).toLocaleString()}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-arv-ink-secondary py-2">
                {discoveryLoaded ? 'No creator rankings published yet.' : 'Loading creator rankings…'}
              </p>
            )}
          </section>

          {/* Live Audio Spaces */}
          <section className={cn(
            'rounded-2xl border p-4 space-y-3',
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/10' : 'bg-arv-surface-raised border-arv-line shadow-sm'
          )}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4 text-[var(--arv-success)]" aria-hidden="true" />
                <h2 className="text-sm font-bold text-arv-ink">Live Spaces</h2>
              </div>
              <button
                type="button"
                onClick={() => navigate('/spaces')}
                className="min-h-[44px] px-2.5 rounded-lg text-xs font-semibold text-[var(--arv-brand-violet)] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>Open Spaces</span>
                <ArrowRight className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>

            {liveSpaces.length > 0 ? (
              <div className="space-y-2">
                {liveSpaces.map((space) => (
                  <button
                    key={space.id}
                    type="button"
                    onClick={() => navigate('/spaces')}
                    className={cn(
                      'w-full min-h-[48px] flex items-center justify-between gap-2 p-2.5 rounded-xl border text-left transition-colors cursor-pointer',
                      isDark ? 'bg-arv-surface-inset border-arv-line hover:bg-[var(--arv-surface-hover)]' : 'bg-arv-surface-inset border-arv-line hover:bg-[var(--arv-surface-hover)]'
                    )}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate text-arv-ink">
                        {space.title || 'Untitled Space'}
                      </p>
                      <p className="text-[11px] truncate text-arv-ink-secondary">
                        {space.host?.name || 'Host'} · {space.category || 'General'}
                      </p>
                    </div>
                    <span className="text-[11px] font-semibold tabular-nums text-[var(--arv-success)] dark:text-[var(--arv-success)] shrink-0">
                      {space.audienceCount == null ? '—' : Number(space.audienceCount).toLocaleString()}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 py-1">
                <p className="text-xs text-arv-ink-secondary">
                  {discoveryLoaded ? 'No live audio rooms right now.' : 'Checking live audio rooms…'}
                </p>
                {discoveryLoaded && (
                  <button
                    type="button"
                    onClick={() => navigate('/spaces')}
                    className="min-h-[44px] px-2.5 rounded-lg text-xs font-semibold text-[var(--arv-brand-violet)] hover:underline shrink-0 cursor-pointer"
                  >
                    Start one
                  </button>
                )}
              </div>
            )}
          </section>

          {/* Creator Suite */}
          <section className={cn(
            'rounded-2xl border p-4 space-y-3',
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/10' : 'bg-arv-surface-raised border-arv-line shadow-sm'
          )}>
            <h2 className="text-sm font-bold text-arv-ink">Creator Suite</h2>
            <div className="grid grid-cols-2 gap-2">
              {[
                { label: 'AI Studio', path: '/ai-studio', icon: Wand2 },
                { label: 'Video Editor', path: '/video-editor', icon: Film },
                { label: 'Audio Studio', path: '/audio-editor', icon: Headphones },
                { label: 'Thumbnails', path: '/thumbnail-designer', icon: ImageIcon },
              ].map((tool) => {
                const Icon = tool.icon;
                return (
                  <button
                    key={tool.path}
                    type="button"
                    onClick={() => navigate(tool.path)}
                    className={cn(
                      'min-h-[44px] flex items-center gap-2 p-2.5 rounded-xl border text-left text-xs font-semibold transition-colors cursor-pointer',
                      isDark
                        ? 'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                        : 'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                    )}
                  >
                    <Icon className="w-4 h-4 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
                    <span className="truncate">{tool.label}</span>
                  </button>
                );
              })}
            </div>
          </section>
        </aside>
      </div>
    </VisibilityProvider>
  );
}