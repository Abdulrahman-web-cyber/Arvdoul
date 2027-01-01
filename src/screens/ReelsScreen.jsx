// src/screens/ReelsScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import settingsService from '../services/settingsService.js';
import { useTheme } from '../context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import {
  Heart,
  MessageCircle,
  Share2,
  Bookmark,
  Gift,
  MoreVertical,
  Volume2,
  VolumeX,
  Play,
  Pause,
  Search,
  Camera,
  Sparkles,
  CheckCircle2,
  Music,
  AlertCircle,
  Check,
  Clock,
  Plus,
  ArrowLeft,
  ChevronUp,
  ChevronDown,
  Lock,
  Loader2,
} from "lucide-react";
import { toast } from 'sonner';
import videoService from '../services/videoService';
import useHlsVideo from '../hooks/useHlsVideo.js';
import { useSparkViewTracking, adjustSparkCounter } from '../hooks/useSparkInteractions.js';
import { useSparksFeed, normalizeSparkItem } from '../hooks/useSparksFeed.js';
import { formatDuration } from '../utils/videoUtils.js';
import { getUserService } from '../services/userService';
import { TopAppLoadingBanner } from '../components/Navigation/RouteProgressBar';
import { SparksSkeleton } from '../components/UI/Skeleton.jsx';
import SparkModals from '../components/Videos/SparkModals.jsx';
import { ArvdoulEmblem } from '../components/Shared/ArvdoulLogo';
import { LazyImage } from '../components/Shared/LazyImage';
import RichText from '../components/Shared/RichText.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';

