// src/screens/VideosScreen.jsx
//
// Arvdoul Sparks Showcase — multi-format creator media ecosystem (Short Sparks, Series, Tutorials, Audio-Visuals, Showcases)

import React, { useState, useEffect, useCallback, useMemo, memo, useRef } from "react";
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Video, Play, Smartphone, Flame, Search, Camera, Sparkles, Loader2, Film, Lock, Coins } from "lucide-react";
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useShallow } from 'zustand/react/shallow';
import { useVideoStore } from '../store/videoStore';
import videoService from '../services/videoService';
import { resolveActorName } from '../services/profileReadModel.js';
import { VideoFeed } from '../components/Videos';
import { useSparksFeed } from '../hooks/useSparksFeed.js';
import { toast } from 'sonner';
import EmptyState from '../design-system/EmptyState.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import Button from '../design-system/Button.jsx';
import { RouteProgressBar } from '../components/Navigation/RouteProgressBar';
import { LazyImage } from '../components/Shared/LazyImage';
import { formatDuration } from '../utils/videoUtils.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import SponsoredPostCard from '../components/Ads/SponsoredPostCard.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import {
  SPARK_FORMAT_LIST,
  normalizeSparkFormat,
  resolveSparkAspectClass,
} from '../shared/videoConfig.cjs';

/**
 * VideosScreen - World-Class video feed & discovery grid
 */
