// src/screens/CreatePost/CreatePoll.jsx
import React, { useEffect, useCallback, useState, useRef, useMemo, Suspense } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { CheckCircle2, CheckSquare, Circle, Edit3, Eye, Plus, Save, X } from 'lucide-react';
import LoadingSpinner from '../../components/Shared/LoadingSpinner';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useCreatePostState, useCreatePostServices } from './CreatePostContext.jsx';
import { INPUT_CLASS, SURFACE_GLASS_CLASS, SURFACE_WELL_CLASS } from './createPostConstants.js';
import { lazyWithRetry } from '../../utils/lazyWithRetry.js';
import 'react-datepicker/dist/react-datepicker.css';

const DateTimePicker = lazyWithRetry(() => import('react-datepicker'), 'PollDateTimePicker');

const MAX_OPTIONS = 5;
const MIN_OPTIONS = 2;
const MAX_QUESTION_LEN = 200;
const MAX_OPTION_LEN = 100;

const normalise = (str) =>
  str
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ');

const PollPreview = React.memo(({ question, options, allowMultiple, closesAt }) => (
  <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-3`}>
    <div className="flex items-center justify-between gap-2">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">
        Poll Preview
      </p>
      {closesAt && (
        <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
          Closes {new Date(closesAt).toLocaleString()}
        </span>
      )}
    </div>
    <h3 className="font-semibold text-base text-arv-ink dark:text-arv-ink">
      {question || 'Your poll question'}
    </h3>
    <div className="space-y-2">
      {options.map((opt, idx) => (
        <div
          key={opt.id}
          className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border ${SURFACE_WELL_CLASS}`}
        >
          {allowMultiple ? (
            <CheckSquare className="w-4 h-4 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] shrink-0" />
          ) : (
            <Circle className="w-4 h-4 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] shrink-0" />
          )}
          <span className="text-sm text-arv-ink dark:text-arv-ink">
            {opt.value || `Option ${idx + 1}`}
          </span>
        </div>
      ))}
    </div>
    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
      Live vote counts appear after publishing
    </p>
  </div>
));

