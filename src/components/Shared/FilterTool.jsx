/**
 * FilterTool.jsx - Professional Image Filter Component
 * @description Provides comprehensive filter presets with thumbnails, favorites, and search
 * @module Shared/FilterTool
 * @requires React, framer-motion, lucide-react, prop-types
 */

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useCallback, useMemo, useEffect, memo } from "react";
import { useTheme } from '../../context/ThemeContext';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import PropTypes from "prop-types";
import { motion, AnimatePresence } from "framer-motion";
import { Search, Star, SlidersHorizontal, Image as ImageIcon } from "lucide-react";
import { LazyImage } from './LazyImage';

// ARVDOUL Design System
const DNA_GRADIENT = BRAND_GRADIENT;
const DNA_SHADOW = `0 0 20px ${brandRgba(0.35)}`;

/**
 * Filter presets with metadata
 */
const FILTERS = [
  // Basic
  { id: 'original', name: 'Original', value: 'none', category: 'basic' },
  { id: 'grayscale', name: 'Grayscale', value: 'grayscale(100%)', category: 'basic' },
  { id: 'sepia', name: 'Sepia', value: 'sepia(80%)', category: 'basic' },
  { id: 'blur', name: 'Blur', value: 'blur(4px)', category: 'basic' },
  { id: 'bright', name: 'Bright', value: 'brightness(1.5)', category: 'basic' },
  { id: 'cool', name: 'Cool', value: 'hue-rotate(90deg) saturate(1.2)', category: 'basic' },
  { id: 'warm', name: 'Warm', value: 'hue-rotate(-30deg) saturate(1.3)', category: 'basic' },

  // Creative
  { id: 'vintage', name: 'Vintage', value: 'sepia(60%) contrast(1.1) brightness(0.9)', category: 'creative' },
  { id: 'noir', name: 'Noir', value: 'grayscale(100%) contrast(1.3)', category: 'creative' },
  { id: 'drama', name: 'Drama', value: 'contrast(1.5) saturate(1.5)', category: 'creative' },
  { id: 'soft', name: 'Soft', value: 'blur(1px) brightness(1.1) contrast(0.9)', category: 'creative' },
  { id: 'lomo', name: 'Lomo', value: 'saturate(1.5) contrast(1.2) brightness(0.9)', category: 'creative' },
  { id: 'cinematic', name: 'Cinematic', value: 'contrast(1.25) saturate(1.2) brightness(0.9) hue-rotate(5deg)', category: 'creative' },
  { id: 'fade', name: 'Fade', value: 'contrast(0.9) brightness(1.1) saturate(0.8)', category: 'creative' },

  // Other
  { id: 'vibrant', name: 'Vibrant', value: 'saturate(1.8) contrast(1.1)', category: 'other' },
  { id: 'moody', name: 'Moody', value: 'contrast(1.2) saturate(0.8) brightness(0.9)', category: 'other' },
  { id: 'nature', name: 'Nature', value: 'saturate(1.3) brightness(1.05) hue-rotate(-10deg)', category: 'other' },
  { id: 'portrait', name: 'Portrait', value: 'brightness(1.05) saturate(0.9) contrast(1.05)', category: 'other' },
  { id: 'food', name: 'Food', value: 'saturate(1.4) brightness(1.1) contrast(1.05)', category: 'other' },
  { id: 'urban', name: 'Urban', value: 'contrast(1.3) brightness(0.95) saturate(1.1)', category: 'other' },
];

const FILTER_CATEGORIES = [
  { id: 'all', name: 'All' },
  { id: 'basic', name: 'Basic' },
  { id: 'creative', name: 'Creative' },
  { id: 'other', name: 'Other' },
];

/**
 * Filter thumbnail component
 */
