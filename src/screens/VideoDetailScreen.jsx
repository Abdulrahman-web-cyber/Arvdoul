// src/screens/VideoDetailScreen.jsx
//
// Loads a single Spark/Video by id, streams via Mux HLS (`useHlsVideo`),
// displays chapters, creator info, engagement rail, watch-next recommendations, and comments.
// Routes: /sparks/:videoId and /video/:videoId.

import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import videoService from '../services/videoService';
import useHlsVideo from '../hooks/useHlsVideo.js';
import VideoCreatorInfo from '../components/Videos/VideoCreatorInfo';
import VideoActionRail from '../components/Videos/VideoActionRail';
import VideoProgressBar from '../components/Videos/VideoProgressBar';
import SparkModals from '../components/Videos/SparkModals.jsx';
import { cn } from '../lib/utils';
import { formatDuration } from '../utils/videoUtils';
import { Volume2, VolumeX, Loader2, Play, Pause, Maximize, Trash2, Clock, Lock } from 'lucide-react';
import { LazyImage } from '../components/Shared/LazyImage';
import RichText from '../components/Shared/RichText.jsx';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import ScreenHeader from '../components/Shared/ScreenHeader.jsx';
import {
  useSparkViewTracking,
  toggleSparkCreatorFollow,
  toggleSparkLike,
  toggleSparkSave,
  shareSpark,
  adjustSparkCounter,
} from '../hooks/useSparkInteractions.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

