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
} from "lucide-react";
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import { resolveActorName, pickHandle, resolveVerifiedFlag } from '../../services/profileReadModel.js';
import { cn, formatCount } from "../../lib/searchUtils";
import ProfileAvatar from '../profile/ProfileAvatar';
import EmptyState from '../../design-system/EmptyState.jsx';
import LoadingSpinner from '../Shared/LoadingSpinner';
import { LazyImage } from '../../components/Shared/LazyImage';
import SponsoredPostCard from '../Ads/SponsoredPostCard';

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
  onClearSearch,
  onOpenFilters,
  onExploreClick = null,
  vibeRingMap = null,
  onStoryPress = null,
}) => {
  const { isDark } = useTheme();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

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

  return (
    <div className="space-y-4 pb-8" aria-busy={loading}>
      {/* Sticky Category Tabs & Summary */}
      <div
        className={cn(
          'sticky top-0 z-10 -mx-4 px-4 pt-2 pb-2.5 border-b space-y-2',
          blurEnabled && 'backdrop-blur-xl',
          isDark
            ? blurEnabled ? 'bg-[#03071B]/88 border-white/10' : 'bg-[#03071B] border-white/10'
            : blurEnabled ? 'bg-[#F6F8FC]/92 border-slate-200/80' : 'bg-[#F6F8FC] border-slate-200'
        )}
      >
        <div className="flex gap-2 overflow-x-auto scrollbar-hide">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isSelected = selectedTab === tab.id;

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange?.(tab.id)}
                style={isSelected ? { background: BRAND_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.45)}` } : undefined}
                className={cn(
                  'min-h-[44px] flex items-center gap-1.5 px-4 py-2 rounded-full',
                  'whitespace-nowrap font-semibold text-xs border cursor-pointer',
                  'transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
                  isSelected
                    ? 'text-white border-transparent'
                    : isDark
                      ? 'bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/[0.12] hover:text-white'
                      : 'bg-white border-slate-200/90 text-slate-600 hover:bg-slate-100 hover:text-slate-900 shadow-sm'
                )}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {tabCounts[tab.id] > 0 && (
                  <span
                    className={cn(
                      'min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold tabular-nums inline-flex items-center justify-center',
                      isSelected ? 'bg-white/25 text-white' : isDark ? 'bg-white/10 text-slate-300' : 'bg-slate-100 text-slate-600'
                    )}
                  >
                    {tabCounts[tab.id] > 99 ? '99+' : tabCounts[tab.id]}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {(query || selectedTab !== 'all' || activeFilterCount > 0) && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className={cn('truncate font-medium tabular-nums', isDark ? 'text-slate-400' : 'text-slate-500')}>
              {loading && results.length === 0
                ? 'Searching...'
                : `${nonSponsoredCount}${hasMore ? '+' : ''} ${nonSponsoredCount === 1 && !hasMore ? 'result' : 'results'}${query ? ` for "${query}"` : ''}`}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {activeFilterCount > 0 && onOpenFilters && (
                <button
                  type="button"
                  onClick={onOpenFilters}
                  className={cn(
                    'min-h-[44px] px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 font-semibold cursor-pointer',
                    isDark ? 'bg-white/10 text-purple-300 hover:bg-white/15' : 'bg-white border border-slate-200 text-purple-700 hover:bg-slate-50'
                  )}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{activeFilterCount} filter{activeFilterCount > 1 ? 's' : ''}</span>
                </button>
              )}
              {onClearSearch && (
                <button
                  type="button"
                  onClick={onClearSearch}
                  className={cn(
                    'min-h-[44px] px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 font-semibold whitespace-nowrap cursor-pointer',
                    isDark ? 'bg-white/[0.06] text-slate-300 hover:bg-white/10 hover:text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  )}
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Results */}
      {loading && results.length === 0 ? (
        <LoadingState isDark={isDark} blurEnabled={blurEnabled} />
      ) : filteredResults.length === 0 ? (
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
      ) : (
        <div className="space-y-3">
          {filteredResults.map((result, index) => {
            const isSponsored = Boolean(result._isSponsored || result.source === 'sponsored' || result.metadata?.isSponsored);
            if (isSponsored) {
              return (
                <SponsoredPostCard
                  key={result.id || result.campaignId || `sponsored-${index}`}
                  adData={result}
                  placement="search"
                />
              );
            }
            const uidTarget = result.id || result.uid || result.objectID;
            return (
              <ResultCard
                key={uidTarget || index}
                result={result}
                index={index}
                onClick={() => onResultClick?.(result)}
                isDark={isDark}
                blurEnabled={blurEnabled}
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

          {hasMore && (
            <div ref={loadMoreRef} className="py-4 flex flex-col items-center gap-2">
              {loading ? (
                <LoadingSpinner size={32} color="primary" />
              ) : (
                <button
                  type="button"
                  onClick={() => onLoadMore?.()}
                  className={cn(
                    'min-h-[44px] px-5 py-2.5 rounded-full text-xs font-semibold border transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
                    isDark
                      ? 'bg-white/[0.07] border-white/15 text-white hover:bg-white/[0.12]'
                      : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50 shadow-sm'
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
  );
});

SearchResults.displayName = 'SearchResults';

const ResultCard = memo(({
  result,
  index,
  onClick,
  isDark,
  blurEnabled,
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
            isDark={isDark}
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
        return <VideoResult result={result} isDark={isDark} />;
      case 'post':
      case 'posts':
      case 'poll':
      case 'polls':
      case 'question':
      case 'questions':
      case 'audio':
      case 'place':
      case 'places':
        return <PostResult result={result} isDark={isDark} vibeRingMap={vibeRingMap} onStoryPress={onStoryPress} onPress={onClick} />;
      case 'image':
      case 'images':
        return <ImageResult result={result} isDark={isDark} />;
      default:
        return <DefaultResult result={result} isDark={isDark} />;
    }
  };

  return (
    <motion.div
      role="button"
      tabIndex={0}
      initial={motionEnabled ? { opacity: 0, y: 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={motionEnabled ? { delay: Math.min(index, 12) * 0.025 } : { duration: 0 }}
      whileHover={motionEnabled ? { y: -1 } : undefined}
      whileTap={motionEnabled ? { scale: 0.99 } : undefined}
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
      className={cn(
        'rounded-3xl overflow-hidden border cursor-pointer transition-shadow duration-200 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
        blurEnabled && 'backdrop-blur-2xl',
        isDark
          ? blurEnabled ? 'bg-white/[0.06] border-white/12 hover:border-white/20' : 'bg-[#09102E] border-white/12'
          : 'bg-white border-slate-200/90 shadow-sm hover:shadow-md'
      )}
      style={isDark ? { boxShadow: `0 18px 48px -18px ${brandRgba(0.16)}` } : undefined}
    >
      {renderContent()}
    </motion.div>
  );
});

ResultCard.displayName = 'ResultCard';

const UserResult = memo(({
  result,
  isDark,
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
    <div className="flex items-center gap-3.5 p-4">
      <ProfileAvatar
        src={result.photoURL || result.avatar}
        name={displayName}
        userId={userId}
        size={54}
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
            isDark ? 'text-white' : 'text-slate-900'
          )}>
            {displayName}
          </h3>
          {isVerified && (
            <CheckCircle2 className="w-4 h-4 text-sky-400 flex-shrink-0" aria-label="Verified" />
          )}
        </div>
        {(handle || result.creatorCategory || result.profession) && (
          <p className={cn(
            'text-xs sm:text-sm truncate',
            isDark ? 'text-slate-400' : 'text-slate-500'
          )}>
            {handle ? `@${handle}` : ''}
            {handle && (result.creatorCategory || result.profession) ? ' · ' : ''}
            {result.creatorCategory || result.profession || ''}
          </p>
        )}
        {result.bio && (
          <p className={cn(
            'text-xs sm:text-sm truncate mt-1',
            isDark ? 'text-slate-300/80' : 'text-slate-600'
          )}>
            {result.bio}
          </p>
        )}
        <div className={cn(
          'flex items-center flex-wrap gap-x-2.5 gap-y-0.5 text-xs mt-1 tabular-nums',
          isDark ? 'text-slate-400' : 'text-slate-500'
        )}>
          <span>{formatCount(result.followers ?? result.followerCount)} followers</span>
          {result.location && (
            <span className="inline-flex items-center gap-1 truncate max-w-[200px]">
              <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{result.location}</span>
            </span>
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
            'min-h-[44px] px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 transition-all cursor-pointer disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
            resolvedState === 'following' || resolvedState === 'requested'
              ? isDark
                ? 'bg-white/10 border border-white/15 text-white hover:bg-white/15'
                : 'bg-slate-100 border border-slate-200 text-slate-900 hover:bg-slate-200'
              : 'text-white hover:brightness-105'
          )}
          style={
            resolvedState === 'none' || resolvedState === 'follow_back'
              ? { background: BRAND_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.45)}` }
              : undefined
          }
        >
          {isFollowBusy ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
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

const VideoResult = memo(({ result, isDark }) => {
  const thumb = result.thumbnail || result.thumbnailUrl || result.mediaThumbnail || result.mediaUrl || result.media?.[0]?.thumbnail || result.media?.[0]?.url || (result.muxPlaybackId ? `https://image.mux.com/${result.muxPlaybackId}/thumbnail.jpg?width=320` : null);
  return (
    <div className="flex gap-4 p-4">
      <div className="relative w-32 h-24 rounded-2xl overflow-hidden flex-shrink-0">
        {thumb ? (
          <LazyImage
            src={thumb}
            alt={result.title || 'Video'}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className={cn(
            'w-full h-full flex items-center justify-center',
            isDark ? 'bg-white/10' : 'bg-slate-200'
          )}>
            <Video className="w-8 h-8 text-slate-400" />
          </div>
        )}
        <div className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/75 text-white text-[11px] font-medium tabular-nums">
          {typeof result.duration === 'string' ? result.duration : formatDuration(result.duration)}
        </div>
      </div>
      <div className="flex-1 min-w-0">
        <h3 className={cn(
          'font-semibold line-clamp-2',
          isDark ? 'text-white' : 'text-slate-900'
        )}>
          {result.title || result.description || result.content || 'Spark Video'}
        </h3>
        {(result.displayName || result.authorName) && (
          <p className={cn(
            'text-sm mt-1 truncate',
            isDark ? 'text-slate-400' : 'text-slate-500'
          )}>
            {result.displayName || result.authorName}
          </p>
        )}
        <div className={cn(
          'flex items-center gap-3 text-xs mt-1 tabular-nums',
          isDark ? 'text-slate-400' : 'text-slate-500'
        )}>
          <span>{formatCount(result.views ?? result.viewCount ?? result.stats?.views)} views</span>
          <span>•</span>
          <span>{formatCount(result.likes ?? result.likeCount ?? result.stats?.likes)} likes</span>
        </div>
      </div>
    </div>
  );
});

VideoResult.displayName = 'VideoResult';

const PostResult = memo(({ result, isDark, vibeRingMap = null, onStoryPress = null, onPress = null }) => {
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
      <div className="flex items-center gap-3 mb-3">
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
        <div className="min-w-0">
          <p className={cn(
            'font-semibold text-sm truncate',
            isDark ? 'text-white' : 'text-slate-900'
          )}>
            {authorName}
          </p>
          {authorHandle && (
            <p className={cn(
              'text-xs truncate',
              isDark ? 'text-slate-400' : 'text-slate-500'
            )}>
              @{authorHandle}
            </p>
          )}
        </div>
      </div>
      {textBody && (
        <p className={cn(
          'text-sm line-clamp-3 leading-relaxed',
          isDark ? 'text-slate-200' : 'text-slate-700'
        )}>
          {textBody}
        </p>
      )}
      {mediaSrc && (
        <div className="mt-3 rounded-2xl overflow-hidden">
          <LazyImage src={mediaSrc} alt="Post media" className="w-full h-48 object-cover" />
        </div>
      )}
      <div className={cn(
        'flex items-center gap-4 text-xs mt-3 tabular-nums',
        isDark ? 'text-slate-400' : 'text-slate-500'
      )}>
        <span>{formatCount(result.likes ?? result.likeCount ?? result.stats?.likes)} likes</span>
        <span>{formatCount(result.comments ?? result.commentCount ?? result.stats?.comments)} comments</span>
        <span>{formatCount(result.shares ?? result.shareCount ?? result.stats?.shares)} shares</span>
      </div>
    </div>
  );
});

