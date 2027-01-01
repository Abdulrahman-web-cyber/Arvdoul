// src/components/search/SearchResults.jsx

import { memo, useMemo } from "react";
import { motion } from 'framer-motion';
import { useInView } from 'react-intersection-observer';
import {
  User,
  Video,
  FileText,
  Image,
  Users,
  Radio,
  Calendar,
  BarChart2,
  HelpCircle,
  Hash,
  Search,
  Music,
  MapPin,
  SlidersHorizontal,
  X,
  UserPlus,
  UserCheck,
  Clock,
  Loader2,
  CheckCircle2,
  Play,
  Star,
} from "lucide-react";
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT, brandRgba, tokens } from '../../design-system/tokens.js';
import { resolveActorName, pickHandle, resolveVerifiedFlag } from '../../services/profileReadModel.js';
import { cn, formatCount } from "../../lib/searchUtils";
import ProfileAvatar from '../profile/ProfileAvatar';
import EmptyState from '../../design-system/EmptyState.jsx';
import LoadingSpinner from '../Shared/LoadingSpinner';
import { LazyImage } from '../../components/Shared/LazyImage';
import SponsoredPostCard from '../Ads/SponsoredPostCard';
import { prefetchRoute } from '../../utils/routePrefetcher.js';

/**
 * Search Results Tabs
 */
const TABS = [
  { id: 'all', label: 'All', icon: Search },
  { id: 'people', label: 'People', icon: User },
  { id: 'videos', label: 'Videos', icon: Video },
  { id: 'posts', label: 'Posts', icon: FileText },
  { id: 'images', label: 'Images', icon: Image },
  { id: 'communities', label: 'Communities', icon: Users },
  { id: 'live', label: 'Live', icon: Radio },
  { id: 'events', label: 'Events', icon: Calendar },
  { id: 'polls', label: 'Polls', icon: BarChart2 },
  { id: 'questions', label: 'Questions', icon: HelpCircle },
  { id: 'hashtags', label: 'Hashtags', icon: Hash },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'places', label: 'Places', icon: MapPin },
];

function unwrapResult(result) {
  if (!result || typeof result !== 'object') return {};
  if (result.raw && typeof result.raw === 'object') {
    return {
      ...result.raw,
      ...result,
      id: result.id || result.raw.id || result.raw.objectID,
      type: result.type || result.raw.type,
    };
  }
  return result;
}

