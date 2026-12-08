// src/components/search/SearchResults.jsx

import { memo, useMemo } from "react";
import { motion } from 'framer-motion';
import { useInView } from 'react-intersection-observer';
import { User, Video, FileText, Image, Users, Radio, Calendar, BarChart2, HelpCircle, Hash, Search, Music, MapPin } from "lucide-react";
import { useTheme } from '../../context/ThemeContext';
import { cn, formatCount } from "../../lib/searchUtils";
import ProfileAvatar from '../profile/ProfileAvatar';
import EmptyState from '../../design-system/EmptyState.jsx';
import LoadingSpinner from '../Shared/LoadingSpinner';
import { LazyImage } from '../../components/Shared/LazyImage';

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
}) => {
  const { isDark } = useTheme();

  // Infinite scroll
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

  // Filter results by tab
  const filteredResults = useMemo(() => {
    if (selectedTab === 'all') return normalizedResults;
    return normalizedResults.filter((result) => {
      const type = result.type?.toLowerCase();
      if (!type) return false;
      if (selectedTab === 'people') {
        return type === 'user' || type === 'users' || type === 'people' || type === 'citizen' || type === 'profile';
      }
      if (selectedTab === 'communities') {
        return type === 'community' || type === 'communities' || type === 'group' || type === 'groups';
      }
      if (selectedTab === 'posts') {
        return type === 'post' || type === 'posts' || type === 'article' || type === 'text' || type === 'link' || type === 'image' || type === 'poll' || type === 'question' || type === 'audio' || type === 'event';
      }
      if (selectedTab === 'videos') {
        return type === 'video' || type === 'videos' || type === 'clip' || type === 'short' || type === 'spark' || type === 'reel';
      }
      if (selectedTab === 'images') {
        return type === 'image' || type === 'images' || type === 'photo' || type === 'photos' || type === 'media' || Boolean(result.imageUrl || result.media?.some?.((m) => !m.type || m.type === 'image'));
      }
      if (selectedTab === 'live') {
        return type === 'live' || type === 'stream' || type === 'broadcast';
      }
      if (selectedTab === 'events') {
        return type === 'event' || type === 'events' || Boolean(result.event);
      }
      if (selectedTab === 'polls') {
        return type === 'poll' || type === 'polls' || Boolean(result.poll);
      }
      if (selectedTab === 'questions') {
        return type === 'question' || type === 'questions' || type === 'ask' || type === 'qa' || Boolean(result.question);
      }
      if (selectedTab === 'audio') {
        return type === 'audio' || Boolean(result.audio);
      }
      if (selectedTab === 'places') {
        return type === 'place' || type === 'places' || Boolean(result.location || result.event?.location);
      }
      if (selectedTab === 'hashtags') {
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
      return type === selectedTab || type === selectedTab.slice(0, -1);
    });
  }, [normalizedResults, selectedTab, query]);

  return (
    <div className="space-y-4">
      {/* Tabs */}
      <div className="sticky top-0 z-10 py-2 backdrop-blur-xl">
        <div className="flex gap-2 overflow-x-auto scrollbar-hide">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isSelected = selectedTab === tab.id;
            
            return (
              <motion.button
                key={tab.id}
                whileTap={{ scale: 0.95 }}
                onClick={() => onTabChange?.(tab.id)}
                className={cn(
                  'flex items-center gap-2 px-4 py-2 rounded-full',
                  'whitespace-nowrap font-medium text-sm',
                  'transition-all duration-200',
                  isSelected
                    ? 'bg-gradient-to-r from-arvdoul-purple via-arvdoul-indigo to-arvdoul-blue text-white shadow-lg'
                    : isDark
                      ? 'bg-white/8 text-gray-300 hover:bg-white/12'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                )}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Results */}
      {loading && results.length === 0 ? (
        <LoadingState isDark={isDark} />
      ) : filteredResults.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No results found"
          description={query ? `No results for "${query}"` : "Try a different search term or browse another category"}
        />
      ) : (
        <div className="space-y-3">
          {filteredResults.map((result, index) => (
            <ResultCard
              key={result.id || result.objectID || index}
              result={result}
              index={index}
              onClick={() => onResultClick?.(result)}
              isDark={isDark}
            />
          ))}

          {/* Load More Trigger */}
          {hasMore && (
            <div ref={loadMoreRef} className="py-4 flex justify-center">
              {loading && <LoadingSpinner size={32} color="primary" />}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

SearchResults.displayName = 'SearchResults';

/**
 * Result Card Component
 */
const ResultCard = memo(({ result, index, onClick, isDark }) => {
  const type = result.type?.toLowerCase() || 'post';

  // Get content based on type
  const renderContent = () => {
    switch (type) {
      case 'user':
      case 'users':
      case 'people':
        return <UserResult result={result} isDark={isDark} />;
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
        return <PostResult result={result} isDark={isDark} />;
      case 'image':
      case 'images':
        return <ImageResult result={result} isDark={isDark} />;
      default:
        return <DefaultResult result={result} isDark={isDark} />;
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.03 }}
      whileHover={{ scale: 1.01, y: -2 }}
      whileTap={{ scale: 0.99 }}
      onClick={onClick}
      className={cn(
        'rounded-3xl overflow-hidden',
        'backdrop-blur-2xl border',
        isDark
          ? 'bg-white/8 border-white/12 shadow-[0_25px_80px_rgba(139,30,243,0.12)]'
          : 'bg-white border-slate-200/80 shadow-sm hover:shadow-md',
        'cursor-pointer transition-shadow duration-300'
      )}
    >
      {renderContent()}
    </motion.div>
  );
});

ResultCard.displayName = 'ResultCard';

/**
 * User Result
 */
const UserResult = memo(({ result, isDark }) => (
  <div className="flex items-center gap-4 p-4">
    <ProfileAvatar
      src={result.photoURL || result.avatar}
      name={result.displayName || result.name || result.username}
      size={56}
      isVerified={result.isVerified}
    />
    <div className="flex-1 min-w-0">
      <div className="flex items-center gap-2">
        <h3 className={cn(
          'font-semibold truncate',
          isDark ? 'text-white' : 'text-gray-900'
        )}>
          {result.displayName || result.name || result.username || 'User'}
        </h3>
        {result.isVerified && (
          <div className="w-4 h-4 rounded-full bg-gradient-to-r from-blue-400 to-cyan-400 flex items-center justify-center">
            <svg className="w-3 h-3 text-white" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </div>
        )}
      </div>
      {result.username && (
        <p className={cn(
          'text-sm truncate',
          isDark ? 'text-gray-400' : 'text-gray-500'
        )}>
          @{result.username}
        </p>
      )}
      {result.bio && (
        <p className={cn(
          'text-sm truncate mt-1',
          isDark ? 'text-gray-400' : 'text-gray-500'
        )}>
          {result.bio}
        </p>
      )}
      <p className={cn(
        'text-xs mt-1',
        isDark ? 'text-gray-500' : 'text-gray-400'
      )}>
        {formatCount(result.followers ?? result.followerCount)} followers
      </p>
    </div>
  </div>
));

UserResult.displayName = 'UserResult';

function formatDuration(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '0:00';
  const m = Math.floor(n / 60);
  const s = Math.floor(n % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Video Result
 */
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
            isDark ? 'bg-white/10' : 'bg-gray-200'
          )}>
            <Video className="w-8 h-8 text-gray-500" />
          </div>
        )}
        <div className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/70 text-white text-xs font-medium">
          {typeof result.duration === 'string' ? result.duration : formatDuration(result.duration)}
        </div>
      </div>
      <div className="flex-1 min-w-0">
        <h3 className={cn(
          'font-semibold line-clamp-2',
          isDark ? 'text-white' : 'text-gray-900'
        )}>
          {result.title || result.description || result.content || 'Spark Video'}
        </h3>
        {(result.displayName || result.authorName) && (
          <p className={cn(
            'text-sm mt-1',
            isDark ? 'text-gray-400' : 'text-gray-500'
          )}>
            {result.displayName || result.authorName}
          </p>
        )}
        <div className={cn(
          'flex items-center gap-3 text-xs mt-1',
          isDark ? 'text-gray-500' : 'text-gray-400'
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

/**
 * Post Result
 */
const PostResult = memo(({ result, isDark }) => {
  const mediaSrc = result.mediaUrl || result.thumbnailUrl || result.media?.[0]?.url || result.media?.[0]?.thumbnail || null;
  const questionBody = typeof result.question === 'string'
    ? result.question
    : (result.question?.text || result.question?.title);
  const textBody = result.content || result.text || result.body || result.poll?.question || questionBody || result.event?.title || result.audio?.title || result.title || '';
  return (
    <div className="p-4">
      <div className="flex items-center gap-3 mb-3">
        <ProfileAvatar
          src={result.authorPhotoURL || result.authorPhoto || result.photoURL}
          name={result.authorName || result.displayName}
          size={40}
        />
        <div className="min-w-0">
          <p className={cn(
            'font-semibold text-sm truncate',
            isDark ? 'text-white' : 'text-gray-900'
          )}>
            {result.authorName || result.displayName || 'Citizen'}
          </p>
          {(result.authorUsername || result.username) && (
            <p className={cn(
              'text-xs truncate',
              isDark ? 'text-gray-500' : 'text-gray-400'
            )}>
              @{result.authorUsername || result.username}
            </p>
          )}
        </div>
      </div>
      {textBody && (
        <p className={cn(
          'text-sm line-clamp-3',
          isDark ? 'text-gray-300' : 'text-gray-700'
        )}>
          {textBody}
        </p>
      )}
      {mediaSrc && (
        <div className="mt-3 rounded-xl overflow-hidden">
          <LazyImage src={mediaSrc} alt="Post media" className="w-full h-48 object-cover" />
        </div>
      )}
      <div className={cn(
        'flex items-center gap-4 text-xs mt-3',
        isDark ? 'text-gray-500' : 'text-gray-400'
      )}>
        <span>{formatCount(result.likes ?? result.likeCount ?? result.stats?.likes)} likes</span>
        <span>{formatCount(result.comments ?? result.commentCount ?? result.stats?.comments)} comments</span>
        <span>{formatCount(result.shares ?? result.shareCount ?? result.stats?.shares)} shares</span>
      </div>
    </div>
  );
});

PostResult.displayName = 'PostResult';

/**
 * Image Result
 */
const ImageResult = memo(({ result, isDark }) => {
  const imgSrc = result.mediaUrl || result.imageUrl || result.thumbnailUrl || result.media?.[0]?.url || null;
  return (
    <div className="p-4">
      {imgSrc ? (
        <LazyImage
          src={imgSrc}
          alt={result.title || result.content || 'Image'}
          className="w-full rounded-xl object-cover max-h-64"
        />
      ) : (
        <div className={cn(
          'w-full h-48 rounded-xl flex items-center justify-center',
          isDark ? 'bg-white/10' : 'bg-gray-200'
        )}>
          <Image className="w-12 h-12 text-gray-500" />
        </div>
      )}
      {(result.title || result.content) && (
        <p className={cn(
          'text-sm mt-3 font-medium line-clamp-2',
          isDark ? 'text-white' : 'text-gray-900'
        )}>
          {result.title || result.content}
        </p>
      )}
    </div>
  );
});

ImageResult.displayName = 'ImageResult';

/**
 * Default Result (Communities, Events, Live Streams, etc.)
 */
const DefaultResult = memo(({ result, isDark }) => {
  const thumb = result.avatarUrl || result.coverImage || result.coverUrl || result.thumbnailUrl || result.bannerUrl || null;
  const title = result.name || result.title || result.displayName || result.content?.slice(0, 80) || 'Result';
  const subtitle = result.description || result.content || result.location?.displayName || (typeof result.location === 'string' ? result.location : '');
  return (
    <div className="flex items-center gap-4 p-4">
      {thumb && (
        <LazyImage
          src={thumb}
          alt={title}
          className="w-14 h-14 rounded-2xl object-cover shrink-0"
        />
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <h3 className={cn(
            'font-semibold truncate',
            isDark ? 'text-white' : 'text-gray-900'
          )}>
            {title}
          </h3>
          {result.type && (
            <span className={cn(
              'text-[11px] px-2 py-0.5 rounded-full capitalize shrink-0',
              isDark ? 'bg-white/10 text-gray-300' : 'bg-slate-100 text-slate-600'
            )}>
              {result.type}
            </span>
          )}
        </div>
        {subtitle && (
          <p className={cn(
            'text-sm mt-1 line-clamp-2',
            isDark ? 'text-gray-400' : 'text-gray-500'
          )}>
            {subtitle}
          </p>
        )}
        {(result.stats?.memberCount !== undefined || result.stats?.attendeeCount !== undefined || result.viewerCount !== undefined) && (
          <p className={cn('text-xs mt-1', isDark ? 'text-gray-500' : 'text-gray-400')}>
            {result.stats?.memberCount !== undefined
              ? `${formatCount(result.stats.memberCount)} members`
              : result.stats?.attendeeCount !== undefined
                ? `${formatCount(result.stats.attendeeCount)} going`
                : `${formatCount(result.viewerCount)} watching`}
          </p>
        )}
      </div>
    </div>
  );
});

DefaultResult.displayName = 'DefaultResult';

/**
 * Loading State
 */
const LoadingState = memo(({ isDark }) => (
  <div className="space-y-3">
    {[...Array(5)].map((_, i) => (
      <div
        key={i}
        className={cn(
          'rounded-3xl p-4',
          'backdrop-blur-2xl bg-white/8 border border-white/12',
          'animate-pulse'
        )}
      >
        <div className="flex items-center gap-4">
          <div className={cn(
            'w-14 h-14 rounded-full',
            isDark ? 'bg-white/10' : 'bg-gray-200'
          )} />
          <div className="flex-1">
            <div className={cn(
              'h-4 w-32 rounded mb-2',
              isDark ? 'bg-white/10' : 'bg-gray-200'
            )} />
            <div className={cn(
              'h-3 w-24 rounded',
              isDark ? 'bg-white/5' : 'bg-gray-100'
            )} />
          </div>
        </div>
      </div>
    ))}
  </div>
));

LoadingState.displayName = 'LoadingState';

export default SearchResults;
