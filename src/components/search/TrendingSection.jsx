// src/components/search/TrendingSection.jsx

import { memo } from "react";
import { motion } from 'framer-motion';
import { TrendingUp, Hash, Users, Eye, MessageCircle, Award, ChevronRight } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn, formatCount } from '../../lib/searchUtils';
import { brandRgba } from '../../design-system/tokens.js';
import { resolveActorName, pickHandle } from '../../services/profileReadModel.js';
import ProfileAvatar from '../profile/ProfileAvatar';

/**
 * Trending Section Component
 */
const TrendingSection = memo(({
  type = 'hashtags',
  title = 'Trending Now',
  items = [],
  loading = false,
  onItemClick,
  vibeRingMap = null,
  onStoryPress = null,
}) => {
  const { isDark, spring } = useTheme();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

  const getIcon = () => {
    switch (type) {
      case 'hashtags': return Hash;
      case 'creators': return Users;
      case 'videos': return Eye;
      case 'posts': return MessageCircle;
      default: return TrendingUp;
    }
  };

  const Icon = getIcon();

  return (
    <div className="mb-6">
      <div className="flex items-center gap-3 mb-4">
        <div className="w-10 h-10 rounded-2xl flex items-center justify-center bg-arvdoul-gradient shadow-sm">
          <Icon className="w-5 h-5 text-white" />
        </div>
        <h2 className={cn(
          'text-xl font-bold',
          isDark ? 'text-white' : 'text-slate-900'
        )}>
          {title}
        </h2>
      </div>

      <motion.div
        initial={motionEnabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={motionEnabled ? spring.card : { duration: 0 }}
        className={cn(
          'rounded-3xl overflow-hidden border',
          blurEnabled && 'backdrop-blur-2xl',
          isDark
            ? blurEnabled ? 'bg-white/[0.06] border-white/12' : 'bg-[#09102E] border-white/12'
            : 'bg-white border-slate-200 shadow-sm'
        )}
        style={isDark ? { boxShadow: `0 20px 56px -18px ${brandRgba(0.16)}` } : undefined}
      >
        {loading ? (
          <LoadingSkeleton type={type} isDark={isDark} />
        ) : items.length === 0 ? (
          <EmptyTrend isDark={isDark} type={type} />
        ) : (
          <div className={cn('divide-y', isDark ? 'divide-white/10' : 'divide-slate-100')}>
            {items.map((item, index) => {
              const creatorId = item?.id || item?.uid || null;
              const ring = creatorId && vibeRingMap instanceof Map ? vibeRingMap.get(creatorId) : null;
              return (
                <TrendingItem
                  key={item.id || item.hashtag || index}
                  item={item}
                  index={index}
                  type={type}
                  onClick={() => onItemClick?.(item)}
                  isDark={isDark}
                  motionEnabled={motionEnabled}
                  vibeRing={ring}
                  onStoryPress={onStoryPress}
                />
              );
            })}
          </div>
        )}
      </motion.div>
    </div>
  );
});

TrendingSection.displayName = 'TrendingSection';

const TrendingItem = memo(({ item, index, type, onClick, isDark, motionEnabled = true, vibeRing = null, onStoryPress = null }) => {
  const isTopThree = index < 3;

  return (
    <motion.div
      role="button"
      tabIndex={0}
      initial={motionEnabled ? { opacity: 0, x: -12 } : false}
      animate={{ opacity: 1, x: 0 }}
      transition={motionEnabled ? { delay: index * 0.04 } : { duration: 0 }}
      whileHover={motionEnabled ? { x: 4 } : undefined}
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
        'w-full min-h-[56px] flex items-center gap-4 p-4 text-left cursor-pointer',
        'transition-colors duration-150',
        isDark ? 'hover:bg-white/[0.05]' : 'hover:bg-slate-50',
        'focus:outline-none focus:ring-2 focus:ring-arvdoul-purple/50'
      )}
    >
      <div className={cn(
        'w-8 h-8 rounded-full flex items-center justify-center shrink-0',
        'font-bold text-sm tabular-nums',
        isTopThree
          ? 'bg-arvdoul-gradient text-white shadow-sm'
          : isDark ? 'bg-white/10 text-slate-300' : 'bg-slate-100 text-slate-600'
      )}>
        {index + 1}
      </div>

      {type === 'creators' ? (
        <CreatorContent item={item} isDark={isDark} vibeRing={vibeRing} onStoryPress={onStoryPress} onPress={onClick} />
      ) : type === 'hashtags' ? (
        <HashtagContent item={item} isDark={isDark} />
      ) : (
        <DefaultContent item={item} type={type} isDark={isDark} />
      )}

      <ChevronRight
        className={cn('w-5 h-5 ml-auto flex-shrink-0', isDark ? 'text-slate-500' : 'text-slate-400')}
        aria-hidden="true"
      />
    </motion.div>
  );
});

TrendingItem.displayName = 'TrendingItem';