export default function VideoDetailScreen() {
  const { videoId } = useParams();

  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme, resolvedTheme, isDark: ctxIsDark } = useTheme();
  const { blurEnabled } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (resolvedTheme === 'dark' || resolvedTheme === 'midnight' || theme === 'dark' || theme === 'midnight');

  const [video, setVideo] = useState(null);
  const [creator, setCreator] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [paywall, setPaywall] = useState(null);
  const [unlocking, setUnlocking] = useState(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [autoplayBlockedMute, setAutoplayBlockedMute] = useState(false);
  const [playbackError, setPlaybackError] = useState(null);
  const userPausedRef = useRef(false);
  const effectiveMuted = Boolean(muted || autoplayBlockedMute);
  const [showComments, setShowComments] = useState(false);
  const [showGiftModal, setShowGiftModal] = useState(false);
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(null);
  const [saved, setSaved] = useState(false);
  const [followState, setFollowState] = useState({ isFollowing: false, requestStatus: null });
  const [followBusy, setFollowBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [watchNext, setWatchNext] = useState({ loading: false, items: [], error: null });
  const [retryNonce, setRetryNonce] = useState(0);
  const [progress, setProgress] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const videoRef = useRef(null);
  const playerContainerRef = useRef(null);

  const canonicalId = video?.canonicalPostId || video?.id;
  const ownerId = video?.authorId || video?.userId || video?.creator?.id || null;
  const isOwner = Boolean(user?.uid && ownerId && user.uid === ownerId);

  const hls = useHlsVideo({
    videoRef,
    video,
    signedUrlCacheKey: canonicalId,
    enabled: Boolean(video),
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      setPaywall(null);
      setVideo(null);
      setCreator(null);
      try {
        let data = null;
        if (videoId) {
          const res = await raceWithTimeout(
            videoService.getVideo(videoId),
            10000,
            { timeoutError: 'Loading Spark timed out. Please retry.' }
          );
          if (cancelled) return;
          if (res?.success && res.video) data = res.video;
        }
        if (!data) throw new Error('Spark not found');
        if (cancelled) return;
        setVideo(data);
        setLikeCount(typeof data.stats?.likes === 'number' ? data.stats.likes : (typeof data.likes === 'number' ? data.likes : null));

        const resolvedOwnerId = data.authorId || data.userId;
        if (resolvedOwnerId) {
          try {
            const { getUserService } = await import('../services/userService.js');
            const profile = await getUserService().getUserProfile(resolvedOwnerId);
            if (cancelled) return;
            if (profile) {
              setCreator({
                id: profile.id || resolvedOwnerId,
                name: profile.displayName || profile.username || `user ${String(resolvedOwnerId).slice(0, 6)}`,
                username: profile.username,
                avatar: profile.photoURL,
                isVerified: profile.isVerified,
                bio: profile.bio,
              });
            }
          } catch (e) {
            __log.warn('Video creator profile read failed', e?.message);
          }
        }

        if (resolvedOwnerId && user?.uid && resolvedOwnerId !== user.uid) {
          try {
            const { getUserService } = await import('../services/userService.js');
            const rel = await getUserService().getFollowStatus(user.uid, resolvedOwnerId);
            if (cancelled) return;
            setFollowState({
              isFollowing: Boolean(rel?.isFollowing),
              requestStatus: rel?.requestStatus ?? null,
            });
          } catch (e) {
            __log.warn('Video creator follow-state read failed', e?.message);
          }
        } else {
          setFollowState({ isFollowing: false, requestStatus: null });
        }

        if (user?.uid && data.id) {
          try {
            const state = await videoService.getViewerVideoState(data.id, user.uid);
            if (cancelled) return;
            setLiked(state.liked);
            setSaved(state.saved);
          } catch (e) {
            __log.warn('Viewer video state read failed', e?.message);
          }
        } else {
          setLiked(false);
          setSaved(false);
        }
      } catch (err) {
        if (cancelled) return;
        if (err?.code === 'video/access-denied' && videoId) {
          // A paid Spark is refused by `getVideo` until it is unlocked; show the
          // real price and a purchase control instead of a dead-end error.
          try {
            const info = await videoService.getVideoPaywallInfo(videoId);
            if (cancelled) return;
            if (info?.hasAccess) {
              setPaywall(null);
              setError(null);
              setRetryNonce((n) => n + 1);
            } else if (info) {
              setPaywall(info);
              setError(null);
            } else {
              setError(err?.message || 'Could not load this Spark.');
            }
          } catch {
            if (!cancelled) setError(err?.message || 'Could not load this Spark.');
          }
        } else {
          setError(err?.message || 'Could not load this Spark.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [videoId, user?.uid, retryNonce]);

  // Flush real elapsed watch duration when leaving or hiding the page
  useSparkViewTracking(
    video?.id,
    user?.uid,
    (id, meta) => videoService.recordVideoView(id, meta),
    'VideoDetail'
  );

  const handleFollowToggle = async () => {
    if (!ownerId || ownerId === user?.uid || followBusy) return;
    setFollowBusy(true);
    try {
      const { getUserService } = await import('../services/userService.js');
      const svc = getUserService();
      await toggleSparkCreatorFollow({
        viewerUid: user?.uid,
        creatorId: ownerId,
        creatorLabel: creator?.username || creator?.name,
        wasFollowing: followState.isFollowing,
        wasRequested: followState.requestStatus === 'pending',
        applyState: (next) => setFollowState(
          next?.requestStatus === 'pending'
            ? { isFollowing: false, requestStatus: 'pending' }
            : { isFollowing: Boolean(next?.isFollowing), requestStatus: null }
        ),
        actions: {
          follow: (uid, id) => svc.followUser(uid, id),
          unfollow: (uid, id) => svc.unfollowUser(uid, id),
          cancelRequest: (_uid, targetId) => svc.cancelFollowRequest(user.uid, targetId),
        },
      });
    } finally {
      setFollowBusy(false);
    }
  };

  const handleLike = async () => {
    if (!video) return;
    const applyLikeState = ({ isLiked, likes }) => {
      setLiked(isLiked);
      setLikeCount(likes);
    };
    await toggleSparkLike({
      video,
      viewerUid: user?.uid,
      wasLikedOverride: liked,
      knownLikesOverride: likeCount,
      requireOwner: true,
      likeFn: (id) => videoService.likeVideo(id),
      applyState: applyLikeState,
    });
  };

  const handleShare = async () => {
    if (!video?.id) return;
    await shareSpark({
      videoId: video.id,
      canonicalId,
      title: video?.title || 'Spark on Arvdoul',
      shareFn: (id, platform) => videoService.shareVideo(id, platform),
      onShared: () => {
        setVideo((prev) => {
          if (!prev) return prev;
          const current = prev.stats?.shares ?? prev.shares;
          if (typeof current !== 'number') return prev;
          return {
            ...prev,
            shares: current + 1,
            stats: prev.stats ? { ...prev.stats, shares: current + 1 } : prev.stats,
          };
        });
      },
    });
  };

  const handleSave = async () => {
    if (!video?.id) return;
    const currentSaves =
      typeof video.stats?.saves === 'number'
        ? video.stats.saves
        : (typeof video.saves === 'number' ? video.saves : null);
    const applySaveState = ({ isSaved, saves }) => {
      setSaved(isSaved);
      setVideo((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          saves,
          stats: prev.stats ? { ...prev.stats, saves } : prev.stats,
        };
      });
    };
    await toggleSparkSave({
      video,
      viewerUid: user?.uid,
      wasSavedOverride: saved,
      knownSavesOverride: currentSaves,
      saveFn: (id, uid) => videoService.saveVideo(id, uid),
      unsaveFn: (id, uid) => videoService.unsaveVideo(id, uid),
      applyState: applySaveState,
    });
  };

  const handleDeleteSpark = async () => {
    if (!isOwner || !video?.id || deleting) return;
    setDeleting(true);
    try {
      await videoService.deleteVideo(video.id);
      toast.success('Spark deleted');
      navigate('/sparks');
    } catch (err) {
      toast.error(err?.message || 'Failed to delete Spark');
      setDeleting(false);
    }
  };

  const handleMore = () => setShowMoreMenu(true);

  useEffect(() => {
    const id = video?.id;
    if (!id) return undefined;
    let cancelled = false;
    setWatchNext({ loading: true, items: [], error: null });
    videoService.getWatchNext(id)
      .then((items) => {
        if (!cancelled) setWatchNext({ loading: false, items: Array.isArray(items) ? items : [], error: null });
      })
      .catch((err) => {
        if (!cancelled) setWatchNext({ loading: false, items: [], error: err?.message || 'Could not load recommendations.' });
      });
    return () => { cancelled = true; };
  }, [video?.id]);

  const handleUnlock = async () => {
    if (!paywall?.id || unlocking) return;
    setUnlocking(true);
    try {
      await videoService.purchaseVideoAccess(paywall.id, paywall.price);
      toast.success('Spark unlocked');
      setPaywall(null);
      setRetryNonce((n) => n + 1);
    } catch (err) {
      toast.error(err?.message || 'Could not unlock this Spark');
    } finally {
      setUnlocking(false);
    }
  };

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = effectiveMuted;
    }
  }, [effectiveMuted]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    let cancelled = false;
    if (isPlaying) {
      el.play().catch(() => {
        if (cancelled) return;
        if (!el.muted) {
          el.muted = true;
          setAutoplayBlockedMute(true);
          el.play().then(() => { if (!cancelled) setIsPlaying(true); }).catch(logIgnored('VideoDetail:autoplay-lock'));
        } else {
          setIsPlaying(false);
        }
      });
    } else {
      el.pause();
    }
    return () => { cancelled = true; };
  }, [isPlaying, hls.src]);

  // Engagement actions replace the `video` object; that must not touch sound.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = Boolean(muted || autoplayBlockedMute);
  }, [muted, autoplayBlockedMute]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    let pausedByHide = false;
    const onVisibilityChange = () => {
      const el = videoRef.current;
      if (!el) return;
      if (document.hidden) {
        if (!el.paused) {
          pausedByHide = true;
          el.pause();
          setIsPlaying(false);
        }
        return;
      }
      if (pausedByHide && !userPausedRef.current && !hls.error) {
        pausedByHide = false;
        el.play().then(() => setIsPlaying(true)).catch(logIgnored('VideoDetail:resume'));
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [hls.error]);

  const handleToggleSound = (e) => {
    e?.stopPropagation?.();
    const el = videoRef.current;
    if (autoplayBlockedMute) {
      setAutoplayBlockedMute(false);
      setMuted(false);
      if (el) {
        el.muted = false;
      }
      return;
    }
    setMuted((m) => {
      const next = !m;
      if (el) el.muted = next;
      return next;
    });
  };

  const togglePlay = () => {
    if (autoplayBlockedMute && !muted) {
      handleToggleSound();
      return;
    }
    userPausedRef.current = isPlaying;
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().then(() => setIsPlaying(true)).catch(logIgnored('VideoDetail:toggle-play'));
    } else {
      el.pause();
      setIsPlaying(false);
    }
  };

  const jumpToChapter = (seconds) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(Number(seconds))) return;
    const nextTime = Math.max(0, Number(seconds));
    el.currentTime = nextTime;
    setCurrentTime(nextTime);
    if (duration > 0) setProgress((nextTime / duration) * 100);
    if (el.paused) {
      el.play().then(() => setIsPlaying(true)).catch(logIgnored('VideoDetail:chapter-play'));
    }
  };

  const handleSeekPercent = (percent) => {
    const el = videoRef.current;
    const total = el?.duration || duration || Number(video?.duration) || 0;
    if (!el || !total) return;
    const nextTime = (Math.max(0, Math.min(100, Number(percent) || 0)) / 100) * total;
    el.currentTime = nextTime;
    setCurrentTime(nextTime);
    setProgress((nextTime / total) * 100);
  };

  const handleFullscreen = () => {
    const target = playerContainerRef.current;
    if (!target) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
    } else {
      target.requestFullscreen?.();
    }
  };

  const colors = {
    bg: 'arv-page',
    card: 'arv-glass-c border-arv-line',
    text: isDark ? 'text-onmedia' : 'text-arv-ink',
    secondary: isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary',
  };

  const chapters = Array.isArray(video?.chapters) ? video.chapters : [];

  return (
    <div className={cn('min-h-[100dvh] pb-16', colors.bg)}>
      {/* Header (shown only when TopAppBar is absent) */}
      {!hasTopAppBar && (
        <ScreenHeader
          title={video?.title || 'Spark'}
          onBack={() => navigate(-1)}
          actions={
            isOwner && video?.processingState && video.processingState !== 'PUBLISHED' ? (
              <span className="px-2.5 py-1 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-xs font-bold flex items-center gap-1 shrink-0">
                <Clock className="w-3.5 h-3.5" />
                {video.processingState.replace(/_/g, ' ')}
              </span>
            ) : null
          }
        />
      )}

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-5">
        {hasTopAppBar && isOwner && video?.processingState && video.processingState !== 'PUBLISHED' && (
          <div className="mb-3 flex items-center justify-end">
            <span className="px-2.5 py-1 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-xs font-bold inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              {video.processingState.replace(/_/g, ' ')}
            </span>
          </div>
        )}
        {loading ? (
          <div className="space-y-5 animate-pulse" role="status" aria-label="Loading Spark">
            <div className={cn('rounded-2xl aspect-video border', isDark ? 'bg-white/[0.06] border-white/10' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_80%,transparent)] border-arv-line')} />
            <div className={cn('rounded-2xl p-4 border flex items-center gap-3', colors.card)}>
              <div className="w-11 h-11 rounded-full bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)] shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-36 rounded bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)]" />
                <div className="h-3 w-24 rounded bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)]" />
              </div>
              <div className="h-9 w-24 rounded-full bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)]" />
            </div>
            <div className={cn('rounded-2xl p-4 border h-20', colors.card)} />
          </div>
        ) : paywall ? (
          <div className={cn('rounded-2xl border p-8 text-center', colors.card)}>
            <Lock className="w-10 h-10 mx-auto mb-3 text-arvdoul-purple" aria-hidden="true" />
            <h2 className={cn('text-lg font-bold mb-1', colors.text)}>
              {paywall.title || 'Paid Spark'}
            </h2>
            <p className={cn('text-sm mb-5', colors.secondary)}>
              {paywall.price > 0
                ? `Unlock this Spark for ${paywall.price} coins.`
                : 'This Spark requires access.'}
            </p>
            <button
              type="button"
              onClick={handleUnlock}
              disabled={unlocking}
              className="px-5 py-2.5 min-h-[44px] rounded-xl text-onmedia font-semibold disabled:opacity-60"
              style={{ background: BRAND_GRADIENT }}
            >
              {unlocking ? 'Unlocking…' : (paywall.price > 0 ? `Unlock for ${paywall.price} coins` : 'Unlock Spark')}
            </button>
          </div>
        ) : error ? (
          <div className="text-center py-24">
            <p className={cn('font-semibold mb-4', colors.text)}>{error}</p>
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className={cn(
                  'px-5 py-2.5 min-h-[44px] rounded-xl border font-semibold transition-colors',
                  'border-arv-line bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                )}
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => navigate('/sparks')}
                className="px-5 py-2.5 min-h-[44px] rounded-xl text-onmedia font-semibold"
                style={{ background: BRAND_GRADIENT }}
              >
                Browse Sparks
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-5 lg:gap-6 items-start">
            <div className="space-y-5 min-w-0">
              {/* Player */}
              <div
                ref={playerContainerRef}
                className={cn('relative rounded-2xl overflow-hidden border aspect-video bg-black group', colors.card)}
              >
                <video
                  ref={videoRef}
                  poster={hls.thumbnailUrl || video.thumbnails?.[0] || video.thumbnailUrl || undefined}
                  autoPlay
                  loop
                  muted={effectiveMuted}
                  playsInline
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration || Number(video?.duration) || 0;
                    setDuration(d);
                  }}
                  onLoadedData={() => setPlaybackError(null)}
                  onError={() => setPlaybackError('This Spark could not be played.')}
                  onTimeUpdate={(e) => {
                    const el = e.currentTarget;
                    const ct = el.currentTime || 0;
                    const d = el.duration || Number(video?.duration) || 0;
                    setCurrentTime(ct);
                    setDuration(d);
                    if (d > 0) {
                      setProgress((ct / d) * 100);
                      if (el.buffered?.length > 0) {
                        const bufEnd = el.buffered.end(el.buffered.length - 1);
                        setBuffered(Math.min(100, (bufEnd / d) * 100));
                      }
                    }
                  }}
                  className="w-full h-full object-contain"
                />
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  className="absolute inset-0 cursor-pointer"
                >
                  {!isPlaying && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                      <div className={cn('w-16 h-16 rounded-full bg-black/60 border border-white/20 flex items-center justify-center shadow-2xl', blurEnabled && 'backdrop-blur')}>
                        <Play className="w-8 h-8 text-onmedia ml-1 fill-white" />
                      </div>
                    </div>
                  )}
                </button>

                {effectiveMuted && (
                  <button
                    type="button"
                    onClick={handleToggleSound}
                    aria-label="Tap to unmute Spark"
                    className={cn(
                      'absolute top-3 right-3 z-20 min-h-[36px] px-3 py-1.5 rounded-full border border-white/25 text-onmedia text-xs font-bold flex items-center gap-1.5 shadow-xl cursor-pointer transition-transform active:scale-95',
                      'arv-glass-d hover:brightness-110'
                    )}
                  >
                    <VolumeX className="w-3.5 h-3.5 text-[var(--arv-error)] shrink-0" />
                    <span>{autoplayBlockedMute ? 'Tap for sound' : 'Sound off'}</span>
                  </button>
                )}

                {/* Bottom Player Scrubber & Utility Bar */}
                <div
                  className="absolute inset-x-0 bottom-0 z-10 px-3 sm:px-4 pt-8 pb-2.5 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center gap-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="min-w-[36px] min-h-[36px] rounded-full text-onmedia hover:bg-white/15 flex items-center justify-center cursor-pointer transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                  </button>
                  <span className="text-[11px] font-mono font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] tabular-nums shrink-0">
                    {formatDuration(currentTime)}
                  </span>
                  <div className="flex-1">
                    <VideoProgressBar
                      progress={progress}
                      buffered={buffered}
                      duration={duration || Number(video?.duration) || 0}
                      chapters={chapters}
                      onSeek={handleSeekPercent}
                    />
                  </div>
                  <span className="text-[11px] font-mono font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] tabular-nums shrink-0">
                    {formatDuration(duration || Number(video?.duration) || 0)}
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleSound}
                    aria-label={effectiveMuted ? 'Unmute' : 'Mute'}
                    className="min-w-[36px] min-h-[36px] rounded-full text-onmedia hover:bg-white/15 flex items-center justify-center cursor-pointer transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    {effectiveMuted ? <VolumeX className="w-4 h-4 text-[var(--arv-error)]" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleFullscreen}
                    aria-label="Toggle fullscreen"
                    className="min-w-[36px] min-h-[36px] rounded-full text-onmedia hover:bg-white/15 flex items-center justify-center cursor-pointer transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Maximize className="w-4 h-4" />
                  </button>
                </div>

                {(hls.error || playbackError) && (
                  /permission-denied|access-denied|http\/401|http\/403/i.test(String(hls.errorCode || '')) ||
                  /payment required|access denied|unlock/i.test(String(hls.error || ''))
                ) && (
                  <div className="arv-media-overlay absolute inset-0 z-20 flex flex-col items-center justify-center p-6 text-center text-onmedia">
                    <Lock className="w-9 h-9 text-[var(--arv-warning)] mb-2" aria-hidden="true" />
                    <p className="text-sm font-bold mb-1">Paid Spark</p>
                    <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] mb-4 max-w-xs">Unlock this Spark to access playback.</p>
                    <button
                      type="button"
                      disabled={unlocking}
                      onClick={async () => {
                        const targetId = canonicalId || videoId;
                        if (!targetId || unlocking) return;
                        setUnlocking(true);
                        try {
                          const info = await videoService.getVideoPaywallInfo(targetId);
                          if (info?.hasAccess) {
                            toast.info('Playback access refreshed.');
                            setPaywall(null);
                            await hls.refreshPlaybackUrl();
                            setRetryNonce((n) => n + 1);
                            return;
                          }
                          if (info) {
                            setPaywall(info);
                            return;
                          }
                          // No paywall metadata means the viewer cannot see this
                          // Spark at all (private/blocked/unpublished), not that
                          // a purchase just succeeded.
                          toast.error('This Spark is not available to your account.');
                        } catch (err) {
                          toast.error(err?.message || 'Could not unlock this Spark');
                        } finally {
                          setUnlocking(false);
                        }
                      }}
                      className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-onmedia inline-flex items-center gap-1.5 disabled:opacity-60"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      {unlocking && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      <span>{unlocking ? 'Checking…' : 'Unlock Spark'}</span>
                    </button>
                  </div>
                )}
              </div>

              {(hls.error || playbackError) && (
                <div className={cn('rounded-xl p-3 border text-xs flex items-center justify-between gap-3', colors.card)}>
                  <span className="text-[var(--arv-error)] font-medium">{hls.error || playbackError}</span>
                  <button
                    type="button"
                    onClick={() => { setPlaybackError(null); hls.refreshPlaybackUrl(); }}
                    className="min-h-[44px] px-4 py-2 rounded-xl text-onmedia font-semibold hover:opacity-90 transition shrink-0"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    Retry Stream
                  </button>
                </div>
              )}

              {/* Chapters */}
              {chapters.length > 0 && (
                <div className={cn('rounded-2xl p-3.5 border', colors.card)}>
                  <p className={cn('text-xs font-bold uppercase tracking-wider mb-2', colors.secondary)}>Chapters</p>
                  <div className="flex flex-wrap gap-2">
                    {chapters.map((ch, idx) => {
                      const sec = Number(ch?.time ?? ch?.startTime ?? 0);
                      return (
                        <button
                          key={`${sec}-${idx}`}
                          type="button"
                          onClick={() => jumpToChapter(sec)}
                          className={cn(
                            'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors tabular-nums cursor-pointer',
                            isDark
                              ? 'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink'
                              : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border-arv-line text-arv-ink'
                          )}
                        >
                          {formatDuration(sec)} · {ch?.title || `Chapter ${idx + 1}`}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Creator */}
              {creator && (
                <VideoCreatorInfo
                  creator={creator}
                  isFollowing={followState.isFollowing}
                  requested={followState.requestStatus === 'pending'}
                  followBusy={followBusy}
                  onFollow={ownerId && ownerId !== user?.uid ? handleFollowToggle : undefined}
                  onProfileClick={() => navigate(`/profile/${creator.id}`)}
                  className="max-w-full"
                />
              )}

              {/* Title + stats + owner actions */}
              <div className={cn('rounded-2xl p-4 sm:p-5 border', colors.card)}>
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    {video.commercialDisclosure && (
                      <span className={cn(
                        'inline-block mb-1.5 text-[11px] font-bold uppercase tracking-wider',
                        isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]'
                      )}>
                        Paid partnership
                      </span>
                    )}
                    <h2 className={cn('font-bold text-lg sm:text-xl leading-snug', colors.text)}>{video.title || 'Untitled Spark'}</h2>
                    {video.description && (
                      <p className={cn('text-sm mt-1.5 leading-relaxed', colors.secondary)}>
                        <RichText
                          text={video.description}
                          onNavigate={navigate}
                          mentionClassName={isDark ? 'font-semibold text-[var(--arv-info)] hover:underline' : 'font-semibold text-[var(--arv-info)] hover:underline'}
                          hashtagClassName={isDark ? 'font-semibold text-[var(--arv-brand-violet)] hover:underline' : 'font-semibold text-[var(--arv-brand-violet)] hover:underline'}
                          linkClassName={isDark ? 'underline text-[var(--arv-info)] break-all' : 'underline text-[var(--arv-info)] break-all'}
                        />
                      </p>
                    )}
                    <p className={cn('text-xs mt-2 tabular-nums', colors.secondary)}>
                      {typeof (video.stats?.views ?? video.views) === 'number'
                        ? `${(video.stats?.views ?? video.views).toLocaleString()} views`
                        : 'Views unavailable'}
                      {' · '}
                      {video.subType || video.category || 'spark'}
                    </p>
                  </div>
                  {isOwner && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => navigate('/video-analytics')}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia hover:opacity-90 transition cursor-pointer"
                        style={{ background: BRAND_GRADIENT }}
                      >
                        Analytics
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteSpark}
                        disabled={deleting}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{deleting ? 'Deleting...' : 'Delete'}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Engagement rail */}
              <div className={cn('rounded-2xl p-3 sm:p-4 border flex items-center justify-around', colors.card)}>
                <VideoActionRail
                  likes={likeCount}
                  comments={video.stats?.comments ?? video.comments ?? null}
                  shares={video.stats?.shares ?? video.shares ?? null}
                  saves={video.stats?.saves ?? video.saves ?? null}
                  gifts={video.stats?.gifts ?? video.gifts ?? null}
                  isLiked={liked}
                  isSaved={saved}
                  onLike={handleLike}
                  onComment={() => setShowComments(true)}
                  onShare={handleShare}
                  onSave={handleSave}
                  onGift={ownerId && video?.enableGifts !== false && video?.engagementControls?.gifts !== false ? () => setShowGiftModal(true) : undefined}
                  onMore={handleMore}
                />
              </div>
            </div>

            {/* Watch next (Desktop side rail / Mobile stacked) */}
            {(watchNext.loading || watchNext.items.length > 0 || watchNext.error) && (
              <aside className={cn('rounded-2xl p-4 border lg:sticky lg:top-20', colors.card)}>
                <h3 className={cn('font-bold mb-3 text-sm uppercase tracking-wider', colors.secondary)}>More videos</h3>
                {watchNext.loading ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-3">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="animate-pulse flex flex-col lg:flex-row gap-2.5">
                        <div className="aspect-video lg:w-32 rounded-xl bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)] shrink-0" />
                        <div className="flex-1 space-y-2 py-1">
                          <div className="h-3 rounded bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)] w-4/5" />
                          <div className="h-2.5 rounded bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_20%,transparent)] w-1/2" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : watchNext.error ? (
                  <p className={cn('text-sm', colors.secondary)}>{watchNext.error}</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-3">
                    {watchNext.items.slice(0, 9).map((item) => {
                      const thumb = item.thumbnails?.[0] || item.thumbnailUrl || null;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigate(`/sparks/${item.canonicalPostId || item.id}`)}
                          className="text-left group flex flex-col lg:flex-row gap-2.5 items-start focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl p-1 -m-1 hover:bg-white/[0.03] transition-colors cursor-pointer"
                        >
                          <div className={cn('w-full lg:w-32 aspect-video rounded-xl overflow-hidden border shrink-0', isDark ? 'bg-black/40 border-white/10' : 'bg-arv-surface-inset border-arv-line')}>
                            {thumb ? (
                              <LazyImage src={thumb} alt="" loading="lazy" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <Play className={cn('w-6 h-6', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-muted')} />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className={cn('mt-1 lg:mt-0 text-xs font-semibold line-clamp-2', colors.text)}>{item.title || 'Untitled'}</p>
                            <p className={cn('text-[11px] mt-1 tabular-nums', colors.secondary)}>
                              {typeof (item.stats?.views ?? item.views) === 'number'
                                ? `${(item.stats?.views ?? item.views).toLocaleString()} views`
                                : 'Views unavailable'}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </aside>
            )}
          </div>

            <SparkModals
              video={video}
              creator={creator}
              showComments={showComments}
              onCloseComments={() => setShowComments(false)}
              showReport={showMoreMenu}
              onCloseReport={() => setShowMoreMenu(false)}
              showGift={showGiftModal}
              onCloseGift={() => setShowGiftModal(false)}
              onAdjustCounter={(_target, field, delta) => {
                setVideo((prev) => {
                  const patch = adjustSparkCounter(prev, field, delta, {
                    seedIfUnknown: field === 'gifts' || (field === 'comments' && delta > 0),
                  });
                  return patch ? { ...prev, ...patch } : prev;
                });
              }}
              onSaveStateChange={(_id, nextSaved) => setSaved(Boolean(nextSaved))}
              onDeleted={() => navigate('/sparks')}
            />
          </>
        )}
      </main>
    </div>
  );
}