const FilterThumbnail = memo(({
  filter,
  isActive,
  isFavorite,
  onSelect,
  onToggleFavorite,
  previewUrl,
}) => {
    const { isDark } = useTheme();
  return (
    <motion.div
      whileHover={{ scale: 1.05 }}
      whileTap={{ scale: 0.95 }}
      className="relative group"
    >
      <button
        type="button"
        onClick={onSelect}
        className={`
          relative w-full aspect-square rounded-2xl overflow-hidden transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
          ${isActive
            ? `ring-2 ring-arvdoul-purple ring-offset-2 ${isDark ? 'ring-offset-black' : 'ring-offset-white'}`
            : isDark ? 'hover:ring-2 hover:ring-white/30' : 'hover:ring-2 hover:ring-[var(--arv-focus-ring)]'
          }
        `}
        style={{
          boxShadow: isActive ? DNA_SHADOW : 'none',
        }}
        aria-label={`Apply ${filter.name} filter`}
        aria-pressed={isActive}
      >
        {/* Filter preview */}
        {previewUrl ? (
          <LazyImage
            src={previewUrl}
            alt=""
            loading="lazy"
            className="absolute inset-0 w-full h-full object-cover"
            style={{ filter: filter.value }}
          />
        ) : (
          <div
            className="absolute inset-0 w-full h-full"
            style={{
              filter: filter.value,
              backgroundImage: 'radial-gradient(circle at 28% 28%, rgba(254,240,138,0.85) 0%, transparent 45%), linear-gradient(135deg, #f97316 0%, #ec4899 38%, #6366f1 72%, #0ea5e9 100%)',
            }}
          />
        )}

        {/* Gradient overlay for text readability */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />

        {/* Filter name */}
        <div className="absolute bottom-0 left-0 right-0 p-2">
          <span className={`text-xs font-medium ${isActive ? 'text-onmedia' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]'}`}>
            {filter.name}
          </span>
        </div>

        {/* Active indicator */}
        {isActive && (
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className="absolute top-2 right-2 w-5 h-5 rounded-full bg-arvdoul-gradient flex items-center justify-center"
          >
            <svg className="w-3 h-3 text-onmedia" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </motion.div>
        )}
      </button>

      {/* Favorite button */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(filter.id);
        }}
        className={`
          absolute top-1 left-1 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple focus-visible:opacity-100
          ${isFavorite
            ? 'bg-[color-mix(in_srgb,var(--arv-warning)_90%,transparent)] text-[var(--arv-warning)] opacity-100'
            : 'bg-black/45 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] opacity-90 sm:opacity-0 sm:group-hover:opacity-100 hover:bg-black/65'
          }
        `}
        aria-pressed={isFavorite}
        aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
      >
        <Star className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
      </button>
    </motion.div>
  );
});

FilterThumbnail.displayName = 'FilterThumbnail';

FilterThumbnail.propTypes = {
  filter: PropTypes.object.isRequired,
  isActive: PropTypes.bool.isRequired,
  isFavorite: PropTypes.bool.isRequired,
  onSelect: PropTypes.func.isRequired,
  onToggleFavorite: PropTypes.func.isRequired,
  previewUrl: PropTypes.string,
};

/**
 * Main FilterTool component
 */
