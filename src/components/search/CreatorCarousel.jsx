// src/components/search/CreatorCarousel.jsx

import { memo, useCallback, useRef } from "react";
import { motion } from 'framer-motion';
import { Award, Users, Loader2, ChevronLeft, ChevronRight, UserPlus, UserCheck, Clock } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn, formatCount } from '../../lib/searchUtils';
import { brandRgba } from '../../design-system/tokens.js';
import { pickHandle, resolveActorName } from '../../services/profileReadModel.js';
import ProfileAvatar from '../profile/ProfileAvatar';

/**
 * Creator Carousel Component
 */
const CreatorCarousel = memo(({
  creators = [],
  onFollow,
  onCreatorClick,
  loading = false,
  title = 'Recommended Creators',
  followBusyIds = null,
  vibeRingMap = null,
  onStoryPress = null,
}) => {
  const { isDark } = useTheme();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const scrollRef = useRef(null);

  const scrollLeft = useCallback(() => {
    scrollRef.current?.scrollBy({ left: -220, behavior: 'smooth' });
  }, []);

  const scrollRight = useCallback(() => {
    scrollRef.current?.scrollBy({ left: 220, behavior: 'smooth' });
  }, []);

  return (
    <div className="mb-6">
      <div className="flex items-center justify-between mb-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl flex items-center justify-center bg-arvdoul-gradient shadow-sm">
            <Users className="w-5 h-5 text-white" />
          </div>
          <h2 className={cn(
            'text-xl font-bold',
            isDark ? 'text-white' : 'text-slate-900'
          )}>
            {title}
          </h2>
        </div>

        <div className="flex gap-2">
          <ArrowButton direction="left" onClick={scrollLeft} isDark={isDark} blurEnabled={blurEnabled} />
          <ArrowButton direction="right" onClick={scrollRight} isDark={isDark} blurEnabled={blurEnabled} />
        </div>
      </div>

      <div
        ref={scrollRef}
        className="flex gap-4 overflow-x-auto snap-x snap-mandatory scrollbar-hide pb-1"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {loading ? (
          <LoadingSkeleton isDark={isDark} blurEnabled={blurEnabled} />
        ) : creators.length === 0 ? (
          <EmptyCarousel isDark={isDark} blurEnabled={blurEnabled} />
        ) : (
          creators.map((creator, index) => {
            const cid = creator.id || creator.uid;
            const isFollowBusy = Boolean(followBusyIds && typeof followBusyIds.has === 'function' && cid && followBusyIds.has(cid));
            const ring = cid && vibeRingMap instanceof Map ? vibeRingMap.get(cid) : null;
            return (
              <CreatorCard
                key={cid || index}
                creator={creator}
                index={index}
                onFollow={onFollow}
                onClick={onCreatorClick}
                isDark={isDark}
                blurEnabled={blurEnabled}
                motionEnabled={motionEnabled}
                isFollowBusy={isFollowBusy}
                vibeRing={ring}
                onStoryPress={onStoryPress}
              />
            );
          })
        )}
      </div>
    </div>
  );
});

CreatorCarousel.displayName = 'CreatorCarousel';

const ArrowButton = memo(({ direction, onClick, isDark, blurEnabled }) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      'min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center border shadow-sm transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
      blurEnabled && isDark && 'backdrop-blur-md',
      isDark ? 'border-white/15 bg-white/10 hover:bg-white/20 text-white' : 'border-slate-200 bg-white hover:bg-slate-100 text-slate-700'
    )}
    aria-label={`Scroll ${direction}`}
  >
    {direction === 'left' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
  </button>
));

ArrowButton.displayName = 'ArrowButton';