PostResult.displayName = 'PostResult';

const ImageResult = memo(({ result, isDark }) => {
  const imgSrc = result.mediaUrl || result.imageUrl || result.thumbnailUrl || result.media?.[0]?.url || null;
  return (
    <div className="p-4">
      {imgSrc ? (
        <LazyImage
          src={imgSrc}
          alt={result.title || result.content || 'Image'}
          className="w-full rounded-2xl object-cover max-h-64"
        />
      ) : (
        <div className={cn(
          'w-full h-48 rounded-2xl flex items-center justify-center',
          isDark ? 'bg-white/10' : 'bg-slate-200'
        )}>
          <Image className="w-12 h-12 text-slate-400" />
        </div>
      )}
      {(result.title || result.content) && (
        <p className={cn(
          'text-sm mt-3 font-medium line-clamp-2',
          isDark ? 'text-white' : 'text-slate-900'
        )}>
          {result.title || result.content}
        </p>
      )}
    </div>
  );
});

ImageResult.displayName = 'ImageResult';

const DefaultResult = memo(({ result, isDark }) => {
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
    <div className="flex items-center gap-4 p-4">
      {thumb ? (
        <LazyImage
          src={thumb}
          alt={title}
          className="w-14 h-14 rounded-2xl object-cover shrink-0"
        />
      ) : (
        <div
          className={cn(
            'w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 text-white shadow-sm',
            !isLive && !isHashtag && !isEvent && !isCommunity && 'bg-slate-700'
          )}
          style={
            isHashtag || isCommunity || isEvent
              ? { background: BRAND_GRADIENT }
              : isLive
                ? { background: '#E11D48' }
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
            isDark ? 'text-white' : 'text-slate-900'
          )}>
            {title}
          </h3>
          {isLive ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-500 shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
              LIVE
            </span>
          ) : result.type ? (
            <span className={cn(
              'text-[11px] font-semibold uppercase tracking-wide shrink-0',
              isDark ? 'text-slate-400' : 'text-slate-500'
            )}>
              {result.type}
            </span>
          ) : null}
        </div>
        {subtitle && (
          <p className={cn(
            'text-sm mt-1 line-clamp-2',
            isDark ? 'text-slate-400' : 'text-slate-500'
          )}>
            {subtitle}
          </p>
        )}
        {(result.stats?.memberCount !== undefined || result.stats?.attendeeCount !== undefined || result.viewerCount !== undefined || result.postCount !== undefined) && (
          <p className={cn('text-xs mt-1 tabular-nums', isDark ? 'text-slate-400' : 'text-slate-500')}>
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

const LoadingState = memo(({ isDark, blurEnabled }) => (
  <div className="space-y-3">
    {[...Array(5)].map((_, i) => (
      <div
        key={i}
        className={cn(
          'rounded-3xl p-4 border animate-pulse',
          blurEnabled && 'backdrop-blur-2xl',
          isDark ? 'bg-white/[0.06] border-white/10' : 'bg-white border-slate-200 shadow-sm'
        )}
      >
        <div className="flex items-center gap-4">
          <div className={cn(
            'w-14 h-14 rounded-full',
            isDark ? 'bg-white/10' : 'bg-slate-200'
          )} />
          <div className="flex-1">
            <div className={cn(
              'h-4 w-32 rounded mb-2',
              isDark ? 'bg-white/10' : 'bg-slate-200'
            )} />
            <div className={cn(
              'h-3 w-24 rounded',
              isDark ? 'bg-white/5' : 'bg-slate-100'
            )} />
          </div>
        </div>
      </div>
    ))}
  </div>
));

LoadingState.displayName = 'LoadingState';

export default SearchResults;
