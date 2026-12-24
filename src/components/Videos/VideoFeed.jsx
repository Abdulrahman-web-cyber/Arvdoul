// src/components/Videos/VideoFeed.jsx
//
// Vertical snap Sparks feed with gesture support, interactive modals, and bounded preloading

import { useRef, useState, useEffect, useCallback, useMemo, memo } from 'react';
import { logIgnored } from '../../utils/logIgnored.js';
import { motion, AnimatePresence } from 'framer-motion';
import { useSwipeable } from 'react-swipeable';
import { useVideoStore } from '../../store/videoStore';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import VideoCard from './VideoCard';
import SparkModals from './SparkModals.jsx';
import VideoTopBar from './VideoTopBar';
import videoService from '../../services/videoService';
import settingsService from '../../services/settingsService';
import { Loader2, RefreshCw, AlertCircle, ChevronUp, ChevronDown } from 'lucide-react';
import PropTypes from 'prop-types';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { TopAppLoadingBanner } from '../Navigation/RouteProgressBar';
import { SparksSkeleton } from '../UI/Skeleton.jsx';
import { getAdaptiveTuning, getDeviceCapabilities } from '../../utils/deviceCapabilities.js';
import { writeWarmSparks } from '../../utils/localContentCache.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { LazyImage } from '../Shared/LazyImage';
import {
  useSparkViewTracking,
  useSparkCreatorFollowMap,
  toggleSparkLike,
  toggleSparkSave,
  adjustSparkCounter,
} from '../../hooks/useSparkInteractions.js';

/**
 * VideoFeed - Vertical snap Spark feed with gesture navigation and rich overlays
 */
