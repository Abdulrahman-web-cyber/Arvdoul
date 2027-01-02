import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/hooks/useSparksFeed.js
//
// Single source of truth for Sparks / Videos / Reels feed loading, normalization,
// cursor pagination, not-interested filtering, creator follow hydration, and
// cross-surface interest-vector feedback.

import { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import videoService from '../services/videoService.js';
import feedService from '../services/feedService.js';
import { useVideoStore } from '../store/videoStore.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import { readWarmSparks, writeWarmSparks } from '../utils/localContentCache.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import {
  useSparkCreatorFollowMap,
  toggleSparkCreatorFollow,
  toggleSparkLike,
  toggleSparkSave,
  shareSpark,
} from './useSparkInteractions.js';

/**
 * Normalize a canonical video/post item into one unified Spark shape shared by
 * VideosScreen, VideoFeed, and ReelsScreen. Never fabricates 0s for missing counters.
 */
export function normalizeSparkItem(v) {
  if (!v) return null;
  const creatorName = v.creator?.name || v.authorName || '';
  const creatorUsername = v.creator?.username || v.authorUsername || '';
  const creatorId = v.creator?.id || v.authorId || v.userId || null;
  const likes = v.likes ?? v.stats?.likes ?? null;
  const comments = v.comments ?? v.stats?.comments ?? null;
  const shares = v.shares ?? v.stats?.shares ?? null;
  const saves = v.saves ?? v.stats?.saves ?? null;
  const views = v.views ?? v.stats?.views ?? null;
  const gifts = v.gifts ?? v.stats?.gifts ?? null;

  return {
    ...v,
    id: v.id,
    canonicalPostId: v.canonicalPostId || null,
    _sourceCollection: v._sourceCollection || 'posts',
    muxPlaybackId: v.muxPlaybackId || null,
    playbackPolicy: v.playbackPolicy || null,
    creator: {
      id: creatorId,
      name: creatorName,
      username: creatorUsername,
      avatar: getSafeAvatarUrl(v.creator?.avatar || v.authorPhoto, creatorName, creatorId),
      verified: Boolean(v.creator?.verified ?? v.creator?.isVerified ?? v.authorVerified),
      isFollowing: Boolean(v.creator?.isFollowing),
      requestStatus: v.creator?.requestStatus ?? null,
    },
    title: v.title || v.description || '',
    description: v.description || v.title || '',
    hashtags: Array.isArray(v.hashtags) ? v.hashtags : [],
    topics: Array.isArray(v.topics) ? v.topics : [],
    music: v.audio?.title || v.music || '',
    videoUrl: v.signedUrl || v.videoUrl || '',
    thumbnailUrl: v.thumbnailUrl || v.thumbnail || '',
    likes,
    comments,
    shares,
    saves,
    views,
    gifts,
    stats: {
      likes,
      comments,
      shares,
      saves,
      views,
      gifts,
    },
    duration: v.duration || 0,
    isLiked: Boolean(v.isLiked),
    isSaved: Boolean(v.isSaved),
  };
}

export function extractSparkSignals(spark) {
  if (!spark) return [];
  const tags = [
    ...(Array.isArray(spark.hashtags) ? spark.hashtags.map((t) => String(t).replace(/^#/, '').toLowerCase()) : []),
    ...(Array.isArray(spark.topics) ? spark.topics.map((t) => String(t).toLowerCase()) : []),
  ].filter(Boolean);
  const creatorId = spark.creator?.id || spark.authorId || spark.userId;
  if (creatorId) tags.push(`creator:${creatorId}`);
  return tags;
}

export function recordSparkSignal(viewerUid, spark, action = 'view') {
  if (!viewerUid || !spark) return;
  const signals = extractSparkSignals(spark);
  if (signals.length === 0) return;
  feedService.updateUserInterestVector(viewerUid, signals, action).catch(logIgnored('src/hooks/useSparksFeed.js:96'));
}

const EMPTY_LIST = [];

/**
 * Unified Sparks / Reels feed controller hook.
 *
 * mode: 'store' shares state with useVideoStore (VideosScreen);
 * mode: 'local' keeps isolated component state (ReelsScreen).
 */
export function useSparksFeed({
  viewerUid = null,
  feedType = 'sparks',
  limit = 20,
  mode = 'store',
  targetId = null,
  syncWatchLater = true,
  fetchFeedFn = null,
  likeFn = null,
  shareFn = null,
  normalizeFn = null,
} = {}) {
  const storeVideos = useVideoStore((s) => (mode === 'store' ? s.videos : EMPTY_LIST));
  const storeLoading = useVideoStore((s) => (mode === 'store' ? s.loading : false));
  const storeLoadingMore = useVideoStore((s) => (mode === 'store' ? s.loadingMore : false));
  const storeHasMore = useVideoStore((s) => (mode === 'store' ? s.hasMore : false));
  const storeNextCursor = useVideoStore((s) => (mode === 'store' ? s.nextCursor : null));
  const notInterestedIds = useVideoStore((s) => s.notInterestedIds);

  const [localItems, setLocalItems] = useState(() => {
    if (mode !== 'local' || targetId) return [];
    const warm = readWarmSparks(viewerUid, feedType);
    if (!Array.isArray(warm) || warm.length === 0) return [];
    const mapper = typeof normalizeFn === 'function' ? normalizeFn : normalizeSparkItem;
    return warm.map(mapper).filter(Boolean);
  });
  const [localLoading, setLocalLoading] = useState(() => {
    if (mode !== 'local' || !viewerUid) return false;
    if (!targetId) {
      const warm = readWarmSparks(viewerUid, feedType);
      if (Array.isArray(warm) && warm.length > 0) return false;
    }
    return true;
  });
  const [localLoadingMore, setLocalLoadingMore] = useState(false);
  const [localHasMore, setLocalHasMore] = useState(false);
  const [localCursor, setLocalCursor] = useState(null);
  const [error, setError] = useState(null);
  const [backgroundRefreshing, setBackgroundRefreshing] = useState(false);

  const cursorRef = useRef(null);
  const loadSeqRef = useRef(0);
  const activeLoadAbortRef = useRef(null);
  const activeLoadMoreAbortRef = useRef(null);
  // State updates are async, so `loadingMore` can still be false on two
  // back-to-back calls from the same render. An atomic ref prevents the
  // second call from aborting the first and then clearing its loading state.
  const loadMoreInFlightRef = useRef(false);

  const rawItems = mode === 'store' ? storeVideos : localItems;
  const loading = mode === 'store' ? storeLoading : localLoading;
  const loadingMore = mode === 'store' ? storeLoadingMore : localLoadingMore;
  const hasMore = mode === 'store' ? storeHasMore : localHasMore;
  const currentCursor = mode === 'store' ? storeNextCursor : localCursor;

  const normalize = useCallback(
    (v) => (typeof normalizeFn === 'function' ? normalizeFn(v) : normalizeSparkItem(v)),
    [normalizeFn]
  );

  // Hydrate Zustand videoStore synchronously on first mount if empty and warm cache exists
  useLayoutEffect(() => {
    if (mode !== 'store' || targetId || useVideoStore.getState().videos.length > 0) return;
    const warm = readWarmSparks(viewerUid, feedType);
    if (Array.isArray(warm) && warm.length > 0) {
      const normalized = warm.map(normalize).filter(Boolean);
      if (normalized.length > 0) {
        const storeState = useVideoStore.getState();
        storeState.setVideos(normalized);
        storeState.setLoading(false);
      }
    }
  }, [mode, targetId, viewerUid, feedType, normalize]);

  const persistWarmSparks = useCallback((nextList, overrideType = feedType) => {
    if (targetId || !Array.isArray(nextList) || nextList.length === 0) return;
    writeWarmSparks(viewerUid, nextList.slice(0, 30), overrideType || feedType);
  }, [targetId, viewerUid, feedType]);

  const setItems = useCallback((next) => {
    const base = mode === 'store' ? useVideoStore.getState().videos : rawItems;
    const normalized = (typeof next === 'function' ? next(base) : next)
      .map(normalize)
      .filter(Boolean);
    if (mode === 'store') {
      useVideoStore.getState().setVideos(normalized);
    } else {
      setLocalItems(normalized);
    }
    persistWarmSparks(normalized);
  }, [mode, rawItems, normalize, persistWarmSparks]);

  const setStoreLoading = useCallback((val) => useVideoStore.getState().setLoading(val), []);
  const setStoreLoadingMore = useCallback((val) => useVideoStore.getState().setLoadingMore(val), []);
  const setStoreHasMore = useCallback((val) => useVideoStore.getState().setHasMore(val), []);

  const setLoading = mode === 'store' ? setStoreLoading : setLocalLoading;
  const setLoadingMore = mode === 'store' ? setStoreLoadingMore : setLocalLoadingMore;
  const setHasMore = mode === 'store' ? setStoreHasMore : setLocalHasMore;
  const setNextCursor = useCallback((c) => {
    cursorRef.current = c || null;
    if (mode === 'store') useVideoStore.getState().setNextCursor(c || null);
    else setLocalCursor(c || null);
  }, [mode]);

  const items = useMemo(() => {
    const blocked = new Set(notInterestedIds || []);
    return rawItems
      .map(normalize)
      .filter((item) => item && !blocked.has(item.id));
  }, [rawItems, notInterestedIds, normalize]);

  const creatorIds = useMemo(
    () => items.map((r) => r.creator?.id).filter(Boolean),
    [items]
  );

  const { followStates, setCreatorFollowState } = useSparkCreatorFollowMap(creatorIds, viewerUid);

  const hydratedItems = useMemo(() => {
    if (followStates.size === 0) return items;
    return items.map((r) => {
      const state = followStates.get(r.creator?.id);
      if (!state) return r;
      const nextFollowing = Boolean(state.isFollowing);
      const nextRequest = state.requestStatus ?? null;
      if (r.creator.isFollowing === nextFollowing && (r.creator.requestStatus ?? null) === nextRequest) {
        return r;
      }
      return {
        ...r,
        creator: {
          ...r.creator,
          isFollowing: nextFollowing,
          requestStatus: nextRequest,
        },
      };
    });
  }, [items, followStates]);

  // Read the list through a ref so `loadFeed` keeps a stable identity: depending
  // on `items.length` made every appended page rebuild the callback, which made
  // the screen's load effect re-run with `replace: true` and reset pagination.
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => () => {
    activeLoadAbortRef.current?.abort();
    activeLoadAbortRef.current = null;
    activeLoadMoreAbortRef.current?.abort();
    activeLoadMoreAbortRef.current = null;
  }, []);

  const loadFeed = useCallback(async (overrideFeedType = feedType, { replace = false } = {}) => {
    const seq = ++loadSeqRef.current;
    setLoadingMore(false);
    const hasItems = itemsRef.current.length > 0;
    const warmReplacement = !targetId ? readWarmSparks(viewerUid, overrideFeedType) : null;
    const warmNormalized = Array.isArray(warmReplacement) && warmReplacement.length > 0
      ? warmReplacement.map(normalize).filter(Boolean)
      : null;

    if (replace && warmNormalized && warmNormalized.length > 0) {
      if (mode === 'store') {
        useVideoStore.getState().setVideos(warmNormalized);
      } else {
        setLocalItems(warmNormalized);
      }
      setLoading(false);
      setBackgroundRefreshing(true);
    } else if (!replace && hasItems) {
      setBackgroundRefreshing(true);
    } else if (replace || !hasItems) {
      setLoading(true);
      if (replace) {
        if (mode === 'store') useVideoStore.getState().setVideos([]);
        else setLocalItems([]);
      }
    } else {
      setBackgroundRefreshing(true);
    }
    setError(null);

    // A timed-out UI request must also cancel the underlying feed read. Without
    // this the service kept its load span and Firestore work alive long after
    // the screen had already shown an error.
    activeLoadAbortRef.current?.abort();
    activeLoadMoreAbortRef.current?.abort();
    const loadController = new AbortController();
    activeLoadAbortRef.current = loadController;

    try {
      const fetcher = typeof fetchFeedFn === 'function'
        ? fetchFeedFn
        : (uid, opts) => videoService.getVideoFeed(uid, opts);
      const res = await raceWithTimeout(
        fetcher(viewerUid ?? null, {
          feedType: overrideFeedType,
          limit,
          type: 'video',
          signal: loadController.signal,
        }),
        10000,
        { timeoutError: 'Sparks feed timed out' }
      );
      if (res?.success === false) {
        throw new Error(res?.error || 'Could not load Sparks.');
      }
      if (seq !== loadSeqRef.current) {
        return { success: false, items: [], initialIndex: 0, aborted: true };
      }
      const mapped = (res?.feed || res?.videos || []).map(normalize).filter(Boolean);
      let resolvedIndex = 0;

      if (targetId) {
        const idx = mapped.findIndex((r) => r.id === targetId);
        if (idx >= 0) {
          resolvedIndex = idx;
        } else {
          try {
            const fetched = await videoService.getVideo(targetId);
            if (seq !== loadSeqRef.current) {
              return { success: false, items: [], initialIndex: 0, aborted: true };
            }
            if (fetched?.video) {
              const single = normalize(fetched.video);
              if (single && !mapped.some((m) => m.id === single.id)) {
                mapped.unshift(single);
              }
              resolvedIndex = 0;
            }
          } catch {
            resolvedIndex = 0;
          }
        }
      }

      if (seq !== loadSeqRef.current) {
        return { success: false, items: [], initialIndex: 0, aborted: true };
      }
      // A background refresh (`replace: false`) is page 1 only. Replacing the
      // already-paged list with it collapses the feed and rewinds the cursor;
      // merge the refreshed head into the existing list and keep pagination.
      const shouldReplace = replace || !hasItems || Boolean(targetId);
      let finalItems = mapped;
      if (!shouldReplace) {
        const incomingIds = new Set(mapped.map((item) => item.id));
        finalItems = [...mapped, ...itemsRef.current.filter((item) => !incomingIds.has(item.id))];
      }
      if (mode === 'store') {
        useVideoStore.getState().setVideos(finalItems);
      } else {
        setLocalItems(finalItems);
      }
      if (!targetId && finalItems.length > 0) {
        writeWarmSparks(viewerUid, finalItems.slice(0, 30), overrideFeedType);
      }
      if (shouldReplace) {
        setHasMore(Boolean(res?.hasMore && res?.nextCursor));
        setNextCursor(res?.nextCursor || null);
      }
      return { success: true, items: finalItems, initialIndex: resolvedIndex };
    } catch (err) {
      loadController.abort();
      if (seq !== loadSeqRef.current) {
        return { success: false, items: [], initialIndex: 0, aborted: true };
      }
      const msg = err?.message || 'Could not load Sparks.';
      __log.warn('[SparksFeed] loadFeed failed:', msg);
      if ((replace && !warmNormalized?.length) || !hasItems) {
        setError(msg);
        // Only a failed first/replace load invalidates pagination. A transient
        // background refresh failure must keep the loaded list and cursor.
        setHasMore(false);
        setNextCursor(null);
      }
      return { success: false, items: [], initialIndex: 0, error: msg };
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setBackgroundRefreshing(false);
      }
    }
  }, [feedType, viewerUid, limit, targetId, mode, fetchFeedFn, normalize, setLoading, setLoadingMore, setHasMore, setNextCursor]);

  const loadMore = useCallback(async ({ overrideFeedType = feedType, cursor, cursorOverride } = {}) => {
    const activeCursor = cursorOverride !== undefined
      ? cursorOverride
      : (cursor !== undefined ? cursor : (cursorRef.current || currentCursor));
    if (loadingMore || loadMoreInFlightRef.current || !hasMore || !activeCursor) return [];
    loadMoreInFlightRef.current = true;
    const seq = loadSeqRef.current;
    setLoadingMore(true);
    activeLoadMoreAbortRef.current?.abort();
    const loadMoreController = new AbortController();
    activeLoadMoreAbortRef.current = loadMoreController;
    try {
      const fetcher = typeof fetchFeedFn === 'function'
        ? fetchFeedFn
        : (uid, opts) => videoService.getVideoFeed(uid, opts);
      const res = await raceWithTimeout(
        fetcher(viewerUid ?? null, {
          feedType: overrideFeedType,
          limit,
          type: 'video',
          cursor: activeCursor,
          signal: loadMoreController.signal,
        }),
        10000,
        { timeoutError: 'Sparks page timed out' }
      );
      if (res?.success === false) {
        throw new Error(res?.error || 'Could not load more Sparks.');
      }
      if (seq !== loadSeqRef.current) return [];
      const mapped = (res?.feed || res?.videos || []).map(normalize).filter(Boolean);
      if (mapped.length > 0) {
        if (mode === 'store') {
          useVideoStore.getState().appendVideos(mapped);
        } else {
          setLocalItems((prev) => {
            const seen = new Set(prev.map((r) => r.id));
            return [...prev, ...mapped.filter((r) => !seen.has(r.id))];
          });
        }
      }
      const next = res?.nextCursor || null;
      // A page that returned no new rows and did not advance the cursor is
      // terminal; otherwise the prefetch effect re-fires on the same anchor.
      const stalled = mapped.length === 0 && (!next || next === activeCursor);
      setHasMore(Boolean(res?.hasMore && next) && !stalled);
      setNextCursor(next);
      return mapped;
    } catch (err) {
      loadMoreController.abort();
      if (seq !== loadSeqRef.current) return [];
      __log.warn('[SparksFeed] loadMore failed:', err?.message);
      throw err;
    } finally {
      loadMoreInFlightRef.current = false;
      if (seq === loadSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [feedType, currentCursor, loadingMore, hasMore, viewerUid, limit, mode, fetchFeedFn, normalize, setLoadingMore, setHasMore, setNextCursor]);

  const patchItem = useCallback((id, patch) => {
    if (!id) return;
    if (mode === 'store') {
      useVideoStore.getState().updateVideo(id, patch);
      persistWarmSparks(useVideoStore.getState().videos);
    } else {
      setLocalItems((prev) => {
        const next = prev.map((r) => (r.id === id ? { ...r, ...patch } : r));
        persistWarmSparks(next);
        return next;
      });
    }
  }, [mode, persistWarmSparks]);

  const removeItem = useCallback((id) => {
    if (!id) return;
    if (mode === 'store') {
      useVideoStore.getState().removeVideo(id);
      persistWarmSparks(useVideoStore.getState().videos);
    } else {
      setLocalItems((prev) => {
        const next = prev.filter((r) => r.id !== id);
        persistWarmSparks(next);
        return next;
      });
    }
  }, [mode, persistWarmSparks]);

  const markNotInterested = useCallback((spark) => {
    const id = typeof spark === 'string' ? spark : spark?.id;
    if (!id) return;
    useVideoStore.getState().markNotInterested(id);
    removeItem(id);
    if (viewerUid && typeof spark === 'object') {
      recordSparkSignal(viewerUid, spark, 'not_interested');
    }
  }, [removeItem, viewerUid]);

  const handleToggleLike = useCallback(async (spark) => {
    if (!spark?.id) return null;
    const res = await toggleSparkLike({
      video: spark,
      viewerUid,
      knownLikesOverride: spark.stats?.likes ?? spark.likes ?? null,
      likeFn: typeof likeFn === 'function' ? likeFn : (id) => videoService.likeVideo(id),
      applyState: ({ isLiked, likes }) => {
        patchItem(spark.id, {
          isLiked,
          likes,
          stats: { ...(spark.stats || {}), likes },
        });
      },
    });
    if (res?.isLiked) {
      recordSparkSignal(viewerUid, spark, 'like');
    }
    return res;
  }, [viewerUid, patchItem, likeFn]);

  const handleToggleSave = useCallback(async (spark) => {
    if (!spark?.id) return null;
    const applyState = ({ isSaved, saves }) => {
      patchItem(spark.id, {
        isSaved,
        saves,
        stats: { ...(spark.stats || {}), saves },
      });
    };
    const res = await toggleSparkSave({
      video: spark,
      viewerUid,
      knownSavesOverride: spark.stats?.saves ?? spark.saves ?? null,
      syncWatchLater,
      saveFn: (id, uid) => videoService.saveVideo(id, uid),
      unsaveFn: (id, uid) => videoService.unsaveVideo(id, uid),
      applyState,
    });
    if (res?.isSaved) {
      recordSparkSignal(viewerUid, spark, 'save');
    }
    return res;
  }, [viewerUid, syncWatchLater, patchItem]);

  const handleShare = useCallback(async (spark) => {
    if (!spark?.id) return { shared: false, cancelled: false };
    return shareSpark({
      videoId: spark.id,
      canonicalId: spark.canonicalPostId || spark.id,
      title: spark.title || 'Watch this on ARVDOUL',
      shareFn: typeof shareFn === 'function' ? shareFn : (id, platform) => videoService.shareVideo(id, platform),
      onShared: () => {
        const curShares = spark.stats?.shares ?? spark.shares;
        if (curShares != null) {
          patchItem(spark.id, {
            shares: curShares + 1,
            stats: { ...(spark.stats || {}), shares: curShares + 1 },
          });
        }
        recordSparkSignal(viewerUid, spark, 'share');
      },
    });
  }, [viewerUid, patchItem, shareFn]);

  const handleFollowCreator = useCallback(async (creator, actions) => {
    if (!creator?.id) return null;
    return toggleSparkCreatorFollow({
      viewerUid,
      creatorId: creator.id,
      creatorLabel: creator.username || creator.name,
      wasFollowing: Boolean(creator.isFollowing),
      wasRequested: creator.requestStatus === 'pending',
      applyState: ({ isFollowing, requestStatus = null }) => {
        setCreatorFollowState(creator.id, { isFollowing, requestStatus });
        if (mode === 'local') {
          setLocalItems((prev) =>
            prev.map((r) =>
              r.creator?.id === creator.id
                ? { ...r, creator: { ...r.creator, isFollowing, requestStatus } }
                : r
            )
          );
        }
      },
      actions,
    });
  }, [viewerUid, mode, setCreatorFollowState]);

  useEffect(() => {
    cursorRef.current = currentCursor || null;
  }, [currentCursor]);

  return {
    items: hydratedItems,
    setItems,
    loading,
    setLoading,
    loadingMore,
    hasMore,
    error,
    setError,
    backgroundRefreshing,
    cursorRef,
    nextCursor: currentCursor,
    followStates,
    setCreatorFollowState,
    loadFeed,
    loadMore,
    patchItem,
    removeItem,
    markNotInterested,
    toggleLike: handleToggleLike,
    toggleSave: handleToggleSave,
    shareItem: handleShare,
    followCreator: handleFollowCreator,
  };
}
