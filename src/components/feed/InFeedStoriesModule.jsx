// src/components/feed/InFeedStoriesModule.jsx
//
// Home Feed Vibes Strip (Part 1 Core Experience):
//   - Own active Vibe + quick Create affordance
//   - Distinct unseen (BRAND_GRADIENT) vs seen ring states
//   - Deterministic ordering (unseen first, seen second, sorted by recency)
//   - Batched profile hydration (hydrateProfiles), no N+1 profile queries
//   - Loading skeleton, Error + Retry, Offline/Cached status, Empty CTA
//   - Scroll position preservation across navigation & pagination

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useEffect, useRef, useCallback, memo } from 'react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { Plus, Sparkles, ChevronRight, RefreshCw, WifiOff, AlertCircle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { cn } from '../../lib/utils';
import storyService from '../../services/storyService';
import { getSocialGraphService } from '../../services/socialGraphService.js';
import { getSafeAvatarUrl } from '../../utils/avatarUtils';
import { resolveActorName } from '../../services/profileReadModel.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { readWarmStories, writeWarmStories } from '../../utils/localContentCache.js';

const STRIP_SCROLL_KEY = 'arvdoul_vibes_strip_scroll';

function toEpochMs(value) {
  if (!value) return 0;
  if (typeof value?.toDate === 'function') return value.toDate().getTime();
  if (typeof value === 'object' && typeof value.seconds === 'number') return value.seconds * 1000;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export const InFeedStoriesModule = memo(function InFeedStoriesModule() {
  const navigate = useNavigate();
  const { user, loading: authLoading, authInitialized } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const uidSeed = (() => {
    if (user?.uid) return user.uid;
    try {
      return typeof window !== 'undefined' ? (window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid') || null) : null;
    } catch {
      return null;
    }
  })();

  const [initialWarmVibes] = useState(() => (uidSeed ? readWarmStories(uidSeed, 'vibes_strip') : null));
  const [ownGroup, setOwnGroup] = useState(() => initialWarmVibes?.ownGroup ?? null);
  const [creators, setCreators] = useState(() => (Array.isArray(initialWarmVibes?.creators) ? initialWarmVibes.creators : []));
  const [loading, setLoading] = useState(() => !initialWarmVibes);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  const [hasMore, setHasMore] = useState(false);
  const [lastDocId, setLastDocId] = useState(null);
  const [publicCursor, setPublicCursor] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [queueStatus, setQueueStatus] = useState({ pending: 0, failed: 0 });
  const [retryingQueue, setRetryingQueue] = useState(false);

  const scrollerRef = useRef(null);
  const warmAppliedUidRef = useRef(uidSeed || null);
  const stateUidRef = useRef(uidSeed || null);
  const creatorsCountRef = useRef(creators.length);
  creatorsCountRef.current = creators.length;

  useEffect(() => {
    let cancelled = false;
    const syncQueue = async () => {
      if (!user?.uid) {
        if (!cancelled) setQueueStatus({ pending: 0, failed: 0 });
        return;
      }
      const next = (await storyService.getQueueStatus?.(user.uid).catch(() => null)) || { pending: 0, failed: 0 };
      if (!cancelled) setQueueStatus(next);
    };
    syncQueue();
    const goOffline = () => setIsOffline(true);
    const goOnline = () => {
      setIsOffline(false);
      setReloadNonce((n) => n + 1);
      syncQueue();
    };
    const onVibesUpdated = () => setReloadNonce((n) => n + 1);
    const onAuthChanged = () => syncQueue();
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    window.addEventListener('arvdoul:vibes_updated', onVibesUpdated);
    window.addEventListener('arvdoul:vibes_viewed', onVibesUpdated);
    window.addEventListener('arvdoul:vibes_queue_changed', syncQueue);
    window.addEventListener('arvdoul:auth_changed', onAuthChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('arvdoul:vibes_updated', onVibesUpdated);
      window.removeEventListener('arvdoul:vibes_viewed', onVibesUpdated);
      window.removeEventListener('arvdoul:vibes_queue_changed', syncQueue);
      window.removeEventListener('arvdoul:auth_changed', onAuthChanged);
    };
  }, [user?.uid]);

  const hydrateAndSortGroups = useCallback(async (groups = []) => {
    if (!groups.length || !user?.uid) return [];
    const creatorIds = [
      ...new Set(
        groups
          .map((g) => g.userId)
          .filter((id) => id && !String(id).startsWith('sponsor_'))
      ),
    ];
    const profiles = creatorIds.length > 0
      ? await getSocialGraphService()
          .hydrateProfiles(creatorIds, { viewerId: user.uid })
          .catch(() => [])
      : [];
    const byId = new Map(profiles.map((p) => [p.id, p]));

    return groups
      .map((g) => {
        const first = g.stories?.[0] || null;
        const isSponsored = Boolean(first?.isSponsored || g.isSponsored || String(g.userId || '').startsWith('sponsor_'));
        const p = byId.get(g.userId) || null;
        const name = resolveActorName([p?.displayName, p?.name, first?.authorName, isSponsored ? 'Sponsored' : null], g.userId);
        const latestMs = Math.max(...(g.stories || []).map((s) => toEpochMs(s.createdAt) || Number(s.createdAtMs || 0)), 0);
        return {
          id: g.userId,
          name,
          avatar: getSafeAvatarUrl(p?.photoURL || first?.authorPhoto, name, g.userId),
          hasUnseen: Boolean(g.stories?.some((s) => !s.seen)),
          itemsCount: g.stories?.length || 0,
          isSponsored,
          latestMs,
        };
      })
      .sort((a, b) => {
        if (a.hasUnseen !== b.hasUnseen) return Number(b.hasUnseen) - Number(a.hasUnseen);
        return b.latestMs - a.latestMs;
      });
  }, [user?.uid]);

  useEffect(() => {
    let isMounted = true;
    const abortController = new AbortController();
    async function loadStories() {
      if (!user?.uid) {
        if (authLoading || !authInitialized) {
          return;
        }
        if (isMounted) {
          stateUidRef.current = null;
          warmAppliedUidRef.current = null;
          creatorsCountRef.current = 0;
          setOwnGroup(null);
          setCreators([]);
          setHasMore(false);
          setLastDocId(null);
          setPublicCursor(null);
          setLoading(false);
          setError(null);
        }
        return;
      }

      // A different account must never inherit the previous strip while the
      // live read is in flight (or after it fails).
      if (stateUidRef.current !== user.uid) {
        stateUidRef.current = user.uid;
        warmAppliedUidRef.current = null;
        creatorsCountRef.current = 0;
        setOwnGroup(null);
        setCreators([]);
        setHasMore(false);
        setLastDocId(null);
        setPublicCursor(null);
      }

      const warmSeed = readWarmStories(user.uid, 'vibes_strip');
      if (warmSeed && (warmAppliedUidRef.current !== user.uid || creatorsCountRef.current === 0)) {
        warmAppliedUidRef.current = user.uid;
        const warmCreators = Array.isArray(warmSeed.creators) ? warmSeed.creators : [];
        creatorsCountRef.current = warmCreators.length;
        setOwnGroup(warmSeed.ownGroup ?? null);
        setCreators(warmCreators);
        setLoading(false);
      }
      setError(null);
      setLoading(true);
      setHasMore(false);
      setLastDocId(null);
      setPublicCursor(null);
      try {
        const feedData = await storyService.getStoriesFeed?.(user.uid, {
          // Event-driven reloads should read the shared warm page. Forcing a
          // network fan-out on every `vibes_updated`/`vibes_viewed` event was
          // the client half of the Vibes request loop.
          cacheFirst: true,
          limit: 12,
          signal: abortController.signal,
        });
        if (!isMounted) return;
        const rawGroups = feedData?.groups || [];
        const mine = rawGroups.find((g) => g.userId === user.uid) || null;
        const others = rawGroups.filter((g) => g.userId !== user.uid);
        const hydratedOthers = await hydrateAndSortGroups(others);

        if (!isMounted) return;
        const nextOwnGroup = mine
          ? {
              id: mine.userId,
              itemsCount: mine.stories?.length || 0,
              hasUnseen: Boolean(mine.stories?.some((s) => !s.seen)),
            }
          : null;
        setOwnGroup(nextOwnGroup);
        setCreators(hydratedOthers);
        setHasMore(Boolean(feedData?.hasMore));
        setLastDocId(feedData?.lastDocId || null);
        setPublicCursor(feedData?.publicCursor || null);
        warmAppliedUidRef.current = user.uid;
        writeWarmStories(user.uid, { ownGroup: nextOwnGroup, creators: hydratedOthers }, 'vibes_strip');
        const firstMediaStories = others.flatMap((g) => g.stories || []).filter((s) => s?.media?.url);
        if (firstMediaStories.length > 0) {
          storyService.preloadStories?.(firstMediaStories);
        }
      } catch (err) {
        if (!isMounted) return;
        const message = err?.message || 'Could not load Vibes right now.';
        setError(creatorsCountRef.current > 0
          ? 'Could not refresh Vibes. Showing the last update.'
          : message);
        if (creatorsCountRef.current === 0) setCreators([]);
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadStories();
    return () => {
      isMounted = false;
      abortController.abort();
    };
  }, [user?.uid, authLoading, authInitialized, reloadNonce, hydrateAndSortGroups]);

  // Restore saved horizontal scroll position once strip finishes initial render
  useEffect(() => {
    if (loading || !scrollerRef.current) return;
    try {
      const saved = Number(sessionStorage.getItem(STRIP_SCROLL_KEY) || 0);
      if (Number.isFinite(saved) && saved > 0) {
        scrollerRef.current.scrollLeft = saved;
      }
    } catch (error) { logIgnored('src/components/feed/InFeedStoriesModule.jsx:233')(error);
      // Ignore storage failures
    }
  }, [loading]);

  const handleLoadMore = async () => {
    if (!user?.uid || !hasMore || loadingMore || (!lastDocId && !publicCursor)) return;
    setLoadingMore(true);
    try {
      const next = await storyService.getStoriesFeed(user.uid, {
        cacheFirst: false,
        limit: 12,
        lastDocId,
        publicCursor,
      });
      const existingIds = new Set([user.uid, ...creators.map((c) => c.id)]);
      const freshGroups = (next?.groups || []).filter((g) => !existingIds.has(g.userId));
      const hydrated = await hydrateAndSortGroups(freshGroups);
      setCreators((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        const merged = [...prev, ...hydrated.filter((c) => !seen.has(c.id))].sort((a, b) => {
          if (a.hasUnseen !== b.hasUnseen) return Number(b.hasUnseen) - Number(a.hasUnseen);
          return b.latestMs - a.latestMs;
        });
        writeWarmStories(user.uid, { ownGroup, creators: merged }, 'vibes_strip');
        return merged;
      });
      setHasMore(Boolean(next?.hasMore));
      setLastDocId(next?.lastDocId || null);
      setPublicCursor(next?.cursorExpired ? null : (next?.publicCursor || null));
    } catch (err) {
      setError(err?.message || 'Could not load more Vibes.');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleStripScroll = () => {
    if (!scrollerRef.current) return;
    try {
      sessionStorage.setItem(STRIP_SCROLL_KEY, String(scrollerRef.current.scrollLeft));
    } catch (error) { logIgnored('src/components/feed/InFeedStoriesModule.jsx:274')(error);
      // Ignore storage quota errors
    }
  };

  const handleRetryQueue = async () => {
    if (!user?.uid || retryingQueue) return;
    setRetryingQueue(true);
    try {
      await storyService.retryPendingUploads?.(user.uid);
      const next = (await storyService.getQueueStatus?.(user.uid).catch(() => null)) || { pending: 0, failed: 0 };
      setQueueStatus(next);
      setReloadNonce((n) => n + 1);
    } catch (err) {
      logIgnored('src/components/feed/InFeedStoriesModule.jsx:queue-retry')(err);
      toast.error('Could not retry queued Vibes. Please try again.');
    } finally {
      setRetryingQueue(false);
    }
  };

  return (
    <section
      aria-label="Vibes feed"
      className="arv-glass-c my-4 rounded-2xl p-4 transition-all duration-200 overflow-hidden"
    >
      {/* Header Bar */}
      <div className="flex items-center justify-between mb-3 px-1">
        <div className="flex items-center gap-2">
          <div
            className="w-7 h-7 rounded-full flex items-center justify-center text-onmedia shadow-sm"
            style={{ background: BRAND_GRADIENT }}
          >
            <Sparkles className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2">
            <h3 className={cn('text-sm font-bold tracking-tight', isDark ? 'text-onmedia' : 'text-arv-ink')}>
              Vibes
            </h3>
            {isOffline && (
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold',
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]' : 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]'
                )}
              >
                <WifiOff className="w-3 h-3" aria-hidden="true" />
                <span>Offline</span>
              </span>
            )}
            {queueStatus.pending > 0 && (
              <button
                type="button"
                onClick={handleRetryQueue}
                disabled={retryingQueue || isOffline}
                className={cn(
                  'min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-semibold border transition-colors cursor-pointer disabled:opacity-60 tabular-nums',
                  isDark
                    ? 'bg-arv-surface-inset border-arv-line text-arv-ink-muted hover:bg-[var(--arv-surface-hover)]'
                    : 'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-pressed)]'
                )}
              >
                <RefreshCw className={cn('w-3 h-3', retryingQueue && 'animate-spin')} aria-hidden="true" />
                <span>{queueStatus.pending} queued</span>
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => navigate('/stories')}
          className={cn(
            'min-h-[44px] flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-xl transition-all cursor-pointer',
            isDark
              ? 'text-arv-ink-muted hover:text-onmedia hover:bg-arv-surface-inset'
              : 'text-arv-ink hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]'
          )}
        >
          <span>All Vibes</span>
          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Error State Banner */}
      {error && !loading && (
        <div
          role="alert"
          className={cn(
            'mb-3 px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs',
            isDark
              ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)]'
              : 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[var(--arv-error)] text-[var(--arv-error)]'
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className={cn(
              'min-h-[40px] px-3 py-1 rounded-xl font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer',
              'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] text-[var(--arv-error)] border border-[var(--arv-error)]'
            )}
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Horizontal Vibes Rail */}
      <div
        ref={scrollerRef}
        onScroll={handleStripScroll}
        className="flex items-center gap-3 overflow-x-auto pb-2 pt-1 scrollbar-hide select-none -mx-1 px-1"
      >
        {/* User's Own Vibe / Create Entry */}
        <div className="relative flex-shrink-0 flex flex-col items-center gap-1.5 w-[74px]">
          <motion.button
            type="button"
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.96 }}
            onClick={() => {
              if (ownGroup && ownGroup.itemsCount > 0) {
                navigate('/stories', { state: { vibeUserId: ownGroup.id } });
              } else {
                navigate('/create-story');
              }
            }}
            aria-label={ownGroup ? 'View your Vibe' : 'Create your Vibe'}
            className="flex flex-col items-center gap-1.5 cursor-pointer w-full bg-transparent border-0 p-0"
          >
            <div
              className={cn(
                'relative w-14 h-14 rounded-full p-[2.5px] transition-all',
                !ownGroup && (isDark ? 'bg-[var(--arv-bg-dark-elevated)]' : 'bg-arv-surface-secondary')
              )}
              style={ownGroup ? { background: BRAND_GRADIENT } : undefined}
            >
              <div className={cn('w-full h-full rounded-full overflow-hidden p-[2px]', 'bg-arv-surface-inset')}>
                <LazyImage
                  src={getSafeAvatarUrl(user?.photoURL, user?.displayName || 'You', user?.uid)}
                  alt="Your Vibe"
                  className="w-full h-full rounded-full object-cover"
                />
              </div>
              {ownGroup && ownGroup.itemsCount > 1 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-arvdoul-purple text-onmedia border border-arv-line text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {ownGroup.itemsCount}
                </span>
              )}
            </div>
            <span className={cn('text-[11px] font-semibold text-center truncate w-full', isDark ? 'text-arv-ink-muted' : 'text-arv-ink')}>
              {ownGroup ? 'Your Vibe' : 'Add Vibe'}
            </span>
          </motion.button>

          {/* Always-accessible quick Create (+) button when user already has active Vibe */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigate('/create-story');
            }}
            aria-label="Add new Vibe"
            className={cn(
              'absolute top-9 right-1 w-6 h-6 rounded-full text-onmedia flex items-center justify-center ring-2 shadow-md cursor-pointer',
              isDark ? 'ring-[var(--arv-surface-inset)]' : 'ring-white'
            )}
            style={{ background: BRAND_GRADIENT }}
          >
            <Plus className="w-3.5 h-3.5 stroke-[3]" aria-hidden="true" />
          </button>
        </div>

        {/* Loading Skeleton Placeholders when cold with no cached creators */}
        {loading && creators.length === 0 && !error && (
          <div className="flex items-center gap-3" aria-hidden="true">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="flex-shrink-0 flex flex-col items-center gap-1.5 w-[74px]">
                <div className="w-14 h-14 rounded-full animate-pulse bg-arv-surface-inset" />
                <div className="w-10 h-2.5 rounded-full animate-pulse bg-arv-surface-inset" />
              </div>
            ))}
          </div>
        )}

        {/* Creator Vibe Items (rendered instantaneously without skeleton flicker) */}
        {creators.map((creator) => (
            <motion.button
              type="button"
              key={creator.id}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => navigate('/stories', { state: { vibeUserId: creator.id } })}
              aria-label={`Open Vibe from ${creator.name}`}
              className="flex-shrink-0 flex flex-col items-center gap-1.5 cursor-pointer w-[74px] group bg-transparent border-0 p-0"
            >
              <div
                className={cn(
                  'relative w-14 h-14 rounded-full p-[2.5px] transition-all duration-300',
                  creator.hasUnseen
                    ? 'shadow-sm group-hover:scale-105'
                    : 'bg-arv-surface-inset'
                )}
                style={creator.hasUnseen ? { background: BRAND_GRADIENT } : undefined}
              >
                <div className="w-full h-full rounded-full overflow-hidden p-[2px] bg-arv-surface-inset">
                  <LazyImage
                    src={creator.avatar}
                    alt={creator.name}
                    className="w-full h-full rounded-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                </div>
              </div>

              <span
                className={cn(
                  'text-[11px] text-center truncate w-full transition-colors',
                  creator.hasUnseen
                    ? isDark
                      ? 'text-onmedia font-semibold'
                      : 'text-arv-ink font-semibold'
                    : isDark
                      ? 'text-arv-ink-muted font-medium'
                      : 'text-arv-ink-secondary font-medium'
                )}
              >
                {creator.name.split(' ')[0]}
              </span>
            </motion.button>
          ))}

        {/* Empty State Prompt */}
        {!loading && !error && !ownGroup && creators.length === 0 && (
          <button
            type="button"
            onClick={() => navigate('/create-story')}
            className={cn(
              'flex-1 min-w-[200px] min-h-[56px] px-4 py-2 rounded-2xl border border-dashed text-left transition-colors cursor-pointer',
              'border-arv-line bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] text-arv-ink'
            )}
          >
            <p className="text-xs font-bold">No active Vibes right now</p>
            <p className={cn('text-[11px]', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
              Tap to post a 24h photo, video, or text Vibe.
            </p>
          </button>
        )}

        {/* Load More Pagination Pill */}
        {!loading && hasMore && (
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            aria-label="Load more Vibes"
            className={cn(
              'flex-shrink-0 h-14 px-4 rounded-2xl border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60',
              'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-pressed)]'
            )}
          >
            <span>{loadingMore ? 'Loading…' : 'More'}</span>
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
});

export default InFeedStoriesModule;