const CreatorCard = memo(({
  creator,
  index,
  onFollow,
  onClick,
  isDark,
  blurEnabled = true,
  motionEnabled = true,
  isFollowBusy = false,
  vibeRing = null,
  onStoryPress = null,
}) => {
  const creatorId = creator.id || creator.uid;
  const displayName = resolveActorName([creator.displayName, creator.name, creator.username], creatorId);
  const handle = pickHandle([creator.username, creator.handle]);

  const handleFollow = useCallback((e) => {
    e.stopPropagation();
    if (isFollowBusy) return;
    onFollow?.(creatorId);
  }, [onFollow, creatorId, isFollowBusy]);

  const handleClick = useCallback(() => {
    onClick?.(creator);
  }, [onClick, creator]);

  const hasStory = Boolean(vibeRing?.hasStory);
  const isRequested = creator.requestStatus === 'pending';
  const isFollowBack = Boolean(!creator.isFollowing && !isRequested && creator.isFollower);
  const followLabel = creator.isFollowing
    ? 'Following'
    : isRequested
      ? 'Requested'
      : isFollowBack
        ? 'Follow back'
        : 'Follow';

  return (
    <motion.div
      role="button"
      tabIndex={0}
      initial={motionEnabled ? { opacity: 0, y: 14 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={motionEnabled ? { delay: index * 0.04 } : { duration: 0 }}
      whileHover={motionEnabled ? { y: -4 } : undefined}
      whileTap={motionEnabled ? { scale: 0.98 } : undefined}
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button, a')) return;
        handleClick();
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !(e.target instanceof Element && e.target.closest('button, a'))) {
          e.preventDefault();
          handleClick();
        }
      }}
      className={cn(
        'flex-shrink-0 w-[192px] h-[252px] rounded-3xl overflow-hidden focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
        blurEnabled && 'backdrop-blur-2xl',
        'border snap-start cursor-pointer transition-shadow duration-300',
        isDark
          ? blurEnabled ? 'bg-white/[0.06] border-white/12' : 'bg-[#09102E] border-white/12'
          : 'bg-white border-slate-200 shadow-sm hover:shadow-md'
      )}
      style={isDark ? { boxShadow: `0 20px 56px -18px ${brandRgba(0.16)}` } : undefined}
    >
      <div className="h-full flex flex-col p-4">
        <div className="flex justify-center mb-3">
          <ProfileAvatar
            src={creator.photoURL || creator.avatar}
            name={displayName}
            userId={creatorId}
            size={72}
            isVerified={creator.isVerified}
            hasStory={hasStory}
            hasUnseen={Boolean(vibeRing?.hasUnseen)}
            onStoryPress={hasStory && onStoryPress && creatorId ? () => onStoryPress(creatorId) : undefined}
            onPress={handleClick}
          />
        </div>

        <div className="flex-1 text-center min-w-0">
          <div className="flex items-center justify-center gap-1.5 mb-1">
            <h3 className={cn(
              'font-bold text-base truncate max-w-full',
              isDark ? 'text-white' : 'text-slate-900'
            )}>
              {displayName}
            </h3>
            {creator.isVerified && (
              <Award className="w-4 h-4 text-blue-400 flex-shrink-0" />
            )}
          </div>

          {handle ? (
            <p className={cn(
              'text-xs mb-2 truncate',
              isDark ? 'text-slate-400' : 'text-slate-500'
            )}>
              @{handle}
            </p>
          ) : creator.creatorCategory ? (
            <p className={cn(
              'text-xs mb-2 truncate',
              isDark ? 'text-slate-400' : 'text-slate-500'
            )}>
              {creator.creatorCategory}
            </p>
          ) : (
            <div className="h-4 mb-2" aria-hidden="true" />
          )}

          <p className={cn(
            'text-xs tabular-nums',
            isDark ? 'text-slate-400' : 'text-slate-500'
          )}>
            {formatCount(creator.followers ?? creator.followerCount)} followers
          </p>
        </div>

        <button
          type="button"
          disabled={isFollowBusy}
          onClick={handleFollow}
          aria-label={`${followLabel} ${displayName || 'creator'}`}
          className={cn(
            'w-full min-h-[44px] py-2 px-3 rounded-full font-semibold text-sm whitespace-nowrap flex items-center justify-center gap-1.5 disabled:opacity-60',
            'transition-all duration-200 cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
            creator.isFollowing || isRequested
              ? isDark
                ? 'bg-white/10 border border-white/20 text-white hover:bg-white/15'
                : 'bg-slate-100 border border-slate-300 text-slate-900 hover:bg-slate-200'
              : 'bg-arvdoul-gradient text-white hover:brightness-105'
          )}
          style={
            !creator.isFollowing && !isRequested
              ? { boxShadow: `0 8px 18px -6px ${brandRgba(0.45)}` }
              : undefined
          }
        >
          {isFollowBusy ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : creator.isFollowing ? (
            <>
              <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Following</span>
            </>
          ) : isRequested ? (
            <>
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Requested</span>
            </>
          ) : (
            <>
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{followLabel}</span>
            </>
          )}
        </button>
      </div>
    </motion.div>
  );
});

CreatorCard.displayName = 'CreatorCard';

const LoadingSkeleton = memo(({ isDark, blurEnabled }) => (
  <div className="flex gap-4">
    {[...Array(4)].map((_, i) => (
      <div
        key={i}
        className={cn(
          'flex-shrink-0 w-[192px] h-[252px] rounded-3xl border animate-pulse',
          blurEnabled && 'backdrop-blur-2xl',
          isDark ? 'bg-white/[0.06] border-white/12' : 'bg-white border-slate-200'
        )}
      >
        <div className="h-full flex flex-col p-4 items-center">
          <div className={cn('w-[72px] h-[72px] rounded-full mb-3', isDark ? 'bg-white/10' : 'bg-slate-200')} />
          <div className={cn('h-4 w-24 rounded mb-2', isDark ? 'bg-white/10' : 'bg-slate-200')} />
          <div className={cn('h-3 w-16 rounded mb-2', isDark ? 'bg-white/5' : 'bg-slate-100')} />
          <div className={cn('h-3 w-20 rounded mt-2', isDark ? 'bg-white/5' : 'bg-slate-100')} />
          <div className={cn('w-full h-10 rounded-full mt-auto', isDark ? 'bg-white/10' : 'bg-slate-200')} />
        </div>
      </div>
    ))}
  </div>
));

LoadingSkeleton.displayName = 'LoadingSkeleton';

const EmptyCarousel = memo(({ isDark, blurEnabled }) => (
  <div className={cn(
    'w-full py-12 text-center rounded-3xl border',
    blurEnabled && 'backdrop-blur-2xl',
    isDark ? 'bg-white/[0.06] border-white/12' : 'bg-white border-slate-200 shadow-sm'
  )}>
    <Users className={cn('w-12 h-12 mx-auto mb-3', isDark ? 'text-slate-500' : 'text-slate-400')} />
    <p className={cn('text-sm font-medium', isDark ? 'text-slate-400' : 'text-slate-500')}>
      No creators to recommend right now
    </p>
  </div>
));

EmptyCarousel.displayName = 'EmptyCarousel';

export default CreatorCarousel;
