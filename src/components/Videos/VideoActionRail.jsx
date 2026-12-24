// src/components/Videos/VideoActionRail.jsx

import { memo } from "react";
import { motion } from 'framer-motion';
import {
  Heart,
  MessageCircle,
  Share2,
  Bookmark,
  Gift,
  MoreHorizontal,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { formatViewCount } from "../../utils/videoUtils";
import PropTypes from 'prop-types';

/**
 * VideoActionRail - Right side action buttons
 * Floating glass design with ARVDOUL styling
 */
const VideoActionRail = memo(({
  likes = null,
  comments = null,
  shares = null,
  saves = null,
  gifts = null,
  isLiked = false,
  isSaved = false,
  onLike,
  onComment,
  onShare,
  onSave,
  onGift,
  onMore,
  className = '',
}) => {
  const { isDark = true } = useTheme() || {};
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

  const circleClass = isDark
    ? 'bg-white/10 border-white/10 hover:bg-white/15'
    : 'bg-arv-surface-inset border-arv-line hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)] shadow-sm';
  const iconColor = isDark ? 'text-onmedia' : 'text-arv-ink';
  const countColor = isDark ? 'text-onmedia' : 'text-arv-ink';
  const btnFocus = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-2xl';

  return (
    <div className={`flex flex-wrap items-center justify-center gap-4 sm:gap-5 ${className}`}>
      {/* Like */}
      <motion.button
        type="button"
        whileTap={motionEnabled ? { scale: 0.8 } : undefined}
        onClick={onLike}
        aria-label={isLiked ? "Unlike video" : "Like video"}
        className={`flex flex-col items-center gap-1.5 p-2 ${btnFocus}`}
      >
        <div className={`w-12 h-12 rounded-full border flex items-center justify-center transition-colors ${
          blurEnabled ? 'backdrop-blur' : ''
        } ${
          isLiked
            ? 'bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_40%,transparent)]'
            : circleClass
        }`}>
          <Heart
            className={`w-6 h-6 transition-all ${
              isLiked ? 'text-[var(--arv-error)] fill-[var(--arv-error)] scale-110' : iconColor
            }`}
          />
        </div>
        <span className={`text-xs font-semibold tabular-nums ${countColor}`}>{formatViewCount(likes)}</span>
      </motion.button>

      {/* Comment */}
      <motion.button
        type="button"
        whileTap={motionEnabled ? { scale: 0.8 } : undefined}
        onClick={onComment}
        aria-label="Comment on video"
        className={`flex flex-col items-center gap-1.5 p-2 ${btnFocus}`}
      >
        <div className={`w-12 h-12 rounded-full ${blurEnabled ? 'backdrop-blur' : ''} border flex items-center justify-center transition-colors ${circleClass}`}>
          <MessageCircle className={`w-6 h-6 ${iconColor}`} />
        </div>
        <span className={`text-xs font-semibold tabular-nums ${countColor}`}>{formatViewCount(comments)}</span>
      </motion.button>

      {/* Share */}
      <motion.button
        type="button"
        whileTap={motionEnabled ? { scale: 0.8 } : undefined}
        onClick={onShare}
        aria-label="Share Spark"
        className={`flex flex-col items-center gap-1.5 p-2 ${btnFocus}`}
      >
        <div className={`w-12 h-12 rounded-full ${blurEnabled ? 'backdrop-blur' : ''} border flex items-center justify-center transition-colors ${circleClass}`}>
          <Share2 className={`w-6 h-6 ${iconColor}`} />
        </div>
        <span className={`text-xs font-semibold tabular-nums ${countColor}`}>{formatViewCount(shares)}</span>
      </motion.button>

      {/* Save */}
      <motion.button
        type="button"
        whileTap={motionEnabled ? { scale: 0.8 } : undefined}
        onClick={onSave}
        aria-label={isSaved ? 'Remove saved Spark' : 'Save Spark'}
        className={`flex flex-col items-center gap-1.5 p-2 ${btnFocus}`}
      >
        <div className={`w-12 h-12 rounded-full border flex items-center justify-center transition-colors ${
          blurEnabled ? 'backdrop-blur' : ''
        } ${
          isSaved
            ? 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)]'
            : circleClass
        }`}>
          <Bookmark
            className={`w-6 h-6 ${
              isSaved ? 'text-[var(--arv-warning)] fill-[var(--arv-warning)]' : iconColor
            }`}
          />
        </div>
        <span className={`text-xs font-semibold tabular-nums ${countColor}`}>
          {saves != null ? formatViewCount(saves) : (isSaved ? 'Saved' : 'Save')}
        </span>
      </motion.button>

      {/* Gift (optional) */}
      {typeof onGift === 'function' && (
        <motion.button
          type="button"
          whileTap={motionEnabled ? { scale: 0.8 } : undefined}
          onClick={onGift}
          aria-label="Send coin gift or tip"
          className={`flex flex-col items-center gap-1.5 p-2 ${btnFocus}`}
        >
          <div className={`w-12 h-12 rounded-full border bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] flex items-center justify-center transition-colors ${
            blurEnabled ? 'backdrop-blur' : ''
          }`}>
            <Gift className="w-6 h-6 text-[var(--arv-warning)]" />
          </div>
          <span className={`text-xs font-semibold tabular-nums ${isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]'}`}>
            {gifts == null ? 'Gift' : formatViewCount(gifts)}
          </span>
        </motion.button>
      )}

      {/* More */}
      <motion.button
        type="button"
        whileTap={motionEnabled ? { scale: 0.8 } : undefined}
        onClick={onMore}
        aria-label="More options"
        className={`flex flex-col items-center gap-1.5 p-2 ${btnFocus}`}
      >
        <div className={`w-12 h-12 rounded-full ${blurEnabled ? 'backdrop-blur' : ''} border flex items-center justify-center transition-colors ${circleClass}`}>
          <MoreHorizontal className={`w-6 h-6 ${iconColor}`} />
        </div>
        <span className={`text-xs font-semibold ${countColor}`}>More</span>
      </motion.button>
    </div>
  );
});

VideoActionRail.displayName = 'VideoActionRail';
VideoActionRail.propTypes = {
  likes: PropTypes.number,
  comments: PropTypes.number,
  shares: PropTypes.number,
  saves: PropTypes.number,
  gifts: PropTypes.number,
  isLiked: PropTypes.bool,
  isSaved: PropTypes.bool,
  onLike: PropTypes.func,
  onComment: PropTypes.func,
  onShare: PropTypes.func,
  onSave: PropTypes.func,
  onGift: PropTypes.func,
  onMore: PropTypes.func,
  className: PropTypes.string,
};

export default VideoActionRail;