const VideosScreen = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlTabParam = searchParams.get('tab');
  const initialTab = urlTabParam || 'sparks';

  const { isDark } = useTheme();
  const { user } = useAuth();
  const {
    feedType,
    setFeedType,
    setCurrentIndex,
  } = useVideoStore(useShallow((state) => ({
    feedType: state.feedType,
    setFeedType: state.setFeedType,
    setCurrentIndex: state.setCurrentIndex,
  })));

  const [viewMode, setViewMode] = useState('feed'); // 'feed' | 'grid'
  const prevUrlTabRef = useRef(null);
  const prevUidRef = useRef(user?.uid ?? null);

  const fetchSparksFeed = useCallback(
    (_uid, opts) => videoService.getVideoFeed(user?.uid ?? null, { ...opts }),
    [user?.uid]
  );

  const {
    items: videos,
    loading,
    loadingMore,
    hasMore,
    error,
    backgroundRefreshing,
    followStates,
    setCreatorFollowState,
    loadFeed,
    loadMore,
  } = useSparksFeed({
    viewerUid: user?.uid ?? null,
    feedType,
    limit: 20,
    mode: 'store',
    fetchFeedFn: fetchSparksFeed,
  });

  const loadVideos = useCallback(
    (type = feedType, opts = {}) => loadFeed(type, opts),
    [loadFeed, feedType]
  );

  const loadMoreVideos = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    try {
      await loadMore({ overrideFeedType: feedType });
    } catch {
      toast.error('Failed to load more videos');
    }
  }, [loadingMore, hasMore, loadMore, feedType]);

  // Tab change handler
  const handleTabChange = useCallback((newTab) => {
    if (newTab === feedType) return;
    setFeedType(newTab);
    setCurrentIndex(0);
    loadVideos(newTab, { replace: true });
  }, [feedType, setFeedType, setCurrentIndex, loadVideos]);

  // Refresh
  const handleRefresh = useCallback(() => {
    loadVideos(feedType, { replace: false });
  }, [loadVideos, feedType]);

  // Sync the feed type ONLY when the URL `tab` param changes (or on first mount),
  // without depending on `feedType` so clicking another tab never snaps back.
  useEffect(() => {
    if (prevUrlTabRef.current === initialTab) return;
    prevUrlTabRef.current = initialTab;
    const isMismatch = initialTab !== feedType;
    if (isMismatch) {
      setFeedType(initialTab);
    }
    loadVideos(initialTab, { replace: isMismatch });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);

  // Re-fetch when authentication finishes hydrating after initial mount so
  // Following / Friends feeds and viewer like/save state load accurately.
  useEffect(() => {
    const currentUid = user?.uid ?? null;
    if (prevUidRef.current === currentUid) return;
    prevUidRef.current = currentUid;
    if (currentUid) {
      const needsReplace = feedType === 'following' || feedType === 'friends';
      loadVideos(feedType, { replace: needsReplace });
    }
  }, [user?.uid, feedType, loadVideos]);

  // Keep canonical TopAppBar synchronized with active Sparks channel & view mode
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('arvdoul:sparks_header_state', {
        detail: { mode: 'sparks', activeTab: feedType, viewMode },
      })
    );
  }, [feedType, viewMode]);

  useEffect(() => {
    const onChannelChange = (event) => {
      if (event?.detail?.mode && event.detail.mode !== 'sparks') return;
      const nextChannel = event?.detail?.channel;
      if (nextChannel) handleTabChange(nextChannel);
    };
    const onToggleView = () => {
      setViewMode((prev) => (prev === 'feed' ? 'grid' : 'feed'));
    };
    window.addEventListener('arvdoul:sparks_channel_change', onChannelChange);
    window.addEventListener('arvdoul:sparks_toggle_view', onToggleView);
    return () => {
      window.removeEventListener('arvdoul:sparks_channel_change', onChannelChange);
      window.removeEventListener('arvdoul:sparks_toggle_view', onToggleView);
    };
  }, [handleTabChange]);

  return (
    <div
      className="h-full w-full overflow-hidden relative"
      style={{
        background: isDark ? 'var(--arv-canvas)' : 'var(--arv-canvas)',
      }}
    >
      {/* Background sync progress bar */}
      <AnimatePresence>
        {backgroundRefreshing && (
          <RouteProgressBar isAnimating={true} />
        )}
      </AnimatePresence>

      {/* Main View Display */}
      {viewMode === 'feed' ? (
        <VideoFeed
          videos={videos}
          loading={loading}
          loadingMore={loadingMore}
          error={error}
          onLoadMore={loadMoreVideos}
          onRefresh={handleRefresh}
          hasMore={hasMore}
          feedType={feedType}
          onFeedTypeChange={handleTabChange}
          onOpenSearch={() => navigate('/search')}
          onCreateVideo={() => navigate('/create-post?type=video')}
          viewMode={viewMode}
          onToggleViewMode={() => setViewMode('grid')}
          onOpenReels={() => navigate('/sparks?view=reels')}
          externalFollowStates={followStates}
          onCreatorFollowStateChange={setCreatorFollowState}
        />
      ) : (
        /* Discovery 4K Grid View */
        <GridView
          videos={videos}
          loading={loading}
          loadingMore={loadingMore}
          hasMore={hasMore}
          error={error}
          onRefresh={handleRefresh}
          onLoadMore={loadMoreVideos}
          feedType={feedType}
          onFeedTypeChange={handleTabChange}
          onSwitchToFeed={() => setViewMode('feed')}
          onOpenReels={() => navigate('/sparks?view=reels')}
          onOpenSearch={() => navigate('/search')}
          onVideoClick={(video, index) => {
            setCurrentIndex(index);
            setViewMode('feed');
          }}
          onCreateVideo={() => navigate('/create-post?type=video')}
          onOpenCoins={() => navigate('/coins')}
        />
      )}
    </div>
  );
};

/**
 * GridView - Curated 4K Discovery Video Grid
 */
