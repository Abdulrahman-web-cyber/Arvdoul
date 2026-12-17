// src/components/search/SearchFilters.jsx

import { memo, useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { X, Check, RotateCcw } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';

const DEFAULT_FILTER_STATE = {
  contentType: 'all',
  date: 'any',
  sortBy: 'relevance',
  verifiedOnly: false,
};

/**
 * Search Filters Dialog (Bottom sheet on mobile, centered modal on tablet/desktop)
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

  useEffect(() => {
    if (visible) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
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
            initial={motionEnabled ? { opacity: 0, y: 24 } : false}
            animate={{ opacity: 1, y: 0 }}
            exit={motionEnabled ? { opacity: 0, y: 24 } : { opacity: 0 }}
            transition={motionEnabled ? spring.bottomSheet : { duration: 0 }}
            className={cn(
              'fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-full sm:max-w-xl z-50',
              'rounded-t-[28px] sm:rounded-3xl overflow-hidden border',
              blurEnabled && 'backdrop-blur-2xl',
              isDark
                ? blurEnabled ? 'bg-[#080F2D]/95 border-white/12' : 'bg-[#080F2D] border-white/12'
                : blurEnabled ? 'bg-white/95 border-slate-200 shadow-2xl' : 'bg-white border-slate-200 shadow-2xl'
            )}
            style={{
              maxHeight: '85dvh',
              boxShadow: isDark ? `0 25px 80px -15px ${brandRgba(0.28)}` : undefined,
            }}
          >
            {/* Mobile grab bar */}
            <div className="sm:hidden pt-2.5 flex justify-center" aria-hidden="true">
              <div className={cn('w-10 h-1 rounded-full', isDark ? 'bg-white/20' : 'bg-slate-300')} />
            </div>

            {/* Header */}
            <div className={cn(
              'flex items-center justify-between px-5 py-3.5 sm:py-4 border-b',
              isDark ? 'border-white/10' : 'border-slate-200/80'
            )}>
              <h2 className={cn(
                'text-base sm:text-lg font-bold tracking-tight',
                isDark ? 'text-white' : 'text-slate-900'
              )}>
                Filter results
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleReset}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'hover:bg-white/10 text-slate-300 hover:text-white' : 'hover:bg-slate-100 text-slate-600 hover:text-slate-900'
                  )}
                  aria-label="Reset filters"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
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
              style={{ maxHeight: 'calc(85dvh - 156px)' }}
            >
              <FilterSection title="Content type" isDark={isDark}>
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
                    <FilterOption
                      key={option.value}
                      label={option.label}
                      selected={draftFilters.contentType === option.value}
                      onClick={() => setDraftFilters((prev) => ({ ...prev, contentType: option.value }))}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Time range" isDark={isDark}>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: 'any', label: 'Any time' },
                    { value: 'today', label: 'Today' },
                    { value: 'week', label: 'This week' },
                    { value: 'month', label: 'This month' },
                    { value: 'year', label: 'This year' },
                  ].map((option) => (
                    <FilterOption
                      key={option.value}
                      label={option.label}
                      selected={draftFilters.date === option.value}
                      onClick={() => setDraftFilters((prev) => ({ ...prev, date: option.value }))}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Sort order" isDark={isDark}>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: 'relevance', label: 'Relevance' },
                    { value: 'newest', label: 'Newest' },
                    { value: 'oldest', label: 'Oldest' },
                    { value: 'popular', label: 'Most liked' },
                    { value: 'viewed', label: 'Most viewed' },
                    { value: 'commented', label: 'Most commented' },
                  ].map((option) => (
                    <FilterOption
                      key={option.value}
                      label={option.label}
                      selected={draftFilters.sortBy === option.value}
                      onClick={() => setDraftFilters((prev) => ({ ...prev, sortBy: option.value }))}
                      isDark={isDark}
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Account standing" isDark={isDark}>
                <div className="flex gap-2">
                  <FilterOption
                    label="All accounts"
                    selected={!draftFilters.verifiedOnly}
                    onClick={() => setDraftFilters((prev) => ({ ...prev, verifiedOnly: false }))}
                    isDark={isDark}
                  />
                  <FilterOption
                    label="Verified only"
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
                  'flex-1 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors border cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark
                    ? 'border-white/15 bg-white/[0.06] text-white hover:bg-white/10'
                    : 'border-slate-200 bg-slate-100 text-slate-900 hover:bg-slate-200'
                )}
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleApply}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm text-white shadow-lg hover:brightness-105 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT, boxShadow: `0 8px 20px -6px ${brandRgba(0.45)}` }}
              >
                Apply filters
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
      'text-xs font-semibold mb-2.5',
      isDark ? 'text-slate-400' : 'text-slate-500'
    )}>
      {title}
    </h3>
    {children}
  </div>
));

FilterSection.displayName = 'FilterSection';

const FilterOption = memo(({ label, selected, onClick, isDark }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={selected}
    className={cn(
      'min-h-[44px] px-4 rounded-xl font-medium text-sm border whitespace-nowrap shrink-0',
      'inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
      selected
        ? 'text-white border-transparent shadow-sm'
        : isDark
          ? 'border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/10'
          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
    )}
    style={selected ? { background: BRAND_GRADIENT } : undefined}
  >
    {selected && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
    <span>{label}</span>
  </button>
));

FilterOption.displayName = 'FilterOption';

export default SearchFilters;
