// src/components/Videos/VideoCreatorInfo.jsx

import { memo } from 'react';
import { motion } from 'framer-motion';
import { BadgeCheck, Clock, UserPlus } from 'lucide-react';
import PropTypes from 'prop-types';
import { useTheme } from '../../context/ThemeContext';
import { LazyImage } from '../../components/Shared/LazyImage';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { resolveActorName } from '../../services/profileReadModel.js';

/**
 * VideoCreatorInfo - Creator profile card with avatar, name, description
 * Floating glass design with ARVDOUL styling
 */
const VideoCreatorInfo = memo(({
  creator = {},
  title = '',
  description = '',
  isFollowing = false,
  requested = false,
  followBusy = false,
  onFollow,
  onProfileClick,
  className = '',
}) => {
  const { isDark = true } = useTheme() || {};
  const displayName = creator.username ? `@${creator.username}` : resolveActorName([creator.name], creator.id);
  const avatarInitial = (creator.name || creator.username || '?')[0]?.toUpperCase() || '?';

  return (
    <div className={`max-w-[75%] ${className}`}>
      {/* Creator Info */}
      <div className="flex items-center gap-3 mb-3">
        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={(e) => {
            e.stopPropagation();
            onProfileClick?.(e);
          }}
          aria-label={`View ${displayName} profile`}
          className="relative shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          {creator.avatar ? (
            <LazyImage
              src={creator.avatar}
              alt={creator.name || creator.username || ''}
              className={`w-12 h-12 rounded-full border-2 object-cover ${
                isDark ? 'border-white/80' : 'border-arv-line shadow-sm'
              }`}
            />
          ) : (
            <div
              className={`w-12 h-12 rounded-full border-2 flex items-center justify-center text-onmedia font-bold text-base ${
                isDark ? 'border-white/80' : 'border-arv-line shadow-sm'
              }`}
              style={{ background: BRAND_GRADIENT }}
            >
              {avatarInitial}
            </div>
          )}
          {creator.isVerified && (
            <div
              className={`absolute -bottom-1 -right-1 w-5 h-5 rounded-full flex items-center justify-center ring-2 ${
                isDark ? 'ring-[var(--arv-canvas)]' : 'ring-[var(--arv-canvas)]'
              }`}
              style={{ background: BRAND_GRADIENT }}
            >
              <BadgeCheck className="w-3 h-3 text-onmedia" />
            </div>
          )}
        </motion.button>

        <div className="flex-1 min-w-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onProfileClick?.(e);
            }}
            className="text-left min-w-0 block max-w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-md"
          >
            <p className={`font-semibold text-sm truncate ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
              {displayName}
            </p>
            {creator.username && creator.name && (
              <p className={`text-xs truncate ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]' : 'text-arv-ink-secondary'}`}>
                {creator.name}
              </p>
            )}
          </button>
        </div>

        {!isFollowing && onFollow && (
          <motion.button
            type="button"
            whileTap={requested ? {} : { scale: 0.95 }}
            onClick={(e) => {
              e.stopPropagation();
              if (!requested) onFollow(e);
            }}
            disabled={requested || followBusy}
            className={`px-4 py-1.5 min-h-[44px] rounded-full text-xs sm:text-sm font-semibold flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              requested
                ? isDark
                  ? 'bg-white/15 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]'
                  : 'bg-arv-surface-secondary text-arv-ink'
                : 'text-onmedia shadow-lg'
            }`}
            style={requested ? undefined : { background: BRAND_GRADIENT }}
          >
            {requested ? (
              <>
                <Clock className="w-3.5 h-3.5" />
                Requested
              </>
            ) : (
              <>
                <UserPlus className="w-3.5 h-3.5" />
                Follow
              </>
            )}
          </motion.button>
        )}
      </div>

      {/* Title */}
      {title && (
        <h3 className={`font-bold text-base mb-1 ${isDark ? 'text-onmedia drop-shadow-sm' : 'text-arv-ink'}`}>{title}</h3>
      )}

      {/* Description */}
      {description && (
        <p className={`text-sm line-clamp-2 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] drop-shadow-sm' : 'text-arv-ink'}`}>{description}</p>
      )}
    </div>
  );
});

VideoCreatorInfo.displayName = 'VideoCreatorInfo';
VideoCreatorInfo.propTypes = {
  creator: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    username: PropTypes.string,
    avatar: PropTypes.string,
    isVerified: PropTypes.bool,
  }),
  title: PropTypes.string,
  description: PropTypes.string,
  isFollowing: PropTypes.bool,
  requested: PropTypes.bool,
  followBusy: PropTypes.bool,
  onFollow: PropTypes.func,
  onProfileClick: PropTypes.func,
  className: PropTypes.string,
};

export default VideoCreatorInfo;
