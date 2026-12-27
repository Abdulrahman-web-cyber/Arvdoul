/**
 * Follow/Unfollow button with loading state and ARVDOUL DNA gradient.
 * 
 * @component
 */

/**
 * @typedef {Object} FollowButtonProps
 * @property {boolean} [isFollowing=false] - Whether currently following
 * @property {boolean} [isFollower=false] - Whether the target already follows the viewer
 * @property {boolean} [requested=false] - Pending follow request (private target)
 * @property {boolean} [loading=false] - Loading state
 * @property {Function} [onFollow] - Follow click handler
 * @property {Function} [onUnfollow] - Unfollow click handler
 * @property {Function} [onCancelRequest] - Withdraw a pending follow request
 * @property {string} [theme='light'] - Current theme
 * @property {'sm'|'md'|'lg'} [size='md'] - Button size
 */

import { memo, useCallback } from "react";
import { cn } from '../../lib/utils';
import { UserPlus, UserCheck, Clock, Loader2 } from 'lucide-react';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';

/**
 * FollowButton Component
 * @type {React.FC<FollowButtonProps>}
 */
const FollowButton = memo(({
  isFollowing = false,
  isFollower = false,
  requested = false,
  loading = false,
  onFollow,
  onUnfollow,
  onCancelRequest,
  theme = 'light',
  size = 'md',
}) => {
  // ARVDOUL DNA Gradient
  const buttonGradient = BRAND_GRADIENT;
  
  // Glow effect for following button
  const glowEffect = `0 0 20px ${brandRgba(0.4)}, 0 0 40px ${brandRgba(0.2)}`;
  
  // Size classes
  const sizeClasses = {
    sm: 'px-3 py-1.5 text-xs gap-1',
    md: 'px-4 py-2.5 text-sm gap-2',
    lg: 'px-6 py-3 text-base gap-2',
  };
  
  const iconSizes = {
    sm: 'w-3 h-3',
    md: 'w-4 h-4',
    lg: 'w-5 h-5',
  };
  
  // Handle click
  const handleClick = useCallback((e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    if (loading) return;

    if (requested) {
      if (onCancelRequest) onCancelRequest(e);
      return;
    }

    if (isFollowing) {
      if (onUnfollow) {
        onUnfollow(e);
      }
    } else {
      if (onFollow) {
        onFollow(e);
      }
    }
  }, [loading, requested, onCancelRequest, isFollowing, onFollow, onUnfollow]);
  
  const actionState = requested ? 'requested' : isFollowing ? 'following' : 'not_following';
  const followLabel = isFollower ? 'Follow Back' : 'Follow';
  const label =
    actionState === 'requested'
      ? 'Requested'
      : actionState === 'following'
      ? 'Following'
      : followLabel;
  const ariaLabel =
    actionState === 'requested'
      ? 'Requested - Click to withdraw request'
      : actionState === 'following'
      ? 'Following - Click to unfollow'
      : followLabel;

  const isBrandFilled = actionState === 'not_following';
  const Icon =
    actionState === 'requested'
      ? Clock
      : actionState === 'following'
      ? UserCheck
      : UserPlus;

  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn(
        'flex items-center justify-center rounded-xl font-semibold touch-manipulation',
        'transition-all duration-200 active:scale-95',
        sizeClasses[size],
        isBrandFilled
          ? cn('text-onmedia shadow-lg', loading ? 'opacity-90 cursor-wait' : 'hover:scale-105 hover:shadow-xl')
          : cn(
              loading ? 'opacity-90 cursor-wait' : '',
              (theme === 'dark' || theme === 'midnight')
                ? 'bg-white/[0.06] text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] border border-white/15 hover:bg-white/[0.10] backdrop-blur'
                : 'bg-arv-surface-inset text-arv-ink-secondary border border-arv-line hover:bg-[var(--arv-surface-pressed)]'
            )
      )}
      style={
        isBrandFilled
          ? {
              background: buttonGradient,
              ...(actionState === 'following' ? { boxShadow: glowEffect } : null),
            }
          : undefined
      }
      aria-busy={loading ? 'true' : undefined}
      aria-label={ariaLabel}
    >
      {loading ? (
        <Loader2 className={cn(iconSizes[size], 'animate-spin')} aria-hidden="true" />
      ) : (
        <Icon className={iconSizes[size]} aria-hidden="true" />
      )}
      <span>{label}</span>
    </button>
  );
});

FollowButton.displayName = 'FollowButton';

export default FollowButton;
