// src/components/search/SearchFilters.jsx

import { memo, useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { X, Check, RotateCcw } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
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
  const { motionEnabled } = useAdaptiveMaterial();
  const [draftFilters, setDraftFilters] = useState(() => filters || DEFAULT_FILTER_STATE);

  useEffect(() => {
    if (visible) {
      setDraftFilters(filters || DEFAULT_FILTER_STATE);
    }
  }, [visible, filters]);

  const { dialogRef, handleKeyDown } = useDialogA11y({ open: visible, onClose });

  const handleApply = useCallback(() => {
    onApply?.(draftFilters);
    onClose?.();
  }, [draftFilters, onApply, onClose]);

  const handleReset = useCallback(() => {
    setDraftFilters(DEFAULT_FILTER_STATE);
    // Reset must also apply: updating only the draft while the store resets
    // left the visible results (and the active-filter count) disagreeing.
    onReset?.();
    onApply?.(DEFAULT_FILTER_STATE);
  }, [onReset, onApply]);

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
              'arv-media-overlay'
            )}
          />

          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="search-filters-title"
            tabIndex={-1}
            onKeyDown={handleKeyDown}
            initial={motionEnabled ? { opacity: 0, y: 24 } : false}
            animate={{ opacity: 1, y: 0 }}
            exit={motionEnabled ? { opacity: 0, y: 24 } : { opacity: 0 }}
            transition={motionEnabled ? spring.bottomSheet : { duration: 0 }}
            className={cn(
              'fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-full sm:max-w-xl z-50',
              'arv-glass-f rounded-t-[28px] sm:rounded-3xl overflow-hidden'
            )}
            style={{
              maxHeight: '85dvh',
              boxShadow: isDark ? `0 25px 80px -15px ${brandRgba(0.28)}` : undefined,
            }}
          >
            {/* Mobile grab bar */}
            <div className="sm:hidden pt-2.5 flex justify-center" aria-hidden="true">
              <div className={cn('w-10 h-1 rounded-full', isDark ? 'bg-white/20' : 'bg-arv-surface-secondary')} />
            </div>

            {/* Header */}
            <div className={cn(
              'flex items-center justify-between px-5 py-3.5 sm:py-4 border-b',
              'border-arv-line'
            )}>
              <h2 id="search-filters-title" className="text-base font-bold tracking-tight text-arv-ink sm:text-lg">
                Filter results
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleReset}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                  )}
                  aria-label="Reset filters"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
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
              <FilterSection title="Content type">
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
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Time range">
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
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Sort order">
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
                    />
                  ))}
                </div>
              </FilterSection>

              <FilterSection title="Account standing">
                <div className="flex gap-2">
                  <FilterOption
                    label="All accounts"
                    selected={!draftFilters.verifiedOnly}
                    onClick={() => setDraftFilters((prev) => ({ ...prev, verifiedOnly: false }))}

                  />
                  <FilterOption
                    label="Verified only"
                    selected={Boolean(draftFilters.verifiedOnly)}
                    onClick={() => setDraftFilters((prev) => ({ ...prev, verifiedOnly: true }))}

                  />
                </div>
              </FilterSection>
            </div>

            {/* Footer */}
            <div className={cn(
              'flex gap-3 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] border-t',
              'border-arv-line'
            )}>
              <button
                type="button"
                onClick={handleReset}
                className={cn(
                  'flex-1 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors border cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'border-arv-line bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                )}
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleApply}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm text-onmedia shadow-lg hover:brightness-105 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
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

const FilterSection = memo(({ title, children }) => (
  <div>
    <h3 className="mb-2.5 text-xs font-semibold text-arv-ink-muted">
      {title}
    </h3>
    {children}
  </div>
));

FilterSection.displayName = 'FilterSection';

const FilterOption = memo(({ label, selected, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={selected}
    className={cn(
      'min-h-[44px] px-4 rounded-xl font-medium text-sm border whitespace-nowrap shrink-0',
      'inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
      selected
        ? 'text-onmedia border-transparent shadow-sm'
        : 'border-arv-line bg-arv-surface-inset text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
    )}
    style={selected ? { background: BRAND_GRADIENT } : undefined}
  >
    {selected && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
    <span>{label}</span>
  </button>
));

FilterOption.displayName = 'FilterOption';

export default SearchFilters;
