// src/components/search/SearchFilters.jsx

import { memo, useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { X, Check, RotateCcw } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn } from '../../lib/utils';
import { brandRgba } from '../../design-system/tokens.js';
import { acquireBodyScrollLock } from '../../hooks/useBodyScrollLock.js';

const DEFAULT_FILTER_STATE = {
  contentType: 'all',
  date: 'any',
  sortBy: 'relevance',
  verifiedOnly: false,
};

/**
 * Search Filters Modal Component
 */
const SearchFilters = memo(({
  visible,
  onClose,
  onApply,
  filters,
  onReset,
}) => {
  const { isDark, spring } = useTheme();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const [draftFilters, setDraftFilters] = useState(() => filters || DEFAULT_FILTER_STATE);

  useEffect(() => {
    if (visible) {
      setDraftFilters(filters || DEFAULT_FILTER_STATE);
    }
  }, [visible, filters]);

  useEffect(() => {
    const handleEscape = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    if (visible) {
      document.addEventListener('keydown', handleEscape);
      return () => document.removeEventListener('keydown', handleEscape);
    }
    return undefined;
  }, [visible, onClose]);

  // Ref-counted: this sheet closes over the page without releasing a lock a
  // parent sheet still holds.
  useEffect(() => {
    if (!visible) return undefined;
    return acquireBodyScrollLock();
  }, [visible]);

  const handleApply = useCallback(() => {
    onApply?.(draftFilters);
    onClose?.();
  }, [draftFilters, onApply, onClose]);

  const handleReset = useCallback(() => {
    setDraftFilters(DEFAULT_FILTER_STATE);
    onReset?.();
  }, [onReset]);

  return (
    <AnimatePresence>
      {visible && (
        <>
          <motion.div
            initial={motionEnabled ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={motionEnabled ? { opacity: 0 } : { opacity: 0 }}
            onClick={onClose}
            className={cn(
              'fixed inset-0 z-50',
              blurEnabled ? 'bg-black/60 backdrop-blur-sm' : 'bg-black/75'
            )}
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Search Filters"
            initial={motionEnabled ? { y: '100%' } : false}
            animate={{ y: 0 }}
            exit={motionEnabled ? { y: '100%' } : { y: 0 }}
            transition={motionEnabled ? spring.bottomSheet : { duration: 0 }}
            className={cn(
              'fixed bottom-0 left-0 right-0 sm:max-w-2xl sm:mx-auto z-50',
              'pb-safe',
              'rounded-t-[32px] overflow-hidden border',
              blurEnabled && 'backdrop-blur-2xl',
              isDark
                ? blurEnabled ? 'bg-[#09102E]/95 border-white/15' : 'bg-[#09102E] border-white/15'
                : blurEnabled ? 'bg-white/95 border-slate-200 shadow-2xl' : 'bg-white border-slate-200 shadow-2xl'
            )}
            style={{
              maxHeight: '85dvh',
              boxShadow: isDark ? `0 -25px 80px ${brandRgba(0.16)}` : undefined,
            }}
          >
            {/* Header */}
            <div className={cn(
              'flex items-center justify-between px-5 py-4 border-b',
              isDark ? 'border-white/10' : 'border-slate-200/80'
            )}>
              <h2 className={cn(
                'text-lg font-bold',
                isDark ? 'text-white' : 'text-slate-900'
              )}>
                Search Filters
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleReset}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
                    isDark ? 'hover:bg-white/10 text-slate-300 hover:text-white' : 'hover:bg-slate-100 text-slate-600 hover:text-slate-900'
                  )}
                  aria-label="Reset filters"
                >
                  <RotateCcw className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
                    isDark ? 'hover:bg-white/10 text-slate-300 hover:text-white' : 'hover:bg-slate-100 text-slate-600 hover:text-slate-900'
                  )}
                  aria-label="Close filters"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Content */}
            <div
              className="overflow-y-auto p-5 space-y-6"
              style={{ maxHeight: 'calc(85dvh - 165px)' }}
            >
              <FilterSection title="Content Type" isDark={isDark}>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: 'all', label: 'All' },
                    { value: 'people', label: 'People' },
                    { value: 'posts', label: 'Posts' },
                    { value: 'videos', label: 'Videos' },
                    { value: 'images', label: 'Images' },
                    { value: 'communities', label: 'Communities' },
                    { value: 'live', label: 'Live' },
                    { value: 'events', label: 'Events' },
                    { value: 'polls', label: 'Polls' },
                    { value: 'questions', label: 'Questions' },
                    { value: 'hashtags', label: 'Hashtags' },
                  ].map((option) => (
                    <FilterChip
                      key={option.value}
                      label={option.label}
                      selected={draftFilters.contentType === option.value}
                      onClick={() => setDraftFilters((prev) => ({ ...prev, contentType: option.value }))}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Date" isDark={isDark}>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: 'any', label: 'Any Time' },
                    { value: 'today', label: 'Today' },
                    { value: 'week', label: 'This Week' },
                    { value: 'month', label: 'This Month' },
                    { value: 'year', label: 'This Year' },
                  ].map((option) => (
                    <FilterChip
                      key={option.value}
                      label={option.label}
                      selected={draftFilters.date === option.value}
                      onClick={() => setDraftFilters((prev) => ({ ...prev, date: option.value }))}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Sort By" isDark={isDark}>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: 'relevance', label: 'Relevance' },
                    { value: 'newest', label: 'Newest' },
                    { value: 'oldest', label: 'Oldest' },
                    { value: 'popular', label: 'Most Liked' },
                    { value: 'viewed', label: 'Most Viewed' },
                    { value: 'commented', label: 'Most Comments' },
                  ].map((option) => (
                    <FilterChip
                      key={option.value}
                      label={option.label}
                      selected={draftFilters.sortBy === option.value}
                      onClick={() => setDraftFilters((prev) => ({ ...prev, sortBy: option.value }))}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Account Standing" isDark={isDark}>
                <div className="flex gap-3">
                  <FilterChip
                    label="All Users"
                    selected={!draftFilters.verifiedOnly}
                    onClick={() => setDraftFilters((prev) => ({ ...prev, verifiedOnly: false }))}
                    isDark={isDark}
                  />
                  <FilterChip
                    label="Verified Only"
                    selected={Boolean(draftFilters.verifiedOnly)}
                    onClick={() => setDraftFilters((prev) => ({ ...prev, verifiedOnly: true }))}
                    isDark={isDark}
                  />
                </div>
              </FilterSection>
            </div>

            {/* Footer */}
            <div className={cn(
              'flex gap-3 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] border-t',
              isDark ? 'border-white/10' : 'border-slate-200/80'
            )}>
              <button
                type="button"
                onClick={handleReset}
                className={cn(
                  'flex-1 min-h-[44px] py-3 rounded-full font-semibold text-sm transition-colors border cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
                  isDark
                    ? 'border-white/20 bg-white/10 text-white hover:bg-white/15'
                    : 'border-slate-200 bg-slate-100 text-slate-900 hover:bg-slate-200'
                )}
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleApply}
                className={cn(
                  'flex-1 min-h-[44px] py-3 rounded-full font-semibold text-sm',
                  'bg-arvdoul-gradient text-white shadow-lg',
                  'hover:brightness-105 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple'
                )}
              >
                Apply Filters
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
});

SearchFilters.displayName = 'SearchFilters';

const FilterSection = memo(({ title, children, isDark }) => (
  <div>
    <h3 className={cn(
      'text-xs uppercase tracking-wider font-semibold mb-3',
      isDark ? 'text-slate-400' : 'text-slate-500'
    )}>
      {title}
    </h3>
    {children}
  </div>
));

FilterSection.displayName = 'FilterSection';

const FilterChip = memo(({ label, selected, onClick, isDark }) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      'min-h-[44px] px-4 rounded-full font-medium text-sm',
      'inline-flex items-center gap-2 transition-all duration-200 cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
      selected
        ? 'bg-arvdoul-gradient text-white shadow-md'
        : isDark
          ? 'border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
          : 'border border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200'
    )}
  >
    {selected && <Check className="w-4 h-4" />}
    {label}
  </button>
));

FilterChip.displayName = 'FilterChip';

export default SearchFilters;
