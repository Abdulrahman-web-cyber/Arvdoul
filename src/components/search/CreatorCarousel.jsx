// src/components/search/CreatorCarousel.jsx

import { memo, useCallback, useRef } from "react";
import { motion } from 'framer-motion';
import { CheckCircle2, Users, Loader2, ChevronLeft, ChevronRight, UserPlus, UserCheck, Clock, MapPin } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn, formatCount } from '../../lib/searchUtils';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import { pickHandle, resolveActorName, resolveVerifiedFlag } from '../../services/profileReadModel.js';
import ProfileAvatar from '../profile/ProfileAvatar';

/**
 * Creator Carousel Component — Horizontal Discovery Rail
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
    scrollRef.current?.scrollBy({ left: -240, behavior: 'smooth' });
  }, []);

  const scrollRight = useCallback(() => {
    scrollRef.current?.scrollBy({ left: 240, behavior: 'smooth' });
  }, []);

  return (
    <section aria-label={title} className="mb-6">
      <div className="flex items-center justify-between mb-3 px-0.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center text-white shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            <Users className="w-4 h-4" aria-hidden="true" />
          </div>
          <h2 className={cn(
            'text-base sm:text-lg font-bold tracking-tight truncate',
            isDark ? 'text-white' : 'text-slate-900'
          )}>
            {title}
          </h2>
        </div>

        <div className="flex gap-1.5 shrink-0">
          <ArrowButton direction="left" onClick={scrollLeft} isDark={isDark} blurEnabled={blurEnabled} />
          <ArrowButton direction="right" onClick={scrollRight} isDark={isDark} blurEnabled={blurEnabled} />
        </div>
      </div>

      <div
        ref={scrollRef}
        className="flex gap-3.5 overflow-x-auto snap-x snap-mandatory scrollbar-hide pb-2"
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
    </section>
  );
});

CreatorCarousel.displayName = 'CreatorCarousel';

const ArrowButton = memo(({ direction, onClick, isDark, blurEnabled }) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center border transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
      blurEnabled && isDark && 'backdrop-blur-md',
      isDark
        ? 'border-white/12 bg-white/[0.06] hover:bg-white/[0.12] text-white'
        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-sm'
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
  const isVerified = resolveVerifiedFlag(creator);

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
      initial={motionEnabled ? { opacity: 0, y: 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={motionEnabled ? { delay: Math.min(index, 8) * 0.03 } : { duration: 0 }}
      whileHover={motionEnabled ? { y: -2 } : undefined}
      whileTap={motionEnabled ? { scale: 0.99 } : undefined}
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
        'flex-shrink-0 w-[198px] sm:w-[210px] rounded-2xl overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
        blurEnabled && 'backdrop-blur-2xl',
        'border snap-start cursor-pointer transition-all duration-200',
        isDark
          ? blurEnabled ? 'bg-white/[0.05] border-white/10 hover:border-white/20' : 'bg-[#080F2D] border-white/10'
          : 'bg-white border-slate-200/90 shadow-sm hover:shadow-md'
      )}
      style={isDark ? { boxShadow: `0 18px 44px -20px ${brandRgba(0.2)}` } : undefined}
    >
      <div className="h-full flex flex-col p-4">
        <div className="flex justify-center mb-3">
          <ProfileAvatar
            src={creator.photoURL || creator.avatar}
            name={displayName}
            userId={creatorId}
            size={68}
            isVerified={isVerified}
            hasStory={hasStory}
            hasUnseen={Boolean(vibeRing?.hasUnseen)}
            onStoryPress={hasStory && onStoryPress && creatorId ? () => onStoryPress(creatorId) : undefined}
            onPress={handleClick}
          />
        </div>

        <div className="flex-1 text-center min-w-0">
          <div className="flex items-center justify-center gap-1 mb-0.5">
            <h3 className={cn(
              'font-bold text-sm truncate max-w-full',
              isDark ? 'text-white' : 'text-slate-900'
            )}>
              {displayName}
            </h3>
            {isVerified && (
              <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" aria-label="Verified" />
            )}
          </div>

          <p className={cn(
            'text-xs mb-1.5 truncate min-h-[16px]',
            isDark ? 'text-slate-400' : 'text-slate-500'
          )}>
            {handle ? `@${handle}` : (creator.creatorCategory || creator.profession || '')}
          </p>

          <div className={cn(
            'flex items-center justify-center gap-1.5 text-xs tabular-nums mb-3',
            isDark ? 'text-slate-400' : 'text-slate-500'
          )}>
            <span>{formatCount(creator.followers ?? creator.followerCount)} followers</span>
            {creator.location && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-0.5 truncate max-w-[82px]">
                  <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{creator.location}</span>
                </span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={isFollowBusy}
          onClick={handleFollow}
          aria-label={`${followLabel} ${displayName || 'creator'}`}
          className={cn(
            'w-full min-h-[44px] py-2 px-3 rounded-xl font-semibold text-xs whitespace-nowrap flex items-center justify-center gap-1.5 disabled:opacity-60',
            'transition-all duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            creator.isFollowing || isRequested
              ? isDark
                ? 'bg-white/[0.09] border border-white/15 text-white hover:bg-white/15'
                : 'bg-slate-100 border border-slate-200 text-slate-900 hover:bg-slate-200'
              : 'text-white hover:brightness-105'
          )}
          style={
            !creator.isFollowing && !isRequested
              ? { background: BRAND_GRADIENT, boxShadow: `0 8px 18px -6px ${brandRgba(0.45)}` }
              : undefined
          }
        >
          {isFollowBusy ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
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
  <div className="flex gap-3.5">
    {[...Array(4)].map((_, i) => (
      <div
        key={i}
        className={cn(
          'flex-shrink-0 w-[198px] sm:w-[210px] h-[238px] rounded-2xl border animate-pulse',
          blurEnabled && 'backdrop-blur-2xl',
          isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-slate-200'
        )}
      >
        <div className="h-full flex flex-col p-4 items-center">
          <div className={cn('w-[68px] h-[68px] rounded-full mb-3', isDark ? 'bg-white/10' : 'bg-slate-200')} />
          <div className={cn('h-3.5 w-24 rounded mb-2', isDark ? 'bg-white/10' : 'bg-slate-200')} />
          <div className={cn('h-3 w-16 rounded mb-2', isDark ? 'bg-white/5' : 'bg-slate-100')} />
          <div className={cn('h-3 w-20 rounded mb-3', isDark ? 'bg-white/5' : 'bg-slate-100')} />
          <div className={cn('w-full h-11 rounded-xl mt-auto', isDark ? 'bg-white/10' : 'bg-slate-200')} />
        </div>
      </div>
    ))}
  </div>
));

LoadingSkeleton.displayName = 'LoadingSkeleton';

const EmptyCarousel = memo(({ isDark, blurEnabled }) => (
  <div className={cn(
    'w-full py-10 text-center rounded-2xl border',
    blurEnabled && 'backdrop-blur-2xl',
    isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-slate-200 shadow-sm'
  )}>
    <Users className={cn('w-10 h-10 mx-auto mb-2.5 opacity-55', isDark ? 'text-slate-400' : 'text-slate-500')} aria-hidden="true" />
    <p className={cn('text-sm font-medium', isDark ? 'text-slate-400' : 'text-slate-500')}>
      No creators to recommend right now
    </p>
  </div>
));

EmptyCarousel.displayName = 'EmptyCarousel';

export default CreatorCarousel;
