// src/components/Videos/VideoCard.jsx
//
// Immersive full-screen vertical Spark player with Mux HLS adaptive playback,
// interactive action rail, creator overlay, chapters, and Liquid-Glass controls

import { useRef, useState, useEffect, useCallback, memo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import {
  Play, Pause, Volume2, VolumeX, PictureInPicture2, Download, Bookmark,
  Flag, Heart, MessageCircle, Share2, Repeat, Maximize, Music, BadgeCheck,
  Plus, Check, Clock, Sparkles, MoreHorizontal, ChevronRight, Gift, ExternalLink,
  Lock, BarChart3, Loader2,
} from 'lucide-react';
import { logIgnored } from '../../utils/logIgnored.js';
import { useVideoStore } from '../../store/videoStore';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatDuration, formatViewCount } from '../../utils/videoUtils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import useDoubleTap from '../../hooks/useDoubleTap.js';
import useHlsVideo from '../../hooks/useHlsVideo.js';
import { toggleSparkCreatorFollow } from '../../hooks/useSparkInteractions.js';
import VideoQualitySelector from './VideoQualitySelector';
import VideoSpeedSelector from './VideoSpeedSelector';
import { toast } from 'sonner';
import PropTypes from 'prop-types';
import { LazyImage } from '../../components/Shared/LazyImage';
import RichText from '../../components/Shared/RichText.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/**
 * VideoCard - Comprehensive vertical Spark player with ARVDOUL Liquid-Glass design
 */