export default function CreatePoll() {
  const { state, dispatch } = useCreatePostState();
  const { saveDraft, autoSaveStatus, lastSavedAt } = useCreatePostServices();

  const poll = state.typeData.poll;
  const pollClosesAt = state.pollClosesAt;
  const rawOptions = useMemo(() => (Array.isArray(poll.options) ? poll.options : []), [poll.options]);

  // Seed default 2 blank options once if entering a fresh poll (without dirtying draft/history)
  useEffect(() => {
    if (rawOptions.length === 0) {
      dispatch({ type: 'SEED_POLL_OPTIONS', payload: ['', ''] });
    }
  }, [rawOptions.length, dispatch]);

  const optionIdsRef = useRef([]);
  const optionsWithIds = useMemo(() => {
    const nextIds = [...optionIdsRef.current];
    while (nextIds.length < rawOptions.length) nextIds.push(uuidv4());
    if (nextIds.length > rawOptions.length) nextIds.length = rawOptions.length;
    optionIdsRef.current = nextIds;
    return rawOptions.map((val, idx) => ({ id: nextIds[idx], value: val }));
  }, [rawOptions]);

  const updateOption = useCallback(
    (id, value) => {
      const idx = optionsWithIds.findIndex((opt) => opt.id === id);
      if (idx === -1) return;
      const next = [...rawOptions];
      next[idx] = value;
      dispatch({ type: 'SET_POLL_OPTIONS', payload: next });
    },
    [rawOptions, dispatch, optionsWithIds]
  );

  const addOption = useCallback(() => {
    if (rawOptions.length >= MAX_OPTIONS) {
      toast.error(`Maximum ${MAX_OPTIONS} options allowed`);
      return;
    }
    optionIdsRef.current = [...optionIdsRef.current, uuidv4()];
    dispatch({ type: 'SET_POLL_OPTIONS', payload: [...rawOptions, ''] });
  }, [rawOptions, dispatch]);

  const removeOption = useCallback(
    (id) => {
      if (rawOptions.length <= MIN_OPTIONS) {
        toast.error('A poll must have at least 2 options');
        return;
      }
      const idx = optionsWithIds.findIndex((opt) => opt.id === id);
      if (idx === -1) return;
      optionIdsRef.current = optionIdsRef.current.filter((_, i) => i !== idx);
      dispatch({ type: 'SET_POLL_OPTIONS', payload: rawOptions.filter((_, i) => i !== idx) });
    },
    [rawOptions, dispatch, optionsWithIds]
  );

  const hasDuplicates = useMemo(() => {
    const values = rawOptions.map((o) => o.trim()).filter(Boolean);
    const normalised = values.map(normalise);
    return new Set(normalised).size !== normalised.length;
  }, [rawOptions]);

  const warnedDuplicates = useRef(false);
  useEffect(() => {
    if (hasDuplicates) {
      if (!warnedDuplicates.current) {
        warnedDuplicates.current = true;
        toast.warning('Duplicate options detected. Please make each option unique.', {
          id: 'dup-poll',
          duration: 4000,
        });
      }
    } else {
      warnedDuplicates.current = false;
      toast.dismiss('dup-poll');
    }
  }, [hasDuplicates]);

  useEffect(() => {
    const ready =
      state.content.trim().length > 0 &&
      rawOptions.filter((o) => o.trim()).length >= MIN_OPTIONS &&
      !hasDuplicates;
    dispatch({ type: 'SET_CONTENT_READY', payload: ready });
  }, [state.content, rawOptions, dispatch, hasDuplicates]);

  const handleOptionKeyDown = useCallback(
    (e, idx) => {
      if (e.key === 'Enter' && idx === rawOptions.length - 1) {
        e.preventDefault();
        addOption();
      }
    },
    [addOption, rawOptions.length]
  );

  const handleExpiryChange = (date) => {
    if (!date) {
      dispatch({ type: 'SET_POLL_EXPIRY', payload: null });
      return;
    }
    const now = new Date();
    if (date <= now) {
      const sameDay =
        date.getFullYear() === now.getFullYear() &&
        date.getMonth() === now.getMonth() &&
        date.getDate() === now.getDate();
      if (sameDay) {
        const bumped = new Date(now.getTime() + 60 * 60 * 1000);
        dispatch({ type: 'SET_POLL_EXPIRY', payload: bumped.toISOString() });
        toast.info('Poll expiry set to 1 hour from now — adjust time if needed');
        return;
      }
      toast.error('Expiry must be in the future');
      return;
    }
    dispatch({ type: 'SET_POLL_EXPIRY', payload: date.toISOString() });
  };

  const [previewOpen, setPreviewOpen] = useState(false);
  const showMultipleChoice = rawOptions.length >= 2;

  return (
    <div className="max-w-3xl mx-auto w-full py-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-arv-ink dark:text-arv-ink">
            Create Poll
          </h2>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            Gather community votes with clear choices
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            aria-pressed={previewOpen}
            aria-label={previewOpen ? 'Switch to poll editor' : 'Preview poll'}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-xs font-semibold text-arv-ink dark:text-arv-ink hover:bg-white dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {previewOpen ? <Edit3 className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{previewOpen ? 'Edit' : 'Preview'}</span>
          </button>

          <button
            type="button"
            onClick={saveDraft}
            disabled={autoSaveStatus === 'saving'}
            aria-label="Save draft"
            className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia transition-opacity hover:opacity-95 flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
          >
            {autoSaveStatus === 'saving' ? (
              <LoadingSpinner size="xs" color="white" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>Save Draft</span>
          </button>
        </div>
      </div>

      <div className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}>
        <div>
          <label
            htmlFor="poll-question-input"
            className="text-xs font-semibold text-arv-ink dark:text-arv-ink mb-1.5 block tabular-nums"
          >
            Question ({state.content.length}/{MAX_QUESTION_LEN})
          </label>
          <input
            id="poll-question-input"
            type="text"
            value={state.content}
            onChange={(e) => {
              if (e.target.value.length <= MAX_QUESTION_LEN) {
                dispatch({ type: 'SET_CONTENT', payload: e.target.value });
              }
            }}
            placeholder="Ask a question..."
            maxLength={MAX_QUESTION_LEN}
            className={INPUT_CLASS}
            autoFocus
            aria-label="Poll question"
          />
        </div>

        <div>
          <span className="text-xs font-semibold text-arv-ink dark:text-arv-ink mb-2 block tabular-nums">
            Options ({rawOptions.length}/{MAX_OPTIONS})
          </span>
          <div className="space-y-2.5">
            {optionsWithIds.map((opt, idx) => (
              <div
                key={opt.id}
                className={`flex items-center gap-2 rounded-xl border ${SURFACE_WELL_CLASS} pl-3.5 pr-1.5 py-1 focus-within:ring-2 focus-within:ring-arvdoul-purple`}
              >
                <input
                  type="text"
                  value={opt.value}
                  onChange={(e) => {
                    if (e.target.value.length <= MAX_OPTION_LEN) {
                      updateOption(opt.id, e.target.value);
                    }
                  }}
                  onKeyDown={(e) => handleOptionKeyDown(e, idx)}
                  placeholder={`Option ${idx + 1}`}
                  maxLength={MAX_OPTION_LEN}
                  className="flex-1 bg-transparent py-2 text-sm text-arv-ink dark:text-arv-ink outline-none placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-secondary"
                  aria-label={`Option ${idx + 1}`}
                />
                <button
                  type="button"
                  onClick={() => removeOption(opt.id)}
                  disabled={rawOptions.length <= MIN_OPTIONS}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  aria-label={`Remove option ${idx + 1}`}
                  title={rawOptions.length <= MIN_OPTIONS ? 'At least 2 options required' : 'Remove option'}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={addOption}
            disabled={rawOptions.length >= MAX_OPTIONS}
            className="mt-3 min-h-[44px] px-4 py-2 text-xs font-semibold text-onmedia rounded-xl transition-opacity flex items-center gap-1.5 disabled:opacity-45 hover:opacity-95 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
            aria-label="Add poll option"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add option</span>
          </button>
        </div>

        <div className="pt-2 border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 space-y-3">
          {showMultipleChoice && (
            <label className="flex items-center gap-2.5 text-sm text-arv-ink dark:text-arv-ink cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={!!poll.allowMultiple}
                onChange={(e) =>
                  dispatch({ type: 'SET_ALLOW_MULTIPLE', payload: e.target.checked })
                }
                aria-label="Allow multiple choices"
                className="w-4 h-4 rounded accent-arvdoul-indigo dark:accent-[var(--arv-brand-electric)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              />
              <span>Allow multiple choices</span>
            </label>
          )}

          <div>
            <label
              id="poll-expiry-label"
              htmlFor="poll-expiry-picker"
              className="text-xs font-semibold text-arv-ink dark:text-arv-ink block mb-1.5"
            >
              Poll expiry (optional)
            </label>
            <Suspense
              fallback={
                <div className="min-h-[44px] px-3.5 flex items-center text-xs text-arv-ink-secondary dark:text-arv-ink-secondary bg-arv-surface-inset dark:bg-arv-surface-raised rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
                  Loading date picker...
                </div>
              }
            >
              <DateTimePicker
                id="poll-expiry-picker"
                selected={pollClosesAt ? new Date(pollClosesAt) : null}
                onChange={handleExpiryChange}
                showTimeSelect
                dateFormat="Pp"
                placeholderText="Select closing date and time"
                minDate={new Date()}
                className={INPUT_CLASS}
                ariaLabelledBy="poll-expiry-label"
              />
            </Suspense>
          </div>
        </div>

        <div className="flex items-center justify-end text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums" aria-live="polite">
          {autoSaveStatus === 'saving' && (
            <span className="flex items-center gap-1.5">
              <LoadingSpinner size="xs" /> Saving draft...
            </span>
          )}
          {autoSaveStatus === 'saved' && lastSavedAt && (
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)]" />
              Saved {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>
      </div>

      <AnimatePresence>
        {previewOpen && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
          >
            <PollPreview
              question={state.content}
              options={optionsWithIds}
              allowMultiple={poll.allowMultiple}
              closesAt={pollClosesAt}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}