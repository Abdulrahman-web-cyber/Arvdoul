/**
 * Displays user avatar with ARVDOUL DNA gradient ring, level badge, and upload functionality.
 * 
 * @component
 */

/**
 * @typedef {Object} ProfileAvatarProps
 * @property {string} [src] - Avatar image URL
 * @property {string} [name] - User display name for initials
 * @property {number} [size=120] - Avatar size in pixels
 * @property {number} [level] - User level
 * @property {boolean} [isVerified] - Show the verified badge
 * @property {Function} [onPress] - Click handler
 * @property {boolean} [isOwner=false] - Whether viewing own profile
 * @property {string} [theme='light'] - Current theme
 */

import { memo, useCallback, useState, useMemo } from "react";
import PropTypes from 'prop-types';
import { BadgeCheck } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getSafeAvatarUrl, generateDefaultAvatarSvg } from '../../utils/avatarUtils.js';
import { BRAND_GRADIENT, tokens } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';

/**
 * ProfileAvatar Component
 * @type {React.FC<ProfileAvatarProps>}
 */
const ProfileAvatar = memo(({
  src,
  name,
  userId = '',
  size = 120,
  level,
  isVerified = false,
  onPress,
  onStoryPress,
  isOwner = false,
  hasStory = false,
  hasUnseen = true,
  shape = 'circle',
}) => {
  const [imageError, setImageError] = useState(false);

  const effectiveSrc = useMemo(() => {
    if (imageError || !src || src.includes('default-profile') || src.includes('default_profile')) {
      return generateDefaultAvatarSvg(userId, name, size * 2);
    }
    return getSafeAvatarUrl(src, name, userId);
  }, [src, imageError, userId, name, size]);

  const handleImageError = useCallback(() => {
    setImageError(true);
  }, []);

  const handleClick = useCallback((e) => {
    if (hasStory && onStoryPress) {
      e?.stopPropagation?.();
      onStoryPress(e);
      return;
    }
    if (onPress) {
      onPress(e);
    }
  }, [hasStory, onStoryPress, onPress]);

  const ringPadding = hasStory ? (size >= 80 ? tokens.vibeRing.padding : tokens.vibeRing.paddingCompact) : 0;
  const ringGap = hasStory ? tokens.vibeRing.gap : 0;
  const outerSize = size + (ringPadding + ringGap) * 2;
  const radiusClass = shape === 'rounded' ? 'rounded-xl' : 'rounded-full';
  const levelBadgeSize = Math.max(22, size * 0.25);

  return (
    <div
      className={cn("relative inline-flex items-center justify-center shrink-0", radiusClass)}
      style={{ width: outerSize, height: outerSize }}
    >
      {/* Canonical zero-glow Stories Ring when active Vibes exist */}
      {hasStory && (
        <div
          className={cn(
            "absolute inset-0 pointer-events-none",
            radiusClass
          )}
          style={{ background: hasUnseen ? BRAND_GRADIENT : 'var(--arv-seen-ring)' }}
          aria-hidden="true"
        />
      )}

      {/* Separator gap so the portrait never bleeds into the Stories Ring */}
      {hasStory && (
        <div
          className={cn("absolute pointer-events-none", radiusClass)}
          style={{ inset: ringPadding, background: 'var(--arv-canvas)' }}
          aria-hidden="true"
        />
      )}

      {/* Avatar Container */}
      <button
        type="button"
        onClick={handleClick}
        className={cn(
          'relative z-10 overflow-hidden transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
          radiusClass,
          !hasStory && 'border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/15',
          (onPress || (hasStory && onStoryPress) || isOwner) ? 'cursor-pointer active:scale-[0.97]' : 'cursor-default'
        )}
        style={{ width: size, height: size }}
        aria-label={name ? `${name}'s avatar${hasStory ? ' (open Vibe)' : isOwner ? ' (click to view)' : ''}` : `Profile avatar${isOwner ? ' (click to view)' : ''}`}
      >
        <LazyImage
          src={effectiveSrc}
          alt={name || ''}
          className={cn("w-full h-full object-cover", radiusClass)}
          onError={handleImageError}
        />

        {/* Upload indicator for owner when no active Vibe click overrides */}
        {isOwner && !(hasStory && onStoryPress) && (
          <div className={cn(
            'absolute inset-0 flex items-center justify-center',
            'bg-black/0 hover:bg-black/35',
            'transition-colors duration-200',
            radiusClass
          )}>
            <div className={cn(
              'w-10 h-10 rounded-full flex items-center justify-center',
              'bg-white/90 dark:bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)]',
              'opacity-0 hover:opacity-100',
              'transition-opacity duration-200'
            )}>
              <svg
                className="w-5 h-5 text-arv-ink dark:text-arv-ink"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
            </div>
          </div>
        )}
      </button>

      {/* Verified Badge */}
      {isVerified && (
        <div
          className={cn(
            'absolute -top-0.5 -right-0.5 z-20',
            'flex items-center justify-center rounded-full',
            'bg-arv-canvas dark:bg-arv-canvas border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/15'
          )}
          style={{ width: levelBadgeSize * 0.8, height: levelBadgeSize * 0.8 }}
          aria-label="Verified account"
        >
          <BadgeCheck className="w-full h-full text-[var(--arv-info)]" />
        </div>
      )}

      {/* Level Badge */}
      {level && (
        <div
          className={cn(
            'absolute -bottom-1 -right-1 z-20',
            'flex items-center justify-center rounded-full',
            'font-bold text-onmedia text-xs',
            'border-2 border-[var(--arv-canvas)] dark:border-[var(--arv-canvas)]'
          )}
          style={{
            width: levelBadgeSize,
            height: levelBadgeSize,
            background: BRAND_GRADIENT,
            fontSize: levelBadgeSize * 0.4
          }}
          aria-label={`Level ${level}`}
        >
          {level}
        </div>
      )}
    </div>
  );
});

ProfileAvatar.displayName = 'ProfileAvatar';

ProfileAvatar.propTypes = {
  src: PropTypes.string,
  name: PropTypes.string,
  userId: PropTypes.string,
  size: PropTypes.number,
  level: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  isVerified: PropTypes.bool,
  onPress: PropTypes.func,
  onStoryPress: PropTypes.func,
  isOwner: PropTypes.bool,
  hasStory: PropTypes.bool,
  hasUnseen: PropTypes.bool,
  shape: PropTypes.oneOf(['circle', 'rounded']),
  theme: PropTypes.string,
};

export default ProfileAvatar;