const CreatorContent = memo(({ item, isDark, vibeRing = null, onStoryPress = null, onPress = null }) => {
  const creatorId = item.id || item.uid || '';
  const displayName = resolveActorName([item.displayName, item.name, item.username], creatorId);
  const handle = pickHandle([item.username, item.handle]);
  const hasStory = Boolean(vibeRing?.hasStory);
  return (
    <div className="flex items-center gap-3 flex-1 min-w-0">
      <ProfileAvatar
        src={item.photoURL || item.avatar}
        name={displayName}
        userId={creatorId}
        size={48}
        hasStory={hasStory}
        hasUnseen={Boolean(vibeRing?.hasUnseen)}
        onStoryPress={hasStory && onStoryPress && creatorId ? () => onStoryPress(creatorId) : undefined}
        onPress={onPress}
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className={cn(
            'font-semibold truncate',
            isDark ? 'text-white' : 'text-slate-900'
          )}>
            {displayName}
          </span>
          {item.isVerified && (
            <Award className="w-4 h-4 text-blue-400 flex-shrink-0" />
          )}
        </div>
        <div className={cn(
          'flex items-center gap-2 text-xs',
          isDark ? 'text-slate-400' : 'text-slate-500'
        )}>
          {handle && <span>@{handle}</span>}
          {handle && <span>•</span>}
          <span className="tabular-nums">{formatCount(item.followers ?? item.followerCount)} followers</span>
        </div>
      </div>
    </div>
  );
});

CreatorContent.displayName = 'CreatorContent';

const HashtagContent = memo(({ item, isDark }) => (
  <div className="flex-1 min-w-0">
    <div className="flex items-center gap-2">
      <Hash className="w-4 h-4 text-arvdoul-purple shrink-0" />
      <span className={cn(
        'font-semibold truncate',
        isDark ? 'text-white' : 'text-slate-900'
      )}>
        #{String(item.hashtag || item.value || item.label || item.name || '').replace(/^#/, '')}
      </span>
    </div>
    <div className={cn(
      'text-xs mt-0.5 tabular-nums',
      isDark ? 'text-slate-400' : 'text-slate-500'
    )}>
      {formatCount(item.count ?? item.postCount)} posts
    </div>
  </div>
));

HashtagContent.displayName = 'HashtagContent';

const DefaultContent = memo(({ item, type, isDark }) => (
  <div className="flex-1 min-w-0">
    <div className={cn(
      'font-semibold truncate',
      isDark ? 'text-white' : 'text-slate-900'
    )}>
      {item.title || item.name}
    </div>
    <div className={cn(
      'text-xs mt-0.5 flex items-center gap-2 tabular-nums',
      isDark ? 'text-slate-400' : 'text-slate-500'
    )}>
      {type === 'videos' && (
        <>
          <Eye className="w-3 h-3" />
          <span>{formatCount(item.views ?? item.viewCount)} views</span>
        </>
      )}
      {type === 'posts' && (
        <>
          <MessageCircle className="w-3 h-3" />
          <span>{formatCount(item.comments ?? item.commentCount)} comments</span>
        </>
      )}
    </div>
  </div>
));

DefaultContent.displayName = 'DefaultContent';

const LoadingSkeleton = memo(({ type, isDark }) => (
  <div className="p-4 space-y-4">
    {[...Array(5)].map((_, i) => (
      <div key={i} className="flex items-center gap-4 animate-pulse">
        <div className={cn(
          'w-8 h-8 rounded-full',
          isDark ? 'bg-white/10' : 'bg-slate-200'
        )} />
        {type === 'creators' ? (
          <>
            <div className={cn(
              'w-12 h-12 rounded-full',
              isDark ? 'bg-white/10' : 'bg-slate-200'
            )} />
            <div className="flex-1">
              <div className={cn(
                'h-4 w-32 rounded',
                isDark ? 'bg-white/10' : 'bg-slate-200'
              )} />
              <div className={cn(
                'h-3 w-24 rounded mt-2',
                isDark ? 'bg-white/5' : 'bg-slate-100'
              )} />
            </div>
          </>
        ) : (
          <div className="flex-1">
            <div className={cn(
              'h-4 w-40 rounded',
              isDark ? 'bg-white/10' : 'bg-slate-200'
            )} />
            <div className={cn(
              'h-3 w-24 rounded mt-2',
              isDark ? 'bg-white/5' : 'bg-slate-100'
            )} />
          </div>
        )}
      </div>
    ))}
  </div>
));

LoadingSkeleton.displayName = 'LoadingSkeleton';

const EmptyTrend = memo(({ isDark, type }) => (
  <div className={cn(
    'p-8 text-center',
    isDark ? 'text-slate-400' : 'text-slate-500'
  )}>
    <TrendingUp className="w-10 h-10 mx-auto mb-3 opacity-45" />
    <p className="text-sm font-medium">No trending {type} right now</p>
  </div>
));

EmptyTrend.displayName = 'EmptyTrend';

export default TrendingSection;
