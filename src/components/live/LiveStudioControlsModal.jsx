import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Radio,
  Camera,
  Video,
  VideoOff,
  Mic,
  MicOff,
  SwitchCamera,
  Globe,
  UsersRound,
  Lock,
  Gift,
  Sparkles,
  Target,
  AlertCircle,
  Loader2,
  X,
  RefreshCw,
} from 'lucide-react';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';

const GOAL_PRESETS = [0, 100, 500, 1000, 5000];

export default function LiveStudioControlsModal({
  open,
  mode = 'start', // 'start' | 'edit'
  onClose,
  isDark,
  categories = ['General', 'Music', 'Gaming', 'Talk & Q&A', 'Education', 'Creator', 'Lifestyle'],
  eligibility,
  eligibilityLoading,
  onRetryEligibility,
  onResumeStream,
  initialValues = {},
  onSubmit,
  submitting = false,
  // Optional pre-flight camera/mic preview (start mode)
  previewStream = null,
  previewError = null,
  isPreviewMicMuted = false,
  isPreviewCamOff = false,
  onTogglePreviewMic,
  onTogglePreviewCam,
  onFlipPreviewCamera,
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('General');
  const [visibility, setVisibility] = useState('public');
  const [giftsEnabled, setGiftsEnabled] = useState(true);
  const [tipsEnabled, setTipsEnabled] = useState(true);
  const [coinGoal, setCoinGoal] = useState(0);
  const [customGoal, setCustomGoal] = useState('');
  const previewVideoRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setTitle(initialValues.title || '');
    setCategory(initialValues.category || 'General');
    setVisibility(initialValues.visibility || 'public');
    setGiftsEnabled(initialValues.giftsEnabled ?? true);
    setTipsEnabled(initialValues.tipsEnabled ?? true);
    const goalVal = Number(initialValues.coinGoal) || 0;
    setCoinGoal(goalVal);
    setCustomGoal(goalVal > 0 && !GOAL_PRESETS.includes(goalVal) ? String(goalVal) : '');
  }, [
    open,
    initialValues.title,
    initialValues.category,
    initialValues.visibility,
    initialValues.giftsEnabled,
    initialValues.tipsEnabled,
    initialValues.coinGoal,
  ]);

  useEffect(() => {
    if (previewVideoRef.current && previewStream) {
      previewVideoRef.current.srcObject = previewStream;
    }
  }, [previewStream, open]);

  const effectiveGoal = customGoal.trim() !== ''
    ? Math.max(0, Math.min(100000, Math.round(Number(customGoal) || 0)))
    : coinGoal;

  const isStartMode = mode === 'start';
  const blockedByEligibility = isStartMode && !eligibilityLoading && eligibility && !eligibility.canStart;

  const handleSubmit = (e) => {
    e?.preventDefault?.();
    if (submitting || blockedByEligibility) return;
    onSubmit?.({
      title: title.trim(),
      category,
      visibility,
      giftsEnabled,
      tipsEnabled,
      coinGoal: effectiveGoal,
    });
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
          onClick={onClose}
        >
          <motion.div
            initial={{ scale: 0.96, y: 12 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.96, y: 12 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="live-studio-modal-title"
            className={
              isDark
                ? 'w-full max-w-lg rounded-3xl border border-white/[0.1] bg-[#080F2E] text-white p-5 sm:p-6 shadow-2xl my-auto max-h-[90vh] overflow-y-auto'
                : 'w-full max-w-lg rounded-3xl border border-slate-200 bg-white text-slate-900 p-5 sm:p-6 shadow-2xl my-auto max-h-[90vh] overflow-y-auto'
            }
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 mb-4">
              <h2 id="live-studio-modal-title" className="text-lg font-bold flex items-center gap-2">
                <Radio className="w-5 h-5 text-rose-500" aria-hidden="true" />
                <span>{isStartMode ? 'Go Live Studio' : 'Broadcast Settings'}</span>
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close modal"
                className={
                  isDark
                    ? 'min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center hover:bg-white/10 text-slate-300 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                    : 'min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center hover:bg-slate-100 text-slate-600 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                }
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Eligibility Banner (Start mode) */}
            {isStartMode && eligibilityLoading && (
              <div className={isDark ? 'mb-4 p-3 rounded-2xl bg-white/[0.05] border border-white/[0.08] flex items-center gap-2.5 text-xs text-slate-300' : 'mb-4 p-3 rounded-2xl bg-slate-50 border border-slate-200 flex items-center gap-2.5 text-xs text-slate-600'}>
                <Loader2 className="w-4 h-4 animate-spin text-rose-500 shrink-0" />
                <span>Checking broadcast eligibility and room limits…</span>
              </div>
            )}

            {blockedByEligibility && (
              <div className="mb-4 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                  <p className={isDark ? 'text-rose-200 font-medium' : 'text-rose-700 font-medium'}>
                    {eligibility.reason}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {eligibility.existingStreamId && onResumeStream && (
                    <button
                      type="button"
                      onClick={() => onResumeStream(eligibility.existingStreamId)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      Resume Active Stream
                    </button>
                  )}
                  {onRetryEligibility && (
                    <button
                      type="button"
                      onClick={onRetryEligibility}
                      className={isDark ? 'min-h-[40px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white font-medium flex items-center gap-1.5 cursor-pointer' : 'min-h-[40px] px-3 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 font-medium flex items-center gap-1.5 cursor-pointer'}
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Re-check
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Pre-Flight Camera Preview (Start mode) */}
            {isStartMode && (
              <div className="mb-4 rounded-2xl overflow-hidden bg-black relative aspect-video border border-white/10 flex items-center justify-center">
                {previewStream && !isPreviewCamOff ? (
                  <video
                    ref={previewVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="text-center px-4 text-slate-400 text-xs">
                    <Camera className="w-7 h-7 mx-auto mb-1.5 opacity-60" />
                    {previewError || (isPreviewCamOff ? 'Camera preview paused (audio ready)' : 'Requesting camera & mic preview…')}
                  </div>
                )}

                <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onTogglePreviewMic}
                    aria-label={isPreviewMicMuted ? 'Unmute mic preview' : 'Mute mic preview'}
                    className="min-h-[44px] min-w-[44px] rounded-full bg-black/65 backdrop-blur-md border border-white/15 text-white flex items-center justify-center hover:bg-black/80 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    {isPreviewMicMuted ? <MicOff className="w-4 h-4 text-rose-400" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={onTogglePreviewCam}
                    aria-label={isPreviewCamOff ? 'Enable camera preview' : 'Pause camera preview'}
                    className="min-h-[44px] min-w-[44px] rounded-full bg-black/65 backdrop-blur-md border border-white/15 text-white flex items-center justify-center hover:bg-black/80 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    {isPreviewCamOff ? <VideoOff className="w-4 h-4 text-rose-400" /> : <Video className="w-4 h-4" />}
                  </button>
                  {onFlipPreviewCamera && (
                    <button
                      type="button"
                      onClick={onFlipPreviewCamera}
                      aria-label="Switch camera"
                      className="min-h-[44px] min-w-[44px] rounded-full bg-black/65 backdrop-blur-md border border-white/15 text-white flex items-center justify-center hover:bg-black/80 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <SwitchCamera className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Title */}
              <div>
                <label className={isDark ? 'block text-xs font-semibold text-slate-300 mb-1.5' : 'block text-xs font-semibold text-slate-700 mb-1.5'}>
                  Broadcast Title
                </label>
                <input
                  aria-label="Stream title…"
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Stream title…"
                  maxLength={120}
                  className={
                    isDark
                      ? 'w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-white/[0.08] border border-white/10 outline-none text-sm text-white placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                      : 'w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 outline-none text-sm text-slate-900 placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                  }
                />
              </div>

              {/* Category */}
              <div>
                <label className={isDark ? 'block text-xs font-semibold text-slate-300 mb-1.5' : 'block text-xs font-semibold text-slate-700 mb-1.5'}>
                  Category
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {categories.map((cat) => {
                    const active = category === cat;
                    return (
                      <button
                        type="button"
                        key={cat}
                        onClick={() => setCategory(cat)}
                        className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                          active
                            ? 'bg-rose-600 text-white'
                            : isDark
                              ? 'bg-white/[0.07] hover:bg-white/[0.12] text-slate-300'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Audience Visibility (Start mode) */}
              {isStartMode && (
                <div>
                  <label className={isDark ? 'block text-xs font-semibold text-slate-300 mb-1.5' : 'block text-xs font-semibold text-slate-700 mb-1.5'}>
                    Audience Visibility
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'public', label: 'Public', icon: Globe },
                      { id: 'followers', label: 'Followers', icon: UsersRound },
                      { id: 'private', label: 'Private', icon: Lock },
                    ].map(({ id, label, icon: Icon }) => {
                      const active = visibility === id;
                      return (
                        <button
                          type="button"
                          key={id}
                          onClick={() => setVisibility(id)}
                          className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                            active
                              ? 'bg-rose-600 border-rose-500 text-white'
                              : isDark
                                ? 'bg-white/[0.06] border-white/10 text-slate-300 hover:bg-white/10'
                                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Smart Monetization Setup */}
              <div className={isDark ? 'p-3.5 rounded-2xl bg-white/[0.04] border border-white/[0.08] space-y-3' : 'p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3'}>
                <p className={isDark ? 'text-xs font-semibold text-slate-200 flex items-center gap-1.5' : 'text-xs font-semibold text-slate-800 flex items-center gap-1.5'}>
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  Smart Monetization
                </p>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={giftsEnabled}
                    onClick={() => setGiftsEnabled((v) => !v)}
                    className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      giftsEnabled
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                        : isDark
                          ? 'bg-white/[0.04] border-white/10 text-slate-400'
                          : 'bg-white border-slate-200 text-slate-500'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <Gift className="w-3.5 h-3.5" /> Gifts
                    </span>
                    <span className="font-semibold">{giftsEnabled ? 'On' : 'Off'}</span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={tipsEnabled}
                    onClick={() => setTipsEnabled((v) => !v)}
                    className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                      tipsEnabled
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                        : isDark
                          ? 'bg-white/[0.04] border-white/10 text-slate-400'
                          : 'bg-white border-slate-200 text-slate-500'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" /> Tips
                    </span>
                    <span className="font-semibold">{tipsEnabled ? 'On' : 'Off'}</span>
                  </button>
                </div>

                {/* Stream Coin Goal */}
                <div>
                  <label className={isDark ? 'text-[11px] font-medium text-slate-300 flex items-center gap-1.5 mb-1.5' : 'text-[11px] font-medium text-slate-600 flex items-center gap-1.5 mb-1.5'}>
                    <Target className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" />
                    Stream Coin Goal (optional)
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {GOAL_PRESETS.map((preset) => {
                      const active = customGoal.trim() === '' && coinGoal === preset;
                      return (
                        <button
                          type="button"
                          key={preset}
                          onClick={() => { setCoinGoal(preset); setCustomGoal(''); }}
                          className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-semibold tabular-nums border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                            active
                              ? 'bg-rose-600 border-rose-500 text-white'
                              : isDark
                                ? 'bg-white/[0.06] border-white/10 text-slate-300'
                                : 'bg-white border-slate-200 text-slate-700'
                          }`}
                        >
                          {preset === 0 ? 'No Goal' : `${preset.toLocaleString()}`}
                        </button>
                      );
                    })}
                    <input
                      type="number"
                      min={0}
                      max={100000}
                      step={50}
                      aria-label="Custom coin goal"
                      value={customGoal}
                      onChange={(e) => setCustomGoal(e.target.value)}
                      placeholder="Custom…"
                      className={
                        isDark
                          ? 'w-24 min-h-[34px] px-2.5 py-1 rounded-lg bg-white/[0.08] border border-white/10 text-[11px] text-white tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                          : 'w-24 min-h-[34px] px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-900 tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                      }
                    />
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className={
                    isDark
                      ? 'flex-1 min-h-[44px] py-2.5 rounded-xl bg-white/10 hover:bg-white/15 font-semibold text-sm text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                      : 'flex-1 min-h-[44px] py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 font-semibold text-sm text-slate-800 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple'
                  }
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || blockedByEligibility}
                  style={isStartMode ? undefined : { background: BRAND_GRADIENT }}
                  className={`flex-1 min-h-[44px] py-2.5 rounded-xl font-semibold text-sm text-white disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                    isStartMode ? 'bg-rose-600 hover:bg-rose-500' : ''
                  }`}
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
                  <span>
                    {submitting
                      ? (isStartMode ? 'Starting…' : 'Saving…')
                      : (isStartMode ? 'Start Stream' : 'Save Settings')}
                  </span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
