// src/components/search/SearchSuggestions.jsx

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Search, Clock, TrendingUp, User, Video, FileText, Hash, X, ArrowUpLeft } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import { cn, highlightText } from '../../lib/searchUtils';

/**
 * Search Suggestions Dropdown — Spotlight Glass Elevation
 */
const SearchSuggestions = memo(({
  query,
  suggestions = [],
  recentSearches = [],
  onSelect,
  onRemoveRecent,
  visible,
  loading,
}) => {
  const { isDark, spring } = useTheme();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const containerRef = useRef(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);

  const visibleRecent = useMemo(
    () => (!query ? recentSearches : []),
    [query, recentSearches]
  );
  const totalItems = visibleRecent.length + suggestions.length;

  useEffect(() => {
    setSelectedIndex(-1);
  }, [suggestions, query, visible]);

  const handleKeyDown = useCallback((e) => {
    if (!visible) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setSelectedIndex((prev) => (totalItems > 0 ? Math.min(prev + 1, totalItems - 1) : -1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(prev - 1, -1));
        break;
      case 'Enter':
        if (selectedIndex >= 0) {
          e.preventDefault();
          const combined = [...visibleRecent, ...suggestions];
          const item = combined[selectedIndex];
          if (item) {
            onSelect?.(item.text || item);
          }
        }
        break;
      case 'Escape':
        e.preventDefault();
        onSelect?.(null, true);
        break;
      default:
        break;
    }
  }, [visible, totalItems, selectedIndex, visibleRecent, suggestions, onSelect]);

  useEffect(() => {
    if (!visible) return undefined;
    const onPointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        onSelect?.(null, true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [visible, handleKeyDown, onSelect]);

  const getSuggestionIcon = (type) => {
    const icons = {
      suggestion: Search,
      recent: Clock,
      trending: TrendingUp,
      user: User,
      video: Video,
      post: FileText,
      hashtag: Hash,
    };
    return icons[type] || Search;
  };

  if (!visible) return null;

  let currentIndex = -1;

  return (
    <motion.div
      ref={containerRef}
      initial={motionEnabled ? { opacity: 0, y: -8 } : false}
      animate={{ opacity: 1, y: 0 }}
      exit={motionEnabled ? { opacity: 0, y: -8 } : { opacity: 0 }}
      transition={motionEnabled ? spring.card : { duration: 0 }}
      id="search-suggestions"
      role="listbox"
      aria-label="Search suggestions"
      className={cn(
        'absolute left-0 right-0 top-full mt-2 z-50',
        'rounded-2xl overflow-hidden border',
        blurEnabled && 'backdrop-blur-2xl',
        isDark
          ? blurEnabled ? 'bg-[#080F2D]/95 border-white/12' : 'bg-[#080F2D] border-white/12'
          : blurEnabled ? 'bg-white/95 border-slate-200/90 shadow-xl' : 'bg-white border-slate-200 shadow-lg'
      )}
      style={isDark ? { boxShadow: `0 24px 64px -18px ${brandRgba(0.28)}` } : undefined}
    >
      {/* Recent Searches */}
      {visibleRecent.length > 0 && (
        <div className="p-3 sm:p-4">
          <div className="flex items-center justify-between px-2 mb-2">
            <span className={cn(
              'text-xs font-semibold',
              isDark ? 'text-slate-400' : 'text-slate-500'
            )}>
              Recent searches
            </span>
          </div>
          <div className="space-y-0.5">
            {visibleRecent.map((item) => {
              currentIndex++;
              const itemIndex = currentIndex;
              const Icon = getSuggestionIcon(item.type || 'recent');
              return (
                <SuggestionItem
                  key={item.id || item}
                  item={item}
                  Icon={Icon}
                  isSelected={selectedIndex === itemIndex}
                  onSelect={onSelect}
                  onRemove={onRemoveRecent}
                  isDark={isDark}
                  motionEnabled={motionEnabled}
                  showRemove
                />
              );
            })}
          </div>
        </div>
      )}

      {/* Suggestions */}
      {suggestions.length > 0 && (
        <div className={cn(
          'p-3 sm:p-4',
          visibleRecent.length > 0 && 'border-t',
          isDark ? 'border-white/10' : 'border-slate-200/70'
        )}>
          {query && (
            <div className="flex items-center gap-2 px-2 mb-2">
              <span className={cn(
                'text-xs font-semibold',
                isDark ? 'text-slate-400' : 'text-slate-500'
              )}>
                Suggestions for &ldquo;{query}&rdquo;
              </span>
            </div>
          )}
          <div className="space-y-0.5">
            {suggestions.map((item) => {
              currentIndex++;
              const itemIndex = currentIndex;
              const Icon = getSuggestionIcon(item.type);
              return (
                <SuggestionItem
                  key={item.id}
                  item={item}
                  Icon={Icon}
                  query={query}
                  isSelected={selectedIndex === itemIndex}
                  onSelect={onSelect}
                  isDark={isDark}
                  motionEnabled={motionEnabled}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* Loading State */}
      {loading && (
        <div className={cn(
          'px-4 py-3 border-t flex items-center gap-3 text-xs',
          isDark ? 'border-white/10 text-slate-400' : 'border-slate-200/70 text-slate-500'
        )}>
          <div className="flex gap-1.5" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <motion.span
                key={i}
                animate={motionEnabled ? { opacity: [0.3, 1, 0.3] } : { opacity: 0.7 }}
                transition={motionEnabled ? { duration: 0.9, repeat: Infinity, delay: i * 0.16 } : { duration: 0 }}
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: BRAND_GRADIENT }}
              />
            ))}
          </div>
          <span>Finding matches...</span>
        </div>
      )}

      {/* Empty State */}
      {!loading && suggestions.length === 0 && query && visibleRecent.length === 0 && (
        <div className={cn(
          'p-6 text-center',
          isDark ? 'text-slate-400' : 'text-slate-500'
        )}>
          <p className={cn('text-sm font-medium', isDark ? 'text-slate-200' : 'text-slate-800')}>
            Search for &ldquo;{query}&rdquo;
          </p>
          <p className="text-xs opacity-80 mt-1">Press Enter to search across people, posts, and Sparks</p>
        </div>
      )}
    </motion.div>
  );
});

SearchSuggestions.displayName = 'SearchSuggestions';

const SuggestionItem = memo(({
  item,
  Icon,
  query,
  isSelected,
  onSelect,
  onRemove,
  isDark,
  motionEnabled = true,
  showRemove,
}) => {
  const text = item.text || item;

  return (
    <motion.div
      whileHover={motionEnabled ? { x: 2 } : undefined}
      className={cn(
        'w-full flex items-center gap-1 rounded-xl transition-colors duration-150',
        isSelected
          ? isDark ? 'bg-white/10' : 'bg-slate-100'
          : isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-50'
      )}
      role="option"
      aria-selected={isSelected}
    >
      <button
        type="button"
        onClick={() => onSelect?.(text)}
        className="flex-1 min-w-0 min-h-[44px] flex items-center gap-3 px-2.5 py-2 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple/50 cursor-pointer"
      >
        <div
          className={cn(
            'w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors',
            isSelected
              ? 'text-white'
              : isDark ? 'bg-white/[0.07] text-slate-300' : 'bg-slate-100 text-slate-600'
          )}
          style={isSelected ? { background: BRAND_GRADIENT } : undefined}
        >
          <Icon className="w-4 h-4" aria-hidden="true" />
        </div>

        <span className={cn(
          'flex-1 text-left text-sm font-medium truncate',
          isDark ? 'text-slate-100' : 'text-slate-900'
        )}>
          {query ? highlightText(text, query) : text}
        </span>

        {!showRemove && (
          <ArrowUpLeft
            className={cn('w-3.5 h-3.5 shrink-0 opacity-45', isDark ? 'text-slate-400' : 'text-slate-500')}
            aria-hidden="true"
          />
        )}
      </button>

      {showRemove && onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(text);
          }}
          className={cn(
            'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple/50',
            isDark ? 'text-slate-400 hover:text-white hover:bg-white/10' : 'text-slate-400 hover:text-slate-700 hover:bg-slate-200/70'
          )}
          aria-label={`Remove ${text} from recent searches`}
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </motion.div>
  );
});

SuggestionItem.displayName = 'SuggestionItem';

export default SearchSuggestions;