function matchesTab(result, tab, query) {
  if (tab === 'all') return true;
  const type = result.type?.toLowerCase();
  if (!type) return false;
  if (tab === 'people') {
    return type === 'user' || type === 'users' || type === 'people' || type === 'citizen' || type === 'profile';
  }
  if (tab === 'communities') {
    return type === 'community' || type === 'communities' || type === 'group' || type === 'groups';
  }
  if (tab === 'posts') {
    return type === 'post' || type === 'posts' || type === 'article' || type === 'text' || type === 'link' || type === 'image' || type === 'poll' || type === 'question' || type === 'audio' || type === 'event';
  }
  if (tab === 'videos') {
    return type === 'video' || type === 'videos' || type === 'clip' || type === 'short' || type === 'spark' || type === 'reel';
  }
  if (tab === 'images') {
    return type === 'image' || type === 'images' || type === 'photo' || type === 'photos' || type === 'media' || Boolean(result.imageUrl || result.media?.some?.((m) => !m.type || m.type === 'image'));
  }
  if (tab === 'live') {
    return type === 'live' || type === 'stream' || type === 'broadcast';
  }
  if (tab === 'events') {
    return type === 'event' || type === 'events' || Boolean(result.event);
  }
  if (tab === 'polls') {
    return type === 'poll' || type === 'polls' || Boolean(result.poll);
  }
  if (tab === 'questions') {
    return type === 'question' || type === 'questions' || type === 'ask' || type === 'qa' || Boolean(result.question);
  }
  if (tab === 'audio') {
    return type === 'audio' || Boolean(result.audio);
  }
  if (tab === 'places') {
    return type === 'place' || type === 'places' || Boolean(result.location || result.event?.location);
  }
  if (tab === 'hashtags') {
    const cleanNeedle = String(query || '').trim().replace(/^#/, '').toLowerCase();
    const rawTags = Array.isArray(result.hashtags)
      ? result.hashtags
      : (Array.isArray(result.tags) ? result.tags : []);
    const normalizedTags = rawTags.map((t) => String(t || '').replace(/^#/, '').toLowerCase());
    const matchesQueryTag = cleanNeedle && (
      normalizedTags.includes(cleanNeedle) ||
      String(result.content || result.title || '').toLowerCase().includes(`#${cleanNeedle}`)
    );
    return (
      type === 'hashtag' ||
      type === 'hashtags' ||
      type === 'tag' ||
      type === 'tags' ||
      Boolean(matchesQueryTag) ||
      (!cleanNeedle && normalizedTags.length > 0)
    );
  }
  return type === tab || type === tab.slice(0, -1);
}

/**
 * Search Results Component
 */
const SearchResults = memo(({
  results = [],
  loading = false,
  hasMore = false,
  selectedTab = 'all',
  onTabChange,
  onLoadMore,
  onResultClick,
  query = '',
  currentUserId = null,
  followStateByUserId = {},
  followBusyIds = null,
  onFollowUser,
  activeFilterCount = 0,
  activeFilterChips = [],
  onRemoveFilter = null,
  onClearFilters = null,
  resultMeta = null,
  onClearSearch,
  onOpenFilters,
  onToggleSaveSearch = null,
  isQuerySaved = false,
  onExploreClick = null,
  vibeRingMap = null,
  onStoryPress = null,
}) => {
  const { motionEnabled } = useAdaptiveMaterial();

  const { ref: loadMoreRef } = useInView({
    threshold: 0,
    onChange: (inView) => {
      if (inView && hasMore && !loading) {
        onLoadMore?.();
      }
    },
  });

  const normalizedResults = useMemo(
    () => (Array.isArray(results) ? results.map(unwrapResult) : []),
    [results]
  );

  const filteredResults = useMemo(
    () => normalizedResults.filter((result) => matchesTab(result, selectedTab, query)),
    [normalizedResults, selectedTab, query]
  );

  const tabCounts = useMemo(() => {
    const counts = { all: normalizedResults.length };
    for (const tab of TABS) {
      if (tab.id === 'all') continue;
      counts[tab.id] = normalizedResults.filter((result) => matchesTab(result, tab.id, query)).length;
    }
    return counts;
  }, [normalizedResults, query]);

  const nonSponsoredCount = useMemo(
    () => filteredResults.filter((r) => !(r._isSponsored || r.source === 'sponsored' || r.metadata?.isSponsored)).length,
    [filteredResults]
  );

  const layoutMode = selectedTab === 'images'
    ? 'gallery'
    : selectedTab === 'videos'
      ? 'videos'
      : selectedTab === 'people'
        ? 'directory'
        : 'editorial';

  return (
    <div className="space-y-4 pb-10" aria-busy={loading}>
      {/* Sticky Underline Category Rail & Summary */}
      <div
        className="sticky top-0 z-10 -mx-4 px-4 pt-1 border-b relative overflow-hidden bg-arv-canvas border-arv-line"
      >
        {loading && (
          <div
            aria-hidden="true"
            className="absolute top-0 left-0 right-0 h-[2px] animate-pulse"
            style={{ background: BRAND_GRADIENT }}
          />
        )}
        <div className="max-w-5xl mx-auto">
          <nav
            role="tablist"
            aria-label="Result categories"
            className="flex items-center gap-1 overflow-x-auto no-scrollbar"
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              const tabs = Array.from(event.currentTarget.querySelectorAll('[role="tab"]'));
              const currentIndex = tabs.indexOf(document.activeElement);
              if (currentIndex === -1 || tabs.length === 0) return;
              event.preventDefault();
              const nextIndex = event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? tabs.length - 1
                  : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
              tabs[nextIndex]?.focus();
            }}
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isSelected = selectedTab === tab.id;
              const count = tabCounts[tab.id] || 0;
              const isMutedEmpty = !loading && normalizedResults.length > 0 && count === 0 && !isSelected && tab.id !== 'all';

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`search-tab-${tab.id}`}
                  aria-selected={isSelected}
                  aria-controls="search-results-panel"
                  tabIndex={isSelected ? 0 : -1}
                  onClick={() => onTabChange?.(tab.id)}
                  className={cn(
                    'relative min-h-[44px] flex items-center gap-1.5 px-3 py-2 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors',
                    'focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-t-xl',
                    isSelected
                      ? 'text-arv-ink'
                      : isMutedEmpty
                        ? 'text-arv-ink-muted hover:text-arv-ink'
                        : 'text-arv-ink-secondary hover:text-arv-ink'
                  )}
                >
                  <Icon
                    className="w-3.5 h-3.5 shrink-0"
                    style={isSelected ? { color: tokens.color.brand.violet } : undefined}
                    aria-hidden="true"
                  />
                  <span>{tab.label}</span>
                  {count > 0 && (
                    <span
                      className={cn(
                        'text-[11px] font-semibold tabular-nums',
                        isSelected
                          ? 'text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]'
                          : 'text-arv-ink-muted'
                      )}
                    >
                      {count > 99 ? '99+' : count}
                    </span>
                  )}
                  {isSelected && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-2.5 right-2.5 h-[2px] rounded-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {activeFilterChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-arv-line py-2" aria-label="Active search filters">
              {activeFilterChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => onRemoveFilter?.(chip.key)}
                  aria-label={`Remove ${chip.label} filter`}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-arvdoul-purple/25 bg-arvdoul-purple/[0.08] px-2.5 py-1 text-[11px] font-semibold text-arvdoul-purple transition-colors hover:bg-arvdoul-purple/[0.14] focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]"
                >
                  <span>{chip.label}</span>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}

          {(query || selectedTab !== 'all' || activeFilterCount > 0) && (
            <div className="flex items-center justify-between gap-2 border-t border-arv-line py-2 text-xs">
              <span className="truncate font-medium tabular-nums text-arv-ink-muted" aria-live="polite">
                {loading && results.length === 0
                  ? 'Searching across Arvdoul...'
                  : `${nonSponsoredCount}${hasMore ? '+' : ''} ${nonSponsoredCount === 1 && !hasMore ? 'result' : 'results'}${query ? ` for "${query}"` : ''}`}
              </span>
              {!loading && resultMeta && (
                <span className="shrink-0 text-[11px] text-arv-ink-muted" aria-label="Result freshness">
                  {resultMeta.cached ? 'Cached' : resultMeta.source === 'algolia' ? 'Ranked live' : 'Fresh'}
                </span>
              )}
              <div className="flex items-center gap-2 shrink-0">
                {query && onToggleSaveSearch && (
                  <button
                    type="button"
                    onClick={onToggleSaveSearch}
                    aria-pressed={isQuerySaved}
                    aria-label={isQuerySaved ? `Remove saved search ${query}` : `Save search ${query}`}
                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-xl border border-arv-line bg-arv-surface-inset px-2.5 py-1 font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                  >
                    <Star className="h-3.5 w-3.5" fill={isQuerySaved ? 'currentColor' : 'none'} aria-hidden="true" />
                    <span className="hidden sm:inline">{isQuerySaved ? 'Saved' : 'Save'}</span>
                  </button>
                )}
                {activeFilterCount > 0 && onOpenFilters && (
                  <button
                    type="button"
                    onClick={onOpenFilters}
                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-xl border border-arv-line bg-arv-surface-inset px-3 py-1 font-semibold text-arvdoul-purple transition-colors hover:bg-[var(--arv-surface-hover)] dark:text-[var(--arv-brand-soft-violet)]"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{activeFilterCount} filter{activeFilterCount > 1 ? 's' : ''}</span>
                  </button>
                )}
                {onClearSearch && (
                  <button
                    type="button"
                    onClick={onClearSearch}
                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-arv-line bg-arv-surface-inset px-3 py-1 font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Results Body */}
      <div
        id="search-results-panel"
        role="tabpanel"
        aria-labelledby={`search-tab-${selectedTab}`}
        tabIndex={0}
        className={cn('mx-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', layoutMode === 'editorial' ? 'max-w-3xl' : 'max-w-5xl')}
      >
        {loading && results.length === 0 ? (
          <LoadingState layoutMode={layoutMode} />
        ) : filteredResults.length === 0 ? (
          <div>
            <EmptyState
              icon={Search}
              title="No results found"
              description={
                activeFilterCount > 0
                  ? 'Your filters are hiding every match. Adjust them or reset the search.'
                  : query
                    ? `No results for "${query}"`
                    : 'Try a different search term or browse another category'
              }
              actionLabel={activeFilterCount > 0 && onOpenFilters ? 'Adjust filters' : onExploreClick ? 'Open Explore Hub' : undefined}
              onAction={activeFilterCount > 0 && onOpenFilters ? onOpenFilters : (onExploreClick || undefined)}
            />
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {activeFilterCount > 0 && onClearFilters && (
                <button
                  type="button"
                  onClick={onClearFilters}
                  className="min-h-[40px] rounded-xl border border-arv-line bg-arv-surface-inset px-3 py-2 text-xs font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Clear filters
                </button>
              )}
              {query && onClearSearch && (
                <button
                  type="button"
                  onClick={onClearSearch}
                  className="min-h-[40px] rounded-xl border border-arv-line bg-arv-surface-inset px-3 py-2 text-xs font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Clear search
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div
              className={cn(
                layoutMode === 'gallery'
                  ? 'grid grid-cols-2 sm:grid-cols-3 gap-3'
                  : layoutMode === 'videos'
                    ? 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
                    : layoutMode === 'directory'
                      ? 'grid grid-cols-1 md:grid-cols-2 gap-3'
                      : 'space-y-3'
              )}
            >
              {filteredResults.map((result, index) => {
                const isSponsored = Boolean(result._isSponsored || result.source === 'sponsored' || result.metadata?.isSponsored);
                if (isSponsored) {
                  return (
                    <div
                      key={result.id || result.campaignId || `sponsored-${index}`}
                      className={layoutMode !== 'editorial' ? 'col-span-full' : undefined}
                    >
                      <SponsoredPostCard
                        adData={result}
                        placement="search"
                        subjectItem={result}
                        neighbors={filteredResults.slice(Math.max(0, index - 1), index + 2)}
                      />
                    </div>
                  );
                }
                const uidTarget = result.id || result.uid || result.objectID;
                return (
                  <ResultCard
                    key={uidTarget || index}
                    result={result}
                    index={index}
                    layoutMode={layoutMode}
                    onClick={() => onResultClick?.(result)}
                    motionEnabled={motionEnabled}
                    currentUserId={currentUserId}
                    followState={uidTarget ? followStateByUserId?.[uidTarget] : null}
                    isFollowBusy={Boolean(followBusyIds && typeof followBusyIds.has === 'function' && uidTarget && followBusyIds.has(uidTarget))}
                    onFollowUser={onFollowUser}
                    vibeRingMap={vibeRingMap}
                    onStoryPress={onStoryPress}
                  />
                );
              })}
            </div>

            {hasMore && (
              <div ref={loadMoreRef} className="py-4 flex flex-col items-center gap-2">
                {loading ? (
                  <LoadingSpinner size={30} color="primary" />
                ) : (
                  <button
                    type="button"
                    onClick={() => onLoadMore?.()}
                    className={cn(
                      'min-h-[44px] px-5 py-2.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                    )}
                  >
                    Load more results
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

SearchResults.displayName = 'SearchResults';

const ResultCard = memo(({
  result,
  index,
  layoutMode = 'editorial',
  onClick,
  motionEnabled,
  currentUserId,
  followState,
  isFollowBusy,
  onFollowUser,
  vibeRingMap = null,
  onStoryPress = null,
}) => {
  const type = result.type?.toLowerCase() || 'post';

  const renderContent = () => {
    switch (type) {
      case 'user':
      case 'users':
      case 'people':
      case 'citizen':
      case 'profile':
        return (
          <UserResult
            result={result}
            currentUserId={currentUserId}
            followState={followState}
            isFollowBusy={isFollowBusy}
            onFollowUser={onFollowUser}
            vibeRingMap={vibeRingMap}
            onStoryPress={onStoryPress}
            onPress={onClick}
          />
        );
      case 'video':
      case 'videos':
      case 'spark':
      case 'reel':
        return <VideoResult result={result} cardLayout={layoutMode === 'videos'} />;
      case 'post':
      case 'posts':
      case 'poll':
      case 'polls':
      case 'question':
      case 'questions':
      case 'audio':
      case 'place':
      case 'places':
        return <PostResult result={result} vibeRingMap={vibeRingMap} onStoryPress={onStoryPress} onPress={onClick} />;
      case 'image':
      case 'images':
        return <ImageResult result={result} galleryLayout={layoutMode === 'gallery'} />;
      default:
        return <DefaultResult result={result} />;
    }
  };

  const targetId = result.canonicalPostId || result.id || result.objectID;
  const prefetchTarget = () => {
    if (!targetId) return;
    if (['user', 'users', 'people', 'citizen', 'profile'].includes(type)) {
      prefetchRoute(`/profile/${targetId}`);
    } else if (['video', 'videos', 'spark', 'sparks', 'reel', 'reels'].includes(type)) {
      prefetchRoute(`/sparks/${targetId}`);
    } else if (['community', 'communities', 'group'].includes(type)) {
      prefetchRoute(`/community/${targetId}`);
    } else if (['event', 'events'].includes(type) && !result._isPostEvent && !result.authorId) {
      prefetchRoute(`/event/${targetId}`);
    } else if (type !== 'hashtag' && type !== 'live') {
      prefetchRoute(`/post/${targetId}`);
    }
  };

  return (
    <motion.div
      role="button"
      tabIndex={0}
      initial={motionEnabled ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={motionEnabled ? { delay: Math.min(index, 10) * 0.02 } : { duration: 0 }}
      whileHover={motionEnabled ? { y: -1 } : undefined}
      whileTap={motionEnabled ? { scale: 0.99 } : undefined}
      onMouseEnter={prefetchTarget}
      onTouchStart={prefetchTarget}
      onFocus={prefetchTarget}
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button, a')) return;
        onClick?.();
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !(e.target instanceof Element && e.target.closest('button, a'))) {
          e.preventDefault();
          onClick?.();
        }
      }}
      className="arv-glass-c rounded-2xl overflow-hidden cursor-pointer transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple hover:border-arvdoul-purple/40"
    >
      {renderContent()}
    </motion.div>
  );
});

ResultCard.displayName = 'ResultCard';

const UserResult = memo(({
  result,
  currentUserId,
  followState,
  isFollowBusy,
  onFollowUser,
  vibeRingMap = null,
  onStoryPress = null,
  onPress = null,
}) => {
  const userId = result.id || result.uid || result.objectID;
  const displayName = resolveActorName([result.displayName, result.name, result.username], userId);
  const handle = pickHandle([result.username, result.handle]);
  const isVerified = resolveVerifiedFlag(result);
  const canFollow = Boolean(onFollowUser && userId && currentUserId && userId !== currentUserId);
  const resolvedState = followState || (result.isFollowing ? 'following' : result.requestStatus === 'pending' ? 'requested' : result.isFollower ? 'follow_back' : 'none');
  const followLabel = resolvedState === 'following'
    ? 'Following'
    : resolvedState === 'requested'
      ? 'Requested'
      : resolvedState === 'follow_back'
        ? 'Follow back'
        : 'Follow';
  const vibeRing = userId && vibeRingMap instanceof Map ? vibeRingMap.get(userId) : null;
  const hasStory = Boolean(vibeRing?.hasStory);

  return (
    <div className="flex items-center gap-3.5 p-4 h-full">
      <ProfileAvatar
        src={result.photoURL || result.avatar}
        name={displayName}
        userId={userId}
        size={52}
        isVerified={isVerified}
        hasStory={hasStory}
        hasUnseen={Boolean(vibeRing?.hasUnseen)}
        onStoryPress={hasStory && onStoryPress && userId ? () => onStoryPress(userId) : undefined}
        onPress={onPress}
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <h3 className={cn(
            'font-semibold truncate text-sm sm:text-base',
            'text-arv-ink'
          )}>
            {displayName}
          </h3>
          {isVerified && (
            <CheckCircle2 className="w-4 h-4 text-[var(--arv-info)] flex-shrink-0" aria-label="Verified" />
          )}
        </div>
        {(handle || result.creatorCategory || result.profession) && (
          <p className={cn(
            'text-xs sm:text-sm truncate',
            'text-arv-ink-muted'
          )}>
            {handle ? `@${handle}` : ''}
            {handle && (result.creatorCategory || result.profession) ? ' · ' : ''}
            {result.creatorCategory || result.profession || ''}
          </p>
        )}
        {result.bio && (
          <p className={cn(
            'text-xs truncate mt-1',
            'text-arv-ink-secondary'
          )}>
            {result.bio}
          </p>
        )}
        <div className={cn(
          'flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs mt-1 tabular-nums',
          'text-arv-ink-muted'
        )}>
          <span>{formatCount(result.followers ?? result.followerCount)} followers</span>
          {result.location && (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{result.location}</span>
              </span>
            </>
          )}
        </div>
      </div>
      {canFollow && (
        <button
          type="button"
          disabled={isFollowBusy}
          onClick={(e) => {
            e.stopPropagation();
            onFollowUser(userId);
          }}
          aria-label={`${followLabel} ${displayName}`}
          className={cn(
            'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 transition-all cursor-pointer disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            resolvedState === 'following' || resolvedState === 'requested'
              ? 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
              : 'text-onmedia hover:brightness-105'
          )}
          style={
            resolvedState === 'none' || resolvedState === 'follow_back'
              ? { background: BRAND_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.45)}` }
              : undefined
          }
        >
          {isFollowBusy ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : resolvedState === 'following' ? (
            <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
          ) : resolvedState === 'requested' ? (
            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>{followLabel}</span>
        </button>
      )}
    </div>
  );
});

UserResult.displayName = 'UserResult';

function formatDuration(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '0:00';
  const m = Math.floor(n / 60);
  const s = Math.floor(n % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const VideoResult = memo(({ result, cardLayout = false }) => {
  const thumb = result.thumbnail || result.thumbnailUrl || result.mediaThumbnail || result.mediaUrl || result.media?.[0]?.thumbnail || result.media?.[0]?.url || (result.muxPlaybackId ? `https://image.mux.com/${result.muxPlaybackId}/thumbnail.jpg?width=640` : null);
  const durationLabel = typeof result.duration === 'string' ? result.duration : formatDuration(result.duration);
  const titleText = result.title || result.description || result.content || 'Spark Video';
  const creatorText = result.displayName || result.authorName || '';

  if (cardLayout) {
    return (
      <div className="flex flex-col h-full">
        <div className="relative aspect-video w-full overflow-hidden bg-[var(--arv-bg-dark)]">
          {thumb ? (
            <LazyImage
              src={thumb}
              alt={titleText}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className={cn(
              'w-full h-full flex items-center justify-center',
              'bg-arv-surface-inset'
            )}>
              <Video className="w-10 h-10 text-arv-ink-muted" aria-hidden="true" />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent pointer-events-none" />
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="w-11 h-11 rounded-full bg-black/55 backdrop-blur border border-white/25 flex items-center justify-center text-onmedia">
              <Play className="w-4 h-4 fill-white ml-0.5" aria-hidden="true" />
            </div>
          </div>
          <span className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/75 text-onmedia text-[11px] font-semibold tabular-nums">
            {durationLabel}
          </span>
        </div>
        <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
          <div>
            <h3 className={cn('font-semibold text-sm line-clamp-2 leading-snug', 'text-arv-ink')}>
              {titleText}
            </h3>
            {creatorText && (
              <p className={cn('text-xs mt-1 truncate', 'text-arv-ink-muted')}>
                {creatorText}
              </p>
            )}
          </div>
          <div className={cn('flex items-center gap-2 text-xs tabular-nums', 'text-arv-ink-muted')}>
            <span>{formatCount(result.views ?? result.viewCount ?? result.stats?.views)} views</span>
            <span aria-hidden="true">·</span>
            <span>{formatCount(result.likes ?? result.likeCount ?? result.stats?.likes)} likes</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3.5 p-3.5 sm:p-4">
      <div className="relative w-36 sm:w-44 aspect-video rounded-xl overflow-hidden flex-shrink-0 bg-[var(--arv-bg-dark)]">
        {thumb ? (
          <LazyImage
            src={thumb}
            alt={titleText}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className={cn(
            'w-full h-full flex items-center justify-center',
            'bg-arv-surface-inset'
          )}>
            <Video className="w-7 h-7 text-arv-ink-muted" aria-hidden="true" />
          </div>
        )}
        <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/75 text-onmedia text-[11px] font-semibold tabular-nums">
          {durationLabel}
        </div>
      </div>
      <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
        <div>
          <h3 className={cn(
            'font-semibold text-sm sm:text-base line-clamp-2 leading-snug',
            'text-arv-ink'
          )}>
            {titleText}
          </h3>
          {creatorText && (
            <p className={cn(
              'text-xs sm:text-sm mt-1 truncate',
              'text-arv-ink-muted'
            )}>
              {creatorText}
            </p>
          )}
        </div>
        <div className={cn(
          'flex items-center gap-2 text-xs mt-2 tabular-nums',
          'text-arv-ink-muted'
        )}>
          <span>{formatCount(result.views ?? result.viewCount ?? result.stats?.views)} views</span>
          <span aria-hidden="true">·</span>
          <span>{formatCount(result.likes ?? result.likeCount ?? result.stats?.likes)} likes</span>
        </div>
      </div>
    </div>
  );
});

VideoResult.displayName = 'VideoResult';

const PostResult = memo(({ result, vibeRingMap = null, onStoryPress = null, onPress = null }) => {
  const mediaSrc = result.mediaUrl || result.thumbnailUrl || result.media?.[0]?.url || result.media?.[0]?.thumbnail || null;
  const questionBody = typeof result.question === 'string'
    ? result.question
    : (result.question?.text || result.question?.title);
  const textBody = result.content || result.text || result.body || result.poll?.question || questionBody || result.event?.title || result.audio?.title || result.title || '';
  const authorId = result.authorId || result.userId || null;
  const authorName = resolveActorName([result.authorName, result.displayName, result.authorUsername], authorId);
  const authorHandle = pickHandle([result.authorUsername, result.username]);
  const vibeRing = authorId && vibeRingMap instanceof Map ? vibeRingMap.get(authorId) : null;
  const hasStory = Boolean(vibeRing?.hasStory);
  return (
    <div className="p-4">
      <div className="flex items-center gap-3 mb-2.5">
        <ProfileAvatar
          src={result.authorPhotoURL || result.authorPhoto || result.photoURL}
          name={authorName}
          userId={authorId || ''}
          size={40}
          hasStory={hasStory}
          hasUnseen={Boolean(vibeRing?.hasUnseen)}
          onStoryPress={hasStory && onStoryPress && authorId ? () => onStoryPress(authorId) : undefined}
          onPress={onPress}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <p className={cn(
              'font-semibold text-sm truncate',
              'text-arv-ink'
            )}>
              {authorName}
            </p>
            {authorHandle && (
              <span className={cn(
                'text-xs truncate',
                'text-arv-ink-muted'
              )}>
                @{authorHandle}
              </span>
            )}
          </div>
        </div>
      </div>
      {textBody && (
        <p className={cn(
          'text-sm line-clamp-3 leading-relaxed',
          'text-arv-ink-secondary'
        )}>
          {textBody}
        </p>
      )}
      {mediaSrc && (
        <div className="mt-3 rounded-xl overflow-hidden">
          <LazyImage src={mediaSrc} alt="Post media" className="w-full max-h-64 object-cover" />
        </div>
      )}
      <div className={cn(
        'flex items-center gap-2 text-xs mt-3 tabular-nums',
        'text-arv-ink-muted'
      )}>
        <span>{formatCount(result.likes ?? result.likeCount ?? result.stats?.likes)} likes</span>
        <span aria-hidden="true">·</span>
        <span>{formatCount(result.comments ?? result.commentCount ?? result.stats?.comments)} comments</span>
        <span aria-hidden="true">·</span>
        <span>{formatCount(result.shares ?? result.shareCount ?? result.stats?.shares)} shares</span>
      </div>
    </div>
  );
});

PostResult.displayName = 'PostResult';

const ImageResult = memo(({ result, galleryLayout = false }) => {
  const imgSrc = result.mediaUrl || result.imageUrl || result.thumbnailUrl || result.media?.[0]?.url || null;
  const caption = result.title || result.content || '';
  const authorName = result.authorName || result.displayName || '';

  if (galleryLayout) {
    return (
      <div className="relative aspect-[4/5] w-full overflow-hidden">
        {imgSrc ? (
          <LazyImage
            src={imgSrc}
            alt={caption || 'Image'}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className={cn(
            'w-full h-full flex items-center justify-center',
            'bg-arv-surface-inset'
          )}>
            <Image className="w-10 h-10 text-arv-ink-muted" aria-hidden="true" />
          </div>
        )}
        {(caption || authorName) && (
          <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/85 via-black/45 to-transparent">
            {caption && (
              <p className="text-xs font-medium text-onmedia line-clamp-2 leading-snug">
                {caption}
              </p>
            )}
            {authorName && (
              <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] truncate mt-0.5">
                {authorName}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-4">
      {imgSrc ? (
        <LazyImage
          src={imgSrc}
          alt={caption || 'Image'}
          className="w-full rounded-xl object-cover max-h-72"
        />
      ) : (
        <div className={cn(
          'w-full h-48 rounded-xl flex items-center justify-center',
          'bg-arv-surface-inset'
        )}>
          <Image className="w-12 h-12 text-arv-ink-muted" aria-hidden="true" />
        </div>
      )}
      {caption && (
        <p className={cn(
          'text-sm mt-3 font-medium line-clamp-2',
          'text-arv-ink'
        )}>
          {caption}
        </p>
      )}
    </div>
  );
});

ImageResult.displayName = 'ImageResult';

const DefaultResult = memo(({ result }) => {
  const typeLower = String(result.type || '').toLowerCase();
  const isLive = typeLower === 'live' || typeLower === 'stream' || typeLower === 'broadcast';
  const isEvent = typeLower === 'event' || typeLower === 'events';
  const isCommunity = typeLower === 'community' || typeLower === 'communities' || typeLower === 'group';
  const isHashtag = typeLower === 'hashtag' || typeLower === 'hashtags' || typeLower === 'tag';

  const thumb = result.avatarUrl || result.coverImage || result.coverUrl || result.thumbnailUrl || result.bannerUrl || null;
  const title = isHashtag
    ? `#${String(result.hashtag || result.label || result.name || '').replace(/^#/, '')}`
    : (result.name || result.title || result.displayName || result.content?.slice(0, 80) || 'Result');
  const subtitle = result.description || result.content || result.location?.displayName || (typeof result.location === 'string' ? result.location : '');

  return (
    <div className="flex items-center gap-3.5 p-4">
      {thumb ? (
        <LazyImage
          src={thumb}
          alt={title}
          className="w-14 h-14 rounded-xl object-cover shrink-0"
        />
      ) : (
        <div
          className={cn(
            'w-12 h-12 rounded-xl flex items-center justify-center shrink-0 text-onmedia shadow-sm',
            !isLive && !isHashtag && !isEvent && !isCommunity && 'bg-[var(--arv-bg-dark-glass)]'
          )}
          style={
            isHashtag || isCommunity || isEvent
              ? { background: BRAND_GRADIENT }
              : isLive
                ? { background: 'var(--arv-error)' }
                : undefined
          }
        >
          {isLive ? (
            <Radio className="w-5 h-5" aria-hidden="true" />
          ) : isEvent ? (
            <Calendar className="w-5 h-5" aria-hidden="true" />
          ) : isCommunity ? (
            <Users className="w-5 h-5" aria-hidden="true" />
          ) : isHashtag ? (
            <Hash className="w-5 h-5" aria-hidden="true" />
          ) : (
            <Search className="w-5 h-5" aria-hidden="true" />
          )}
        </div>
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <h3 className={cn(
            'font-semibold truncate',
            'text-arv-ink'
          )}>
            {title}
          </h3>
          {isLive ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--arv-error)] shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--arv-error)] animate-pulse" />
              LIVE
            </span>
          ) : result.type ? (
            <span className={cn(
              'text-xs font-medium capitalize shrink-0',
              'text-arv-ink-muted'
            )}>
              · {result.type}
            </span>
          ) : null}
        </div>
        {subtitle && (
          <p className={cn(
            'text-sm mt-1 line-clamp-2',
            'text-arv-ink-muted'
          )}>
            {subtitle}
          </p>
        )}
        {(result.stats?.memberCount !== undefined || result.stats?.attendeeCount !== undefined || result.viewerCount !== undefined || result.postCount !== undefined) && (
          <p className={cn('text-xs mt-1 tabular-nums', 'text-arv-ink-muted')}>
            {result.stats?.memberCount !== undefined
              ? `${formatCount(result.stats.memberCount)} members`
              : result.stats?.attendeeCount !== undefined
                ? `${formatCount(result.stats.attendeeCount)} going`
                : result.viewerCount !== undefined
                  ? `${formatCount(result.viewerCount)} watching`
                  : `${formatCount(result.postCount)} posts`}
          </p>
        )}
      </div>
    </div>
  );
});

DefaultResult.displayName = 'DefaultResult';

const LoadingState = memo(({ layoutMode = 'editorial' }) => {
  if (layoutMode === 'gallery') {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {[...Array(6)].map((_, i) => (
          <div
            key={i}
            className={cn(
              'aspect-[4/5] rounded-2xl border animate-pulse',
              'bg-arv-surface-raised border-arv-line'
            )}
          />
        ))}
      </div>
    );
  }

  if (layoutMode === 'videos') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        {[...Array(4)].map((_, i) => (
          <div
            key={i}
            className={cn(
              'rounded-2xl overflow-hidden border animate-pulse',
              'bg-arv-surface-raised border-arv-line'
            )}
          >
            <div className={cn('aspect-video w-full', 'bg-arv-surface-inset')} />
            <div className="p-3.5 space-y-2">
              <div className={cn('h-4 w-3/4 rounded', 'bg-arv-surface-inset')} />
              <div className={cn('h-3 w-1/2 rounded', 'bg-arv-surface-inset')} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={layoutMode === 'directory' ? 'grid grid-cols-1 md:grid-cols-2 gap-3' : 'space-y-3'}>
      {[...Array(layoutMode === 'directory' ? 6 : 4)].map((_, i) => (
        <div
          key={i}
          className="arv-glass-c rounded-2xl p-4 animate-pulse"
        >
          <div className="flex items-center gap-3.5">
            <div className={cn('w-12 h-12 rounded-full shrink-0', 'bg-arv-surface-inset')} />
            <div className="flex-1 space-y-2">
              <div className={cn('h-3.5 w-36 rounded', 'bg-arv-surface-inset')} />
              <div className={cn('h-3 w-24 rounded', 'bg-arv-surface-inset')} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
});

LoadingState.displayName = 'LoadingState';

export default SearchResults;