const FilterTool = memo(({
  filter,
  setFilter,
  filterIntensity,
  setFilterIntensity,
  favorites: externalFavorites = [],
  setFavorites,
  previewUrl,
}) => {
    const { isDark } = useTheme();
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const [favorites, setFavoritesInternal] = useState(() => {
    try {
      const stored = localStorage.getItem('arvdoul_filter_favorites');
      if (!stored) return [];
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });

  // Use external favorites if provided, otherwise use internal state
  const activeFavorites = externalFavorites.length > 0 ? externalFavorites : favorites;
  const setActiveFavorites = setFavorites || setFavoritesInternal;

  // Persist favorites to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('arvdoul_filter_favorites', JSON.stringify(favorites));
    } catch (e) { logIgnored('src/components/Shared/FilterTool.jsx:203')(e);
      // Ignore storage errors
    }
  }, [favorites]);

  // Determine which filters to show based on category and search
  const filteredFilters = useMemo(() => {
    return FILTERS.filter(f => {
      const matchesCategory = activeCategory === 'all' || f.category === activeCategory;
      const matchesSearch = searchQuery === '' ||
        f.name.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });
  }, [activeCategory, searchQuery]);

  // Filters grouped by category
  const filtersByCategory = useMemo(() => {
    const grouped = {};
    FILTER_CATEGORIES.forEach(cat => {
      grouped[cat.id] = FILTERS.filter(f =>
        cat.id === 'all' || f.category === cat.id
      );
    });
    return grouped;
  }, []);

  const handleSelect = useCallback((filterItem) => {
    setFilter(filterItem.value);
  }, [setFilter]);

  const handleToggleFavorite = useCallback((filterId) => {
    setActiveFavorites(prev => {
      const newFavorites = prev.includes(filterId)
        ? prev.filter(id => id !== filterId)
        : [...prev, filterId];
      return newFavorites;
    });
  }, [setActiveFavorites]);

  const isFavorite = useCallback((filterId) => {
    return activeFavorites.includes(filterId);
  }, [activeFavorites]);

  return (
    <div className={`w-full space-y-4 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
      {/* Search and Category */}
      <div className="space-y-3">
        {/* Search */}
        <div className="relative">
          <Search className={`absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`} />
          <input
            type="text"
            placeholder="Search filters..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={`w-full min-h-[44px] pl-10 pr-11 py-2.5 rounded-xl ${isDark ? 'bg-white/10' : 'bg-black/5'} border ${isDark ? 'border-white/10' : 'border-arv-line'} ${isDark ? 'text-onmedia' : 'text-arv-ink'} ${isDark ? 'placeholder-white/40' : 'placeholder:text-arv-ink-muted'} text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple focus-visible:border-arvdoul-purple transition-colors`}
            aria-label="Search filters"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear filter search"
              onClick={() => setSearchQuery('')}
              className={`absolute right-0 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'}`}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>

        {/* Category tabs */}
        <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
          {FILTER_CATEGORIES.map((category) => {
            const count = category.id === 'all'
              ? FILTERS.length
              : filtersByCategory[category.id]?.length || 0;

            return (
              <button
                type="button"
                key={category.id}
                onClick={() => setActiveCategory(category.id)}
                aria-pressed={activeCategory === category.id}
                className={`
                  min-h-[44px] px-4 py-2 rounded-xl text-xs font-medium whitespace-nowrap transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                  ${activeCategory === category.id
                    ? 'bg-arvdoul-gradient text-onmedia shadow-lg'
                    : isDark
                      ? 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/20'
                      : 'bg-arv-surface-inset text-arv-ink border border-arv-line hover:bg-[var(--arv-surface-pressed)]'
                  }
                `}
              >
                {category.name}
                <span className="ml-1.5 opacity-70 tabular-nums">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Favorites section */}
      {favorites.length > 0 && activeCategory === 'all' && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Star className="w-4 h-4 text-[var(--arv-warning)] fill-current" />
            <span className={`text-xs font-semibold ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} uppercase tracking-wider`}>
              Favorites
            </span>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {FILTERS.filter(f => isFavorite(f.id)).map((filterItem) => (
              <FilterThumbnail
                key={filterItem.id}
                filter={filterItem}
                isActive={filter === filterItem.value}
                isFavorite={true}
                onSelect={() => handleSelect(filterItem)}
                onToggleFavorite={handleToggleFavorite}
                previewUrl={previewUrl}
              />
            ))}
          </div>
        </div>
      )}

      {/* Filter grid */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className={`text-xs font-semibold ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} uppercase tracking-wider`}>
            {FILTER_CATEGORIES.find(c => c.id === activeCategory)?.name} Filters
          </span>
          <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_45%,transparent)]' : 'text-arv-ink-secondary'}`}>
            {filteredFilters.length} filters
          </span>
        </div>

        <div className="grid grid-cols-4 gap-2">
          {filteredFilters.map((filterItem) => (
            <FilterThumbnail
              key={filterItem.id}
              filter={filterItem}
              isActive={filter === filterItem.value}
              isFavorite={isFavorite(filterItem.id)}
              onSelect={() => handleSelect(filterItem)}
              onToggleFavorite={handleToggleFavorite}
              previewUrl={previewUrl}
            />
          ))}
        </div>
      </div>

      {/* Intensity slider */}
      <AnimatePresence>
        {filter !== 'none' && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={`space-y-2 pt-2 border-t ${isDark ? 'border-white/10' : 'border-arv-line'}`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`} />
                <span className={`text-xs font-medium ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink'}`}>Intensity</span>
              </div>
              <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>{filterIntensity}%</span>
            </div>

            <div className="relative min-h-[44px] flex items-center rounded-full focus-within:ring-2 focus-within:ring-arvdoul-purple">
              <div className={`absolute inset-x-0 h-1.5 rounded-full ${isDark ? 'bg-white/10' : 'bg-black/5'} overflow-hidden`}>
                <motion.div
                  className="h-full rounded-full"
                  style={{
                    width: `${filterIntensity}%`,
                    background: DNA_GRADIENT,
                    boxShadow: DNA_SHADOW,
                  }}
                  transition={{ duration: 0.1 }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={filterIntensity}
                onChange={(e) => setFilterIntensity(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                aria-label="Filter intensity"
              />
              {/* Custom thumb */}
              <div
                className="absolute w-4 h-4 rounded-full bg-white shadow-lg pointer-events-none"
                style={{
                  left: `calc(${filterIntensity}% - 8px)`,
                  boxShadow: DNA_SHADOW,
                }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Empty state */}
      {filteredFilters.length === 0 && (
        <div className="flex flex-col items-center justify-center py-8 text-center">
          <ImageIcon className={`w-12 h-12 mb-3 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_20%,transparent)]' : 'text-arv-ink-muted'}`} />
          <p className={`text-sm ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>No filters found</p>
          <p className={`text-xs mt-1 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_30%,transparent)]' : 'text-arv-ink-muted'}`}>Try a different search term</p>
        </div>
      )}
    </div>
  );
});

FilterTool.displayName = 'FilterTool';

FilterTool.propTypes = {
  /** Current filter CSS value */
  filter: PropTypes.string.isRequired,
  /** Function to set the filter */
  setFilter: PropTypes.func.isRequired,
  /** Filter intensity (0-100) */
  filterIntensity: PropTypes.number,
  /** Function to set filter intensity */
  setFilterIntensity: PropTypes.func,
  /** Array of favorite filter IDs (external) */
  favorites: PropTypes.arrayOf(PropTypes.string),
  /** Function to set favorites (external) */
  setFavorites: PropTypes.func,
  /** Optional photo URL for live filter thumbnail previews */
  previewUrl: PropTypes.string,
};

export default FilterTool;