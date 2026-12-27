// src/screens/PostDetails.jsx

import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';
import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { useParams, useNavigate } from 'react-router-dom';
import { motion, useMotionValue } from 'framer-motion';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import firestoreService from '../services/firestoreService.js';
import { trackAnalyticsEvent } from '../services/analyticsService';
import PostCard from './PostCard.jsx';
import { useAuthorStanding } from '../hooks/useAuthorStanding';
import { ArrowLeft, Share2 } from 'lucide-react';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { triggerHaptic } from '../utils/haptics';
import { CommentsSkeleton } from '../components/UI/Skeleton.jsx';
import { countersManager } from '../utils/CountersManager.js';
import { patchWarmFeedPost } from '../utils/localContentCache.js';
import { getPostUrl, shareUrl } from '../utils/shareUtils.js';
import { lazyWithRetry } from '../utils/lazyWithRetry.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

const CommentsDrawer = lazyWithRetry(() => import('./CommentsDrawer.jsx'), 'CommentsDrawer');
const PostOptionsDrawer = lazyWithRetry(() => import('./PostOptionsDrawer.jsx'), 'PostOptionsDrawer');

export default function PostDetails() {
  const { postId } = useParams();
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { hasTopAppBar } = useLayoutChrome();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const [post, setPost] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showComments, setShowComments] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const dragX = useMotionValue(0);
  const [exitAnimating, setExitAnimating] = useState(false);
  const winWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
  const authorStanding = useAuthorStanding(post ? [post] : []);
  const [vibeRing, setVibeRing] = useState(null);

  useEffect(() => {
    const authorId = post?.authorId || post?.userId || post?.author?.id || post?.creatorId;
    const viewerUid = currentUser?.uid || null;
    if (!authorId || !viewerUid) {
      setVibeRing(null);
      return undefined;
    }
    let cancelled = false;
    const loadRing = async () => {
      try {
        const mod = await import('../services/storyService.js');
        const svc = mod?.getStoryService?.() || mod?.default || null;
        if (!svc || typeof svc.getUserVibeRingStates !== 'function') return;
        const map = await svc.getUserVibeRingStates([authorId], viewerUid);
        if (cancelled || !(map instanceof Map)) return;
        const entry = map.get(authorId);
        setVibeRing(entry ? { hasStory: Boolean(entry.hasStory), hasUnseen: Boolean(entry.hasUnseen) } : null);
      } catch (error) { logIgnored('src/screens/PostDetails.jsx:62')(error);
        /* non-fatal ring lookup */
      }
    };
    loadRing();
    window.addEventListener('arvdoul:vibes_updated', loadRing);
    window.addEventListener('arvdoul:vibes_viewed', loadRing);
    window.addEventListener('arvdoul:vibes_seen', loadRing);
    return () => {
      cancelled = true;
      window.removeEventListener('arvdoul:vibes_updated', loadRing);
      window.removeEventListener('arvdoul:vibes_viewed', loadRing);
      window.removeEventListener('arvdoul:vibes_seen', loadRing);
    };
  }, [post?.authorId, post?.userId, post?.author?.id, post?.creatorId, currentUser?.uid]);

  const loadPost = useCallback(async () => {
    if (!postId) {
      setError('Post not found');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await raceWithTimeout(
        firestoreService.getPost(postId, { viewerId: currentUser?.uid || null }),
        10000,
        { timeoutError: 'Loading post timed out.' }
      );
      if (result.success) setPost(result.post);
      else setError('Post not found');
    } catch {
      setError('Failed to load post');
    } finally {
      setLoading(false);
    }
  }, [postId, currentUser?.uid]);

  useEffect(() => { loadPost(); }, [loadPost]);

  useEffect(() => {
    const onStatsSynced = (e) => {
      const { postId: syncedId, stats } = e?.detail || {};
      if (!syncedId || syncedId !== postId || !stats || typeof stats !== 'object') return;
      setPost((prev) => {
        if (!prev) return prev;
        return { ...prev, stats: { ...(prev.stats || {}), ...stats } };
      });
    };
    window.addEventListener('arvdoul:post_stats_synced', onStatsSynced);
    return () => window.removeEventListener('arvdoul:post_stats_synced', onStatsSynced);
  }, [postId]);

  const handleDragEnd = (event, info) => {
    if (info.offset.x > 80 && info.velocity.x > 500) {
      setExitAnimating(true);
      setTimeout(() => navigate(-1), 300);
    } else dragX.set(0);
  };

  const sharedOnceRef = useRef(false);
  useEffect(() => {
    sharedOnceRef.current = false;
  }, [postId]);
  const handleShare = useCallback(async () => {
    triggerHaptic('light');
    const isVideo = ['video', 'reel', 'spark'].includes(String(post?.type || '').toLowerCase()) ||
      Boolean(post?.isReel || post?.isSpark || (post?.canonicalPostId && (post?.videoUrl || post?.videoURL)));
    let targetUrl = window.location.href;
    if (post?.id) {
      try {
        targetUrl = getPostUrl(post.id, { isVideo, canonicalPostId: post?.canonicalPostId });
      } catch {
        targetUrl = window.location.href;
      }
    }
    let result = { shared: false, copied: false, cancelled: false };
    try {
      result = await shareUrl(targetUrl, {
        title: post?.content?.substring(0, 100) || 'Arvdoul post',
      });
      if (result.copied) toast.success('Link copied');
    } catch {
      toast.error('Could not copy link');
      return;
    }

    const shared = result.shared || result.copied;
    if (
      shared &&
      post?.id &&
      currentUser?.uid &&
      !sharedOnceRef.current &&
      !firestoreService.hasUserSharedPost?.(post.id, currentUser.uid)
    ) {
      sharedOnceRef.current = true;
      try {
        const res = await firestoreService.sharePost?.(post.id, currentUser.uid, {
          channel: result.shared ? 'native' : 'copy',
        });
        if (res?.counted === true) {
          const nextShares = (post.stats?.shares ?? 0) + 1;
          const nextStats = { ...(post.stats || {}), shares: nextShares };
          setPost((prev) => (prev ? { ...prev, stats: { ...(prev.stats || {}), shares: nextShares } } : prev));
          countersManager.seedCachedCounts({ docPath: `posts/${post.id}`, stats: { shares: nextShares } });
          patchWarmFeedPost(currentUser.uid, post.id, (p) => ({
            ...p,
            stats: { ...(p.stats || {}), shares: nextShares },
          }));
          window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
            detail: { type: 'shared', postId: post.id, counted: true, stats: nextStats },
          }));
        }
      } catch (e) {
        sharedOnceRef.current = false;
        __log.warn('[PostDetails] share not recorded', e?.message);
      }
    }
  }, [post?.id, post?.type, post?.isReel, post?.isSpark, post?.canonicalPostId, post?.videoUrl, post?.videoURL, post?.content, post?.stats, currentUser?.uid]);

  useEffect(() => {
    const onDetailShare = () => {
      handleShare();
    };
    window.addEventListener('arvdoul:share_detail', onDetailShare);
    return () => window.removeEventListener('arvdoul:share_detail', onDetailShare);
  }, [handleShare]);

  if (loading) {
    return (
      <div className={hasTopAppBar ? 'min-h-[60vh] flex items-center justify-center' : `min-h-[100dvh] flex items-center justify-center ${'arv-page'}`}>
        <div className="w-12 h-12 border-4 border-[var(--arv-info)] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (error || !post) {
    return (
      <div className={hasTopAppBar ? 'min-h-[60vh] flex items-center justify-center p-4' : `min-h-[100dvh] flex items-center justify-center p-4 ${'arv-page'}`}>
        <div className="text-center max-w-md">
          <h2 className="text-xl font-bold mb-3 text-arv-ink dark:text-onmedia">{error || 'Post not found'}</h2>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={loadPost}
              className={`px-4 py-2 rounded-xl font-semibold text-sm border transition-colors ${isDark ? 'border-white/15 bg-white/10 text-onmedia hover:bg-white/15' : 'border-arv-line bg-white text-arv-ink hover:bg-[var(--arv-surface-hover)]'}`}
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => navigate('/home')}
              className="px-4 py-2 rounded-xl bg-arvdoul-gradient text-onmedia font-semibold text-sm shadow-md"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        hasTopAppBar
          ? 'flex-1 min-h-full flex flex-col'
          : `fixed inset-0 z-50 flex flex-col ${'arv-page'}`
      }
    >
      {!hasTopAppBar && (
        <>
          <div className="absolute top-4 left-4 z-20">
            <button type="button" onClick={() => navigate(-1)} aria-label="Back" className="p-2 rounded-full bg-black/50 backdrop-blur-sm text-onmedia">
              <ArrowLeft className="w-6 h-6" />
            </button>
          </div>
          <button type="button" onClick={handleShare} aria-label="Share" className="absolute top-4 right-4 z-20 p-2 rounded-full bg-black/50 backdrop-blur-sm text-onmedia">
            <Share2 className="w-6 h-6" />
          </button>
        </>
      )}

      <motion.div
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.1}
        onDragEnd={handleDragEnd}
        style={{ x: dragX }}
        className={`flex-1 overflow-y-auto ${exitAnimating ? 'pointer-events-none' : ''}`}
        animate={exitAnimating ? { x: winWidth } : {}}
        transition={{ duration: 0.3 }}
      >
        <div className={hasTopAppBar ? 'max-w-3xl mx-auto pt-3 sm:pt-5 pb-24 px-3 sm:px-4' : 'max-w-3xl mx-auto pt-16 pb-24 px-4'}>
          <ErrorBoundary>
            <PostCard
              post={post}
              currentUser={currentUser}
              navigate={navigate}
              onOpenComments={() => setShowComments(true)}
              onOpenOptions={() => setShowOptions(true)}
              isVisible
              enableRealtimeStats
              authorStanding={authorStanding[post.authorId || post.userId || post.author?.id || post.creatorId]}
              vibeRing={vibeRing}
            />
          </ErrorBoundary>
        </div>
      </motion.div>

      {showComments && (
        <Suspense
          fallback={
            <>
              <div
                onClick={() => setShowComments(false)}
                className="fixed inset-0 bg-black/60 backdrop-blur z-[90]"
              />
              <div
                className={`fixed bottom-0 left-0 right-0 z-[91] h-[85vh] rounded-t-3xl shadow-2xl flex flex-col border-t ${
                  isDark
                    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] text-onmedia border-white/10'
                    : 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] text-arv-ink border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)]'
                }`}
              >
                <div className="px-4 py-3 border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 flex items-center justify-between">
                  <h3 className="font-bold text-lg">Comments</h3>
                  <button
                    type="button"
                    onClick={() => setShowComments(false)}
                    aria-label="Close comments"
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    <span className="text-lg leading-none">×</span>
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto">
                  <CommentsSkeleton isDark={isDark} count={5} />
                </div>
              </div>
            </>
          }
        >
          <CommentsDrawer
            isOpen={showComments}
            onClose={() => setShowComments(false)}
            post={post}
            currentUser={currentUser}
            theme={isDark ? 'dark' : 'light'}
            onCommentAdded={() => {
              const nextComments = (post?.stats?.comments ?? 0) + 1;
              countersManager.seedCachedCounts({ docPath: `posts/${post.id}`, stats: { comments: nextComments } });
              if (currentUser?.uid) {
                patchWarmFeedPost(currentUser.uid, post.id, (p) => ({
                  ...p,
                  stats: { ...(p.stats || {}), comments: nextComments },
                }));
              }
              window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
                detail: { postId: post.id, stats: { ...(post?.stats || {}), comments: nextComments } },
              }));
              setPost((prev) =>
                prev ? { ...prev, stats: { ...(prev.stats || {}), comments: (prev.stats?.comments ?? 0) + 1 } } : prev
              );
            }}
            onCommentDeleted={() => {
              const nextComments = Math.max(0, (post?.stats?.comments ?? 1) - 1);
              countersManager.seedCachedCounts({ docPath: `posts/${post.id}`, stats: { comments: nextComments } });
              if (currentUser?.uid) {
                patchWarmFeedPost(currentUser.uid, post.id, (p) => ({
                  ...p,
                  stats: { ...(p.stats || {}), comments: nextComments },
                }));
              }
              window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
                detail: { postId: post.id, stats: { ...(post?.stats || {}), comments: nextComments } },
              }));
              setPost((prev) =>
                prev
                  ? { ...prev, stats: { ...(prev.stats || {}), comments: Math.max(0, (prev.stats?.comments ?? 1) - 1) } }
                  : prev
              );
            }}
          />
        </Suspense>
      )}
      {showOptions && (
        <Suspense fallback={null}>
          <PostOptionsDrawer
            isOpen={showOptions}
            onClose={() => setShowOptions(false)}
            post={post}
            currentUser={currentUser}
            theme={isDark ? 'dark' : 'light'}
            onPostDeleted={() => navigate('/home')}
            onPostRemoved={() => navigate('/home')}
            onPostUpdated={(_, updates) => {
              setPost((prev) => (prev ? { ...prev, ...updates } : prev));
              if (currentUser?.uid && post?.id) {
                patchWarmFeedPost(currentUser.uid, post.id, updates);
              }
              if (post?.id) {
                window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
                  detail: { type: 'updated', postId: post.id, updates },
                }));
              }
            }}
            onAnalytics={trackAnalyticsEvent}
          />
        </Suspense>
      )}
    </div>
  );
}