// src/components/vibes/studio/VibePreviewAndPublishModals.jsx
//
// 1. VibePreviewModal: Zero-upload, zero-publish inline Studio Preview rendered
//    verbatim through the shared <VibeRenderer interactiveMode="preview" />.
// 2. VibePublishOverlay: Honest upload lifecycle HUD with progress %,
//    Cancel Upload (cleaning orphan Storage media), Retry, and Save Draft.

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, Volume2, VolumeX, Send, Loader2, CheckCircle2, AlertCircle, RotateCcw, Shield,
  Timer, MapPin, AtSign, Link2, BarChart2, Award, HelpCircle, Minimize2
} from 'lucide-react';
import { cn } from '../../../lib/utils';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import { VIBE_UPLOAD_STATES, getAudienceMeta } from '../../../config/vibeContracts.js';
import VibeRenderer from '../VibeRenderer.jsx';
import LazyImage from '../../Shared/LazyImage.jsx';
import { useDialogA11y } from '../../../hooks/useDialogA11y.js';

export function VibePreviewModal({
  open,
  previewVibe,
  audience,
  selectedCount = 0,
  onClose,
  onPublish,
}) {
  const [muted, setMuted] = useState(false);
  const { dialogRef, handleKeyDown } = useDialogA11y({ open, onClose });

  const audienceMeta = getAudienceMeta(audience);
  const stickers = Array.isArray(previewVibe?.stickers) ? previewVibe.stickers : [];
  const pollSticker = stickers.find((s) => s.type === 'poll');
  const quizSticker = stickers.find((s) => s.type === 'quiz');
  const sliderSticker = stickers.find((s) => s.type === 'emoji_slider' || s.type === 'slider');
  const questionSticker = stickers.find((s) => s.type === 'question');
  const countdownSticker = stickers.find((s) => s.type === 'countdown');
  const gifSticker = stickers.find((s) => s.type === 'gif');
  const mentionSticker = stickers.find((s) => s.type === 'mention');
  const locationText = previewVibe?.location || stickers.find((s) => s.type === 'location')?.data?.name;
  const linkUrl = previewVibe?.linkUrl || stickers.find((s) => s.type === 'link')?.data?.url;

  return (
    <AnimatePresence>
      {open && previewVibe && (
        <motion.div
          ref={dialogRef}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 arv-media-overlay flex items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Vibe preview"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
        >
          <div className="relative w-full h-full sm:max-w-[420px] sm:h-[90vh] sm:rounded-3xl overflow-hidden bg-arv-surface-inset border border-white/15 shadow-2xl flex flex-col">
            {/* Top Preview Chrome */}
            <div className="absolute top-0 inset-x-0 z-30 p-4 flex items-center justify-between bg-gradient-to-b from-black/80 to-transparent">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-full bg-white/15 backdrop-blur text-[11px] font-bold text-onmedia border border-white/20">
                  Preview
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/55 text-[11px] font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]">
                  <Shield className="w-3 h-3" aria-hidden="true" />
                  <span>
                    {audienceMeta.label}
                    {audience === 'selected' && selectedCount > 0 ? ` (${selectedCount})` : ''}
                  </span>
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {(previewVibe.type === 'video' || previewVibe.type === 'audio' || previewVibe.music?.audioUrl) && (
                  <button
                    type="button"
                    aria-pressed={muted}
                    onClick={() => setMuted((m) => !m)}
                    aria-label={muted ? 'Unmute preview' : 'Mute preview'}
                    className="w-11 h-11 rounded-full bg-black/55 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close Vibe preview"
                  className="w-11 h-11 rounded-full bg-black/55 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Shared VibeRenderer in preview mode */}
            <div className="flex-1 min-h-0">
              <VibeRenderer
                vibe={previewVibe}
                interactiveMode="preview"
                isPaused={false}
                isMuted={muted}
              >
                {gifSticker?.data?.url && (
                  <div className="absolute top-20 right-4 z-20 w-24 rounded-2xl overflow-hidden border border-white/30 shadow-xl pointer-events-none">
                    <LazyImage src={gifSticker.data.url} alt={gifSticker.data.title || 'GIF sticker'} className="w-full h-auto" />
                  </div>
                )}

                {countdownSticker && (
                  <div className="absolute top-24 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-2xl bg-black/75 backdrop-blur border border-white/20 text-onmedia text-center shadow-xl pointer-events-none">
                    <div className="flex items-center justify-center gap-1.5 text-[11px] uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] font-bold">
                      <Timer className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{countdownSticker.data?.title || 'Countdown'}</span>
                    </div>
                    <p className="text-base font-black tabular-nums mt-0.5">{countdownSticker.data?.seconds || 0}s</p>
                  </div>
                )}

                {pollSticker && (
                  <div className="absolute bottom-36 left-4 right-4 z-20 pointer-events-none">
                    <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl space-y-2">
                      <p className="text-xs font-bold flex items-center justify-center gap-1.5">
                        <BarChart2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{pollSticker.data?.question}</span>
                      </p>
                      <div className="space-y-1.5">
                        {(pollSticker.data?.options || []).map((opt, idx) => (
                          <div key={idx} className="rounded-xl px-3 py-1.5 text-xs font-semibold bg-white/10 border border-white/15">
                            {opt}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {quizSticker && !pollSticker && (
                  <div className="absolute bottom-36 left-4 right-4 z-20 pointer-events-none">
                    <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl space-y-2">
                      <p className="text-xs font-bold flex items-center justify-center gap-1.5">
                        <Award className="w-3.5 h-3.5 text-[var(--arv-warning)]" aria-hidden="true" />
                        <span>{quizSticker.data?.question}</span>
                      </p>
                      <div className="space-y-1.5">
                        {(quizSticker.data?.options || []).map((opt, idx) => (
                          <div
                            key={idx}
                            className={cn(
                              'rounded-xl px-3 py-1.5 text-xs font-semibold border flex items-center gap-2',
                              idx === quizSticker.data?.correctOption
                                ? 'bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_60%,transparent)]'
                                : 'bg-white/10 border-white/15'
                            )}
                          >
                            <span className="text-[10px] font-bold opacity-75">{String.fromCharCode(65 + idx)}</span>
                            <span>{opt}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {sliderSticker && !pollSticker && !quizSticker && (
                  <div className="absolute bottom-36 left-4 right-4 z-20 pointer-events-none">
                    <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl space-y-2">
                      <p className="text-xs font-bold flex items-center gap-1.5">
                        <span>{sliderSticker.data?.emoji || '🔥'}</span>
                        <span>{sliderSticker.data?.prompt}</span>
                      </p>
                      <div className="h-2 rounded-full bg-white/20 overflow-hidden">
                        <div className="h-full w-2/3" style={{ background: BRAND_GRADIENT }} />
                      </div>
                    </div>
                  </div>
                )}

                {questionSticker && !pollSticker && !quizSticker && !sliderSticker && (
                  <div className="absolute bottom-36 left-4 right-4 z-20 pointer-events-none">
                    <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl space-y-1.5">
                      <p className="text-xs font-bold flex items-center gap-1.5">
                        <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{questionSticker.data?.prompt}</span>
                      </p>
                      <div className="rounded-xl px-3 py-1.5 text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] bg-white/10 border border-white/15">
                        Type your answer…
                      </div>
                    </div>
                  </div>
                )}

                {(mentionSticker || locationText || linkUrl) && (
                  <div className="absolute bottom-20 left-4 right-4 z-20 flex flex-wrap gap-1.5 pointer-events-none">
                    {mentionSticker?.data?.handle && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-black/65 border border-white/20 text-xs font-bold text-onmedia">
                        <AtSign className="w-3 h-3" aria-hidden="true" />
                        <span>{mentionSticker.data.handle}</span>
                      </span>
                    )}
                    {locationText && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-black/65 border border-white/20 text-xs font-semibold text-onmedia">
                        <MapPin className="w-3 h-3 text-[var(--arv-error)]" aria-hidden="true" />
                        <span>{locationText}</span>
                      </span>
                    )}
                    {linkUrl && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white text-onaccent text-xs font-bold">
                        <Link2 className="w-3 h-3" aria-hidden="true" />
                        <span>Link</span>
                      </span>
                    )}
                  </div>
                )}
              </VibeRenderer>
            </div>

            {/* Bottom Actions */}
            <div className="absolute bottom-0 inset-x-0 z-30 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black via-black/80 to-transparent flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-onmedia text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Back to Edit
              </button>
              <button
                type="button"
                onClick={onPublish}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl text-onmedia text-sm font-bold inline-flex items-center justify-center gap-2 shadow-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>Publish Vibe</span>
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const STATE_COPY = {
  [VIBE_UPLOAD_STATES.PREPARING]: 'Preparing your Vibe…',
  [VIBE_UPLOAD_STATES.UPLOADING]: 'Uploading media…',
  [VIBE_UPLOAD_STATES.PROCESSING]: 'Processing media…',
  [VIBE_UPLOAD_STATES.PUBLISHING]: 'Publishing to feed…',
  [VIBE_UPLOAD_STATES.PUBLISHED]: 'Vibe published!',
  [VIBE_UPLOAD_STATES.FAILED]: 'Publish failed',
  [VIBE_UPLOAD_STATES.CANCELLED]: 'Upload cancelled',
};

export function VibePublishOverlay({
  state,
  progress = null,
  error = null,
  isDark = true,
  onCancel,
  onMinimize,
  onRetry,
  onSaveDraft,
  onDismiss,
}) {
  const isVisible = state && state !== VIBE_UPLOAD_STATES.IDLE;
  const isInFlight =
    state === VIBE_UPLOAD_STATES.PREPARING ||
    state === VIBE_UPLOAD_STATES.UPLOADING ||
    state === VIBE_UPLOAD_STATES.PROCESSING ||
    state === VIBE_UPLOAD_STATES.PUBLISHING;
  const isFailed = state === VIBE_UPLOAD_STATES.FAILED;
  const isCancelled = state === VIBE_UPLOAD_STATES.CANCELLED;
  // A percentage is only shown once a real byte/step measurement exists. Before
  // that the bar stays indeterminate, so the HUD never invents progress.
  const numericProgress =
    typeof progress === 'number' && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, Math.round(progress)))
      : null;
  const hasMeasuredProgress = numericProgress !== null && numericProgress > 0;
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: Boolean(isVisible),
    onClose: () => { if (!isInFlight) onDismiss?.(); },
  });

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          ref={dialogRef}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 arv-media-overlay flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Vibe upload progress"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
        >
          <motion.div
            initial={{ scale: 0.94, y: 12 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.94, y: 12 }}
            className={cn(
              'w-full max-w-sm rounded-3xl p-6 border shadow-2xl space-y-4 text-center',
              isDark ? 'bg-arv-surface-inset border-white/10 text-onmedia' : 'bg-white border-arv-line text-arv-ink'
            )}
          >
            <div className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center bg-white/10">
              {isFailed || isCancelled ? (
                <AlertCircle className="w-6 h-6 text-[var(--arv-error)]" aria-hidden="true" />
              ) : state === VIBE_UPLOAD_STATES.PUBLISHED ? (
                <CheckCircle2 className="w-6 h-6 text-[var(--arv-success)]" aria-hidden="true" />
              ) : (
                <Loader2 className="w-6 h-6 text-[var(--arv-info)] animate-spin" aria-hidden="true" />
              )}
            </div>

            <div>
              <h3 className="text-base font-bold">{STATE_COPY[state] || 'Publishing…'}</h3>
              {error && (
                <p role="alert" className={cn('text-xs mt-1.5', isDark ? 'text-[var(--arv-error)]' : 'text-[var(--arv-error)]')}>
                  {error}
                </p>
              )}
            </div>

            {isInFlight && (
              <div className="space-y-2">
                <div className={cn('h-2.5 rounded-full overflow-hidden', isDark ? 'bg-white/10' : 'bg-arv-surface-secondary')}>
                  <div
                    className={cn(
                      'h-full rounded-full',
                      hasMeasuredProgress
                        ? 'transition-all duration-300 ease-out'
                        : 'arv-progress-indeterminate'
                    )}
                    style={{
                      width: hasMeasuredProgress ? `${Math.max(4, numericProgress)}%` : undefined,
                      background: BRAND_GRADIENT,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className={cn(isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                    {state === VIBE_UPLOAD_STATES.PREPARING && 'Preparing & optimizing'}
                    {state === VIBE_UPLOAD_STATES.UPLOADING && 'Uploading media securely'}
                    {state === VIBE_UPLOAD_STATES.PROCESSING && 'Finalizing Vibe details'}
                    {state === VIBE_UPLOAD_STATES.PUBLISHING && 'Publishing to Vibes feed'}
                  </span>
                  {hasMeasuredProgress && (
                    <span className={cn('font-mono font-bold tabular-nums', isDark ? 'text-onmedia' : 'text-arv-ink')}>
                      {numericProgress}%
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              {isInFlight && onMinimize && (
                <button
                  type="button"
                  onClick={onMinimize}
                  className="w-full min-h-[44px] py-2.5 rounded-2xl text-onmedia text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Continue in background</span>
                </button>
              )}

              {isInFlight && (
                <button
                  type="button"
                  onClick={onCancel}
                  className={cn(
                    'w-full min-h-[44px] py-2.5 rounded-2xl text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                  )}
                >
                  Cancel Publish
                </button>
              )}

              {(isFailed || isCancelled) && (
                <>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="w-full min-h-[44px] py-2.5 rounded-2xl text-onmedia text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Retry Publish</span>
                  </button>
                  <button
                    type="button"
                    onClick={onSaveDraft}
                    className={cn(
                      'w-full min-h-[44px] py-2.5 rounded-2xl text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                    )}
                  >
                    Save Draft Locally
                  </button>
                  <button
                    type="button"
                    onClick={onDismiss}
                    className="w-full min-h-[44px] rounded-2xl text-xs font-semibold opacity-75 hover:opacity-100 py-2.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Back to Studio
                  </button>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
