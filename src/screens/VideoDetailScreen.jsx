// src/screens/VideoDetailScreen.jsx
//
// Loads a single Spark/Video by id (or url param), streams via Mux HLS (`useHlsVideo`),
// displays chapters, creator info, engagement rail, watch-next recommendations, and comments.
// Routes: /sparks/:videoId and /video/:videoId.

import { logger as __log } from '../utils/Logger.js';
import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import videoService from '../services/videoService';
import useHlsVideo from '../hooks/useHlsVideo.js';
import VideoCreatorInfo from '../components/Videos/VideoCreatorInfo';
import VideoActionRail from '../components/Videos/VideoActionRail';
import SparkModals from '../components/Videos/SparkModals.jsx';
import { cn } from '../lib/utils';
import { formatDuration } from '../utils/videoUtils';
import { Volume2, VolumeX, Loader2, Play, Trash2, Clock, Lock } from 'lucide-react';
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

export default function VideoDetailScreen() {
  const { videoId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme } = useTheme();
  const { blurEnabled } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();
  const isDark = theme === 'dark';

  const [video, setVideo] = useState(null);
  const [creator, setCreator] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [paywall, setPaywall] = useState(null);
  const [unlocking, setUnlocking] = useState(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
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
  const videoRef = useRef(null);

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
    const urlParam = searchParams.get('url');
    (async () => {
      setLoading(true);
      setError(null);
      setPaywall(null);
      setVideo(null);
      setCreator(null);
      try {
        let data = null;
        if (videoId) {
          const res = await videoService.getVideo(videoId);
          if (cancelled) return;
          if (res?.success && res.video) data = res.video;
        }
        if (!data && urlParam) {
          data = { id: videoId || 'external', url: urlParam, title: 'Spark', userId: null };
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
                name: profile.displayName || profile.username,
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
            if (info) {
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
  }, [videoId, searchParams, user?.uid, retryNonce]);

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
      await videoService.purchaseVideoAccess(paywall.id);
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
    const el = videoRef.current;
    if (!el || !video) return;
    if (isPlaying) {
      el.play().catch(() => {
        if (!el.muted) {
          el.muted = true;
          setMuted(true);
          el.play().catch(() => setIsPlaying(false));
        } else {
          setIsPlaying(false);
        }
      });
    } else {
      el.pause();
    }
  }, [isPlaying, hls.src, video]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().then(() => setIsPlaying(true)).catch(() => { /* playback deferred until ready */ });
    } else {
      el.pause();
      setIsPlaying(false);
    }
  };

  const jumpToChapter = (seconds) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(Number(seconds))) return;
    el.currentTime = Math.max(0, Number(seconds));
    if (el.paused) {
      el.play().then(() => setIsPlaying(true)).catch(() => { /* playback deferred until ready */ });
    }
  };

  const colors = {
    bg: isDark ? 'bg-[#03071B]' : 'bg-[#F6F8FC]',
    card: isDark ? 'bg-[#080F2E]/90 border-white/[0.08]' : 'bg-white border-slate-200/90 shadow-sm',
    text: isDark ? 'text-white' : 'text-slate-900',
    secondary: isDark ? 'text-slate-400' : 'text-slate-600',
  };

  const chapters = Array.isArray(video?.chapters) ? video.chapters : [];

  return (
    <div className={cn('min-h-screen pb-16', colors.bg)}>
      {/* Header (shown only when TopAppBar is absent) */}
      {!hasTopAppBar && (
        <ScreenHeader
          title={video?.title || 'Spark'}
          onBack={() => navigate(-1)}
          actions={
            isOwner && video?.processingState && video.processingState !== 'PUBLISHED' ? (
              <span className="px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center gap-1 shrink-0">
                <Clock className="w-3.5 h-3.5" />
                {video.processingState.replace(/_/g, ' ')}
              </span>
            ) : null
          }
        />
      )}

      <main className="max-w-4xl mx-auto px-4 py-5">
        {hasTopAppBar && isOwner && video?.processingState && video.processingState !== 'PUBLISHED' && (
          <div className="mb-3 flex items-center justify-end">
            <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-500 dark:text-amber-300 border border-amber-500/30 text-xs font-bold inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              {video.processingState.replace(/_/g, ' ')}
            </span>
          </div>
        )}
        {loading ? (
          <div className="space-y-5 animate-pulse" role="status" aria-label="Loading Spark">
            <div className={cn('rounded-2xl aspect-video border', isDark ? 'bg-white/[0.06] border-white/10' : 'bg-slate-200/80 border-slate-200')} />
            <div className={cn('rounded-2xl p-4 border flex items-center gap-3', colors.card)}>
              <div className="w-11 h-11 rounded-full bg-slate-500/20 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-36 rounded bg-slate-500/20" />
                <div className="h-3 w-24 rounded bg-slate-500/20" />
              </div>
              <div className="h-9 w-24 rounded-full bg-slate-500/20" />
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
              className="px-5 py-2.5 min-h-[44px] rounded-xl text-white font-semibold disabled:opacity-60"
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
                  isDark ? 'border-white/15 bg-white/10 text-white hover:bg-white/15' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                )}
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => navigate('/sparks')}
                className="px-5 py-2.5 min-h-[44px] rounded-xl text-white font-semibold"
                style={{ background: BRAND_GRADIENT }}
              >
                Browse Sparks
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Player */}
            <div className={cn('relative rounded-2xl overflow-hidden border aspect-video bg-black', colors.card)}>
              <video
                ref={videoRef}
                poster={hls.thumbnailUrl || video.thumbnails?.[0] || video.thumbnailUrl || undefined}
                autoPlay
                loop
                muted={muted}
                playsInline
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                className="w-full h-full object-contain"
              />
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="absolute inset-0"
              >
                {!isPlaying && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className={cn('w-16 h-16 rounded-full bg-black/55 flex items-center justify-center', blurEnabled && 'backdrop-blur')}>
                      <Play className="w-8 h-8 text-white ml-1" />
                    </div>
                  </div>
                )}
              </button>
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Unmute' : 'Mute'}
                className={cn(
                  'absolute top-3 right-3 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  blurEnabled && 'backdrop-blur'
                )}
              >
                {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
              </button>
              {hls.error && (
                /permission-denied|access-denied|http\/401|http\/403/i.test(String(hls.errorCode || '')) ||
                /payment required|access denied|unlock/i.test(String(hls.error || ''))
              ) && (
                <div className={cn('absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/80 p-6 text-center text-white', blurEnabled && 'backdrop-blur-md')}>
                  <Lock className="w-9 h-9 text-amber-300 mb-2" aria-hidden="true" />
                  <p className="text-sm font-bold mb-1">Paid Spark</p>
                  <p className="text-xs text-white/75 mb-4 max-w-xs">Unlock this Spark to access playback.</p>
                  <button
                    type="button"
                    disabled={unlocking}
                    onClick={async () => {
                      const targetId = canonicalId || videoId;
                      if (!targetId || unlocking) return;
                      setUnlocking(true);
                      try {
                        const info = await videoService.getVideoPaywallInfo(targetId);
                        if (info) {
                          setPaywall(info);
                          return;
                        }
                        await videoService.purchaseVideoAccess(targetId);
                        toast.success('Spark unlocked');
                        await hls.refreshPlaybackUrl();
                      } catch (err) {
                        toast.error(err?.message || 'Could not unlock this Spark');
                      } finally {
                        setUnlocking(false);
                      }
                    }}
                    className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center gap-1.5 disabled:opacity-60"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    {unlocking && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                    <span>{unlocking ? 'Checking…' : 'Unlock Spark'}</span>
                  </button>
                </div>
              )}
            </div>

            {hls.error && (
              <div className={cn('rounded-xl p-3 border text-xs flex items-center justify-between gap-3', colors.card)}>
                <span className="text-red-400 font-medium">{hls.error}</span>
                <button
                  type="button"
                  onClick={() => hls.refreshPlaybackUrl()}
                  className="min-h-[44px] px-4 py-2 rounded-xl text-white font-semibold hover:opacity-90 transition shrink-0"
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
                          'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors',
                          isDark
                            ? 'bg-white/5 hover:bg-white/10 border-white/10 text-white'
                            : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-900'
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
              />
            )}

            {/* Title + stats + owner actions */}
            <div className={cn('rounded-2xl p-4 border', colors.card)}>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0 flex-1">
                  {video.commercialDisclosure && (
                    <span className={cn(
                      'inline-block mb-1.5 text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md',
                      isDark ? 'bg-white/10 text-white/80' : 'bg-slate-200 text-slate-700'
                    )}>
                      Paid partnership
                    </span>
                  )}
                  <h2 className={cn('font-bold text-lg', colors.text)}>{video.title || 'Untitled Spark'}</h2>
                  {video.description && (
                    <p className={cn('text-sm mt-1 leading-relaxed', colors.secondary)}>
                      <RichText
                        text={video.description}
                        onNavigate={navigate}
                        mentionClassName={isDark ? 'font-semibold text-sky-400 hover:underline' : 'font-semibold text-sky-600 hover:underline'}
                        hashtagClassName={isDark ? 'font-semibold text-purple-400 hover:underline' : 'font-semibold text-purple-600 hover:underline'}
                        linkClassName={isDark ? 'underline text-blue-400 break-all' : 'underline text-blue-600 break-all'}
                      />
                    </p>
                  )}
                  <p className={cn('text-xs mt-1.5', colors.secondary)}>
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
                      className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white hover:opacity-90 transition"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      Analytics
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteSpark}
                      disabled={deleting}
                      className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold bg-red-500/15 text-red-400 border border-red-500/30 hover:bg-red-500/25 flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{deleting ? 'Deleting...' : 'Delete'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Engagement rail */}
            <div className={cn('rounded-2xl p-4 border flex items-center justify-around', colors.card)}>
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

            {/* Watch next */}
            {(watchNext.loading || watchNext.items.length > 0 || watchNext.error) && (
              <div className={cn('rounded-2xl p-4 border', colors.card)}>
                <h3 className={cn('font-bold mb-3', colors.text)}>More videos</h3>
                {watchNext.loading ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="animate-pulse space-y-2">
                        <div className="aspect-video rounded-xl bg-gray-500/20" />
                        <div className="h-3 rounded bg-gray-500/20 w-3/4" />
                      </div>
                    ))}
                  </div>
                ) : watchNext.error ? (
                  <p className={cn('text-sm', colors.secondary)}>{watchNext.error}</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {watchNext.items.slice(0, 9).map((item) => {
                      const thumb = item.thumbnails?.[0] || item.thumbnailUrl || null;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigate(`/sparks/${item.canonicalPostId || item.id}`)}
                          className="text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
                        >
                          <div className={cn('aspect-video rounded-xl overflow-hidden border', isDark ? 'bg-black/40 border-white/10' : 'bg-slate-100 border-slate-200')}>
                            {thumb ? (
                              <LazyImage src={thumb} alt="" loading="lazy" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <Play className={cn('w-6 h-6', isDark ? 'text-white/60' : 'text-slate-400')} />
                              </div>
                            )}
                          </div>
                          <p className={cn('mt-1.5 text-xs font-semibold line-clamp-2', colors.text)}>{item.title || 'Untitled'}</p>
                          <p className={cn('text-[11px]', colors.secondary)}>
                            {typeof (item.stats?.views ?? item.views) === 'number'
                              ? `${(item.stats?.views ?? item.views).toLocaleString()} views`
                              : 'Views unavailable'}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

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
          </div>
        )}
      </main>
    </div>
  );
}
