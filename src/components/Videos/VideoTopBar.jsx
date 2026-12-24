// src/components/Videos/VideoTopBar.jsx

import { memo } from 'react';
import { motion } from 'framer-motion';
import { Search, Camera, Sparkles, LayoutGrid, Smartphone, Flame } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import ArvdoulLogo, { ArvdoulEmblem } from '../Shared/ArvdoulLogo';
import PropTypes from 'prop-types';

const CHANNELS = [
  { id: 'following', label: 'Following' },
  { id: 'friends', label: 'Friends' },
  { id: 'sparks', label: 'Sparks', featured: true },
  { id: 'for_you', label: 'For You' },
];

const VideoTopBar = memo(({
  activeTab = 'sparks',
  onTabChange,
  onOpenSearch,
  onCreateVideo,
  viewMode = 'feed',
  onToggleViewMode,
  onOpenReels,
}) => {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

  if (hasTopAppBar) return null;

  const iconBtnClass = isDark
    ? (blurEnabled
        ? 'bg-black/45 border-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] hover:text-onmedia hover:bg-white/15 backdrop-blur'
        : 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] hover:text-onmedia hover:bg-arv-surface-raised')
    : (blurEnabled
        ? 'bg-white/90 border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink hover:text-arv-ink hover:bg-white backdrop-blur'
        : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]');

  return (
    <header
      id="arvdoul-video-top-bar"
      className={`absolute top-0 left-0 right-0 z-30 pt-3 sm:pt-4 pb-2 px-3 sm:px-5 flex items-center justify-between gap-2 pointer-events-auto select-none ${
        isDark
          ? 'bg-gradient-to-b from-black/70 via-black/30 to-transparent'
          : 'bg-gradient-to-b from-black/55 via-black/20 to-transparent lg:from-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] lg:via-[color-mix(in_srgb,var(--arv-canvas)_45%,transparent)] lg:to-transparent'
      }`}
    >
      {/* Left: Official ARVDOUL Brand Logo */}
      <div className="flex items-center shrink-0">
        <div className="sm:hidden">
          <button
            type="button"
            onClick={() => navigate('/home')}
            aria-label="Arvdoul Home"
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              isDark ? '' : (blurEnabled ? 'bg-white/85 backdrop-blur border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-md' : 'bg-white border border-arv-line shadow-md')
            }`}
          >
            <ArvdoulEmblem size={30} theme={isDark ? 'dark' : 'light'} />
          </button>
        </div>
        <div className={`hidden sm:inline-flex items-center rounded-full ${
          isDark ? '' : (blurEnabled ? 'bg-white/85 lg:bg-transparent backdrop-blur lg:backdrop-blur-none px-2.5 py-1 lg:p-0 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] lg:border-0 shadow-md lg:shadow-none' : 'bg-white lg:bg-transparent px-2.5 py-1 lg:p-0 border border-arv-line lg:border-0 shadow-md lg:shadow-none')
        }`}>
          <ArvdoulLogo
            variant="full"
            theme={isDark ? 'white' : 'light'}
            size="sm"
            clickable={true}
            onClick={() => navigate('/home')}
          />
        </div>
      </div>

      {/* Center: Channel Tabs (Following | Friends | Sparks | For You) */}
      <nav
        aria-label="Sparks feed channels"
        className={`flex items-center gap-1 sm:gap-2 px-1.5 py-0.5 rounded-full border shadow-lg overflow-x-auto no-scrollbar min-w-0 ${
          blurEnabled ? 'backdrop-blur' : ''
        } ${
          isDark
            ? (blurEnabled ? 'bg-black/45 border-white/15' : 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/15')
            : (blurEnabled ? 'bg-white/90 border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-[0_8px_24px_rgba(15,23,42,0.12)]' : 'bg-white border-arv-line shadow-md')
        }`}
      >
        {CHANNELS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange?.(tab.id)}
              aria-pressed={isActive}
              className={`relative min-h-[44px] px-2.5 sm:px-3.5 text-xs sm:text-sm font-extrabold tracking-wide whitespace-nowrap shrink-0 cursor-pointer transition-all flex items-center gap-1 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                isActive
                  ? isDark ? 'text-onmedia' : 'text-arv-ink'
                  : isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] hover:text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)]' : 'text-arv-ink-secondary hover:text-arv-ink'
              }`}
            >
              {tab.featured && (
                <Sparkles
                  className={`w-3.5 h-3.5 ${
                    isDark
                      ? isActive ? 'text-[var(--arv-warning)] fill-[var(--arv-warning)]' : 'text-[color-mix(in_srgb,var(--arv-warning)_80%,transparent)]'
                      : isActive ? 'text-[var(--arv-warning)] fill-[var(--arv-warning)]' : 'text-[color-mix(in_srgb,var(--arv-warning)_80%,transparent)]'
                  }`}
                  aria-hidden="true"
                />
              )}
              <span>{tab.label}</span>
              {isActive && (
                <motion.div
                  layoutId={motionEnabled ? 'videoTabIndicator' : undefined}
                  className="absolute bottom-1 left-2.5 right-2.5 h-0.5 rounded-full"
                  style={{ background: BRAND_GRADIENT }}
                  transition={motionEnabled ? { type: 'spring', stiffness: 450, damping: 32 } : { duration: 0 }}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Right: View Switch, Reels, Search & Camera Shortcuts */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {onToggleViewMode && (
          <motion.button
            type="button"
            whileTap={motionEnabled ? { scale: 0.9 } : undefined}
            whileHover={motionEnabled ? { scale: 1.05 } : undefined}
            onClick={onToggleViewMode}
            className={`w-11 h-11 rounded-full border flex items-center justify-center cursor-pointer transition-all shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${iconBtnClass}`}
            title={viewMode === 'feed' ? 'Explore Grid View' : 'Sparks Feed'}
            aria-label={viewMode === 'feed' ? 'Switch to Grid view' : 'Switch to Sparks feed'}
          >
            {viewMode === 'feed' ? (
              <LayoutGrid className="w-4 h-4" />
            ) : (
              <Smartphone className="w-4 h-4" />
            )}
          </motion.button>
        )}

        {onOpenReels && (
          <motion.button
            type="button"
            whileTap={motionEnabled ? { scale: 0.9 } : undefined}
            whileHover={motionEnabled ? { scale: 1.05 } : undefined}
            onClick={onOpenReels}
            className={`w-11 h-11 rounded-full border flex items-center justify-center cursor-pointer transition-all shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              isDark
                ? (blurEnabled ? 'bg-black/45 backdrop-blur border-white/20 text-[var(--arv-warning)] hover:text-[var(--arv-warning)] hover:bg-white/15' : 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/20 text-[var(--arv-warning)] hover:text-[var(--arv-warning)] hover:bg-arv-surface-raised')
                : (blurEnabled ? 'bg-white/90 backdrop-blur border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-[var(--arv-warning)] hover:text-[var(--arv-warning)] hover:bg-white' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-[var(--arv-warning)] hover:text-[var(--arv-warning)] hover:bg-[var(--arv-surface-hover)]')
            }`}
            title="Open Fullscreen Sparks"
            aria-label="Open Fullscreen Sparks"
          >
            <Flame className="w-4 h-4" />
          </motion.button>
        )}

        <motion.button
          type="button"
          whileTap={motionEnabled ? { scale: 0.9 } : undefined}
          whileHover={motionEnabled ? { scale: 1.05 } : undefined}
          onClick={onOpenSearch || (() => navigate('/search'))}
          className={`w-11 h-11 rounded-full border flex items-center justify-center cursor-pointer transition-all shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${iconBtnClass}`}
          title="Search Sparks"
          aria-label="Search Sparks"
        >
          <Search className="w-4 h-4" />
        </motion.button>

        <motion.button
          type="button"
          whileTap={motionEnabled ? { scale: 0.9 } : undefined}
          whileHover={motionEnabled ? { scale: 1.05 } : undefined}
          onClick={onCreateVideo || (() => navigate('/create-post?type=video'))}
          className="relative w-11 h-11 rounded-full border border-white/30 flex items-center justify-center text-onmedia shadow-xl cursor-pointer transition-transform focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          style={{ background: BRAND_GRADIENT }}
          title="Create Spark"
          aria-label="Create Spark"
        >
          <Camera className="w-4 h-4" />
          <span className={`absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--arv-info)] text-onaccent flex items-center justify-center text-[10px] font-black border shadow-sm ${
            isDark ? 'border-black' : 'border-white'
          }`}>
            +
          </span>
        </motion.button>
      </div>
    </header>
  );
});

VideoTopBar.displayName = 'VideoTopBar';
VideoTopBar.propTypes = {
  activeTab: PropTypes.string,
  onTabChange: PropTypes.func,
  onOpenSearch: PropTypes.func,
  onCreateVideo: PropTypes.func,
  viewMode: PropTypes.string,
  onToggleViewMode: PropTypes.func,
  onOpenReels: PropTypes.func,
};

export default VideoTopBar;