const VideoCard = memo(({
  video,
  isActive = false,
  onLike,
  onComment,
  onShare,
  onSave,
  onGift,
  onReport,
  onFollow,
  followedByViewer,
  requestPending = false,
  autoPlay = false,
  showControls = true,
  className = '',
}) => {
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const controlsTimeoutRef = useRef(null);
  const likeTimeoutRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [showCenterIcon, setShowCenterIcon] = useState(false);
  const [showLikeAnimation, setShowLikeAnimation] = useState(false);
  const [likeCoords, setLikeCoords] = useState({ x: 0, y: 0 });
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(Number(video?.duration) || 0);
  const [currentTime, setCurrentTime] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [isFollowing, setIsFollowing] = useState(Boolean(followedByViewer));
  const [isRequested, setIsRequested] = useState(Boolean(requestPending));
  const [isCaptionExpanded, setIsCaptionExpanded] = useState(false);
  const [paywallInfo, setPaywallInfo] = useState(null);
  const [unlocking, setUnlocking] = useState(false);

  useEffect(() => {
    setIsFollowing(Boolean(followedByViewer));
    setIsRequested(Boolean(requestPending));
  }, [followedByViewer, requestPending]);

  useEffect(() => () => {
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    if (likeTimeoutRef.current) clearTimeout(likeTimeoutRef.current);
  }, []);

  useEffect(() => {
    if (!showSettings && !showQualityMenu && !showSpeedMenu) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (showQualityMenu) setShowQualityMenu(false);
      else if (showSpeedMenu) setShowSpeedMenu(false);
      else setShowSettings(false);
    };
    const onDocClick = () => {
      setShowSettings(false);
      setShowQualityMenu(false);
      setShowSpeedMenu(false);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocClick);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocClick);
    };
  }, [showSettings, showQualityMenu, showSpeedMenu]);

  const {
    volume,
    speed,
    quality,
    isMuted,
    isLooping,
    isFullscreen,
    setSpeed,
    setQuality,
    toggleMute,
    toggleLoop,
    toggleFullscreen,
    addToHistory,
  } = useVideoStore();

  const { user } = useAuth();
  const { isDark = true } = useTheme() || {};
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const navigate = useNavigate();
  const [followBusy, setFollowBusy] = useState(false);

  const canonicalId = video?.canonicalPostId || video?.id;
  const ownerId = video?.userId || video?.authorId || video?.creator?.id || null;
  const isOwner = Boolean(user?.uid && ownerId && user.uid === ownerId);
  const giftsDisabled = video?.enableGifts === false || video?.engagementControls?.gifts === false;
  const commentsDisabled = video?.enableComments === false || video?.engagementControls?.comments === false;
  const downloadsDisabled = !isOwner && (video?.allowDownload === false || video?.distributionSettings?.allowDownloads === false);
  const creatorAvatar = video?.creator?.avatar || video?.creator?.photoURL || null;
  const creatorName = video?.creator?.name || video?.creator?.displayName || 'Video creator';
  const creatorInitial = (creatorName || video?.creator?.username || '?')[0]?.toUpperCase() || '?';

  const hls = useHlsVideo({
    videoRef,
    video,
    signedUrlCacheKey: canonicalId,
    quality,
    enabled: Boolean(video && isActive),
  });

  const isAccessDeniedError = Boolean(
    hls.error && (
      /permission-denied|access-denied|http\/401|http\/403/i.test(String(hls.errorCode || '')) ||
      /payment required|access denied|unlock/i.test(String(hls.error || ''))
    )
  );

  useEffect(() => {
    if (!isAccessDeniedError || !canonicalId || paywallInfo) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const { getVideoService } = await import('../../services/videoService.js');
        const info = await getVideoService().getVideoPaywallInfo(canonicalId);
        if (!cancelled && info) setPaywallInfo(info);
      } catch {
        /* fallback price from video.monetization still available */
      }
    })();
    return () => { cancelled = true; };
  }, [isAccessDeniedError, canonicalId, paywallInfo]);

  const handleUnlockPaywall = async (e) => {
    e.stopPropagation();
    if (!canonicalId || unlocking) return;
    if (!user?.uid) {
      toast.error('Sign in to unlock this Spark');
      return;
    }
    setUnlocking(true);
    try {
      const { getVideoService } = await import('../../services/videoService.js');
      await getVideoService().purchaseVideoAccess(canonicalId);
      setPaywallInfo(null);
      toast.success('Spark unlocked');
      await hls.refreshPlaybackUrl();
    } catch (err) {
      toast.error(err?.message || 'Could not unlock this Spark');
    } finally {
      setUnlocking(false);
    }
  };

  useEffect(() => {
    if (!isActive || hls.error || (!hls.src && !video?.muxPlaybackId && !video?.videoUrl && !video?.url)) {
      setIsLoading(false);
    }
  }, [isActive, hls.error, hls.src, video?.muxPlaybackId, video?.videoUrl, video?.url]);

  // Auto-play when active
  useEffect(() => {
    if (!videoRef.current) return;

    if (isActive && autoPlay && hls.src) {
      const playPromise = videoRef.current.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => setIsPlaying(true))
          .catch(() => {
            if (videoRef.current) {
              videoRef.current.muted = true;
              videoRef.current.play().then(() => setIsPlaying(true)).catch(() => { /* ignore autoplay policy lock */ });
            }
          });
      }
    } else if (!isActive) {
      videoRef.current.pause();
      setIsPlaying(false);
      setIsLoading(false);
      setShowSettings(false);
      setShowQualityMenu(false);
      setShowSpeedMenu(false);
    }
  }, [isActive, autoPlay, hls.src]);

  // Pause a backgrounded tab (battery/data) and resume only the Spark the user
  // was actually watching — a pause without a matching resume leaves the feed
  // frozen until a manual tap.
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
      if (pausedByHide && isActive && autoPlay && hls.src) {
        pausedByHide = false;
        el.play()
          .then(() => setIsPlaying(true))
          .catch(logIgnored('src/components/Videos/VideoCard.jsx:resume'));
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [isActive, autoPlay, hls.src]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = isMuted ? 0 : volume;
      videoRef.current.playbackRate = speed;
      videoRef.current.loop = isLooping;
    }
  }, [volume, speed, isMuted, isLooping]);

  const togglePlayPause = useCallback(() => {
    if (!videoRef.current) return;

    if (videoRef.current.paused) {
      videoRef.current.play().then(() => setIsPlaying(true)).catch(() => { /* playback deferred until ready */ });
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
    }

    setShowCenterIcon(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => {
      setShowCenterIcon(false);
    }, 700);
  }, []);

  const handleTimeUpdate = useCallback(() => {
    if (!videoRef.current) return;
    const { currentTime: ct, duration: d } = videoRef.current;
    setCurrentTime(ct);
    setDuration(d || Number(video?.duration) || 0);
    if (d > 0) {
      setProgress((ct / d) * 100);
    }

    if (videoRef.current.buffered?.length > 0 && d > 0) {
      const bufferedEnd = videoRef.current.buffered.end(videoRef.current.buffered.length - 1);
      setBuffered((bufferedEnd / d) * 100);
    }
  }, [video?.duration]);

  const handleLoadedMetadata = useCallback(() => {
    if (!videoRef.current) return;
    setDuration(videoRef.current.duration || Number(video?.duration) || 0);
    setIsLoading(false);
  }, [video?.duration]);

  const handleEnded = useCallback(() => {
    if (!isLooping) {
      addToHistory(video?.id, duration);
      setIsPlaying(false);
    }
  }, [isLooping, addToHistory, video?.id, duration]);

  const handleDoubleTap = useCallback((e) => {
    const rect = e.currentTarget?.getBoundingClientRect?.() || { left: 0, top: 0 };
    setLikeCoords({
      x: (e.clientX || 0) - rect.left,
      y: (e.clientY || 0) - rect.top,
    });

    setShowLikeAnimation(true);
    if (likeTimeoutRef.current) clearTimeout(likeTimeoutRef.current);
    likeTimeoutRef.current = setTimeout(() => setShowLikeAnimation(false), 900);

    if (!video?.isLiked) {
      onLike?.();
    }
  }, [onLike, video?.isLiked]);

  const { onClick: detectDoubleTap } = useDoubleTap(handleDoubleTap);

  const handleContainerClick = useCallback((e) => {
    if (detectDoubleTap(e)) return;
    togglePlayPause();
  }, [detectDoubleTap, togglePlayPause]);

  const handleProgressClick = useCallback((e) => {
    e.stopPropagation();
    if (!videoRef.current || !duration) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const percentage = Math.max(0, Math.min(1, clickX / rect.width));
    const newTime = percentage * duration;

    videoRef.current.currentTime = newTime;
    setCurrentTime(newTime);
    setProgress(percentage * 100);
  }, [duration]);

  const handleChapterJump = useCallback((timeSec, e) => {
    e.stopPropagation();
    if (!videoRef.current || !Number.isFinite(Number(timeSec))) return;
    const nextTime = Math.max(0, Number(timeSec));
    videoRef.current.currentTime = nextTime;
    setCurrentTime(nextTime);
    if (duration > 0) setProgress((nextTime / duration) * 100);
    if (videoRef.current.paused) {
      videoRef.current.play().then(() => setIsPlaying(true)).catch(() => { /* playback deferred until ready */ });
    }
  }, [duration]);

  const handleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
    } else {
      containerRef.current.requestFullscreen?.();
    }
    toggleFullscreen();
  }, [toggleFullscreen]);

  const handlePiP = useCallback(async () => {
    if (!videoRef.current) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await videoRef.current.requestPictureInPicture?.();
      }
    } catch {
      toast.error('Picture-in-Picture not supported on this browser');
    }
  }, []);

  const handleFollowClick = async (e) => {
    e.stopPropagation();
    const targetId = ownerId;
    if (followBusy || (targetId && user?.uid && targetId === user.uid)) return;

    setFollowBusy(true);
    try {
      const { getUserService } = await import('../../services/userService.js');
      const svc = getUserService();
      const finalState = await toggleSparkCreatorFollow({
        viewerUid: user?.uid,
        creatorId: targetId,
        creatorLabel: video?.creator?.username || video?.creator?.name,
        wasFollowing: isFollowing,
        wasRequested: isRequested,
        applyState: (next) => {
          setIsFollowing(Boolean(next.isFollowing));
          setIsRequested(next.requestStatus === 'pending');
        },
        actions: {
          follow: (uid, id) => svc.followUser(uid, id),
          unfollow: (uid, id) => svc.unfollowUser(uid, id),
          cancelRequest: (uid, id) => svc.cancelFollowRequest(uid, id),
        },
      });
      if (finalState && onFollow) {
        onFollow(video?.creator, finalState);
      }
    } finally {
      setFollowBusy(false);
    }
  };

  const handleDownload = useCallback(async () => {
    if (!video?.id) return;
    if (video?.allowDownload === false && !isOwner) {
      toast.error('Creator disabled downloads for this Spark');
      return;
    }
    try {
      const [{ getVideoService }, { downloadMediaFile, isHlsPlaylistUrl }] = await Promise.all([
        import('../../services/videoService.js'),
        import('../../utils/mediaDownload.js'),
      ]);
      const res = await getVideoService().getWatermarkedDownloadUrl(video.id);
      const fallbackUrl = [video?.downloadUrl, video?.originalVideoUrl, video?.videoUrl, hls.src]
        .find((u) => typeof u === 'string' && /^https?:\/\//i.test(u) && !isHlsPlaylistUrl(u));
      const downloadHref = res?.url || fallbackUrl;
      if (!downloadHref) throw new Error('Download unavailable for this Spark');
      await downloadMediaFile(downloadHref, `${video.title || 'arvdoul-spark'}.mp4`);
      toast.success('Saved to your downloads!');
    } catch (err) {
      toast.error(err?.message || 'Download unavailable for this Spark');
    }
  }, [video, isOwner, hls.src]);

  const thumbnail = hls.thumbnailUrl || video?.thumbnailUrl || video?.thumbnail || '';
  const chapters = Array.isArray(video?.chapters) ? video.chapters : [];

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full overflow-hidden select-none flex items-center justify-center lg:pt-3 lg:pb-4 lg:px-4 transition-colors duration-300 ${
        isDark ? 'bg-[#03071B]' : 'bg-[#F6F8FC]'
      } ${className}`}
    >
      <div
        onClick={handleContainerClick}
        className={`relative w-full h-full lg:max-w-[440px] lg:aspect-[9/16] lg:max-h-full lg:rounded-3xl lg:border overflow-hidden flex items-center justify-center ${
          isDark
            ? 'lg:border-white/15 lg:shadow-[0_24px_80px_rgba(0,0,0,0.65)] bg-black'
            : 'lg:border-slate-200/90 lg:shadow-[0_24px_70px_rgba(15,23,42,0.16)] bg-slate-950'
        }`}
      >
        {/* Video Stream Element (bound by useHlsVideo) */}
        <video
          ref={videoRef}
          poster={thumbnail}
          preload={isActive ? 'auto' : 'none'}
          className="w-full h-full object-cover"
          playsInline
          muted={isMuted}
          loop={isLooping}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onLoadedData={() => setIsLoading(false)}
          onPlay={() => { setIsLoading(false); setIsPlaying(true); }}
          onPlaying={() => { setIsLoading(false); setIsPlaying(true); }}
          onPause={() => setIsPlaying(false)}
          onWaiting={() => setIsLoading(true)}
          onStalled={() => setIsLoading(true)}
          onSeeking={() => setIsLoading(true)}
          onSeeked={() => setIsLoading(false)}
          onCanPlay={() => setIsLoading(false)}
          onEnded={handleEnded}
        />

        {/* Subtle Top & Bottom Cinematic Vignette Gradients */}
        <div className="absolute inset-0 pointer-events-none bg-gradient-to-b from-black/60 via-transparent to-black/80" />

        {/* Owner-only Processing Status Badge */}
        {isOwner && video?.processingState && video.processingState !== 'PUBLISHED' && (
          <div className={`absolute top-4 left-4 z-20 px-3 py-1.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-bold flex items-center gap-1.5 ${
            blurEnabled ? 'backdrop-blur-xl' : ''
          }`}>
            <Clock className="w-3.5 h-3.5" />
            <span>Status: {video.processingState.replace(/_/g, ' ')}</span>
          </div>
        )}

        {/* Inline PPV Paywall or Stream Error Overlay */}
        {hls.error && (
          isAccessDeniedError ? (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute inset-x-6 top-1/2 -translate-y-1/2 z-30 rounded-3xl border border-white/15 p-5 text-center text-white shadow-2xl ${
                blurEnabled ? 'bg-black/80 backdrop-blur-2xl' : 'bg-[#080F2E]/95'
              }`}
            >
              <div className="w-11 h-11 rounded-2xl mx-auto mb-3 flex items-center justify-center" style={{ background: BRAND_GRADIENT }}>
                <Lock className="w-5 h-5 text-white" />
              </div>
              <p className="font-bold text-sm mb-1">
                {paywallInfo?.title || video?.title || 'Paid Spark'}
              </p>
              <p className="text-xs text-white/70 mb-4">
                {(paywallInfo?.price ?? video?.monetization?.price ?? 0) > 0
                  ? `Unlock full access for ${paywallInfo?.price ?? video?.monetization?.price} coins`
                  : 'This Spark requires viewer access'}
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleUnlockPaywall}
                  disabled={unlocking}
                  className="min-h-[44px] px-4 py-2 rounded-full text-xs font-bold text-white shadow-lg flex items-center gap-1.5 disabled:opacity-60"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {unlocking && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {unlocking
                      ? 'Unlocking…'
                      : ((paywallInfo?.price ?? video?.monetization?.price ?? 0) > 0
                        ? `Unlock · ${paywallInfo?.price ?? video?.monetization?.price} coins`
                        : 'Unlock Spark')}
                  </span>
                </button>
                {canonicalId && (
                  <button
                    type="button"
                    onClick={() => navigate(`/sparks/${canonicalId}`)}
                    className="min-h-[44px] px-3.5 py-2 rounded-full text-xs font-semibold bg-white/10 hover:bg-white/20 text-white border border-white/15"
                  >
                    Details
                  </button>
                )}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                hls.refreshPlaybackUrl();
              }}
              className={`absolute top-1/2 -translate-y-1/2 z-30 min-h-[44px] px-4 py-2.5 rounded-full border border-red-400/40 text-white text-xs font-semibold cursor-pointer shadow-xl ${
                blurEnabled ? 'bg-black/75 backdrop-blur-xl' : 'bg-[#080F2E]/95'
              }`}
            >
              Stream interrupted — Tap to retry
            </button>
          )
        )}

        {/* Ambient Buffer Indicator */}
        <AnimatePresence>
          {isActive && (isLoading || hls.isBuffering) && !hls.error && Boolean(hls.src || video?.muxPlaybackId || video?.videoUrl || video?.url) && (
            <motion.div
              initial={motionEnabled ? { opacity: 0, scale: 0.8 } : false}
              animate={{ opacity: 1, scale: 1 }}
              exit={motionEnabled ? { opacity: 0, scale: 0.8 } : undefined}
              className="absolute inset-0 flex items-center justify-center pointer-events-none z-20"
            >
              <div className={`w-12 h-12 rounded-full border border-white/20 flex items-center justify-center shadow-2xl ${
                blurEnabled ? 'bg-black/45 backdrop-blur-md' : 'bg-[#03071B]/80'
              }`}>
                <div className="w-6 h-6 rounded-full border-2 border-purple-400 border-t-transparent animate-spin" />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Center Play/Pause Pulsing Icon */}
        <AnimatePresence>
          {showCenterIcon && (
            <motion.div
              initial={motionEnabled ? { scale: 0.5, opacity: 0 } : false}
              animate={{ scale: motionEnabled ? 1.1 : 1, opacity: 1 }}
              exit={motionEnabled ? { scale: 1.4, opacity: 0 } : undefined}
              transition={motionEnabled ? { duration: 0.4, ease: 'easeOut' } : { duration: 0 }}
              className="absolute inset-0 flex items-center justify-center pointer-events-none z-20"
            >
              <div className={`p-6 rounded-full border border-white/20 shadow-2xl ${
                blurEnabled ? 'bg-black/50 backdrop-blur-2xl' : 'bg-[#03071B]/85'
              }`}>
                {isPlaying ? (
                  <Play className="w-12 h-12 text-white fill-white translate-x-0.5" />
                ) : (
                  <Pause className="w-12 h-12 text-white fill-white" />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Double Tap Heart Burst Animation */}
        <AnimatePresence>
          {showLikeAnimation && (
            <motion.div
              initial={motionEnabled ? { scale: 0, opacity: 0, rotate: -15 } : false}
              animate={motionEnabled ? { scale: [0, 1.4, 1.1], opacity: [0, 1, 0], rotate: [0, 12, -8] } : { scale: 1, opacity: 1 }}
              exit={motionEnabled ? { scale: 1.8, opacity: 0 } : undefined}
              transition={motionEnabled ? { duration: 0.85, ease: 'easeOut' } : { duration: 0.25 }}
              className="absolute pointer-events-none z-30"
              style={{
                left: likeCoords.x > 0 ? likeCoords.x - 48 : 'calc(50% - 48px)',
                top: likeCoords.y > 0 ? likeCoords.y - 48 : 'calc(50% - 48px)',
              }}
            >
              <div className="relative">
                <Heart className="w-24 h-24 text-red-500 fill-red-500 drop-shadow-md" />
                <Sparkles className={`w-8 h-8 text-amber-300 absolute -top-2 -right-2 ${motionEnabled ? 'animate-bounce' : ''}`} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {showControls && (
          <>
            {/* Floating Mutual Friends Chip */}
            {video?.mutualFriendsCount > 0 && Array.isArray(video?.mutualFriends) && video.mutualFriends.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (ownerId) navigate(`/profile/${ownerId}/friends`);
                }}
                className={`absolute top-4 left-3 sm:left-5 z-20 pointer-events-auto cursor-pointer flex items-center gap-2 px-3 py-1.5 min-h-[44px] rounded-full border shadow-lg transition-all group focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  isDark
                    ? (blurEnabled ? 'bg-black/45 backdrop-blur-xl border-white/20 hover:bg-black/60 text-white' : 'bg-[#0B1435] border-white/20 text-white')
                    : (blurEnabled ? 'bg-white/90 backdrop-blur-xl border-slate-200/90 hover:bg-white text-slate-900 shadow-[0_8px_24px_rgba(15,23,42,0.12)]' : 'bg-white border-slate-200 text-slate-900 shadow-lg')
                }`}
              >
                <div className="flex -space-x-1.5 overflow-hidden">
                  {video.mutualFriends.slice(0, 3).map((friend, i) => {
                    const fAvatar = friend?.avatar || friend?.photoURL || null;
                    const fName = friend?.name || friend?.displayName || 'Friend';
                    return fAvatar ? (
                      <LazyImage
                        key={friend?.id || friend?.uid || i}
                        src={fAvatar}
                        alt={fName}
                        className="w-5 h-5 rounded-full ring-1.5 ring-arvdoul-purple object-cover"
                      />
                    ) : (
                      <span
                        key={friend?.id || friend?.uid || i}
                        className="w-5 h-5 rounded-full ring-1.5 ring-arvdoul-purple flex items-center justify-center text-[9px] font-bold text-white"
                        style={{ background: BRAND_GRADIENT }}
                      >
                        {fName[0]?.toUpperCase() || '?'}
                      </span>
                    );
                  })}
                </div>
                <span className="text-xs font-bold tracking-tight">
                  {video.mutualFriendsCount} mutual friends
                </span>
                <ChevronRight className={`w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform ${
                  isDark ? 'text-white/70' : 'text-slate-600'
                }`} />
              </button>
            )}

            {/* Right Floating Action Rail */}
            <aside
              className="absolute right-3 sm:right-4 bottom-[154px] lg:bottom-20 z-30 flex flex-col items-center gap-3.5 sm:gap-4 pointer-events-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Creator Avatar & Follow Button */}
              <div className="relative mb-1 flex flex-col items-center">
                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.92 } : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (ownerId) navigate(`/profile/${ownerId}`);
                  }}
                  aria-label={`Open ${creatorName} profile`}
                  className="w-13 h-13 rounded-full p-0.5 shadow-xl ring-2 ring-purple-400/80 overflow-hidden flex items-center justify-center text-white font-bold text-base focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {creatorAvatar ? (
                    <LazyImage
                      src={creatorAvatar}
                      alt={creatorName}
                      className="w-full h-full rounded-full object-cover"
                    />
                  ) : (
                    <span>{creatorInitial}</span>
                  )}
                </motion.button>

                {!isOwner && (
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.85 } : undefined}
                    onClick={handleFollowClick}
                    aria-label={isFollowing ? 'Unfollow creator' : (isRequested ? 'Cancel follow request' : 'Follow creator')}
                    className={`absolute -bottom-2 w-6 h-6 rounded-full flex items-center justify-center shadow-lg transition-all after:content-[''] after:absolute after:-inset-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      isFollowing
                        ? 'bg-emerald-500 text-white ring-2 ring-black'
                        : 'text-white ring-2 ring-black'
                    }`}
                    style={isFollowing ? undefined : { background: BRAND_GRADIENT }}
                    title={isFollowing ? 'Following' : (isRequested ? 'Requested' : 'Follow')}
                  >
                    {isFollowing
                      ? <Check className="w-3.5 h-3.5 stroke-[3]" />
                      : (isRequested ? <Clock className="w-3.5 h-3.5 stroke-[3]" /> : <Plus className="w-3.5 h-3.5 stroke-[3]" />)}
                  </motion.button>
                )}
              </div>

              {/* Like Button */}
              <div className="flex flex-col items-center">
                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.75 } : undefined}
                  whileHover={motionEnabled ? { scale: 1.1 } : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onLike?.();
                  }}
                  aria-label="Like Spark"
                  className={`w-12 h-12 rounded-full flex items-center justify-center border transition-all shadow-lg ${
                    blurEnabled ? 'backdrop-blur-xl' : ''
                  } ${
                    video?.isLiked
                      ? 'bg-red-500/30 border-red-500/60 shadow-red-500/40'
                      : blurEnabled
                      ? 'bg-white/10 border-white/15 hover:bg-white/20'
                      : 'bg-[#03071B]/80 border-white/20 hover:bg-[#0B1435]'
                  }`}
                >
                  <Heart
                    className={`w-6 h-6 transition-colors ${
                      video?.isLiked
                        ? 'text-red-500 fill-red-500'
                        : 'text-white'
                    }`}
                  />
                </motion.button>
                <span className="text-white text-xs font-bold mt-1 drop-shadow-md tracking-tight">
                  {formatViewCount(video?.likes)}
                </span>
              </div>

              {/* Comment Button */}
              <div className="flex flex-col items-center">
                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.75 } : undefined}
                  whileHover={motionEnabled ? { scale: 1.1 } : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onComment?.();
                  }}
                  aria-label={commentsDisabled ? 'Comments disabled by creator' : 'Comments'}
                  className={`relative w-12 h-12 rounded-full border flex items-center justify-center text-white transition-all shadow-lg shadow-black/30 ${
                    blurEnabled
                      ? 'bg-white/10 backdrop-blur-xl border-white/15 hover:bg-white/20'
                      : 'bg-[#03071B]/80 border-white/20 hover:bg-[#0B1435]'
                  }`}
                >
                  <MessageCircle className="w-6 h-6 text-white" />
                  {commentsDisabled && (
                    <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-slate-900 border border-white/20 flex items-center justify-center">
                      <Lock className="w-2.5 h-2.5 text-amber-300" />
                    </span>
                  )}
                </motion.button>
                <span className="text-white text-xs font-bold mt-1 drop-shadow-md tracking-tight">
                  {formatViewCount(video?.comments ?? video?.commentsCount)}
                </span>
              </div>

              {/* Share Button */}
              <div className="flex flex-col items-center">
                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.75 } : undefined}
                  whileHover={motionEnabled ? { scale: 1.1 } : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onShare?.();
                  }}
                  aria-label="Share Spark"
                  className={`w-12 h-12 rounded-full border flex items-center justify-center text-white transition-all shadow-lg shadow-black/30 ${
                    blurEnabled
                      ? 'bg-white/10 backdrop-blur-xl border-white/15 hover:bg-white/20'
                      : 'bg-[#03071B]/80 border-white/20 hover:bg-[#0B1435]'
                  }`}
                >
                  <Share2 className="w-6 h-6 text-white" />
                </motion.button>
                <span className="text-white text-xs font-bold mt-1 drop-shadow-md tracking-tight">
                  {formatViewCount(video?.shares)}
                </span>
              </div>

              {/* Save / Bookmark Button */}
              <div className="flex flex-col items-center">
                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.75 } : undefined}
                  whileHover={motionEnabled ? { scale: 1.1 } : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSave?.();
                  }}
                  aria-label="Save Spark"
                  className={`w-12 h-12 rounded-full flex items-center justify-center border transition-all shadow-lg ${
                    blurEnabled ? 'backdrop-blur-xl' : ''
                  } ${
                    video?.isSaved
                      ? 'bg-amber-500/30 border-amber-500/60 shadow-amber-500/40'
                      : blurEnabled
                      ? 'bg-white/10 border-white/15 hover:bg-white/20'
                      : 'bg-[#03071B]/80 border-white/20 hover:bg-[#0B1435]'
                  }`}
                >
                  <Bookmark
                    className={`w-6 h-6 transition-colors ${
                      video?.isSaved ? 'text-amber-400 fill-amber-400' : 'text-white'
                    }`}
                  />
                </motion.button>
                <span className="text-white text-xs font-bold mt-1 drop-shadow-md tracking-tight">
                  {formatViewCount(video?.saves)}
                </span>
              </div>

              {/* Virtual Coin Gift Button */}
              {!giftsDisabled && (
                <div className="flex flex-col items-center">
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.75 } : undefined}
                    whileHover={motionEnabled ? { scale: 1.1 } : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      onGift?.();
                    }}
                    className="w-12 h-12 rounded-full border border-white/30 flex items-center justify-center text-white shadow-xl"
                    style={{ background: BRAND_GRADIENT }}
                    title="Send Gift or Tip"
                    aria-label="Send Gift or Tip"
                  >
                    <Gift className="w-6 h-6 text-white" />
                  </motion.button>
                  <span className="text-purple-300 text-xs font-bold mt-1 drop-shadow-md tracking-tight">
                    {formatViewCount(video?.gifts)}
                  </span>
                </div>
              )}

              {/* More Options Button */}
              <div className="relative">
                <motion.button
                  type="button"
                  whileTap={motionEnabled ? { scale: 0.85 } : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowSettings((prev) => !prev);
                    setShowQualityMenu(false);
                    setShowSpeedMenu(false);
                  }}
                  className={`w-11 h-11 rounded-full border flex items-center justify-center text-white/90 hover:text-white transition-all shadow-md ${
                    blurEnabled ? 'bg-black/45 backdrop-blur-xl border-white/15' : 'bg-[#03071B]/85 border-white/20'
                  }`}
                  title="More Options"
                  aria-label="More Options"
                >
                  <MoreHorizontal className="w-6 h-6 text-white" />
                </motion.button>

                {/* Settings Popover */}
                <AnimatePresence>
                  {showSettings && (
                    <motion.div
                      initial={motionEnabled ? { opacity: 0, scale: 0.9, x: 20 } : false}
                      animate={{ opacity: 1, scale: 1, x: 0 }}
                      exit={motionEnabled ? { opacity: 0, scale: 0.9, x: 20 } : { opacity: 1 }}
                      className={`absolute right-14 bottom-0 border rounded-3xl p-3 flex flex-col gap-1.5 min-w-[216px] shadow-2xl z-50 ${
                        blurEnabled ? 'backdrop-blur-2xl' : ''
                      } ${
                        isDark
                          ? 'bg-[#0B1435] border-white/15 text-white'
                          : 'bg-white border-slate-200/90 text-slate-900 shadow-[0_18px_50px_rgba(15,23,42,0.18)]'
                      }`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setShowQualityMenu(!showQualityMenu);
                          setShowSpeedMenu(false);
                        }}
                        className={`min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                          isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                        }`}
                      >
                        <span className={isDark ? 'text-white/80' : 'text-slate-700'}>Quality</span>
                        <span className="text-arvdoul-purple font-bold uppercase text-xs">{quality}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowSpeedMenu(!showSpeedMenu);
                          setShowQualityMenu(false);
                        }}
                        className={`min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                          isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                        }`}
                      >
                        <span className={isDark ? 'text-white/80' : 'text-slate-700'}>Speed</span>
                        <span className="text-arvdoul-blue font-bold text-xs">{speed}x</span>
                      </button>

                      <button
                        type="button"
                        onClick={toggleLoop}
                        className={`min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                          isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                        }`}
                      >
                        <span className={isDark ? 'text-white/80' : 'text-slate-700'}>Loop</span>
                        <Repeat className={`w-4 h-4 ${isLooping ? 'text-cyan-400' : isDark ? 'text-white/40' : 'text-slate-400'}`} />
                      </button>

                      <button
                        type="button"
                        onClick={handleFullscreen}
                        className={`min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                          isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                        }`}
                      >
                        <span className={isDark ? 'text-white/80' : 'text-slate-700'}>Fullscreen</span>
                        <Maximize className={`w-4 h-4 ${isFullscreen ? 'text-cyan-400' : isDark ? 'text-white/40' : 'text-slate-400'}`} />
                      </button>

                      <button
                        type="button"
                        onClick={handlePiP}
                        className={`min-h-[44px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                          isDark ? 'hover:bg-white/10 text-white/80' : 'hover:bg-slate-100 text-slate-700'
                        }`}
                      >
                        <PictureInPicture2 className="w-4 h-4" />
                        <span>Picture-in-Picture</span>
                      </button>

                      {canonicalId && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowSettings(false);
                            navigate(`/sparks/${canonicalId}`);
                          }}
                          className={`min-h-[44px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                            isDark ? 'hover:bg-white/10 text-blue-300' : 'hover:bg-slate-100 text-blue-600'
                          }`}
                        >
                          <ExternalLink className="w-4 h-4" />
                          <span>Spark Details</span>
                        </button>
                      )}

                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowSettings(false);
                            navigate('/video-analytics');
                          }}
                          className={`min-h-[44px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                            isDark ? 'hover:bg-white/10 text-purple-300' : 'hover:bg-slate-100 text-arvdoul-purple'
                          }`}
                        >
                          <BarChart3 className="w-4 h-4" />
                          <span>Spark Analytics</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          if (!downloadsDisabled) handleDownload();
                        }}
                        disabled={downloadsDisabled}
                        className={`min-h-[44px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors disabled:opacity-45 ${
                          isDark ? 'hover:bg-white/10 text-emerald-400' : 'hover:bg-slate-100 text-emerald-600'
                        }`}
                      >
                        <Download className="w-4 h-4" />
                        <span>{downloadsDisabled ? 'Downloads Off' : 'Download MP4'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setShowSettings(false);
                          onReport?.();
                        }}
                        className={`min-h-[44px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-colors ${
                          isDark ? 'hover:bg-white/10 text-red-400' : 'hover:bg-slate-100 text-red-600'
                        }`}
                      >
                        <Flag className="w-4 h-4" />
                        <span>Report</span>
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>

                <VideoQualitySelector
                  isOpen={showQualityMenu}
                  currentQuality={quality}
                  levels={hls.qualityLevels}
                  onSelect={(nextQ, levelIndex) => {
                    setQuality(nextQ);
                    if (typeof levelIndex === 'number') {
                      hls.setQualityLevel(levelIndex);
                    }
                  }}
                  onClose={() => setShowQualityMenu(false)}
                />

                <VideoSpeedSelector
                  isOpen={showSpeedMenu}
                  currentSpeed={speed}
                  onSelect={(s) => setSpeed(s)}
                  onClose={() => setShowSpeedMenu(false)}
                />
              </div>
            </aside>

            {/* Floating Left Creator Card */}
            <div
              className={`absolute bottom-[146px] lg:bottom-16 left-3 sm:left-4 right-20 max-w-[330px] z-20 pointer-events-auto border rounded-3xl p-3.5 flex flex-col gap-2 text-left transition-colors ${
                blurEnabled ? 'backdrop-blur-2xl' : ''
              } ${
                isDark
                  ? (blurEnabled ? 'bg-black/50 border-white/15 text-white shadow-2xl' : 'bg-[#080F2E]/95 border-white/15 text-white shadow-2xl')
                  : (blurEnabled ? 'bg-white/90 border-white/80 text-slate-900 shadow-[0_12px_32px_rgba(15,23,42,0.18)]' : 'bg-white border-slate-200 text-slate-900 shadow-[0_12px_32px_rgba(15,23,42,0.18)]')
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => ownerId && navigate(`/profile/${ownerId}`)}
                  className="flex items-center gap-2.5 min-w-0 cursor-pointer text-left bg-transparent border-0 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
                >
                  <div className="relative shrink-0">
                    {creatorAvatar ? (
                      <LazyImage
                        src={creatorAvatar}
                        alt={creatorName}
                        className="w-10 h-10 rounded-full ring-2 ring-arvdoul-purple/80 object-cover"
                      />
                    ) : (
                      <div
                        className="w-10 h-10 rounded-full ring-2 ring-arvdoul-purple/80 flex items-center justify-center text-white font-bold text-sm"
                        style={{ background: BRAND_GRADIENT }}
                      >
                        {creatorInitial}
                      </div>
                    )}
                    {video?.creator?.isVerified && (
                      <div className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-cyan-400 flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 text-black stroke-[3]" />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1">
                      <span className={`font-extrabold text-sm sm:text-base tracking-tight truncate ${
                        isDark ? 'text-white' : 'text-slate-950'
                      }`}>
                        {creatorName}
                      </span>
                      {video?.creator?.isVerified && (
                        <BadgeCheck className="w-4 h-4 text-cyan-400 fill-cyan-400/20 shrink-0" />
                      )}
                    </div>
                    <span className={`text-xs font-semibold tracking-tight truncate ${
                      isDark ? 'text-purple-300/85' : 'text-arvdoul-purple'
                    }`}>
                      {video?.creator?.username ? `@${video.creator.username}` : ''}
                    </span>
                  </div>
                </button>

                {!isOwner && (
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.92 } : undefined}
                    onClick={handleFollowClick}
                    className={`min-h-[44px] px-4 py-1.5 rounded-full text-xs font-bold shadow-md transition-all shrink-0 ${
                      isFollowing
                        ? isDark
                          ? 'bg-white/20 hover:bg-white/30 text-white'
                          : 'bg-slate-200 hover:bg-slate-300 text-slate-900'
                        : 'text-white hover:opacity-90'
                    }`}
                    style={isFollowing ? undefined : { background: BRAND_GRADIENT }}
                  >
                    {isFollowing ? 'Following' : (isRequested ? 'Requested' : 'Follow')}
                  </motion.button>
                )}
              </div>

              {video?.commercialDisclosure && (
                <div className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md w-fit ${
                  isDark ? 'bg-amber-500/20 text-amber-300' : 'bg-amber-100 text-amber-800'
                }`}>
                  Paid partnership
                </div>
              )}

              {/* Spark Caption & Hashtags */}
              <div className={`text-xs sm:text-sm font-medium leading-relaxed ${
                isDark ? 'text-white/95' : 'text-slate-800'
              }`}>
                {video?.description ? (
                  <p>
                    <RichText
                      text={isCaptionExpanded
                        ? video.description
                        : (video.description.slice(0, 75) + (video.description.length > 75 ? '...' : ''))}
                      onNavigate={navigate}
                      mentionClassName={isDark ? 'text-purple-300 font-semibold hover:underline' : 'text-arvdoul-purple font-semibold hover:underline'}
                      hashtagClassName={isDark ? 'text-sky-300 font-semibold hover:underline' : 'text-arvdoul-blue font-semibold hover:underline'}
                      linkClassName={isDark ? 'text-sky-300 underline break-all' : 'text-arvdoul-blue underline break-all'}
                      stopPropagation
                    />
                    {video.description.length > 75 && (
                      <button
                        type="button"
                        onClick={() => setIsCaptionExpanded(!isCaptionExpanded)}
                        className={`font-bold ml-1 px-1 min-h-[28px] text-xs cursor-pointer hover:underline rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                          isDark ? 'text-purple-300' : 'text-arvdoul-purple'
                        }`}
                      >
                        {isCaptionExpanded ? 'less' : 'more'}
                      </button>
                    )}
                  </p>
                ) : null}

                {video?.hashtags?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {video.hashtags.map((tag) => {
                      const clean = String(tag).startsWith('#') ? String(tag) : `#${tag}`;
                      return (
                        <button
                          key={clean}
                          type="button"
                          onClick={() => navigate(`/search?q=${encodeURIComponent(clean.replace(/^#/, ''))}`)}
                          className={`font-bold text-xs min-h-[28px] cursor-pointer transition-colors rounded px-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                            isDark ? 'text-purple-300 hover:text-purple-200' : 'text-arvdoul-blue hover:text-arvdoul-purple'
                          }`}
                        >
                          {clean}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Chapter Quick Jump Chips */}
              {chapters.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1">
                  {chapters.slice(0, 5).map((ch, idx) => {
                    const sec = Number(ch?.time ?? ch?.startTime ?? 0);
                    return (
                      <button
                        key={`${sec}-${idx}`}
                        type="button"
                        onClick={(e) => handleChapterJump(sec, e)}
                        className={`min-h-[36px] px-2.5 py-1 rounded-full border text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                          isDark
                            ? 'bg-white/10 hover:bg-white/20 border-white/15 text-white/90'
                            : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-800'
                        }`}
                      >
                        {formatDuration(sec)} {ch?.title || `Ch ${idx + 1}`}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Audio Track with Equalizer */}
              {video?.audio?.title ? (
                <div className={`flex items-center justify-between gap-2 pt-1 border-t ${
                  isDark ? 'border-white/10' : 'border-slate-200/80'
                }`}>
                  <button
                    type="button"
                    onClick={() => navigate(`/search?q=${encodeURIComponent(video.audio.title)}`)}
                    className="flex items-center gap-2 cursor-pointer group min-w-0 min-h-[36px] rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Music className="w-3.5 h-3.5 text-arvdoul-purple group-hover:rotate-12 transition-transform shrink-0" />
                    <span className={`text-xs font-semibold truncate max-w-[200px] sm:max-w-[240px] ${
                      isDark ? 'text-white/90' : 'text-slate-800'
                    }`}>
                      {video.audio.title}
                    </span>
                  </button>

                  <div className={`flex items-end gap-0.5 px-2 py-1 rounded-lg border h-5 shrink-0 ${
                    isDark ? 'bg-slate-900/70 border-white/15' : 'bg-slate-100 border-slate-200'
                  }`}>
                    <motion.div
                      animate={{ height: motionEnabled && isPlaying ? ['25%', '100%', '40%'] : '30%' }}
                      transition={{ duration: 0.5, repeat: motionEnabled && isPlaying ? Infinity : 0, ease: 'easeInOut' }}
                      className="w-1 bg-cyan-400 rounded-full"
                    />
                    <motion.div
                      animate={{ height: motionEnabled && isPlaying ? ['85%', '20%', '95%'] : '50%' }}
                      transition={{ duration: 0.45, repeat: motionEnabled && isPlaying ? Infinity : 0, ease: 'easeInOut', delay: 0.1 }}
                      className="w-1 bg-arvdoul-purple rounded-full"
                    />
                    <motion.div
                      animate={{ height: motionEnabled && isPlaying ? ['40%', '90%', '30%'] : '25%' }}
                      transition={{ duration: 0.6, repeat: motionEnabled && isPlaying ? Infinity : 0, ease: 'easeInOut', delay: 0.2 }}
                      className="w-1 bg-arvdoul-blue rounded-full"
                    />
                    <motion.div
                      animate={{ height: motionEnabled && isPlaying ? ['70%', '30%', '80%'] : '45%' }}
                      transition={{ duration: 0.55, repeat: motionEnabled && isPlaying ? Infinity : 0, ease: 'easeInOut', delay: 0.15 }}
                      className="w-1 bg-arvdoul-indigo rounded-full"
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {/* Scrubber / Timeline Bar */}
            <div
              className="absolute bottom-[98px] lg:bottom-4 left-3 right-3 sm:left-4 sm:right-4 z-20 pointer-events-auto flex items-center gap-3 select-none"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="text-white/90 text-xs font-mono font-bold tabular-nums shrink-0">
                {formatDuration(currentTime)}
              </span>

              <div
                role="slider"
                aria-label="Seek video"
                aria-valuemin={0}
                aria-valuemax={duration > 0 ? Math.round(duration) : 1}
                aria-valuenow={Math.round(currentTime)}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (!videoRef.current || !duration) return;
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const delta = e.key === 'ArrowRight' ? 5 : -5;
                    const nextTime = Math.max(0, Math.min(duration, videoRef.current.currentTime + delta));
                    videoRef.current.currentTime = nextTime;
                    setCurrentTime(nextTime);
                    setProgress((nextTime / duration) * 100);
                  }
                }}
                className="relative flex-1 min-h-[36px] flex items-center cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-full"
                onClick={handleProgressClick}
              >
                <div className="relative w-full h-1.5 group-hover:h-2.5 transition-all bg-white/25 rounded-full overflow-visible">
                  <div
                    className="absolute top-0 bottom-0 left-0 bg-white/35 rounded-full transition-all"
                    style={{ width: `${buffered}%` }}
                  />
                  <div
                    className="absolute top-0 bottom-0 left-0 rounded-full"
                    style={{
                      width: `${progress}%`,
                      background: BRAND_GRADIENT,
                    }}
                  />
                  {duration > 0 && chapters.map((ch, idx) => {
                    const t = Number(ch?.time ?? ch?.startTime ?? 0);
                    if (!Number.isFinite(t) || t <= 0 || t >= duration) return null;
                    return (
                      <div
                        key={`${t}-${idx}`}
                        title={ch?.title || `Chapter ${idx + 1}`}
                        className="absolute top-0 bottom-0 w-0.5 bg-white/90 z-10 pointer-events-none"
                        style={{ left: `${(t / duration) * 100}%` }}
                      />
                    );
                  })}
                  <div
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white ring-2 ring-arvdoul-purple shadow-md transition-transform group-hover:scale-125"
                    style={{ left: `${progress}%` }}
                  />
                </div>
              </div>

              <span className="text-white/90 text-xs font-mono font-bold tabular-nums shrink-0">
                {duration > 0 ? formatDuration(duration) : '—'}
              </span>

              <button
                type="button"
                onClick={toggleMute}
                className={`min-w-[44px] min-h-[44px] rounded-full border border-white/20 text-white hover:bg-white/20 flex items-center justify-center cursor-pointer transition-all shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  blurEnabled ? 'bg-black/45 backdrop-blur-md' : 'bg-[#03071B]/80'
                }`}
                title={isMuted ? 'Unmute' : 'Mute'}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
              >
                {isMuted ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4 text-white" />}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
});

VideoCard.displayName = 'VideoCard';

VideoCard.propTypes = {
  video: PropTypes.object.isRequired,
  isActive: PropTypes.bool,
  onLike: PropTypes.func,
  onComment: PropTypes.func,
  onShare: PropTypes.func,
  onSave: PropTypes.func,
  onGift: PropTypes.func,
  onReport: PropTypes.func,
  onFollow: PropTypes.func,
  followedByViewer: PropTypes.bool,
  requestPending: PropTypes.bool,
  autoPlay: PropTypes.bool,
  showControls: PropTypes.bool,
  className: PropTypes.string,
};

export default VideoCard;
