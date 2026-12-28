// src/hooks/useFeedCardHydration.js
//
// Batch-hydrates per-viewer engagement state (liked, saved) and author
// follow / pending-request status for a page of feed posts.
//
// Without this batch hook, every mounted PostCard independently issued:
//   - firestoreService.getPostViewerState(postId, uid) -> 3 getDoc calls
//   - userService.getFollowStatus(uid, authorId)       -> 2 getDoc calls
// Totaling 50-100 redundant point reads on every Home feed load.
//
// All state still comes strictly from the viewer's own documents
// (`users/{uid}/liked_posts`, `users/{uid}/saved_posts`, and
// `socialGraphService.getEdgeSet`), never from shared post document fields.

import { useEffect, useRef, useState } from 'react';
import firestoreService from '../services/firestoreService.js';
import { logIgnored } from '../utils/logIgnored.js';

const MAX_BATCH_IDS = 60;

export function useFeedCardHydration(posts, viewerUid) {
  const [viewerStatesByPostId, setViewerStatesByPostId] = useState({});
  const [followStateByAuthorId, setFollowStateByAuthorId] = useState({});
  const [isFollowerByAuthorId, setIsFollowerByAuthorId] = useState({});
  const [vibeRingByAuthorId, setVibeRingByAuthorId] = useState({});
  const [hydrating, setHydrating] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [vibesNonce, setVibesNonce] = useState(0);

  const lastViewerUidRef = useRef(viewerUid || null);
  const resolvedPostIdsRef = useRef(new Set());
  const resolvedAuthorIdsRef = useRef(new Set());
  const resolvedRingAuthorIdsRef = useRef(new Set());
  const requestSeqRef = useRef(0);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef(null);
  const recentFollowMutationsRef = useRef(new Map());
  const isFollowerByAuthorIdRef = useRef({});

  if (lastViewerUidRef.current !== (viewerUid || null)) {
    lastViewerUidRef.current = viewerUid || null;
    resolvedPostIdsRef.current = new Set();
    resolvedAuthorIdsRef.current = new Set();
    resolvedRingAuthorIdsRef.current = new Set();
    recentFollowMutationsRef.current = new Map();
    isFollowerByAuthorIdRef.current = {};
  }

  const pendingPostIds = [];
  const seenPostIds = new Set();
  const pendingAuthorIds = [];
  const seenAuthorIds = new Set();
  const pendingRingAuthorIds = [];
  const seenRingAuthorIds = new Set();

  if (viewerUid && Array.isArray(posts)) {
    for (const post of posts) {
      if (!post || !post.id) continue;
      if (!post.isAd && post.type !== 'ad' && !seenPostIds.has(post.id) && !resolvedPostIdsRef.current.has(post.id)) {
        seenPostIds.add(post.id);
        if (pendingPostIds.length < MAX_BATCH_IDS) pendingPostIds.push(post.id);
      }
      const authorId = post.authorId || post.userId || post.author?.id || post.creatorId;
      if (
        authorId &&
        authorId !== viewerUid &&
        !seenAuthorIds.has(authorId) &&
        !resolvedAuthorIdsRef.current.has(authorId)
      ) {
        seenAuthorIds.add(authorId);
        if (pendingAuthorIds.length < MAX_BATCH_IDS) pendingAuthorIds.push(authorId);
      }
      if (
        authorId &&
        !seenRingAuthorIds.has(authorId) &&
        !resolvedRingAuthorIdsRef.current.has(authorId)
      ) {
        seenRingAuthorIds.add(authorId);
        if (pendingRingAuthorIds.length < MAX_BATCH_IDS) pendingRingAuthorIds.push(authorId);
      }
    }
  }

  const postBatchKey = pendingPostIds.join(',');
  const authorBatchKey = pendingAuthorIds.join(',');
  const ringAuthorBatchKey = pendingRingAuthorIds.join(',');

  useEffect(() => {
    if (!viewerUid) {
      isFollowerByAuthorIdRef.current = {};
      setViewerStatesByPostId({});
      setFollowStateByAuthorId({});
      setIsFollowerByAuthorId({});
      setVibeRingByAuthorId({});
      setHydrating(false);
      return undefined;
    }

    const postIds = postBatchKey ? postBatchKey.split(',') : [];
    const authorIds = authorBatchKey ? authorBatchKey.split(',') : [];
    const ringAuthorIds = ringAuthorBatchKey ? ringAuthorBatchKey.split(',') : [];
    if (postIds.length === 0 && authorIds.length === 0 && ringAuthorIds.length === 0) return undefined;

    const seq = ++requestSeqRef.current;
    let cancelled = false;
    setHydrating(true);

    (async () => {
      const [likedRes, savedRes, edgesRes, ringsRes] = await Promise.allSettled([
        postIds.length > 0 && typeof firestoreService.getLikedPostIds === 'function'
          ? firestoreService.getLikedPostIds(viewerUid, postIds)
          : Promise.resolve(new Set()),
        postIds.length > 0 && typeof firestoreService.getSavedPostIds === 'function'
          ? firestoreService.getSavedPostIds(viewerUid, postIds)
          : Promise.resolve(new Set()),
        authorIds.length > 0
          ? import('../services/socialGraphService.js').then(({ getSocialGraphService }) => {
              const graph = getSocialGraphService();
              // Pre-warm safety edges in the background so PostCard Follow/Block taps hit RAM in 0ms.
              if (typeof graph.getHiddenAuthorIds === 'function') {
                graph.getHiddenAuthorIds(viewerUid).catch(logIgnored('src/hooks/useFeedCardHydration.js:getHiddenAuthorIds'));
              }
              return graph.getEdgeSet(viewerUid, authorIds, { include: ['follow'] });
            })
          : Promise.resolve(new Map()),
        ringAuthorIds.length > 0
          ? import('../services/storyService.js')
              .then((mod) => {
                const storySvc = mod?.getStoryService?.() || mod?.default || null;
                if (!storySvc || typeof storySvc.getUserVibeRingStates !== 'function') return new Map();
                return storySvc.getUserVibeRingStates(ringAuthorIds, viewerUid);
              })
              .catch(() => new Map())
          : Promise.resolve(new Map()),
      ]);

      if (cancelled || seq !== requestSeqRef.current || lastViewerUidRef.current !== viewerUid) return;

      const likedSet = likedRes.status === 'fulfilled' && likedRes.value instanceof Set ? likedRes.value : null;
      const savedSet = savedRes.status === 'fulfilled' && savedRes.value instanceof Set ? savedRes.value : null;
      const likedComplete = Boolean(likedSet) && likedSet.complete !== false;
      const savedComplete = Boolean(savedSet) && savedSet.complete !== false;

      if (postIds.length > 0 && (likedSet || savedSet)) {
        if (likedComplete && savedComplete) {
          postIds.forEach((id) => resolvedPostIdsRef.current.add(id));
        }
        setViewerStatesByPostId((prev) => {
          const next = { ...prev };
          for (const id of postIds) {
            const existing = prev[id];
            next[id] = {
              // A true hit is authoritative even from a partial read; a miss
              // is only authoritative when the chunk completed.
              liked: likedSet?.has(id) ? true : (likedComplete ? false : existing?.liked),
              saved: savedSet?.has(id) ? true : (savedComplete ? false : existing?.saved),
              hydrated: likedComplete && savedComplete,
            };
          }
          return next;
        });
        if ((!likedComplete || !savedComplete) && retryCountRef.current < 3) {
          retryCountRef.current += 1;
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            if (!cancelled) setRetryNonce((n) => n + 1);
          }, 1500);
        } else if (likedComplete && savedComplete) {
          retryCountRef.current = 0;
        }
      }

      const edgesOk = authorIds.length === 0 || (edgesRes.status === 'fulfilled' && edgesRes.value instanceof Map);
      if (authorIds.length > 0 && edgesRes.status === 'fulfilled' && edgesRes.value instanceof Map) {
        const edgeMap = edgesRes.value;
        const now = Date.now();
        authorIds.forEach((id) => resolvedAuthorIdsRef.current.add(id));
        setFollowStateByAuthorId((prev) => {
          const next = { ...prev };
          for (const authorId of authorIds) {
            const recentMut = recentFollowMutationsRef.current.get(authorId);
            if (recentMut && now - recentMut.at < 30000) {
              next[authorId] = recentMut.followState;
              continue;
            }
            const edge = edgeMap.get(authorId);
            if (!edge) continue;
            next[authorId] = edge.isFollowing
              ? 'following'
              : edge.requestStatus === 'pending'
                ? 'requested'
                : edge.isFollower
                  ? 'follow_back'
                  : 'none';
          }
          return next;
        });
        setIsFollowerByAuthorId((prev) => {
          const next = { ...prev };
          for (const authorId of authorIds) {
            const recentMut = recentFollowMutationsRef.current.get(authorId);
            if (recentMut && now - recentMut.at < 30000 && typeof recentMut.isFollower === 'boolean') {
              next[authorId] = recentMut.isFollower;
              continue;
            }
            const edge = edgeMap.get(authorId);
            if (!edge) continue;
            next[authorId] = Boolean(edge.isFollower);
          }
          isFollowerByAuthorIdRef.current = next;
          return next;
        });
      }

      const postsOk = postIds.length === 0 || (likedComplete && savedComplete);
      if ((!postsOk || !edgesOk) && retryCountRef.current < 3 && !retryTimerRef.current) {
        retryCountRef.current += 1;
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          if (!cancelled) setRetryNonce((n) => n + 1);
        }, 1500);
      } else if (postsOk && edgesOk) {
        retryCountRef.current = 0;
      }

      if (ringAuthorIds.length > 0 && ringsRes.status === 'fulfilled' && ringsRes.value instanceof Map) {
        const ringMap = ringsRes.value;
        ringAuthorIds.forEach((id) => resolvedRingAuthorIdsRef.current.add(id));
        setVibeRingByAuthorId((prev) => {
          const next = { ...prev };
          for (const authorId of ringAuthorIds) {
            const ring = ringMap.get(authorId);
            next[authorId] = ring
              ? { hasStory: Boolean(ring.hasStory), hasUnseen: Boolean(ring.hasUnseen) }
              : { hasStory: false, hasUnseen: false };
          }
          return next;
        });
      }

      setHydrating(false);
    })();

    return () => {
      cancelled = true;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [viewerUid, postBatchKey, authorBatchKey, ringAuthorBatchKey, retryNonce, vibesNonce]);

  // Cross-device truth: a like/follow made on another device (or in another
  // tab) must not stay invisible for the lifetime of the mounted card. Cooldown
  // prevents focus + visibilitychange pairs from double-firing read batches.
  const lastRehydrateAtRef = useRef(0);
  const lastVibeRefreshAtRef = useRef(0);
  useEffect(() => {
    if (!viewerUid) return undefined;
    const REHYDRATE_COOLDOWN_MS = 3 * 60 * 1000;
    const VIBES_EVENT_COOLDOWN_MS = 1500;
    const rehydrate = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastRehydrateAtRef.current < REHYDRATE_COOLDOWN_MS) return;
      lastRehydrateAtRef.current = now;
      resolvedPostIdsRef.current = new Set();
      resolvedAuthorIdsRef.current = new Set();
      resolvedRingAuthorIdsRef.current = new Set();
      retryCountRef.current = 0;
      setRetryNonce((n) => n + 1);
    };
    const refreshVibeRings = () => {
      const now = Date.now();
      if (now - lastVibeRefreshAtRef.current < VIBES_EVENT_COOLDOWN_MS) return;
      lastVibeRefreshAtRef.current = now;
      resolvedRingAuthorIdsRef.current = new Set();
      setVibesNonce((n) => n + 1);
    };
    window.addEventListener('focus', rehydrate);
    document.addEventListener('visibilitychange', rehydrate);
    window.addEventListener('arvdoul:vibes_updated', refreshVibeRings);
    window.addEventListener('arvdoul:vibes_viewed', refreshVibeRings);
    window.addEventListener('arvdoul:vibes_seen', refreshVibeRings);
    return () => {
      window.removeEventListener('focus', rehydrate);
      document.removeEventListener('visibilitychange', rehydrate);
      window.removeEventListener('arvdoul:vibes_updated', refreshVibeRings);
      window.removeEventListener('arvdoul:vibes_viewed', refreshVibeRings);
      window.removeEventListener('arvdoul:vibes_seen', refreshVibeRings);
    };
  }, [viewerUid]);

  useEffect(() => {
    if (!viewerUid) return undefined;
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      if (detail.actorUserId && detail.actorUserId !== viewerUid) return;
      resolvedAuthorIdsRef.current.add(detail.targetUserId);
      const knownIsFollower = isFollowerByAuthorIdRef.current?.[detail.targetUserId] === true;
      const effectiveState = (
        detail.followState === 'none' &&
        typeof detail.isFollower !== 'boolean' &&
        knownIsFollower
      ) ? 'follow_back' : detail.followState;
      const resolvedIsFollower = typeof detail.isFollower === 'boolean'
        ? detail.isFollower
        : effectiveState === 'follow_back'
          ? true
          : undefined;
      recentFollowMutationsRef.current.set(detail.targetUserId, {
        at: Date.now(),
        followState: effectiveState,
        isFollower: resolvedIsFollower,
      });
      setFollowStateByAuthorId((prev) => ({
        ...prev,
        [detail.targetUserId]: effectiveState,
      }));
      if (typeof detail.isFollower === 'boolean' || effectiveState === 'follow_back') {
        setIsFollowerByAuthorId((prev) => {
          const nextVal = effectiveState === 'follow_back' ? true : detail.isFollower;
          const next = {
            ...prev,
            [detail.targetUserId]: nextVal,
          };
          isFollowerByAuthorIdRef.current = next;
          return next;
        });
      }
    };
    const onPostMutated = (evt) => {
      const detail = evt?.detail;
      if (!detail?.postId || !detail?.type) return;
      if (detail.viewerId && detail.viewerId !== viewerUid) return;
      if (
        detail.type !== 'liked' &&
        detail.type !== 'unliked' &&
        detail.type !== 'saved' &&
        detail.type !== 'unsaved'
      ) {
        return;
      }
      resolvedPostIdsRef.current.add(detail.postId);
      setViewerStatesByPostId((prev) => {
        const existing = prev[detail.postId] || {};
        const nextEntry = {
          liked:
            detail.type === 'liked'
              ? true
              : detail.type === 'unliked'
                ? false
                : Boolean(existing.liked),
          saved:
            detail.type === 'saved'
              ? true
              : detail.type === 'unsaved'
                ? false
                : Boolean(existing.saved),
          hydrated: true,
        };
        if (
          existing.hydrated &&
          existing.liked === nextEntry.liked &&
          existing.saved === nextEntry.saved
        ) {
          return prev;
        }
        return {
          ...prev,
          [detail.postId]: nextEntry,
        };
      });
    };
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    window.addEventListener('arvdoul:post_mutated', onPostMutated);
    return () => {
      window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
      window.removeEventListener('arvdoul:post_mutated', onPostMutated);
    };
  }, [viewerUid]);

  return {
    viewerStatesByPostId,
    followStateByAuthorId,
    isFollowerByAuthorId,
    vibeRingByAuthorId,
    hydrating,
  };
}

export default useFeedCardHydration;