export default function ReelsScreen() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const targetReelId = searchParams.get('reelId');
  const { user, loading: authLoading } = useAuth();

  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

  const [activeTab, setActiveTab] = useState('forYou'); // 'following' | 'forYou'
  const [currentReelIndex, setCurrentReelIndex] = useState(0);
  const [feedNonce, setFeedNonce] = useState(0);

  // Thin adapter preserving null (never fabricated 0) for explicit source-guard parity.
  const mapVideoToReel = useCallback((v) => {
    const normalized = normalizeSparkItem(v);
    if (!normalized) return null;
    return {
      ...normalized,
      stats: {
        ...normalized.stats,
        likes: v.likes ?? v.stats?.likes ?? null,
        saves: v.saves ?? v.stats?.saves ?? null,
      },
    };
  }, []);

  const canonicalFeedType = activeTab === 'following' ? 'following' : 'for_you';
  const fetchReelsFeed = useCallback(
    (uid, opts) => videoService.getVideoFeed(uid, opts),
    []
  );
  const likeReelApi = useCallback((id) => videoService.likeVideo(id), []);
  const shareReelApi = useCallback((id, platform) => videoService.shareVideo(id, platform), []);

  const {
    items: reels,
    setItems: setReels,
    loading: feedLoading,
    setLoading: setFeedLoading,
    loadingMore,
    hasMore,
    error: feedError,
    setError: setFeedError,
    cursorRef,
    loadFeed,
    loadMore,
    patchItem: patchReel,
    removeItem,
    markNotInterested,
    toggleLike,
    toggleSave,
    shareItem,
    followCreator,
  } = useSparksFeed({
    viewerUid: user?.uid ?? null,
    feedType: canonicalFeedType,
    limit: 10,
    mode: 'local',
    targetId: targetReelId,
    syncWatchLater: false,
    fetchFeedFn: fetchReelsFeed,
    likeFn: likeReelApi,
    shareFn: shareReelApi,
    normalizeFn: mapVideoToReel,
  });

  // Honour the user's playback.autoPlayVideos preference (default on) instead of
  // hardcoding autoplay. When autoplay is off the reel waits for a tap on the
  // play overlay before it starts.
  const autoPlayEnabled = settingsService.getCachedSettings(user?.uid)?.playback?.autoPlayVideos !== false;
  const [isPlaying, setIsPlaying] = useState(autoPlayEnabled);
  const [isMuted, setIsMuted] = useState(false);
  const [autoplayBlockedMute, setAutoplayBlockedMute] = useState(false);
  const effectiveMuted = Boolean(isMuted || autoplayBlockedMute);
  const [showHeartBurst, setShowHeartBurst] = useState(false);
  const [giftModal, setGiftModal] = useState(false);
  const [sheetView, setSheetView] = useState(null); // 'comments' | 'share' | 'report'
  const [playback, setPlayback] = useState({ currentTime: 0, duration: 0, progress: 0 });
  const [tapFeedback, setTapFeedback] = useState(null); // 'play' | 'pause' | null
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [reelPaywall, setReelPaywall] = useState(null);
  const [unlockingReel, setUnlockingReel] = useState(false);

  const videoRef = useRef(null);
  const touchStartY = useRef(0);
  const lastWheelRef = useRef(0);
  const tapTimerRef = useRef(null);
  const tapFeedbackTimerRef = useRef(null);
  const burstTimerRef = useRef(null);

  const currentReel = reels[currentReelIndex] || null;
  const giftsDisabled = currentReel?.enableGifts === false || currentReel?.engagementControls?.gifts === false;
  const commentsDisabled = currentReel?.enableComments === false || currentReel?.engagementControls?.comments === false;

  const hls = useHlsVideo({
    videoRef,
    video: currentReel,
    signedUrlCacheKey: currentReel?.canonicalPostId || currentReel?.id,
    enabled: Boolean(currentReel),
  });

  const isReelAccessDenied = Boolean(
    hls.error && (
      /permission-denied|access-denied|http\/401|http\/403/i.test(String(hls.errorCode || '')) ||
      /payment required/i.test(String(hls.error || ''))
    )
  );

  useEffect(() => {
    setReelPaywall(null);
    if (!currentReel?.id || !isReelAccessDenied) return undefined;
    let cancelled = false;
    videoService.getVideoPaywallInfo(currentReel.canonicalPostId || currentReel.id)
      .then((info) => {
        if (!cancelled && info) setReelPaywall(info);
      })
      .catch(logIgnored('src/screens/ReelsScreen.jsx:170'));
    return () => { cancelled = true; };
  }, [currentReel?.id, currentReel?.canonicalPostId, isReelAccessDenied]);

  const handleUnlockReel = async () => {
    if (!user?.uid) {
      toast.info('Sign in to unlock Sparks.');
      navigate('/login');
      return;
    }
    const targetId = reelPaywall?.id || currentReel?.canonicalPostId || currentReel?.id;
    if (!targetId || unlockingReel) return;
    setUnlockingReel(true);
    try {
      await videoService.purchaseVideoAccess(targetId, reelPaywall?.price);
      toast.success('Spark unlocked');
      setReelPaywall(null);
      await hls.refreshPlaybackUrl();
    } catch (err) {
      toast.error(err?.message || 'Could not unlock this Spark');
    } finally {
      setUnlockingReel(false);
    }
  };

  const loadReels = useCallback(async (tab) => {
    if (tab === 'following' && authLoading) return;
    if (tab === 'following' && !user?.uid) {
      setReels([]);
      setFeedError(null);
      setFeedLoading(false);
      return;
    }
    const targetType = tab === 'following' ? 'following' : 'for_you';
    const res = await loadFeed(targetType, { replace: true });
    if (res?.items && !res?.aborted) {
      setCurrentReelIndex(res.initialIndex || 0);
    }
  }, [authLoading, user?.uid, loadFeed, setReels, setFeedError, setFeedLoading]);

  // Append the next page of reels so the feed does not stop at 10 videos.
  const loadMoreReels = useCallback(async () => {
    if (loadingMore || !cursorRef.current) return;
    if (activeTab === 'following' && !user?.uid) return;
    try {
      await loadMore({
        overrideFeedType: activeTab === 'following' ? 'following' : 'for_you',
        cursor: cursorRef.current,
      });
    } catch (err) {
      toast.error(err?.message || 'Failed to load more Sparks');
    }
  }, [loadingMore, cursorRef, user?.uid, activeTab, loadMore]);

  useEffect(() => {
    loadReels(activeTab);
  }, [activeTab, feedNonce, loadReels]);

  // Prefetch the next page when the viewer nears the end of the loaded list.
  useEffect(() => {
    if (reels.length > 0 && hasMore && currentReelIndex >= reels.length - 2) {
      loadMoreReels();
    }
  }, [currentReelIndex, reels.length, hasMore, loadMoreReels]);

  // Synchronize Reels tab selector with canonical TopAppBar
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('arvdoul:sparks_header_state', {
        detail: {
          mode: 'reels',
          activeTab: activeTab === 'following' ? 'following' : 'for_you',
          viewMode: 'feed',
        },
      })
    );
  }, [activeTab]);

  useEffect(() => {
    const onChannelChange = (event) => {
      if (event?.detail?.mode && event.detail.mode !== 'reels') return;
      const next = event?.detail?.channel === 'following' ? 'following' : 'forYou';
      setActiveTab(next);
    };
    window.addEventListener('arvdoul:sparks_channel_change', onChannelChange);
    return () => window.removeEventListener('arvdoul:sparks_channel_change', onChannelChange);
  }, []);

  useEffect(() => {
    setCaptionExpanded(false);
  }, [currentReelIndex]);

  useEffect(() => () => {
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    if (tapFeedbackTimerRef.current) clearTimeout(tapFeedbackTimerRef.current);
    if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
  }, []);

  // Mouse-wheel / trackpad navigation between reels (desktop).
  const handleWheel = useCallback((e) => {
    const now = Date.now();
    if (now - lastWheelRef.current < 500 || Math.abs(e.deltaY) < 20) return;
    lastWheelRef.current = now;
    if (e.deltaY > 0) handleNextReelRef.current();
    else handlePrevReelRef.current();
  }, []);

  const handleTouchStart = useCallback((e) => {
    touchStartY.current = e.touches[0].clientY;
  }, []);

  const handleTouchEnd = useCallback((e) => {
    const delta = touchStartY.current - e.changedTouches[0].clientY;
    if (Math.abs(delta) < 50) return;
    if (delta > 0) handleNextReelRef.current();
    else handlePrevReelRef.current();
  }, []);

  const triggerTapFeedback = useCallback((nextPlaying) => {
    setTapFeedback(nextPlaying ? 'play' : 'pause');
    if (tapFeedbackTimerRef.current) clearTimeout(tapFeedbackTimerRef.current);
    tapFeedbackTimerRef.current = setTimeout(() => setTapFeedback(null), 650);
  }, []);

  // Single tap toggles play/pause (or unlocks audio first if browser autoplay muted playback).
  const handleCanvasTap = useCallback(() => {
    if (autoplayBlockedMute && !isMuted) {
      setAutoplayBlockedMute(false);
      if (videoRef.current) {
        videoRef.current.muted = false;
      }
      return;
    }
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
      return;
    }
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      setIsPlaying((prev) => {
        const next = !prev;
        triggerTapFeedback(next);
        return next;
      });
    }, 220);
  }, [autoplayBlockedMute, isMuted, triggerTapFeedback]);

  // Handle Double Tap to Like
  const handleDoubleTap = () => {
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
    if (!currentReel?.isLiked) {
      handleLike();
    }
    setShowHeartBurst(true);
    if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
    burstTimerRef.current = setTimeout(() => setShowHeartBurst(false), 800);
  };

  const handleSeek = useCallback((percent) => {
    const el = videoRef.current;
    const total = el?.duration || currentReel?.duration || 0;
    const clamped = Math.min(100, Math.max(0, Number(percent) || 0));
    if (el && total > 0) {
      const nextTime = (clamped / 100) * total;
      el.currentTime = nextTime;
      setPlayback({ currentTime: nextTime, duration: total, progress: clamped });
    }
  }, [currentReel?.duration]);

  // Toggle Like — server-authoritative via canonical useSparksFeed + videoService.
  const handleLike = async () => {
    if (!currentReel) return;
    await toggleLike(currentReel);
  };

  // Toggle Bookmark — real server persistence via canonical useSparksFeed.
  const handleSave = async () => {
    if (!currentReel) return;
    await toggleSave(currentReel);
  };

  // Toggle Follow Creator — real follow/unfollow/request via canonical useSparksFeed.
  const handleFollow = async (creator) => {
    if (!creator?.id) return;
    await followCreator(creator, {
      follow: (_uid, targetId) => getUserService().followUser(user.uid, targetId),
      unfollow: (_uid, targetId) => getUserService().unfollowUser(user.uid, targetId),
      cancelRequest: (_uid, targetId) => getUserService().cancelFollowRequest(user.uid, targetId),
    });
  };

  // Share — real server-side share counter + AbortError-safe native share/clipboard.
  const handleShare = async () => {
    if (!currentReel) return;
    await shareItem(currentReel);
  };

  // Reporting is owned by VideoBottomSheet (videoService.reportVideo); the reels
  // screen only routes to it via `sheetView === 'report'`.

  // Keyboard navigation & Swipe gestures
  const handleNextReel = () => {
    if (currentReelIndex < reels.length - 1) {
      setCurrentReelIndex((i) => i + 1);
    }
  };

  const handlePrevReel = () => {
    if (currentReelIndex > 0) {
      setCurrentReelIndex((i) => i - 1);
    }
  };

  // Keep refs so gesture callbacks (defined before the handlers) can call them.
  const handleNextReelRef = useRef(() => {});
  const handlePrevReelRef = useRef(() => {});
  handleNextReelRef.current = handleNextReel;
  handlePrevReelRef.current = handlePrevReel;

  const handleToggleSound = useCallback((e) => {
    e?.stopPropagation?.();
    const el = videoRef.current;
    if (autoplayBlockedMute) {
      setAutoplayBlockedMute(false);
      setIsMuted(false);
      if (el) {
        el.muted = false;
        if (el.paused) el.play().then(() => setIsPlaying(true)).catch(logIgnored('Reels:play'));
      }
      return;
    }
    setIsMuted((prev) => {
      const next = !prev;
      if (el) el.muted = next;
      return next;
    });
  }, [autoplayBlockedMute]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = effectiveMuted;
    }
  }, [effectiveMuted]);

  // Reflect the real play/pause state on the <video> element (unmuted first, fallback to autoplayBlockedMute).
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = Boolean(isMuted);
    setAutoplayBlockedMute(false);
    if (isPlaying) {
      el.play().catch(() => {
        if (!el.muted) {
          el.muted = true;
          setAutoplayBlockedMute(true);
          el.play().catch(() => setIsPlaying(false));
        } else {
          setIsPlaying(false);
        }
      });
    } else {
      el.pause();
    }
  }, [isPlaying, currentReelIndex, hls.src, isMuted]);

  // Record a real, server-deduplicated view for each reel as the viewer leaves
  // it or backgrounds/closes the page, passing watchDuration.
  const activeReelId = reels[currentReelIndex]?.id;
  const recordReelView = useCallback((id, meta) => (
    videoService.recordVideoView(id, meta).catch((e) => {
      __log.warn('[Reels] view not recorded', e?.message);
    })
  ), []);
  useSparkViewTracking(activeReelId, user?.uid, recordReelView, 'Sparks');

  if (feedLoading && reels.length === 0) {
    return (
      <div className={cn(
        "h-full w-full flex flex-col overflow-hidden transition-colors",
        'arv-page'
      )}>
        <TopAppLoadingBanner isAnimating={true} label="Loading Sparks…" />
        <div className="flex-1 min-h-0">
          <SparksSkeleton isDark={isDark} />
        </div>
      </div>
    );
  }

  if (!feedLoading && (!reels || reels.length === 0 || !currentReel)) {
    const backBtnClass = isDark
      ? "bg-white/10 hover:bg-white/15 border-white/15 text-onmedia"
      : "bg-white hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink shadow-sm";
    const secondaryBtnClass = isDark
      ? "bg-white/10 hover:bg-white/15 border-white/10 text-onmedia"
      : "bg-white hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink shadow-sm";

    if (feedError) {
      return (
        <div className={cn(
          "relative h-full w-full flex flex-col items-center justify-center p-6 text-center transition-colors",
          'arv-page'
        )}>
          {!hasTopAppBar && (
            <button
              type="button"
              aria-label="Go back"
              onClick={() => navigate(-1)}
              className={cn(
                "absolute top-4 left-4 min-w-[44px] min-h-[44px] rounded-full border flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                backBtnClass
              )}
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </button>
          )}
          <div role="alert" className="max-w-sm space-y-4">
            <div aria-hidden="true" className="w-14 h-14 mx-auto rounded-2xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] flex items-center justify-center">
              <AlertCircle className="w-7 h-7 text-[var(--arv-error)]" />
            </div>
            <h2 className="text-xl font-black tracking-tight">Could not load Sparks</h2>
            <p className={cn("text-sm leading-relaxed", isDark ? "text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]" : "text-arv-ink-secondary")}>{feedError}</p>
            <div className="flex items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setFeedNonce((n) => n + 1)}
                className="min-h-[44px] px-6 rounded-2xl text-onmedia font-bold text-sm shadow-lg hover:brightness-105 active:scale-[0.98] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => navigate('/sparks')}
                className={cn(
                  "min-h-[44px] px-5 rounded-2xl border font-semibold text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  secondaryBtnClass
                )}
              >
                Explore Sparks
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className={cn(
        "relative h-full w-full flex flex-col items-center justify-center p-6 text-center overflow-hidden transition-colors",
        'arv-page'
      )}>
        {!hasTopAppBar && (
          <button
            type="button"
            aria-label="Go back"
            onClick={() => navigate(-1)}
            className={cn(
              "absolute top-4 left-4 min-w-[44px] min-h-[44px] rounded-full border flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              backBtnClass
            )}
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </button>
        )}
        <div className="max-w-sm space-y-4 relative z-10">
          <div className={cn(
            "w-16 h-16 mx-auto rounded-2xl flex items-center justify-center border shadow-xl",
            isDark ? "border-white/15 bg-white/[0.06]" : "border-arv-line bg-white"
          )}>
            <Sparkles className="w-8 h-8 text-[var(--arv-warning)]" aria-hidden="true" />
          </div>
          <h2 className="text-2xl font-black tracking-tight">
            {activeTab === 'following' ? 'No Following Sparks Yet' : 'No Sparks Yet'}
          </h2>
          <p className={cn("text-sm leading-relaxed", isDark ? "text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]" : "text-arv-ink-secondary")}>
            {activeTab === 'following'
              ? 'Follow more creators or switch back to For You to discover trending short videos.'
              : 'Be the first creator to ignite a spark with short videos and music.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {activeTab === 'following' ? (
              <button
                type="button"
                onClick={() => setActiveTab('forYou')}
                className="min-h-[44px] px-6 rounded-2xl text-onmedia font-bold text-sm shadow-lg hover:brightness-105 active:scale-[0.98] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                Switch to For You
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/create-post?type=video')}
                className="min-h-[44px] px-6 rounded-2xl text-onmedia font-bold text-sm shadow-lg hover:brightness-105 active:scale-[0.98] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                Create Spark
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/sparks')}
              className={cn(
                "min-h-[44px] px-5 rounded-2xl border font-semibold text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                secondaryBtnClass
              )}
            >
              Explore Sparks
            </button>
          </div>
        </div>
      </div>
    );
  }

  const creatorFallbackName = currentReel.creator.name || (currentReel.creator.id ? `user ${String(currentReel.creator.id).slice(0, 6)}` : '');
  const hasLongCaption = Boolean(currentReel.title && currentReel.title.length > 90);
  const railPillClass = isDark
    ? (blurEnabled
        ? "bg-[color-mix(in_srgb,var(--arv-canvas)_50%,transparent)] border-white/15 text-onmedia hover:bg-[color-mix(in_srgb,var(--arv-canvas)_75%,transparent)] backdrop-blur"
        : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/20 text-onmedia hover:bg-arv-surface-raised")
    : (blurEnabled
        ? "bg-white/85 border-white/90 text-arv-ink hover:bg-white shadow-lg backdrop-blur"
        : "bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] shadow-lg");

  return (
    <div className={cn(
      "relative h-full w-full flex items-center justify-center lg:gap-6 lg:px-6 overflow-hidden transition-colors duration-300",
      'arv-page'
    )}>
      {/* Subtle desktop theater ambiance */}
      {blurEnabled && (
        <div
          aria-hidden="true"
          className="hidden lg:block pointer-events-none absolute w-[520px] h-[520px] rounded-full blur-3xl bg-arvdoul-purple/10"
        />
      )}

      <div
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            handlePrevReel();
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            handleNextReel();
          }
          if (e.key === 'm' || e.key === 'M') {
            handleToggleSound(e);
          }
          if (e.key === ' ' && e.target === e.currentTarget) {
            e.preventDefault();
            setIsPlaying((p) => {
              const next = !p;
              triggerTapFeedback(next);
              return next;
            });
          }
        }}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        tabIndex={0}
        aria-label="Sparks player"
        className={cn(
          "relative h-full w-full lg:max-w-[430px] lg:aspect-[9/16] lg:rounded-[28px] lg:border overflow-hidden select-none flex flex-col justify-between focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple text-onmedia",
          hasTopAppBar ? "lg:max-h-[calc(100dvh-6.25rem)]" : "lg:max-h-[calc(100dvh-2rem)]",
          isDark
            ? "lg:border-white/15 lg:shadow-[0_24px_80px_rgba(0,0,0,0.65)] bg-black"
            : "lg:border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] lg:shadow-[0_24px_70px_rgba(15,23,42,0.16)] bg-white"
        )}
      >
        {/* Background Reel Media / Video Player */}
        <div className={cn(
          "absolute inset-0 z-0 flex items-center justify-center",
          isDark ? "bg-black" : "bg-[var(--arv-bg-dark)]"
        )}>
          {currentReel.videoUrl || currentReel.muxPlaybackId ? (
            <video
              ref={videoRef}
              poster={currentReel.thumbnailUrl || undefined}
              autoPlay={autoPlayEnabled}
              loop
              muted={effectiveMuted}
              playsInline
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onTimeUpdate={(e) => {
                const el = e.currentTarget;
                const duration = el.duration || currentReel.duration || 0;
                setPlayback({
                  currentTime: el.currentTime || 0,
                  duration,
                  progress: duration ? Math.min(100, (el.currentTime / duration) * 100) : 0,
                });
              }}
              className="w-full h-full object-cover brightness-95"
            />
          ) : (
            <div className={cn(
              "w-full h-full flex items-center justify-center",
              isDark ? "bg-arv-surface-inset text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]" : "bg-arv-surface-inset text-arv-ink-secondary"
            )}>
              <span className="text-sm font-semibold">Spark unavailable</span>
            </div>
          )}

          {/* Ambient Scrim Overlays */}
          <div className="absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-[color-mix(in_srgb,var(--arv-canvas)_65%,transparent)] via-[color-mix(in_srgb,var(--arv-canvas)_20%,transparent)] to-transparent pointer-events-none" />
          <div className="absolute inset-x-0 bottom-0 h-72 bg-gradient-to-t from-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] via-[color-mix(in_srgb,var(--arv-canvas)_55%,transparent)] to-transparent pointer-events-none" />

          {/* Top-Right TikTok-Style Sound Pill */}
          {effectiveMuted && (
            <button
              type="button"
              onClick={handleToggleSound}
              aria-label="Tap to unmute Spark"
              className={cn(
                "absolute top-16 sm:top-4 right-3 sm:right-4 z-30 min-h-[38px] px-3 py-1.5 rounded-full border border-white/25 text-onmedia text-xs font-bold flex items-center gap-1.5 shadow-xl cursor-pointer transition-transform active:scale-95",
                blurEnabled ? "bg-black/60 backdrop-blur hover:bg-black/75" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              <VolumeX className="w-3.5 h-3.5 text-[var(--arv-error)] shrink-0" aria-hidden="true" />
              <span>{autoplayBlockedMute ? 'Tap for sound' : 'Sound off'}</span>
            </button>
          )}

          {/* Dedicated Accessible Tap / Double-Tap Surface */}
          <button
            type="button"
            onClick={handleCanvasTap}
            onDoubleClick={handleDoubleTap}
            aria-label={isPlaying ? 'Pause Spark' : 'Play Spark'}
            className="absolute inset-0 z-10 cursor-pointer bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple"
          />

          {/* Double Tap Heart Burst Animation */}
          {motionEnabled ? (
            <AnimatePresence>
              {showHeartBurst && (
                <motion.div
                  initial={{ scale: 0.3, opacity: 0 }}
                  animate={{ scale: 1.3, opacity: 1 }}
                  exit={{ scale: 1.8, opacity: 0 }}
                  transition={{ duration: 0.6 }}
                  className="absolute z-30 pointer-events-none text-[var(--arv-error)] drop-shadow-md"
                >
                  <Heart className="w-28 h-28 fill-current" />
                </motion.div>
              )}
            </AnimatePresence>
          ) : showHeartBurst && (
            <div className="absolute z-30 pointer-events-none text-[var(--arv-error)]">
              <Heart className="w-28 h-28 fill-current" />
            </div>
          )}

          {/* Transient Single-Tap Play/Pause Feedback */}
          {motionEnabled ? (
            <AnimatePresence>
              {tapFeedback && isPlaying && (
                <motion.div
                  key={tapFeedback}
                  initial={{ scale: 0.75, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 1.2, opacity: 0 }}
                  transition={{ duration: 0.25 }}
                  aria-hidden="true"
                  className={cn(
                    "absolute z-20 w-16 h-16 rounded-full border border-white/20 flex items-center justify-center text-onmedia pointer-events-none",
                    blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_55%,transparent)] backdrop-blur" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)]"
                  )}
                >
                  {tapFeedback === 'pause' ? (
                    <Pause className="w-7 h-7 fill-current" />
                  ) : (
                    <Play className="w-7 h-7 ml-0.5 fill-current" />
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          ) : tapFeedback && isPlaying && (
            <div
              aria-hidden="true"
              className="absolute z-20 w-16 h-16 rounded-full bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border border-white/20 flex items-center justify-center text-onmedia pointer-events-none"
            >
              {tapFeedback === 'pause' ? (
                <Pause className="w-7 h-7 fill-current" />
              ) : (
                <Play className="w-7 h-7 ml-0.5 fill-current" />
              )}
            </div>
          )}

          {/* HLS Stream Recovery / PPV Lock Overlay. Only a server-confirmed
              price is a paywall; a generic playback error must not offer an
              unlock that charges coins for a broken stream. */}
          {hls.error && reelPaywall && Number(reelPaywall.price) > 0 ? (
            <div
              onClick={(e) => e.stopPropagation()}
              className={cn(
                "absolute z-30 mx-6 max-w-[310px] rounded-3xl border border-white/15 p-5 text-center text-onmedia shadow-2xl space-y-3",
                blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_85%,transparent)] backdrop-blur" : "bg-arv-surface-raised"
              )}
            >
              <div className="w-11 h-11 mx-auto rounded-2xl bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] flex items-center justify-center">
                <Lock className="w-5 h-5 text-[var(--arv-warning)]" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-bold">{reelPaywall?.title || 'Paid Spark'}</p>
                <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] mt-1">
                  {Number(reelPaywall?.price) > 0
                    ? `Unlock this Spark for ${Number(reelPaywall.price)} coins to continue watching.`
                    : 'Unlock this Spark to continue watching.'}
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleUnlockReel}
                  disabled={unlockingReel}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-bold text-onmedia inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {unlockingReel && <Loader2 className={cn("w-3.5 h-3.5", motionEnabled && "animate-spin")} aria-hidden="true" />}
                  <span>
                    {unlockingReel
                      ? 'Unlocking…'
                      : (Number(reelPaywall?.price) > 0 ? `Unlock · ${Number(reelPaywall.price)} coins` : 'Unlock Spark')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/sparks/${currentReel?.canonicalPostId || currentReel?.id}`)}
                  className="min-h-[44px] px-3.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Details
                </button>
              </div>
            </div>
          ) : hls.error && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                hls.refreshPlaybackUrl();
              }}
              className={cn(
                "absolute z-30 min-h-[44px] px-4 py-2.5 rounded-full border border-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] text-onmedia text-xs font-semibold shadow-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                blurEnabled ? "bg-black/75 backdrop-blur hover:bg-black/90" : "bg-arv-surface-raised hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              Stream interrupted — Tap to retry
            </button>
          )}

          {/* Ambient Buffer Indicator */}
          {hls.isBuffering && !hls.error && (
            <div
              aria-hidden="true"
              className={cn(
                "absolute z-20 pointer-events-none w-12 h-12 rounded-full border border-white/20 flex items-center justify-center shadow-2xl",
                blurEnabled ? "bg-black/45 backdrop-blur" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)]"
              )}
            >
              <div className={cn("w-6 h-6 rounded-full border-2 border-arvdoul-purple border-t-transparent", motionEnabled && "animate-spin")} />
            </div>
          )}

          {/* Persistent Paused Play Overlay */}
          {!isPlaying && !hls.error && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsPlaying(true);
                triggerTapFeedback(true);
              }}
              aria-label="Play Spark"
              className={cn(
                "absolute z-20 w-16 h-16 rounded-full border border-white/25 flex items-center justify-center text-onmedia shadow-2xl hover:scale-105 active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_65%,transparent)] backdrop-blur" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)]"
              )}
            >
              <Play className="w-8 h-8 ml-1 fill-current" />
            </button>
          )}
        </div>

        {/* Top Header Bar (hidden when canonical TopAppBar is mounted by MainLayout) */}
        {!hasTopAppBar && (
          <header className="relative z-30 pt-4 px-4 sm:px-5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Back to videos"
                onClick={() => navigate(-1)}
                className={cn(
                  "min-w-[44px] min-h-[44px] rounded-full border border-white/15 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_50%,transparent)] backdrop-blur hover:bg-[color-mix(in_srgb,var(--arv-canvas)_75%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] hover:bg-arv-surface-raised"
                )}
              >
                <ArrowLeft className="w-4 h-4 text-onmedia" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Open Arvdoul Sparks"
                onClick={() => navigate('/sparks')}
                className={cn(
                  "min-w-[44px] min-h-[44px] rounded-full border border-white/15 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_45%,transparent)] backdrop-blur hover:bg-[color-mix(in_srgb,var(--arv-canvas)_70%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] hover:bg-arv-surface-raised"
                )}
              >
                <ArvdoulEmblem size={24} theme="dark" />
              </button>
            </div>

            {/* Center: Following & For You Tabs */}
            <div className="flex items-center gap-5 sm:gap-6" role="tablist" aria-label="Sparks feed filter">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'following'}
                onClick={() => setActiveTab('following')}
                className={cn(
                  "min-h-[44px] px-1.5 text-sm font-bold transition-all relative flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg",
                  activeTab === 'following'
                    ? "text-onmedia scale-105"
                    : "text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] hover:text-onmedia"
                )}
              >
                Following
                {activeTab === 'following' && (
                  motionEnabled ? (
                    <motion.span
                      layoutId="reelTab"
                      className="absolute bottom-1.5 inset-x-1 h-0.5 rounded-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  ) : (
                    <span
                      className="absolute bottom-1.5 inset-x-1 h-0.5 rounded-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  )
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'forYou'}
                onClick={() => setActiveTab('forYou')}
                className={cn(
                  "min-h-[44px] px-1.5 text-sm font-bold transition-all relative flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg",
                  activeTab === 'forYou'
                    ? "text-onmedia scale-105"
                    : "text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] hover:text-onmedia"
                )}
              >
                For You
                {activeTab === 'forYou' && (
                  motionEnabled ? (
                    <motion.span
                      layoutId="reelTab"
                      className="absolute bottom-1.5 inset-x-1 h-0.5 rounded-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  ) : (
                    <span
                      className="absolute bottom-1.5 inset-x-1 h-0.5 rounded-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  )
                )}
              </button>
            </div>

            {/* Right: Search & Story Camera Icons */}
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => navigate('/search')}
                aria-label="Search Sparks"
                className={cn(
                  "min-w-[44px] min-h-[44px] rounded-full border border-white/15 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_50%,transparent)] backdrop-blur hover:bg-[color-mix(in_srgb,var(--arv-canvas)_75%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] hover:bg-arv-surface-raised"
                )}
              >
                <Search className="w-4 h-4 text-onmedia" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => navigate('/create-story')}
                aria-label="Create Vibe"
                className={cn(
                  "min-w-[44px] min-h-[44px] rounded-full border border-white/15 flex items-center justify-center transition-colors relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_50%,transparent)] backdrop-blur hover:bg-[color-mix(in_srgb,var(--arv-canvas)_75%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] hover:bg-arv-surface-raised"
                )}
              >
                <Camera className="w-4 h-4 text-onmedia" aria-hidden="true" />
                <span className="absolute top-1 right-1 w-3.5 h-3.5 rounded-full bg-arvdoul-glow-magenta text-onmedia text-[9px] font-black flex items-center justify-center shadow" aria-hidden="true">
                  +
                </span>
              </button>
            </div>
          </header>
        )}

        {/* Center Spacer */}
        <div className="flex-1 pointer-events-none" />

        {/* Right Side Action Rail */}
        <div className="absolute right-3 sm:right-3.5 bottom-[170px] lg:bottom-24 z-30 flex flex-col items-center gap-3.5">
          {/* Creator Avatar with Follow Ring (+) */}
          <div className="relative mb-2">
            <button
              type="button"
              aria-label={`Open ${currentReel.creator.name || 'creator'} profile`}
              onClick={() => currentReel.creator.id && navigate(`/profile/${currentReel.creator.id}`)}
              className="w-12 h-12 rounded-full p-0.5 cursor-pointer shadow-md block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <LazyImage
                src={currentReel.creator.avatar}
                alt={currentReel.creator.name || ''}
                className="w-full h-full rounded-full object-cover border-2 border-[var(--arv-canvas)]"
              />
            </button>
            {currentReel.creator.id && currentReel.creator.id !== user?.uid && (
              <button
                type="button"
                onClick={() => handleFollow(currentReel.creator)}
                aria-label={currentReel.creator.isFollowing
                  ? 'Unfollow creator'
                  : (currentReel.creator.requestStatus === 'pending' ? 'Cancel follow request' : 'Follow creator')}
                className={cn(
                  "absolute -bottom-2 left-1/2 -translate-x-1/2 w-6 h-6 rounded-full text-onmedia text-xs font-black flex items-center justify-center shadow-md border-2 border-[var(--arv-canvas)] transition-transform active:scale-90 after:content-[''] after:absolute after:-inset-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  currentReel.creator.isFollowing
                    ? "bg-[var(--arv-success)]"
                    : "bg-arvdoul-gradient"
                )}
              >
                {currentReel.creator.isFollowing
                  ? <Check className="w-3 h-3 stroke-[3]" aria-hidden="true" />
                  : (currentReel.creator.requestStatus === 'pending'
                    ? <Clock className="w-3 h-3 stroke-[2.5]" aria-hidden="true" />
                    : <Plus className="w-3 h-3 stroke-[3]" aria-hidden="true" />)}
              </button>
            )}
          </div>

          {/* Like Button */}
          <button
            type="button"
            onClick={handleLike}
            aria-label={currentReel.isLiked ? 'Unlike Spark' : 'Like Spark'}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-90 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
          >
            <div className={cn(
              "w-11 h-11 rounded-full border flex items-center justify-center transition-colors",
              currentReel.isLiked ? "bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_70%,transparent)] text-[var(--arv-error)]" : railPillClass
            )}>
              <Heart className={cn("w-5 h-5", currentReel.isLiked && "fill-current text-[var(--arv-error)]")} aria-hidden="true" />
            </div>
            <span className="text-[11px] font-bold text-onmedia drop-shadow tabular-nums">
              {currentReel.stats.likes == null ? '—' : currentReel.stats.likes.toLocaleString()}
            </span>
          </button>

          {/* Comments Button */}
          <button
            type="button"
            onClick={() => setSheetView('comments')}
            aria-label={commentsDisabled ? 'Comments (turned off)' : 'Comments'}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-90 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
          >
            <div className={cn("relative w-11 h-11 rounded-full border flex items-center justify-center transition-colors", railPillClass)}>
              <MessageCircle className="w-5 h-5" aria-hidden="true" />
              {commentsDisabled && (
                <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--arv-bg-dark)] border border-white/25 flex items-center justify-center">
                  <Lock className="w-2.5 h-2.5 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" aria-hidden="true" />
                </span>
              )}
            </div>
            <span className="text-[11px] font-bold text-onmedia drop-shadow tabular-nums">
              {currentReel.stats.comments == null ? '—' : currentReel.stats.comments.toLocaleString()}
            </span>
          </button>

          {/* Share Button */}
          <button
            type="button"
            onClick={handleShare}
            aria-label="Share Spark"
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-90 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
          >
            <div className={cn("w-11 h-11 rounded-full border flex items-center justify-center transition-colors", railPillClass)}>
              <Share2 className="w-5 h-5" aria-hidden="true" />
            </div>
            <span className="text-[11px] font-bold text-onmedia drop-shadow tabular-nums">
              {currentReel.stats.shares == null ? '—' : currentReel.stats.shares.toLocaleString()}
            </span>
          </button>

          {/* Bookmark / Save */}
          <button
            type="button"
            onClick={handleSave}
            aria-label={currentReel.isSaved ? 'Unsave Spark' : 'Save Spark'}
            className="flex flex-col items-center gap-1 group cursor-pointer active:scale-90 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
          >
            <div className={cn(
              "w-11 h-11 rounded-full border flex items-center justify-center transition-colors",
              currentReel.isSaved ? "bg-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_70%,transparent)] text-[var(--arv-warning)]" : railPillClass
            )}>
              <Bookmark className={cn("w-5 h-5", currentReel.isSaved && "fill-current text-[var(--arv-warning)]")} aria-hidden="true" />
            </div>
            <span className="text-[11px] font-bold text-onmedia drop-shadow tabular-nums">
              {currentReel.stats.saves == null ? '—' : currentReel.stats.saves.toLocaleString()}
            </span>
          </button>

          {/* Coin Gift Button */}
          {!giftsDisabled && (
            <button
              type="button"
              onClick={() => setGiftModal(true)}
              aria-label="Send a coin gift"
              className="flex flex-col items-center gap-1 group cursor-pointer active:scale-90 transition-transform text-[var(--arv-warning)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
            >
              <div className={cn(
                "w-11 h-11 rounded-full border flex items-center justify-center shadow-md transition-colors",
                blurEnabled && "backdrop-blur",
                isDark
                  ? "bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_45%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]"
                  : "bg-white/90 border-[var(--arv-warning)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] shadow-lg"
              )}>
                <Gift className="w-5 h-5 text-[var(--arv-warning)] dark:text-[var(--arv-warning)]" aria-hidden="true" />
              </div>
              <span className="text-[11px] font-black text-[var(--arv-warning)] drop-shadow tabular-nums">
                {currentReel.stats.gifts == null ? '—' : currentReel.stats.gifts.toLocaleString()}
              </span>
            </button>
          )}

          {/* More Options */}
          <button
            type="button"
            onClick={() => setSheetView('report')}
            aria-label="More options"
            className={cn(
              "min-w-[44px] min-h-[44px] rounded-full border flex items-center justify-center cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              railPillClass
            )}
          >
            <MoreVertical className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Bottom Editorial Metadata Overlay (Unboxed over Gradient Scrim) */}
        <div className="relative z-30 px-4 sm:px-5 pb-[96px] lg:pb-5 pr-16 space-y-2 text-onmedia">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => currentReel.creator.id && navigate(`/profile/${currentReel.creator.id}`)}
              className="flex items-center gap-2 min-w-0 text-left rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <LazyImage
                src={currentReel.creator.avatar}
                alt={creatorFallbackName}
                className="w-9 h-9 rounded-full object-cover border border-white/25 shrink-0 shadow"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <span className="text-sm font-bold font-display truncate drop-shadow">{creatorFallbackName}</span>
                  {currentReel.creator.verified && (
                    <CheckCircle2 className="w-3.5 h-3.5 text-arvdoul-blue fill-arvdoul-blue/20 shrink-0" aria-hidden="true" />
                  )}
                </div>
                {currentReel.creator.username && (
                  <span className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] block truncate drop-shadow">@{currentReel.creator.username}</span>
                )}
              </div>
            </button>

            {currentReel.creator.id && currentReel.creator.id !== user?.uid && (
              <button
                type="button"
                onClick={() => handleFollow(currentReel.creator)}
                className={cn(
                  "min-h-[44px] px-3.5 rounded-full text-xs font-bold transition-all whitespace-nowrap shrink-0 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  currentReel.creator.isFollowing
                    ? (blurEnabled ? "bg-white/15 backdrop-blur border-white/20 text-onmedia" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/20 text-onmedia")
                    : currentReel.creator.requestStatus === 'pending'
                      ? (blurEnabled ? "bg-white/15 backdrop-blur border-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]")
                      : "text-onmedia border-transparent shadow-md"
                )}
                style={!currentReel.creator.isFollowing && currentReel.creator.requestStatus !== 'pending' ? { background: BRAND_GRADIENT } : undefined}
              >
                {currentReel.creator.isFollowing
                  ? 'Following'
                  : (currentReel.creator.requestStatus === 'pending' ? 'Requested' : 'Follow')}
              </button>
            )}
          </div>

          {currentReel.commercialDisclosure && (
            <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--arv-warning)] drop-shadow">
              Paid partnership
            </span>
          )}

          {currentReel.title && (
            <div className="space-y-1">
              <p className={cn("text-[13px] font-medium text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)] leading-snug drop-shadow-sm", !captionExpanded && "line-clamp-2")}>
                <RichText
                  text={currentReel.title}
                  onNavigate={navigate}
                  mentionClassName="text-[var(--arv-brand-violet)] font-semibold hover:underline"
                  hashtagClassName="text-[var(--arv-info)] font-semibold hover:underline"
                  linkClassName="text-[var(--arv-info)] underline break-all"
                  stopPropagation
                />
              </p>
              {hasLongCaption && (
                <button
                  type="button"
                  onClick={() => setCaptionExpanded((v) => !v)}
                  className="min-h-[28px] px-1 -ml-1 text-[11px] font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:text-onmedia cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
                >
                  {captionExpanded ? 'Show less' : 'More'}
                </button>
              )}
            </div>
          )}

          {/* Hashtags (clean inline links, zero pill bloat) */}
          {currentReel.hashtags.length > 0 && (
            <div className="flex flex-wrap gap-x-2.5 gap-y-1">
              {currentReel.hashtags.slice(0, 4).map((tag) => {
                const cleanTag = String(tag || '').replace(/^#/, '').trim();
                if (!cleanTag) return null;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => navigate(`/search?q=${encodeURIComponent(`#${cleanTag}`)}`)}
                    className="text-xs font-semibold text-[var(--arv-info)] hover:text-[var(--arv-info)] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
                  >
                    #{cleanTag}
                  </button>
                );
              })}
            </div>
          )}

          {/* Music Track Inline */}
          {currentReel.music && (
            <div className="inline-flex items-center gap-2 max-w-full text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]">
              <Music className="w-3.5 h-3.5 text-[var(--arv-brand-violet)] flex-shrink-0" aria-hidden="true" />
              <span className="truncate text-[11px] font-semibold drop-shadow">{currentReel.music}</span>
              <div className="flex items-end gap-0.5 h-3 flex-shrink-0 pl-0.5" aria-hidden="true">
                <span className="w-0.5 h-2 bg-[var(--arv-brand-violet)] rounded-full" />
                <span className="w-0.5 h-3 bg-[var(--arv-info)] rounded-full" />
                <span className="w-0.5 h-1.5 bg-[var(--arv-info)] rounded-full" />
              </div>
            </div>
          )}

          {/* Scrubbable Playback Progress */}
          <div className="flex items-center gap-2.5 text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] font-bold pt-0.5 tabular-nums">
            <span>{formatDuration(playback.currentTime)}</span>
            <div className="relative flex-1 min-h-[36px] flex items-center group/scrub">
              <div className="w-full h-1.5 group-hover/scrub:h-2 transition-all rounded-full bg-white/25 overflow-hidden">
                <div
                  style={{ width: `${playback.progress}%`, background: BRAND_GRADIENT }}
                  className="h-full rounded-full"
                />
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={playback.progress}
                onChange={(e) => handleSeek(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                aria-label="Seek Spark playback"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
            <span>{formatDuration(playback.duration || currentReel.duration)}</span>
            <button
              type="button"
              onClick={handleToggleSound}
              aria-label={effectiveMuted ? 'Unmute' : 'Mute'}
              className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center cursor-pointer hover:bg-white/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              {effectiveMuted ? <VolumeX className="w-4 h-4 text-[var(--arv-error)]" aria-hidden="true" /> : <Volume2 className="w-4 h-4" aria-hidden="true" />}
            </button>
          </div>
        </div>

        <SparkModals
          video={currentReel}
          showComments={sheetView === 'comments'}
          onCloseComments={() => setSheetView(null)}
          showShare={sheetView === 'share'}
          onCloseShare={() => setSheetView(null)}
          showReport={sheetView === 'report'}
          onCloseReport={() => setSheetView(null)}
          showGift={giftModal}
          onCloseGift={() => setGiftModal(false)}
          onAdjustCounter={(target, field, delta) => {
            if (!target?.id) return;
            const patch = adjustSparkCounter(target, field, delta, {
              seedIfUnknown: field === 'gifts' || (field === 'comments' && delta > 0),
            });
            if (patch) patchReel(target.id, patch);
          }}
          onSaveStateChange={(vidId, nextSaved) => {
            setReels((prev) => prev.map((r) => {
              if (r.id !== vidId) return r;
              const delta = nextSaved === Boolean(r.isSaved) ? 0 : (nextSaved ? 1 : -1);
              const counterPatch = adjustSparkCounter(r, 'saves', delta);
              return {
                ...r,
                isSaved: nextSaved,
                ...(counterPatch || {}),
              };
            }));
          }}
          onNotInterested={(hiddenId) => {
            const nextLen = Math.max(0, reels.length - 1);
            markNotInterested(reels.find((r) => r.id === hiddenId) || hiddenId);
            setCurrentReelIndex((idx) => Math.max(0, Math.min(idx, nextLen - 1)));
            setSheetView(null);
          }}
          onDeleted={(deletedId) => {
            const nextLen = Math.max(0, reels.length - 1);
            removeItem(deletedId);
            setCurrentReelIndex((idx) => Math.max(0, Math.min(idx, nextLen - 1)));
            setSheetView(null);
          }}
        />
      </div>

      {/* Desktop Flanking Stepper Controls */}
      <div className="hidden lg:flex flex-col items-center gap-3 z-20 shrink-0">
        <button
          type="button"
          onClick={handlePrevReel}
          disabled={currentReelIndex === 0}
          aria-label="Previous Spark"
          className={cn(
            "w-11 h-11 rounded-full disabled:opacity-30 disabled:pointer-events-none border flex items-center justify-center transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            blurEnabled && "backdrop-blur",
            isDark
              ? (blurEnabled ? "bg-white/[0.08] hover:bg-white/[0.15] border-white/15 text-onmedia" : "bg-arv-surface-raised hover:bg-[var(--arv-surface-hover)] border-white/20 text-onmedia")
              : "bg-white/95 hover:bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink shadow-lg"
          )}
        >
          <ChevronUp className="w-5 h-5" aria-hidden="true" />
        </button>
        <span className={cn(
          "text-[11px] font-bold tabular-nums px-2.5 py-1 rounded-full border",
          isDark
            ? (blurEnabled ? "text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] bg-white/[0.05] border-white/10" : "text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] bg-arv-surface-raised border-white/15")
            : "text-arv-ink bg-white/90 border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm"
        )}>
          {currentReelIndex + 1} / {reels.length}
        </span>
        <button
          type="button"
          onClick={handleNextReel}
          disabled={currentReelIndex >= reels.length - 1}
          aria-label="Next Spark"
          className={cn(
            "w-11 h-11 rounded-full disabled:opacity-30 disabled:pointer-events-none border flex items-center justify-center transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            blurEnabled && "backdrop-blur",
            isDark
              ? (blurEnabled ? "bg-white/[0.08] hover:bg-white/[0.15] border-white/15 text-onmedia" : "bg-arv-surface-raised hover:bg-[var(--arv-surface-hover)] border-white/20 text-onmedia")
              : "bg-white/95 hover:bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink shadow-lg"
          )}
        >
          <ChevronDown className="w-5 h-5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
