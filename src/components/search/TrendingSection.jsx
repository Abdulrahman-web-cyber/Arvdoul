// src/components/search/TrendingSection.jsx

import { memo } from "react";
import { motion } from 'framer-motion';
import { TrendingUp, Hash, Users, Eye, MessageCircle, CheckCircle2, ChevronRight } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn, formatCount } from '../../lib/searchUtils';
import { BRAND_GRADIENT, brandRgba, tokens } from '../../design-system/tokens.js';
import { resolveActorName, pickHandle, resolveVerifiedFlag } from '../../services/profileReadModel.js';
import ProfileAvatar from '../profile/ProfileAvatar';

/**
 * Trending Section Component — Editorial Ranked Index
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
  const { motionEnabled } = useAdaptiveMaterial();

  const Icon =
    type === 'creators'
      ? Users
      : type === 'videos'
        ? Eye
        : type === 'posts'
          ? MessageCircle
          : TrendingUp;

  return (
    <section aria-label={title} className="mb-6">
      <div className="flex items-center justify-between gap-3 mb-3 px-0.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center text-onmedia shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            <Icon className="w-4 h-4" aria-hidden="true" />
          </div>
          <h2 className={cn(
            'text-base sm:text-lg font-bold tracking-tight truncate text-arv-ink'
          )}>
            {title}
          </h2>
        </div>
        {!loading && items.length > 0 && (
          <span className={cn(
            'text-xs font-medium tabular-nums shrink-0 text-arv-ink-muted'
          )}>
            Top {items.length}
          </span>
        )}
      </div>

      <motion.div
        initial={motionEnabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={motionEnabled ? spring.card : { duration: 0 }}
        className="arv-glass-c rounded-2xl overflow-hidden"
        style={isDark ? { boxShadow: `0 20px 56px -22px ${brandRgba(0.18)}` } : undefined}
      >
        {loading ? (
          <LoadingSkeleton type={type} />
        ) : items.length === 0 ? (
          <EmptyTrend type={type} />
        ) : (
          <div className={cn(
            'grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 divide-[var(--arv-border-subtle)]'
          )}>
            {items.map((item, index) => {
              const creatorId = item?.id || item?.uid || null;
              const ring = creatorId && vibeRingMap instanceof Map ? vibeRingMap.get(creatorId) : null;
              return (
                <TrendingItem
                  key={item.id || item.hashtag || item.value || index}
                  item={item}
                  index={index}
                  type={type}
                  onClick={() => onItemClick?.(item)}
                  motionEnabled={motionEnabled}
                  vibeRing={ring}
                  onStoryPress={onStoryPress}
                />
              );
            })}
          </div>
        )}
      </motion.div>
    </section>
  );
});

TrendingSection.displayName = 'TrendingSection';

const TrendingItem = memo(({
  item,
  index,
  type,
  onClick,
  motionEnabled = true,
  vibeRing = null,
  onStoryPress = null,
}) => {
  const isTopThree = index < 3;
  const rankLabel = String(index + 1).padStart(2, '0');

  return (
    <motion.div
      role="button"
      tabIndex={0}
      initial={motionEnabled ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={motionEnabled ? { delay: Math.min(index, 8) * 0.03 } : { duration: 0 }}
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
        'w-full min-h-[60px] flex items-center gap-3.5 px-4 py-3 text-left cursor-pointer',
        'transition-colors duration-150 md:border-b hover:bg-[var(--arv-surface-hover)] md:border-arv-line md:odd:border-r',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple/60'
      )}
    >
      <span
        className={cn(
          'w-7 text-sm font-bold tabular-nums shrink-0 text-center',
          isTopThree
            ? 'text-[var(--arv-brand-indigo)] dark:text-[var(--arv-brand-soft-violet)]'
            : 'text-arv-ink-muted'
        )}
      >
        {rankLabel}
      </span>

      {type === 'creators' ? (
        <CreatorContent item={item} vibeRing={vibeRing} onStoryPress={onStoryPress} onPress={onClick} />
      ) : type === 'hashtags' ? (
        <HashtagContent item={item} />
      ) : (
        <DefaultContent item={item} type={type} />
      )}

      <ChevronRight
        className="w-4 h-4 ml-auto shrink-0 opacity-60 text-arv-ink-muted"
        aria-hidden="true"
      />
    </motion.div>
  );
});

TrendingItem.displayName = 'TrendingItem';

const CreatorContent = memo(({ item, vibeRing = null, onStoryPress = null, onPress = null }) => {
  const creatorId = item.id || item.uid || '';
  const displayName = resolveActorName([item.displayName, item.name, item.username], creatorId);
  const handle = pickHandle([item.username, item.handle]);
  const hasStory = Boolean(vibeRing?.hasStory);
  const isVerified = resolveVerifiedFlag(item);
  return (
    <div className="flex items-center gap-3 flex-1 min-w-0">
      <ProfileAvatar
        src={item.photoURL || item.avatar}
        name={displayName}
        userId={creatorId}
        size={44}
        hasStory={hasStory}
        hasUnseen={Boolean(vibeRing?.hasUnseen)}
        onStoryPress={hasStory && onStoryPress && creatorId ? () => onStoryPress(creatorId) : undefined}
        onPress={onPress}
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className={cn(
            'font-semibold text-sm truncate text-arv-ink'
          )}>
            {displayName}
          </span>
          {isVerified && (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-label="Verified" />
          )}
        </div>
        <div className={cn(
          'flex items-center gap-1.5 text-xs truncate text-arv-ink-muted'
        )}>
          {handle && <span className="truncate">@{handle}</span>}
          {handle && <span aria-hidden="true">·</span>}
          <span className="tabular-nums shrink-0">{formatCount(item.followers ?? item.followerCount)} followers</span>
        </div>
      </div>
    </div>
  );
});

CreatorContent.displayName = 'CreatorContent';

const HashtagContent = memo(({ item }) => {
  const rawTag = String(item.hashtag || item.value || item.label || item.name || '').replace(/^#/, '');
  return (
    <div className="flex-1 min-w-0">
      <div className="flex items-center gap-1.5">
        <Hash className="w-3.5 h-3.5 shrink-0" style={{ color: tokens.color.brand.violet }} aria-hidden="true" />
        <span className={cn(
          'font-semibold text-sm truncate text-arv-ink'
        )}>
          {rawTag}
        </span>
      </div>
      <div className={cn(
        'text-xs mt-0.5 tabular-nums text-arv-ink-muted'
      )}>
        {formatCount(item.count ?? item.postCount)} public posts
      </div>
    </div>
  );
});

HashtagContent.displayName = 'HashtagContent';

const DefaultContent = memo(({ item, type }) => (
  <div className="flex-1 min-w-0">
    <div className={cn(
      'font-semibold text-sm truncate text-arv-ink'
    )}>
      {item.title || item.name}
    </div>
    <div className={cn(
      'text-xs mt-0.5 flex items-center gap-1.5 tabular-nums text-arv-ink-muted'
    )}>
      {type === 'videos' && <span>{formatCount(item.views ?? item.viewCount)} views</span>}
      {type === 'posts' && <span>{formatCount(item.comments ?? item.commentCount)} comments</span>}
    </div>
  </div>
));

DefaultContent.displayName = 'DefaultContent';

const LoadingSkeleton = memo(({ type }) => (
  <div className="grid grid-cols-1 md:grid-cols-2">
    {[...Array(6)].map((_, i) => (
      <div
        key={i}
        className={cn(
          'flex items-center gap-3.5 px-4 py-3.5 animate-pulse border-b border-arv-line md:odd:border-r'
        )}
      >
        <div className="w-6 h-4 rounded bg-arv-surface-inset" />
        {type === 'creators' && (
          <div className="w-10 h-10 rounded-full shrink-0 bg-arv-surface-inset" />
        )}
        <div className="flex-1 space-y-1.5">
          <div className="h-3.5 w-32 rounded bg-arv-surface-inset" />
          <div className="h-3 w-20 rounded bg-arv-surface-inset" />
        </div>
      </div>
    ))}
  </div>
));

LoadingSkeleton.displayName = 'LoadingSkeleton';

const EmptyTrend = memo(({ type }) => (
  <div className="p-8 text-center text-arv-ink-secondary">
    <TrendingUp className="w-9 h-9 mx-auto mb-2.5 opacity-45" aria-hidden="true" />
    <p className="text-sm font-medium">No trending {type} right now</p>
  </div>
));

EmptyTrend.displayName = 'EmptyTrend';

export default TrendingSection;
