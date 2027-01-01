// src/screens/CreatePost/ComposerPanels.jsx
import { useEffect, useMemo, useState, Suspense } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertCircle, AlertTriangle, BarChart2, Calendar, CheckCircle2, ChevronDown, Clock, Eye, LayoutTemplate, Link2, MapPin, Megaphone, Music, Play, Save, Shield, ShieldAlert, TrendingUp, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCreatePostServices, useCreatePostState } from './CreatePostContext.jsx';
import { INPUT_CLASS, SURFACE_GLASS_CLASS, SURFACE_WELL_CLASS, VISIBILITY_OPTIONS } from './createPostConstants.js';
import { useLocationSearch } from './useLocationSearch.js';
import { pickDisplayName, deriveHandle } from '../../services/profileReadModel.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import LocationProviderNotice from '../../components/Shared/LocationProviderNotice.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { sanitizeExternalUrl } from '../../config/messagingContracts.js';
import { lazyWithRetry } from '../../utils/lazyWithRetry.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const DateTimePicker = lazyWithRetry(() => import('react-datepicker'), 'ComposerDateTimePicker');

export function Modal({ children, onClose, labelledBy }) {
  const { prefersReducedMotion } = useCreatePostServices();
  const { dialogRef, handleKeyDown } = useDialogA11y({ open: true, onClose });

  return (
    <div
      className="fixed inset-0 z-[999] flex items-center justify-center p-4 arv-media-overlay"
      onClick={onClose}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onKeyDown={handleKeyDown}
        initial={prefersReducedMotion ? {} : { scale: 0.96, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={prefersReducedMotion ? {} : { scale: 0.96, opacity: 0 }}
        transition={{ duration: 0.18 }}
        className="w-full max-w-md rounded-3xl p-6 border bg-white dark:bg-arv-surface-inset border-arv-line dark:border-white/[0.1] shadow-2xl focus:outline-none text-arv-ink dark:text-arv-ink"
        tabIndex={-1}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </motion.div>
    </div>
  );
}

export function Panel({ icon: Icon, title, children, defaultOpen = false }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const { prefersReducedMotion } = useCreatePostServices();
  return (
    <details
      className={`${SURFACE_GLASS_CLASS} overflow-hidden`}
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="flex items-center gap-3 px-4 py-3.5 min-h-[48px] cursor-pointer list-none hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_70%,transparent)] dark:hover:bg-arv-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple">
        <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4" aria-hidden="true" />
        </span>
        <span className="font-semibold text-sm text-arv-ink dark:text-arv-ink">{title}</span>
        <ChevronDown
          aria-hidden="true"
          className={`ml-auto w-4 h-4 text-arv-ink-muted transition-transform duration-200 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </summary>
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={prefersReducedMotion ? {} : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={prefersReducedMotion ? {} : { height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 pt-1 space-y-3">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </details>
  );
}

export function VisibilityPanel({ defaultOpen = false }) {
  const { state, dispatch } = useCreatePostState();
  return (
    <Panel icon={Eye} title="Audience Visibility" defaultOpen={defaultOpen}>
      <select
        aria-label="Post visibility"
        value={state.visibility}
        onChange={(e) => dispatch({ type: 'SET_VISIBILITY', payload: e.target.value })}
        className={INPUT_CLASS}
      >
        {VISIBILITY_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Panel>
  );
}

export function LocationPanel({ defaultOpen = false }) {
  const { state, dispatch } = useCreatePostState();
  const [query, setQuery] = useState(state.location || '');
  const { suggestions, loading, error, open, setOpen, retry } = useLocationSearch(query);

  useEffect(() => {
    setQuery(state.location || '');
  }, [state.location]);

  const trimmedQuery = typeof query === 'string' ? query.trim() : '';
  const commitCustomLocation = () => {
    if (!trimmedQuery) return;
    dispatch({ type: 'SET_LOCATION', payload: trimmedQuery });
    setOpen(false);
  };

  return (
    <Panel icon={MapPin} title="Location" defaultOpen={defaultOpen}>
      <div className="relative">
        <div className="flex items-center gap-2">
          <input
            aria-label="Add location"
            type="text"
            placeholder="Search a city, venue, or landmark..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && trimmedQuery) {
                e.preventDefault();
                if (open && suggestions.length > 0) {
                  dispatch({ type: 'SET_LOCATION', payload: suggestions[0].displayName });
                  setQuery(suggestions[0].displayName);
                  setOpen(false);
                } else {
                  commitCustomLocation();
                }
              }
            }}
            onBlur={() => setTimeout(() => setOpen(false), 180)}
            className={INPUT_CLASS}
          />
          {state.location && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                dispatch({ type: 'SET_LOCATION', payload: null });
              }}
              aria-label="Clear location"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-arv-line dark:border-white/12 text-arv-ink-secondary hover:text-[var(--arv-error)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <LocationProviderNotice />
        {loading && (
          <p className="mt-1.5 text-xs text-arv-ink-muted">Searching places...</p>
        )}
        {error && (
          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-[var(--arv-error)]" role="alert">
            <span>{error}</span>
            <div className="flex items-center gap-2">
              {trimmedQuery.length >= 2 && (
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitCustomLocation();
                  }}
                  className="min-h-[44px] px-2 font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg"
                >
                  Use &ldquo;{trimmedQuery}&rdquo;
                </button>
              )}
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  retry();
                }}
                className="min-h-[44px] px-2 font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg"
              >
                Retry
              </button>
            </div>
          </div>
        )}
        {open && !loading && !error && trimmedQuery.length >= 2 && suggestions.length === 0 && (
          <div className="mt-2 rounded-xl border border-arv-line dark:border-white/[0.09] bg-white dark:bg-arv-surface-raised px-3.5 py-1.5 flex items-center justify-between gap-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            <span>No matching places found</span>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commitCustomLocation();
              }}
              className="min-h-[44px] px-2 font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:underline shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg"
            >
              Use &ldquo;{trimmedQuery}&rdquo;
            </button>
          </div>
        )}
        {open && suggestions.length > 0 && (
          <div className="mt-2 rounded-xl border border-arv-line dark:border-white/[0.09] bg-white dark:bg-arv-surface-raised shadow-xl max-h-48 overflow-y-auto divide-y divide-[var(--arv-border-subtle)] dark:divide-white/[0.06]">
            {suggestions.map((item, i) => (
              <button
                key={`${item.lat}-${item.lon}-${i}`}
                type="button"
                onMouseDown={() => {
                  dispatch({ type: 'SET_LOCATION', payload: item.displayName });
                  setQuery(item.displayName);
                  setOpen(false);
                }}
                className="w-full min-h-[44px] text-left px-3.5 py-2.5 text-sm text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple"
              >
                {item.displayName}
              </button>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

export function SchedulingPanel({ defaultOpen = false }) {
  const { state, dispatch } = useCreatePostState();
  const [showPicker, setShowPicker] = useState(Boolean(state.scheduledTime));
  const isInvalidPast = Boolean(
    state.scheduledTime && new Date(state.scheduledTime).getTime() <= Date.now()
  );
  const applySchedulePreset = (date) => {
    if (!date) return;
    dispatch({ type: 'SET_SCHEDULED_TIME', payload: date.toISOString() });
    setShowPicker(true);
  };
  const tomorrowMorning = () => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
    return date;
  };

  return (
    <Panel icon={Clock} title="Publish Schedule" defaultOpen={defaultOpen}>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setShowPicker((v) => !v)}
          aria-expanded={showPicker}
          className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] hover:bg-arvdoul-indigo/15 dark:hover:bg-[color-mix(in_srgb,var(--arv-brand-electric)_20%,transparent)] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          {showPicker ? 'Hide scheduler' : 'Schedule date & time'}
        </button>
        {state.scheduledTime && (
          <button
            type="button"
            onClick={() => {
              dispatch({ type: 'SET_SCHEDULED_TIME', payload: null });
              setShowPicker(false);
            }}
            className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-medium text-arv-ink-secondary hover:text-[var(--arv-error)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            Publish now instead
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => {
            const date = new Date(Date.now() + 60 * 60 * 1000);
            date.setSeconds(0, 0);
            applySchedulePreset(date);
          }}
          className="min-h-[36px] rounded-lg border border-arv-line bg-arv-surface-inset px-2.5 text-[11px] font-semibold text-arv-ink-secondary hover:text-arv-ink"
        >
          In 1 hour
        </button>
        <button
          type="button"
          onClick={() => applySchedulePreset(tomorrowMorning())}
          className="min-h-[36px] rounded-lg border border-arv-line bg-arv-surface-inset px-2.5 text-[11px] font-semibold text-arv-ink-secondary hover:text-arv-ink"
        >
          Tomorrow 9:00
        </button>
        <button
          type="button"
          onClick={() => {
            const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
            date.setSeconds(0, 0);
            applySchedulePreset(date);
          }}
          className="min-h-[36px] rounded-lg border border-arv-line bg-arv-surface-inset px-2.5 text-[11px] font-semibold text-arv-ink-secondary hover:text-arv-ink"
        >
          In 1 week
        </button>
      </div>
      {showPicker && (
        <Suspense
          fallback={
            <div className="min-h-[44px] px-3.5 flex items-center text-xs text-arv-ink-secondary dark:text-arv-ink-secondary bg-arv-surface-inset dark:bg-arv-surface-raised rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
              Loading scheduler...
            </div>
          }
        >
          <DateTimePicker
            selected={state.scheduledTime ? new Date(state.scheduledTime) : null}
            onChange={(date) =>
              dispatch({ type: 'SET_SCHEDULED_TIME', payload: date ? date.toISOString() : null })
            }
            showTimeSelect
            minDate={new Date()}
            dateFormat="Pp"
            placeholderText="Select date and time"
            className={INPUT_CLASS}
            aria-label="Scheduled publish date and time"
          />
        </Suspense>
      )}
      {state.scheduledTime && (
        <p className={`text-xs ${isInvalidPast ? 'text-[var(--arv-error)]' : 'text-arv-ink-secondary dark:text-arv-ink-secondary'}`}>
          {isInvalidPast
            ? 'Please choose a future date and time.'
            : `Publishes automatically at ${new Date(state.scheduledTime).toLocaleString()}.`}
        </p>
      )}
    </Panel>
  );
}

export function InsightsPanel({ defaultOpen = false }) {
  const { state } = useCreatePostState();
  const { getPredictions } = useCreatePostServices();
  return (
    <Panel icon={TrendingUp} title="Post Forecast" defaultOpen={defaultOpen}>
      {!state.insights ? (
        <button
          type="button"
          onClick={getPredictions}
          className="min-h-[44px] px-4 py-2 text-xs font-semibold rounded-xl text-onmedia flex items-center gap-2 hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          style={{ background: BRAND_GRADIENT }}
        >
          <BarChart2 className="w-4 h-4" />
          <span>Estimate performance</span>
        </button>
      ) : (
        <div className="space-y-2.5">
          <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
            <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.06]">
              <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block">Reach</span>
              <span className="font-semibold text-arv-ink dark:text-arv-ink">{state.insights.reach}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.06]">
              <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block">Engagement</span>
              <span className="font-semibold text-arv-ink dark:text-arv-ink">{state.insights.engagement}%</span>
            </div>
            <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.06]">
              <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block">Viral Score</span>
              <span className="font-semibold text-arv-ink dark:text-arv-ink">{state.insights.viralScore}%</span>
            </div>
          </div>
          {state.insights.suggestedWindow && (
            <div className="text-xs text-arv-ink-secondary dark:text-arv-ink">
              <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">Suggested window: </span>
              {state.insights.suggestedWindow}
            </div>
          )}
          {Array.isArray(state.insights.factors) && state.insights.factors.length > 0 && (
            <ul className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary list-disc pl-4 space-y-0.5">
              {state.insights.factors.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-arv-ink-muted dark:text-arv-ink-secondary">
            Heuristic estimates from your draft — not a guarantee of performance.
          </p>
        </div>
      )}
    </Panel>
  );
}

export function ModerationStatus({ defaultOpen = false }) {
  const { state } = useCreatePostState();
  return (
    <Panel icon={Shield} title="Safety Screening" defaultOpen={defaultOpen}>
      {state.moderationStatus ? (
        state.moderationStatus.unknown ? (
          <div className="p-3 rounded-xl text-xs flex items-center gap-2 bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Moderation check unavailable — content was not screened.</span>
          </div>
        ) : state.moderationStatus.approved ? (
          <div className="p-3 rounded-xl text-xs flex items-center gap-2 bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)]">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Content passed moderation
              {state.moderationStatus.needsReview && ' (flagged for review)'}
            </span>
          </div>
        ) : (
          <div className="p-3 rounded-xl text-xs flex items-center gap-2 bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>
              Content flagged: {(state.moderationStatus.flags || []).join(', ') || 'Needs review'}
            </span>
          </div>
        )
      ) : (
        <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
          Your post will be screened automatically as you compose.
        </p>
      )}
    </Panel>
  );
}

export function PostPreview() {
  const { state } = useCreatePostState();
  const { user } = useAuth();

  const authorName = pickDisplayName([user?.displayName, user?.username], { fallback: 'You' });
  const authorUsername = deriveHandle(user?.username) || deriveHandle(user?.email) || '';
  const authorPhoto = user?.photoURL || '';

  const mediaPreviews = useMemo(() => {
    if (!state.mediaItems?.length || state.postType === 'audio') return null;
    const previews = state.mediaItems.slice(0, 4);
    return (
      <div
        className={`grid gap-2 mt-3 rounded-xl overflow-hidden ${
          previews.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
        }`}
      >
        {previews.map((m, i) => (
          <div
            key={m.id || i}
            className="relative aspect-video bg-arv-surface-inset dark:bg-arv-surface-raised rounded-xl overflow-hidden border border-[color-mix(in_srgb,var(--arv-border-subtle)_40%,transparent)] dark:border-white/[0.08]"
          >
            {m.type === 'video' ? (
              m.thumbnailUrl || m.thumbnail ? (
                <div className="relative w-full h-full">
                  <LazyImage
                    src={m.thumbnailUrl || m.thumbnail}
                    alt={m.alt || m.name || 'Video thumbnail'}
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                    <Play className="w-8 h-8 text-onmedia" />
                  </div>
                </div>
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-arv-surface-raised text-arv-ink-muted">
                  <Play className="w-8 h-8 opacity-80" />
                </div>
              )
            ) : (
              <LazyImage
                src={m.preview || m.url}
                alt={m.alt || m.name || 'Post media preview'}
                className="w-full h-full object-cover"
              />
            )}
          </div>
        ))}
      </div>
    );
  }, [state.mediaItems, state.postType]);

  return (
    <div className={`rounded-2xl border p-4 sm:p-5 space-y-3 ${SURFACE_WELL_CLASS}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {authorPhoto ? (
            <LazyImage
              src={authorPhoto}
              alt={authorName}
              className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
            />
          ) : (
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center text-onmedia font-bold text-sm shrink-0"
              style={{ background: BRAND_GRADIENT }}
            >
              {authorName[0]?.toUpperCase() || 'U'}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-arv-ink dark:text-arv-ink truncate">
              <span className="truncate">{authorName}</span>
              {authorUsername && (
                <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary font-normal truncate">
                  @{authorUsername}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              <span className="capitalize">{state.postType}</span>
              <span aria-hidden="true">·</span>
              <span>Preview</span>
              {state.location && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[160px]">{state.location}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {state.content ? (
        <p className="text-sm text-arv-ink dark:text-arv-ink whitespace-pre-wrap leading-relaxed">
          {state.content}
        </p>
      ) : (
        <p className="text-sm text-arv-ink-muted italic">No caption text provided</p>
      )}

      {mediaPreviews}

      {state.postType === 'audio' && (state.typeData?.audio?.previewUrl || state.typeData?.audio?.url) && (
        <div className="p-3.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 flex items-center gap-3">
          {state.typeData.audio.coverUrl ? (
            <LazyImage
              src={state.typeData.audio.coverUrl}
              alt={state.typeData.audio.title || 'Audio cover'}
              className="w-12 h-12 rounded-lg object-cover shrink-0"
            />
          ) : (
            <div className="w-12 h-12 rounded-lg bg-arvdoul-indigo/12 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center shrink-0">
              <Music className="w-5 h-5" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-arv-ink dark:text-arv-ink truncate">
              {state.typeData.audio.title || 'Untitled Audio'}
            </p>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
              {state.typeData.audio.artist || 'Creator mix'}
              {state.typeData.audio.genre ? ` · ${state.typeData.audio.genre}` : ''}
            </p>
          </div>
        </div>
      )}

      {state.postType === 'poll' && state.typeData?.poll?.options?.length > 0 && (
        <div className="space-y-2 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
          {state.typeData.poll.options
            .filter((o) => o && o.trim())
            .map((opt, i) => (
              <div
                key={i}
                className="px-3 py-2 rounded-lg border border-arv-line dark:border-white/[0.08] text-xs font-medium text-arv-ink dark:text-arv-ink bg-white dark:bg-arv-surface-raised"
              >
                {opt}
              </div>
            ))}
          {state.pollClosesAt && (
            <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">
              Closes {new Date(state.pollClosesAt).toLocaleString()}
            </p>
          )}
        </div>
      )}

      {state.postType === 'event' && state.typeData?.event && (
        <div className="p-3.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl text-onmedia flex items-center justify-center shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            <Calendar className="w-5 h-5" />
          </div>
          <div className="text-xs min-w-0">
            <p className="font-semibold text-arv-ink dark:text-arv-ink truncate">
              {state.typeData.event.location || 'Online Event'}
            </p>
            <p className="text-arv-ink-secondary dark:text-arv-ink-secondary">
              {state.typeData.event.date
                ? new Date(state.typeData.event.date).toLocaleString()
                : 'Date not set'}
            </p>
          </div>
        </div>
      )}

      {state.postType === 'link' && (() => {
        const safeLinkUrl = sanitizeExternalUrl(state.typeData?.link?.url);
        return safeLinkUrl ? (
          <a
            href={safeLinkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 p-3 rounded-xl border border-arv-line dark:border-white/[0.08] bg-arv-canvas-elevated dark:bg-arv-surface-raised text-xs text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:underline"
          >
            <Link2 className="w-4 h-4 shrink-0" />
            <span className="truncate">{state.typeData.link.title || state.typeData.link.url}</span>
          </a>
        ) : null;
      })()}

      {state.commercialSettings?.disclosureType && state.commercialSettings.disclosureType !== 'none' && (
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
            <Megaphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {state.commercialSettings.disclosureType === 'own_promotion' && 'Promotional content'}
              {state.commercialSettings.disclosureType === 'paid_partnership' &&
                `Paid partnership${state.commercialSettings.brandPartnerName ? ` with ${state.commercialSettings.brandPartnerName}` : ''}`}
              {state.commercialSettings.disclosureType === 'sponsored_ad' && 'Sponsored'}
            </span>
          </div>
          {state.commercialSettings.promoCode && (
            <span className="font-mono text-[11px] font-semibold text-arv-ink dark:text-arv-ink">
              Code: {state.commercialSettings.promoCode}
            </span>
          )}
        </div>
      )}

      {(state.commercialSettings?.affiliateUrl || state.commercialSettings?.productTag) && (
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_75%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] flex items-center justify-between gap-2 text-xs">
          <span className="text-arv-ink dark:text-arv-ink truncate">
            {state.commercialSettings.productTag || state.commercialSettings.affiliateLabel || 'Featured product or link'}
          </span>
          {state.commercialSettings.affiliateUrl && (
            <span className="text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] font-semibold shrink-0">
              {state.commercialSettings.ctaLabel || 'Learn More'}
            </span>
          )}
        </div>
      )}

      {state.hashtags?.length > 0 && (
        <div className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary flex flex-wrap gap-x-2 gap-y-1">
          {state.hashtags.map((tag) => (
            <span key={tag}>#{tag.replace(/^#/, '')}</span>
          ))}
        </div>
      )}

      <div className="pt-2.5 border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 flex items-center justify-between text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
        <span>Preview — engagement appears after publishing</span>
        <span className="flex items-center gap-1.5 font-medium text-arv-ink dark:text-arv-ink">
          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
          {VISIBILITY_OPTIONS.find((o) => o.value === state.visibility)?.label || 'Public'}
        </span>
      </div>
    </div>
  );
}

export function ReviewSummary() {
  const { state, dispatch } = useCreatePostState();
  const { saveDraft, saveAsTemplate } = useCreatePostServices();
  const mediaMissingAlt = (state.mediaItems || []).filter(
    (item) => ['image', 'video'].includes(item?.type) && !String(item?.alt || '').trim()
  ).length;

  return (
    <div className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
              Review and Finalize
            </h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Verify how your post appears before publishing
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={saveDraft}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] text-xs font-semibold text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Draft</span>
          </button>
          <button
            type="button"
            onClick={saveAsTemplate}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arvdoul-indigo/25 dark:border-[color-mix(in_srgb,var(--arv-brand-electric)_25%,transparent)] text-xs font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:bg-arvdoul-indigo/10 dark:hover:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] transition-colors flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <LayoutTemplate className="w-3.5 h-3.5" />
            <span>Save Template</span>
          </button>
        </div>
      </div>

      <PostPreview />

      <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08]">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block text-[11px]">Visibility</span>
          <span className="font-semibold text-arv-ink dark:text-arv-ink">
            {VISIBILITY_OPTIONS.find((o) => o.value === state.visibility)?.label || 'Public'}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08]">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block text-[11px]">Media</span>
          <span className="font-semibold text-arv-ink dark:text-arv-ink">
            {state.mediaItems.length} attached
          </span>
        </div>
        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08]">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block text-[11px]">Schedule</span>
          <span className="font-semibold text-arv-ink dark:text-arv-ink truncate block">
            {state.scheduledTime ? new Date(state.scheduledTime).toLocaleDateString() : 'Immediate'}
          </span>
        </div>
      </div>

      {mediaMissingAlt > 0 && (
        <p
          role="status"
          className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary rounded-xl border border-arv-line dark:border-white/10 px-3 py-2"
        >
          {mediaMissingAlt} {mediaMissingAlt === 1 ? 'item has' : 'items have'} no alt text. Adding a
          description improves accessibility before you publish.
        </p>
      )}

      {state.error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)] text-xs font-medium flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="flex-1">{state.error}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => dispatch({ type: 'CLEAR_ERROR' })}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