const VideoFeed = memo(({
  videos: rawVideos = [],
  loading = false,
  loadingMore = false,
  error = null,
  onLoadMore,
  onRefresh,
  hasMore = true,
  feedType = 'sparks',
  onFeedTypeChange,
  onOpenSearch,
  onCreateVideo,
  viewMode = 'feed',
  onToggleViewMode,
  onOpenReels,
  externalFollowStates = null,
  onCreatorFollowStateChange = null,
}) => {
  const containerRef = useRef(null);
  const { isDark } = useTheme();
  const { blurEnabled, motionEnabled, autoplayVideo } = useAdaptiveMaterial();
  const storeIndex = useVideoStore((s) => s.currentIndex);
  const notInterestedIds = useVideoStore((s) => s.notInterestedIds);
  const storeSetIndex = useCallback((idx) => useVideoStore.getState().setCurrentIndex(idx), []);
  const updateVideo = useCallback((id, patch) => useVideoStore.getState().updateVideo(id, patch), []);
  const removeVideo = useCallback((id) => useVideoStore.getState().removeVideo(id), []);
  const [currentIndex, setCurrentIndex] = useState(() => Math.max(0, storeIndex || 0));
  const [showComments, setShowComments] = useState(false);
  const [showShareSheet, setShowShareSheet] = useState(false);
  const [showGiftModal, setShowGiftModal] = useState(false);
  const [showReportSheet, setShowReportSheet] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState(null);

  const { user } = useAuth();
  // Autoplay is a motion AND data preference: reduced motion, Save-Data, Lite
  // Mode and constrained networks all start on a poster with tap-to-play.
  const autoPlayEnabled = settingsService.getCachedSettings(user?.uid)?.playback?.autoPlayVideos !== false
    && autoplayVideo;

  const videos = useMemo(() => {
    if (!Array.isArray(notInterestedIds) || notInterestedIds.length === 0) return rawVideos;
    const blocked = new Set(notInterestedIds);
    return rawVideos.filter((v) => v?.id && !blocked.has(v.id));
  }, [rawVideos, notInterestedIds]);

  const safeIndex = videos.length > 0 ? Math.min(currentIndex, videos.length - 1) : 0;

  // Restore scroll position when returning from GridView with a selected video index.
  useEffect(() => {
    if (!containerRef.current || videos.length === 0) return;
    const target = Math.max(0, Math.min(storeIndex || 0, videos.length - 1));
    if (target !== currentIndex) setCurrentIndex(target);
    const { clientHeight, scrollTop } = containerRef.current;
    if (clientHeight > 0 && Math.abs(scrollTop - target * clientHeight) > 8) {
      containerRef.current.scrollTo({ top: target * clientHeight, behavior: 'auto' });
    }
  }, [storeIndex, videos.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (videos.length > 0 && currentIndex >= videos.length) {
      const clamped = videos.length - 1;
      setCurrentIndex(clamped);
      storeSetIndex(clamped);
    }
  }, [videos.length, currentIndex, storeSetIndex]);

  const activeVideoId = videos[safeIndex]?.id;
  useSparkViewTracking(
    activeVideoId,
    user?.uid,
    (id, meta) => videoService.recordVideoView(id, meta),
    'VideoFeed'
  );

  const hasExternalFollowStates = externalFollowStates instanceof Map;
  const creatorIds = useMemo(
    () => (hasExternalFollowStates ? [] : videos.map((v) => v.userId || v.authorId || v.creator?.id).filter(Boolean)),
    [hasExternalFollowStates, videos]
  );
  const loadFollowStates = useCallback(async (uid, ids) => {
    const { getUserService } = await import('../../services/userService.js');
    return getUserService().getFollowStates(uid, ids);
  }, []);
  const { followStates: internalFollowStates, setCreatorFollowState: setInternalCreatorFollowState } = useSparkCreatorFollowMap(
    creatorIds,
    hasExternalFollowStates ? null : user?.uid,
    loadFollowStates
  );
  const followStates = hasExternalFollowStates ? externalFollowStates : internalFollowStates;
  const setCreatorFollowState = useCallback(
    (creatorId, nextState) => {
      if (typeof onCreatorFollowStateChange === 'function') {
        onCreatorFollowStateChange(creatorId, nextState);
      } else {
        setInternalCreatorFollowState(creatorId, nextState);
      }
    },
    [onCreatorFollowStateChange, setInternalCreatorFollowState]
  );

  const currentVideo = videos[safeIndex] || videos[0] || null;
  const activeModalVideo = selectedVideo
    ? videos.find((v) => v.id === selectedVideo.id) || selectedVideo
    : currentVideo;

  // Preload a small, adaptive window of adjacent progressive assets (skipping signed HLS manifests
  // and skipping prefetch altogether on Save-Data / 2G / Lite Mode devices).
  const preloadRef = useRef(new Map());

  useEffect(() => {
    const tuning = getAdaptiveTuning();
    const caps = getDeviceCapabilities();
    const skipPreload = tuning.isLiteMode || caps.saveData || caps.networkQuality === 'poor';
    const maxWindow = skipPreload ? 0 : Math.min(2, tuning.maxCachedVideos || 2);
    const wanted = [];
    for (let offset = 0; offset < maxWindow; offset++) {
      if (videos[safeIndex + offset]) wanted.push(videos[safeIndex + offset]);
    }
    const wantedIds = new Set(wanted.map((v) => v.id));

    for (const [id, el] of preloadRef.current) {
      if (!wantedIds.has(id)) {
        el.removeAttribute('src');
        el.load();
        preloadRef.current.delete(id);
      }
    }
    if (skipPreload) return;
    for (const vid of wanted) {
      if (preloadRef.current.has(vid.id)) continue;
      const candidateUrl = vid.signedUrl || vid.videoUrl || vid.url || '';
      const isHls = /\.m3u8(\?|$)/i.test(candidateUrl) || candidateUrl.includes('stream.mux.com/');
      if (!candidateUrl || isHls) continue;
      const el = document.createElement('video');
      el.preload = 'metadata';
      el.muted = true;
      el.src = candidateUrl;
      preloadRef.current.set(vid.id, el);
    }

    // Single-lookahead Mux signed URL warm prefetch so swiping to next Spark starts immediately
    const nextVid = videos[safeIndex + 1];
    const nextCacheKey = nextVid?.canonicalPostId || nextVid?.id || null;
    const isNextPaid = nextVid?.monetization?.type === 'ppv' || nextVid?.monetization?.type === 'pay_per_view';
    if (
      nextVid?.muxPlaybackId &&
      nextCacheKey &&
      !isNextPaid &&
      !nextVid?.signedUrl &&
      !useVideoStore.getState().getSignedUrl?.(nextCacheKey)
    ) {
      videoService
        .getMuxPlaybackUrl({
          playbackId: nextVid.muxPlaybackId,
          postId: nextVid.canonicalPostId || nextVid.id,
          videoId: nextVid.id,
        })
        .then((signed) => {
          if (signed?.url) {
            useVideoStore.getState().setSignedUrl?.(nextCacheKey, {
              url: signed.url,
              thumbnailUrl: signed.thumbnailUrl || null,
              storyboardUrl: signed.storyboardUrl || null,
            });
          }
        })
        .catch(logIgnored('src/components/Videos/VideoFeed.jsx:200'));
    }
  }, [videos, safeIndex]);

  useEffect(() => {
    const preloaders = preloadRef.current;
    return () => {
      for (const el of preloaders.values()) {
        el.removeAttribute('src');
        el.load();
      }
      preloaders.clear();
    };
  }, []);

  const scrollToIndex = useCallback((index) => {
    if (!containerRef.current) return;
    const clamped = Math.max(0, Math.min(index, videos.length - 1));
    setCurrentIndex(clamped);
    storeSetIndex(clamped);

    containerRef.current.scrollTo({
      top: clamped * containerRef.current.clientHeight,
      behavior: 'smooth',
    });
  }, [videos.length, storeSetIndex]);

  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollTop, clientHeight } = containerRef.current;
    if (!clientHeight) return;
    const newIndex = Math.round(scrollTop / clientHeight);

    if (newIndex !== currentIndex && newIndex >= 0 && newIndex < videos.length) {
      setCurrentIndex(newIndex);
      storeSetIndex(newIndex);

      if (newIndex >= videos.length - 2 && hasMore && onLoadMore && !loading && !loadingMore) {
        onLoadMore();
      }
    }
  }, [currentIndex, videos.length, hasMore, onLoadMore, loading, loadingMore, storeSetIndex]);

  useEffect(() => {
    const isTypingTarget = (target) => {
      if (!target || typeof target.tagName !== 'string') return false;
      const tag = target.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true;
    };

    const handleKeyDown = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // A shortcut must never steal a keystroke from the comment composer or
      // search box — typing "j" in a comment used to jump the feed.
      if (isTypingTarget(e.target)) return;

      const anyOverlay = showComments || showShareSheet || showGiftModal || showReportSheet;
      if (e.key === 'Escape') {
        if (anyOverlay) {
          e.preventDefault();
          setShowComments(false);
          setShowShareSheet(false);
          setShowGiftModal(false);
          setShowReportSheet(false);
        }
        return;
      }
      if (anyOverlay) return;

      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        scrollToIndex(safeIndex + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        scrollToIndex(safeIndex - 1);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        useVideoStore.getState().toggleMute();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [safeIndex, scrollToIndex, showComments, showShareSheet, showGiftModal, showReportSheet]);

  const handlers = useSwipeable({
    vertical: true,
    onSwipedUp: () => {
      if (safeIndex < videos.length - 1) {
        scrollToIndex(safeIndex + 1);
      }
    },
    onSwipedDown: () => {
      if (safeIndex > 0) {
        scrollToIndex(safeIndex - 1);
      }
    },
    trackMouse: false,
    delta: 50,
  });

  const syncWarmFeed = useCallback(() => {
    const currentList = useVideoStore.getState().videos;
    if (Array.isArray(currentList) && currentList.length > 0) {
      writeWarmSparks(user?.uid || null, currentList.slice(0, 30), feedType);
    }
  }, [user?.uid, feedType]);

  const handleLike = useCallback((video) => {
    if (!video) return;
    const applyLikeState = ({ isLiked, likes }) => {
      const formatted = likes === null
        ? { likes: null, likesFormatted: null, stats: { ...(video.stats || {}), likes: null } }
        : {
          likes,
          likesFormatted: likes > 1000 ? `${(likes / 1000).toFixed(1)}K` : `${likes}`,
          stats: { ...(video.stats || {}), likes },
        };
      updateVideo(video.id, { isLiked, ...formatted });
      syncWarmFeed();
    };
    toggleSparkLike({
      video,
      viewerUid: user?.uid,
      likeFn: (id) => videoService.likeVideo(id),
      applyState: applyLikeState,
    });
  }, [updateVideo, user?.uid, syncWarmFeed]);

  const handleComment = useCallback((video) => {
    setSelectedVideo(video);
    setShowComments(true);
  }, []);

  const handleShare = useCallback((video) => {
    setSelectedVideo(video);
    setShowShareSheet(true);
  }, []);

  const handleSave = useCallback((video) => {
    if (!video) return;
    const applySaveState = ({ isSaved, saves }) => {
      updateVideo(video.id, {
        isSaved,
        saves,
        stats: { ...(video.stats || {}), saves },
      });
      syncWarmFeed();
    };
    toggleSparkSave({
      video,
      viewerUid: user?.uid,
      saveFn: (id, uid) => videoService.saveVideo(id, uid),
      unsaveFn: (id, uid) => videoService.unsaveVideo(id, uid),
      applyState: applySaveState,
    });
  }, [updateVideo, user?.uid, syncWarmFeed]);

  const handleGift = useCallback((video) => {
    setSelectedVideo(video);
    setShowGiftModal(true);
  }, []);

  const handleReport = useCallback((video) => {
    setSelectedVideo(video);
    setShowReportSheet(true);
  }, []);

  const adjustCounter = useCallback((target, field, delta) => {
    if (!target?.id) return;
    const patch = adjustSparkCounter(target, field, delta, {
      seedIfUnknown: field === 'gifts' || (field === 'comments' && delta > 0),
    });
    if (patch) {
      updateVideo(target.id, patch);
      syncWarmFeed();
    }
  }, [updateVideo, syncWarmFeed]);

  return (
    <div
      className={`relative w-full h-full overflow-hidden select-none ${
        'arv-page'
      }`}
    >
      {/* Floating Top Bar Navigation */}
      <VideoTopBar
        activeTab={feedType}
        onTabChange={onFeedTypeChange}
        onOpenSearch={onOpenSearch}
        onCreateVideo={onCreateVideo}
        viewMode={viewMode}
        onToggleViewMode={onToggleViewMode}
        onOpenReels={onOpenReels}
      />

      {/* Main Snap Feed Container */}
      <div
        ref={containerRef}
        {...handlers}
        onScroll={handleScroll}
        className="h-full w-full overflow-y-auto snap-y snap-mandatory scroll-smooth no-scrollbar"
        style={{ scrollSnapType: 'y mandatory', scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {videos.length > 0 ? (() => {
          const tuning = getAdaptiveTuning();
          const caps = getDeviceCapabilities();
          const windowRadius = (tuning.isLiteMode || caps.saveData || caps.networkQuality === 'poor') ? 1 : 2;
          return videos.map((video, index) => {
            const withinWindow = Math.abs(index - safeIndex) <= windowRadius;
            const posterSrc = video?.thumbnailUrl || video?.thumbnail || video?.poster || '';
            return (
              <div
                key={video.id}
                className="h-full w-full flex-shrink-0 snap-start relative"
                style={{ scrollSnapAlign: 'start' }}
              >
                {withinWindow ? (
                  <VideoCard
                    video={video}
                    isActive={index === safeIndex}
                    autoPlay={autoPlayEnabled && index === safeIndex}
                    followedByViewer={Boolean(followStates.get(video.userId || video.authorId || video.creator?.id)?.isFollowing)}
                    requestPending={followStates.get(video.userId || video.authorId || video.creator?.id)?.requestStatus === 'pending'}
                    onLike={() => handleLike(video)}
                    onComment={() => handleComment(video)}
                    onShare={() => handleShare(video)}
                    onSave={() => handleSave(video)}
                    onGift={() => handleGift(video)}
                    onReport={() => handleReport(video)}
                    onFollow={(_creator, nextState) => {
                      const creatorId = video.userId || video.authorId || video.creator?.id;
                      if (!creatorId || !nextState) return;
                      setCreatorFollowState(creatorId, nextState);
                    }}
                  />
                ) : (
                  <div
                    className={`h-full w-full flex items-center justify-center ${
                      'arv-page'
                    }`}
                  >
                    {posterSrc ? (
                      <LazyImage
                        src={posterSrc}
                        alt={video?.title || 'Spark preview'}
                        className="w-full h-full lg:max-w-[440px] lg:aspect-[9/16] lg:rounded-3xl object-cover opacity-80"
                      />
                    ) : null}
                  </div>
                )}
              </div>
            );
          });
        })() : !loading && !error ? (
          <EmptyState onRefresh={onRefresh} isDark={isDark} motionEnabled={motionEnabled} />
        ) : null}

        {loadingMore && videos.length > 0 && (
          <div className={`h-24 flex items-center justify-center ${
            blurEnabled ? 'backdrop-blur' : ''
          } ${
            isDark ? 'bg-black/80' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)]'
          }`}>
            <Loader2 className="w-8 h-8 text-arvdoul-purple animate-spin" />
          </div>
        )}
      </div>

      {/* Desktop Flanking Stepper Controls */}
      {videos.length > 1 && (
        <div className="hidden lg:flex flex-col items-center gap-3 fixed right-8 top-1/2 -translate-y-1/2 z-30">
          <button
            type="button"
            onClick={() => scrollToIndex(safeIndex - 1)}
            disabled={safeIndex === 0}
            aria-label="Previous Spark"
            className={`w-11 h-11 rounded-full disabled:opacity-30 disabled:pointer-events-none border flex items-center justify-center transition-all active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              blurEnabled ? 'backdrop-blur' : ''
            } ${
              isDark
                ? 'bg-arv-surface-raised hover:bg-white/[0.15] border-white/15 text-onmedia'
                : 'bg-white/95 hover:bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink shadow-lg'
            }`}
          >
            <ChevronUp className="w-5 h-5" aria-hidden="true" />
          </button>
          <span className={`text-[11px] font-bold tabular-nums px-2.5 py-1 rounded-full border ${
            isDark
              ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] bg-arv-surface-raised border-white/15'
              : 'text-arv-ink bg-white/95 border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm'
          }`}>
            {safeIndex + 1} / {videos.length}
          </span>
          <button
            type="button"
            onClick={() => scrollToIndex(safeIndex + 1)}
            disabled={safeIndex >= videos.length - 1}
            aria-label="Next Spark"
            className={`w-11 h-11 rounded-full disabled:opacity-30 disabled:pointer-events-none border flex items-center justify-center transition-all active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              blurEnabled ? 'backdrop-blur' : ''
            } ${
              isDark
                ? 'bg-arv-surface-raised hover:bg-white/[0.15] border-white/15 text-onmedia'
                : 'bg-white/95 hover:bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink shadow-lg'
            }`}
          >
            <ChevronDown className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Cold-only Sparks skeleton when feed has no cached items yet */}
      {loading && videos.length === 0 && (
        <div className="absolute inset-0 z-30 flex flex-col">
          <TopAppLoadingBanner isAnimating={true} label="Loading sparks..." />
          <div className="flex-1 min-h-0">
            <SparksSkeleton isDark={isDark} />
          </div>
        </div>
      )}

      {/* Error State */}
      <AnimatePresence>
        {error && (
          <motion.div
            initial={motionEnabled ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={motionEnabled ? { opacity: 0 } : { opacity: 1 }}
            className={`absolute inset-0 flex flex-col items-center justify-center p-8 z-30 ${
              blurEnabled ? 'backdrop-blur' : ''
            } ${
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)]'
            }`}
          >
            <AlertCircle className="w-16 h-16 text-[var(--arv-error)] mb-4" />
            <h3 className={`text-xl font-black mb-2 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>Could Not Load Sparks</h3>
            <p className={`text-center mb-6 max-w-sm text-sm ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`}>{error}</p>
            <motion.button
              type="button"
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={onRefresh}
              className="flex items-center gap-2 px-6 py-3 min-h-[44px] rounded-full text-onmedia font-bold text-sm shadow-xl cursor-pointer hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <RefreshCw className="w-4 h-4" />
              Try Again
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      <SparkModals
        video={activeModalVideo}
        showComments={showComments}
        onCloseComments={() => setShowComments(false)}
        showShare={showShareSheet}
        onCloseShare={() => setShowShareSheet(false)}
        showReport={showReportSheet}
        onCloseReport={() => setShowReportSheet(false)}
        showGift={showGiftModal}
        onCloseGift={() => setShowGiftModal(false)}
        onAdjustCounter={adjustCounter}
        onSaveStateChange={(vidId, nextSaved) => {
          const v = videos.find((item) => item.id === vidId);
          if (!v) return;
          const delta = nextSaved === Boolean(v.isSaved) ? 0 : (nextSaved ? 1 : -1);
          const counterPatch = adjustSparkCounter(v, 'saves', delta);
          updateVideo(vidId, {
            isSaved: nextSaved,
            ...(counterPatch || {}),
          });
          syncWarmFeed();
        }}
        onDeleted={(deletedId) => {
          removeVideo(deletedId);
          syncWarmFeed();
          setSelectedVideo(null);
        }}
      />
    </div>
  );
});

VideoFeed.displayName = 'VideoFeed';

const EmptyState = memo(({ onRefresh, isDark, motionEnabled = true }) => (
  <div className={`h-full flex flex-col items-center justify-center p-8 text-center ${
    'arv-page'
  }`}>
    <div className={`w-24 h-24 mb-6 rounded-3xl border flex items-center justify-center shadow-2xl ${
      isDark ? 'bg-white/5 border-white/10' : 'bg-white border-arv-line'
    }`}>
      <RefreshCw className={`w-10 h-10 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_30%,transparent)]' : 'text-arv-ink-muted'}`} />
    </div>
    <h3 className={`text-2xl font-black mb-2 tracking-tight ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>No Sparks in Feed</h3>
    <p className={`text-sm max-w-xs mb-6 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`}>
      Explore trending creators and discover fresh Sparks across Arvdoul
    </p>
    <motion.button
      type="button"
      whileTap={motionEnabled ? { scale: 0.95 } : undefined}
      onClick={onRefresh}
      className="px-6 py-3 min-h-[44px] rounded-full text-onmedia font-bold text-sm shadow-lg cursor-pointer hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
      style={{ background: BRAND_GRADIENT }}
    >
      Refresh Feed
    </motion.button>
  </div>
));

EmptyState.displayName = 'EmptyState';
EmptyState.propTypes = {
  onRefresh: PropTypes.func,
  isDark: PropTypes.bool,
  motionEnabled: PropTypes.bool,
};

VideoFeed.propTypes = {
  videos: PropTypes.arrayOf(PropTypes.object),
  loading: PropTypes.bool,
  loadingMore: PropTypes.bool,
  error: PropTypes.string,
  onLoadMore: PropTypes.func,
  onRefresh: PropTypes.func,
  hasMore: PropTypes.bool,
  feedType: PropTypes.string,
  onFeedTypeChange: PropTypes.func,
  onOpenSearch: PropTypes.func,
  onCreateVideo: PropTypes.func,
  viewMode: PropTypes.string,
  onToggleViewMode: PropTypes.func,
  onOpenReels: PropTypes.func,
  externalFollowStates: PropTypes.instanceOf(Map),
  onCreatorFollowStateChange: PropTypes.func,
};

export default VideoFeed;