const GridView = memo(({
  videos = [],
  loading = false,
  loadingMore = false,
  hasMore = false,
  error = null,
  onRefresh,
  onLoadMore,
  feedType,
  onFeedTypeChange,
  onSwitchToFeed,
  onOpenReels,
  onOpenSearch,
  onVideoClick,
  onCreateVideo,
  onOpenCoins,
}) => {
  const { isDark, spring } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const [formatFilter, setFormatFilter] = useState('all');

  const videoIndexById = useMemo(() => {
    const map = new Map();
    videos.forEach((v, idx) => {
      if (v?.id) map.set(v.id, idx);
    });
    return map;
  }, [videos]);

  const visibleVideos = useMemo(() => {
    if (formatFilter === 'all') return videos;
    return videos.filter((v) => normalizeSparkFormat(v).id === formatFilter);
  }, [videos, formatFilter]);

  if (error && videos.length === 0) {
    return (
      <div className="h-full flex items-center justify-center p-8">
        <ErrorState
          title="Failed to load videos"
          message={error}
          onRetry={onRefresh}
        />
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto pt-4 sm:pt-6 pb-28 px-4 sm:px-6 max-w-7xl mx-auto select-none">
      {/* Grid Header */}
      <div className="flex flex-col gap-4 mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className={`text-2xl sm:text-3xl font-black tracking-tight ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
              Sparks Showcase
            </h1>
            <p className={`text-sm mt-1 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
              Multi-format creator originals — Short Sparks, Series, Tutorials &amp; Audio-Visuals
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={onOpenCoins}
              className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                isDark
                  ? 'bg-amber-500/15 border-amber-400/30 text-amber-200 hover:bg-amber-500/25'
                  : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100 shadow-sm'
              }`}
            >
              <Coins className="w-4 h-4 text-amber-400" aria-hidden="true" />
              <span>Coins Wallet</span>
            </button>

          {!hasTopAppBar && (
            <>
              <button
                type="button"
                onClick={onSwitchToFeed}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  isDark
                    ? 'bg-arv-surface-inset border-white/10 text-onmedia hover:bg-white/10'
                    : 'bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] shadow-sm'
                }`}
              >
                <Smartphone className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                <span>Sparks Feed</span>
              </button>

              <button
                type="button"
                onClick={onOpenReels}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  isDark
                    ? 'bg-[color-mix(in_srgb,var(--arv-brand-violet)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-brand-violet)_25%,transparent)]'
                    : 'bg-[color-mix(in_srgb,var(--arv-brand-violet)_12%,transparent)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-brand-violet)_12%,transparent)]'
                }`}
              >
                <Flame className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                <span>Sparks Player</span>
              </button>

              <button
                type="button"
                onClick={onOpenSearch}
                aria-label="Search Videos"
                className={`min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center cursor-pointer transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  isDark
                    ? 'bg-arv-surface-inset border-white/10 text-onmedia hover:bg-white/10'
                    : 'bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] shadow-sm'
                }`}
              >
                <Search className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onCreateVideo}
                aria-label="Create Video"
                className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-arvdoul-gradient text-onmedia text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-md hover:brightness-110 transition-all shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Camera className="w-4 h-4" />
                <span className="hidden sm:inline">Create</span>
              </button>
            </>
          )}
          </div>
        </div>

        {/* Tab Filters (shown only when TopAppBar is absent to avoid duplicate navigation bars) */}
        {!hasTopAppBar && (
          <div className={`flex items-center gap-1 border-b overflow-x-auto no-scrollbar ${
            isDark ? 'border-white/10' : 'border-arv-line'
          }`}>
            {[
              { id: 'sparks', label: 'Sparks', icon: Sparkles },
              { id: 'friends', label: 'Friends' },
              { id: 'for_you', label: 'For You' },
              { id: 'trending', label: 'Trending' },
              { id: 'following', label: 'Following' },
            ].map(tab => {
              const TabIcon = tab.icon;
              const active = feedType === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onFeedTypeChange?.(tab.id)}
                  className={`relative min-h-[44px] px-3.5 py-2 text-xs font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                    active
                      ? isDark ? 'text-onmedia' : 'text-arv-ink'
                      : isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                  }`}
                >
                  {TabIcon && <TabIcon className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>{tab.label}</span>
                  {active && (
                    <span
                      className="absolute bottom-0 left-2 right-2 h-0.5 rounded-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
        {/* Format Filter Strip (Multi-Format Sparks Architecture) */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          {[{ id: 'all', label: 'All Formats' }, ...SPARK_FORMAT_LIST].map((fmt) => {
            const active = formatFilter === fmt.id;
            return (
              <button
                key={fmt.id}
                type="button"
                onClick={() => setFormatFilter(fmt.id)}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  active
                    ? isDark
                      ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] text-onmedia'
                      : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]'
                    : isDark
                      ? 'bg-white/[0.04] border-white/10 text-arv-ink-muted hover:text-onmedia'
                      : 'bg-white border-arv-line text-arv-ink-secondary hover:text-arv-ink'
                }`}
              >
                {fmt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sponsored Sparks Discovery Placement */}
      <div className="mb-6">
        <SponsoredPostCard placement="sparks" neighbors={visibleVideos.slice(0, 3)} />
      </div>

      {/* Grid Items */}
      {loading && videos.length === 0 ? (
        <div
          role="status"
          aria-label="Loading Sparks"
          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4"
        >
          {Array.from({ length: 10 }).map((_, idx) => (
            <div
              key={idx}
              className={`aspect-[9/16] rounded-3xl animate-pulse border ${
                isDark ? 'bg-white/[0.06] border-white/10' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_80%,transparent)] border-arv-line'
              }`}
            />
          ))}
        </div>
      ) : visibleVideos.length === 0 ? (
        <EmptyState
          icon={Video}
          title={formatFilter === 'all' ? 'No Sparks found' : 'No Sparks in this format yet'}
          description={
            formatFilter === 'all'
              ? 'Publish a Short Spark, Series episode, Tutorial, or Showcase to get started.'
              : 'Switch back to All Formats or publish the first Spark in this format.'
          }
          action={
            formatFilter === 'all' ? (
              <Button variant="primary" onClick={onCreateVideo}>
                Create Spark
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => setFormatFilter('all')}>
                Show All Formats
              </Button>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4 items-start">
          {visibleVideos.map((video) => {
            const targetIndex = videoIndexById.get(video.id) ?? 0;
            const thumbSrc = video.thumbnailUrl || video.thumbnail || null;
            const creatorLabel = resolveActorName(
              [video.creator?.name, video.creator?.username],
              video.creator?.id || video.creatorId || video.authorId
            );
            const creatorInitial = creatorLabel.slice(0, 1).toUpperCase();
            const isPpv = (video.monetization?.type === 'ppv' || video.monetization?.type === 'pay_per_view') && Number(video.monetization?.price) > 0;
            const sparkFormat = normalizeSparkFormat(video);
            const aspectClass = resolveSparkAspectClass(video);
            const chapterCount = Array.isArray(video.chapters) ? video.chapters.length : 0;
            return (
              <motion.button
                key={video.id}
                type="button"
                initial={motionEnabled ? { opacity: 0, y: 15 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={motionEnabled ? { ...spring.card, delay: Math.min(targetIndex * 0.03, 0.3) } : { duration: 0 }}
                whileHover={motionEnabled ? { scale: 1.02 } : undefined}
                whileTap={motionEnabled ? { scale: 0.98 } : undefined}
                onClick={() => onVideoClick(video, targetIndex)}
                className={`w-full text-left relative ${aspectClass} rounded-3xl overflow-hidden group cursor-pointer shadow-xl border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                  isDark
                    ? 'border-white/10 bg-arv-surface-inset'
                    : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] bg-arv-surface-secondary'
                }`}
              >
                {thumbSrc ? (
                  <LazyImage
                    src={thumbSrc}
                    alt={video.title || 'Spark'}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    loading="lazy"
                  />
                ) : (
                  <div className={`w-full h-full flex items-center justify-center ${'bg-arv-surface-inset text-arv-ink-muted'}`}>
                    <Film className="w-8 h-8 opacity-50" aria-hidden="true" />
                  </div>
                )}

                {/* Gradient Vignette */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" />

                {/* Minimal Corner Telemetry: PPV lock (left) + Duration (right) */}
                {(video.duration || isPpv) && (
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 z-10 pointer-events-none">
                    <div>
                      {isPpv && (
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] inline-flex items-center gap-1 tabular-nums ${
                          blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] backdrop-blur' : 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)]'
                        }`}>
                          <Lock className="w-2.5 h-2.5" aria-hidden="true" />
                          <Coins className="w-2.5 h-2.5 text-[var(--arv-warning)]" aria-hidden="true" />
                          <span>{Number(video.monetization.price)}</span>
                        </span>
                      )}
                    </div>
                    {video.duration ? (
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)] border border-white/10 font-mono tabular-nums shrink-0 ${
                        blurEnabled ? 'bg-black/60 backdrop-blur' : 'bg-black/90'
                      }`}>
                        {formatDuration(Number(video.duration))}
                      </span>
                    ) : null}
                  </div>
                )}

                {/* Play Button Icon on Hover */}
                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity z-10">
                  <div className={`w-12 h-12 rounded-full border border-white/40 flex items-center justify-center shadow-xl ${
                    blurEnabled ? 'bg-white/30 backdrop-blur' : 'bg-black/80'
                  }`}>
                    <Play className="w-6 h-6 text-onmedia fill-white translate-x-0.5" />
                  </div>
                </div>

                {/* Bottom Creator & Video Title Details */}
                <div className="absolute bottom-3 left-3 right-3 z-10 flex flex-col gap-1">
                  <div className="flex items-center gap-1.5">
                    {video.creator?.avatar ? (
                      <LazyImage
                        src={video.creator.avatar}
                        alt={creatorLabel}
                        className="w-5 h-5 rounded-full object-cover ring-1 ring-white/40 shrink-0"
                      />
                    ) : (
                      <div
                        className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold text-onmedia ring-1 ring-white/40 shrink-0"
                        style={{ background: BRAND_GRADIENT }}
                        aria-hidden="true"
                      >
                        {creatorInitial}
                      </div>
                    )}
                    {(video.creator?.username || video.creator?.name) && (
                      <span className="text-onmedia text-xs font-bold truncate drop-shadow-md">
                        {video.creator?.username ? `@${video.creator.username}` : video.creator.name}
                      </span>
                    )}
                  </div>

                  {(video.title || video.description) && (
                    <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)] text-xs font-semibold line-clamp-1 drop-shadow-md">
                      {video.title || video.description}
                    </p>
                  )}

                  <div className="flex items-center gap-1.5 text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] font-medium tabular-nums truncate">
                    <span>{video.views == null ? '—' : video.views.toLocaleString()} views</span>
                    <span aria-hidden="true">·</span>
                    <span>{video.likesFormatted || (video.likes == null ? '—' : video.likes.toLocaleString())} likes</span>
                    {sparkFormat?.id !== 'short' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)]">{chapterCount > 0 ? `${sparkFormat.label} (${chapterCount})` : sparkFormat.label}</span>
                      </>
                    )}
                  </div>
                </div>
              </motion.button>
            );
          })}
        </div>
      )}

      {hasMore && videos.length > 0 && (
        <div className="mt-8 flex justify-center">
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className={`min-h-[44px] px-6 py-2.5 rounded-2xl text-sm font-bold border transition-all flex items-center gap-2 disabled:opacity-60 cursor-pointer ${
              isDark
                ? 'bg-arv-surface-inset border-white/15 text-onmedia hover:bg-white/10'
                : 'bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] shadow-sm'
            }`}
          >
            {loadingMore && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            <span>{loadingMore ? 'Loading more…' : 'Load more Sparks'}</span>
          </button>
        </div>
      )}
    </div>
  );
});

GridView.displayName = 'GridView';

export default React.memo(VideosScreen);
