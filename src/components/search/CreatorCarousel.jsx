// src/components/search/CreatorCarousel.jsx

import { memo, useCallback, useRef } from "react";
import { motion } from 'framer-motion';
import { CheckCircle2, Users, Loader2, ChevronLeft, ChevronRight, UserPlus, UserCheck, Clock, MapPin } from 'lucide-react';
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
            className="w-8 h-8 rounded-xl flex items-center justify-center text-onmedia shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            <Users className="w-4 h-4" aria-hidden="true" />
          </div>
          <h2 className={cn(
            'text-base sm:text-lg font-bold tracking-tight truncate text-arv-ink'
          )}>
            {title}
          </h2>
        </div>

        <div className="flex gap-1.5 shrink-0">
          <ArrowButton direction="left" onClick={scrollLeft} blurEnabled={blurEnabled} />
          <ArrowButton direction="right" onClick={scrollRight} blurEnabled={blurEnabled} />
        </div>
      </div>

      <div
        ref={scrollRef}
        className="flex gap-3.5 overflow-x-auto snap-x snap-mandatory scrollbar-hide pb-2"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {loading ? (
          <LoadingSkeleton />
        ) : creators.length === 0 ? (
          <EmptyCarousel />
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

const ArrowButton = memo(({ direction, onClick, blurEnabled }) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center border border-arv-line bg-arv-surface-raised text-arv-ink transition-colors hover:bg-[var(--arv-surface-hover)] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
      blurEnabled && 'backdrop-blur'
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
      className="arv-glass-c flex-shrink-0 w-[198px] sm:w-[210px] rounded-2xl overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple snap-start cursor-pointer transition-all duration-200 hover:border-arvdoul-purple/40"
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
              'font-bold text-sm truncate max-w-full text-arv-ink'
            )}>
              {displayName}
            </h3>
            {isVerified && (
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] flex-shrink-0" aria-label="Verified" />
            )}
          </div>

          <p className={cn(
            'text-xs mb-1.5 truncate min-h-[16px] text-arv-ink-muted'
          )}>
            {handle ? `@${handle}` : (creator.creatorCategory || creator.profession || '')}
          </p>

          <div className={cn(
            'flex items-center justify-center gap-1.5 text-xs tabular-nums mb-3 text-arv-ink-muted'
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
              ? 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
              : 'text-onmedia hover:brightness-105'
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

const LoadingSkeleton = memo(() => (
  <div className="flex gap-3.5">
    {[...Array(4)].map((_, i) => (
      <div
        key={i}
        className="arv-glass-c flex-shrink-0 w-[198px] sm:w-[210px] h-[238px] rounded-2xl animate-pulse"
      >
        <div className="h-full flex flex-col p-4 items-center">
          <div className="w-[68px] h-[68px] rounded-full mb-3 bg-arv-surface-inset" />
          <div className="h-3.5 w-24 rounded mb-2 bg-arv-surface-inset" />
          <div className="h-3 w-16 rounded mb-2 bg-arv-surface-inset" />
          <div className="h-3 w-20 rounded mb-3 bg-arv-surface-inset" />
          <div className="w-full h-11 rounded-xl mt-auto bg-arv-surface-inset" />
        </div>
      </div>
    ))}
  </div>
));

LoadingSkeleton.displayName = 'LoadingSkeleton';

const EmptyCarousel = memo(() => (
  <div className="arv-glass-c w-full py-10 text-center rounded-2xl">
    <Users className="w-10 h-10 mx-auto mb-2.5 opacity-55 text-arv-ink-muted" aria-hidden="true" />
    <p className="text-sm font-medium text-arv-ink-secondary">
      No creators to recommend right now
    </p>
  </div>
));

EmptyCarousel.displayName = 'EmptyCarousel';

export default CreatorCarousel;
