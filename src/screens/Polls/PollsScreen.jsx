// src/screens/Polls/PollsScreen.jsx
//
// Real-time community polling: create a poll, vote, and watch consensus form.
// Prediction-market wagering is intentionally absent — there is no settlement
// engine to pay out or refund a pool, so no wager control is rendered.

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { Check, Plus, RefreshCw, Vote, Clock, Sparkles, Users, X } from "lucide-react";
import { toast } from 'sonner';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import pollService from '../../services/pollService';
import { resolveActorName } from '../../services/profileReadModel';
import { LazyImage } from '../../components/Shared/LazyImage';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
const CATEGORIES = ['All', 'General', 'Tech & Trends', 'Gear & Studio', 'Creator Economy'];
const DURATION_OPTIONS = [
  { label: '1 day', hours: 24 },
  { label: '3 days', hours: 72 },
  { label: '7 days', hours: 168 },
  { label: '14 days', hours: 336 },
  { label: '30 days', hours: 720 },
];

/** Honest countdown label derived from the poll's real endsAt timestamp.
 *  Returns '' when the poll has no endsAt (data unavailable) — never invents
 *  a duration. */
function formatEndsIn(endsAt) {
  if (!endsAt) return '';
  const end = new Date(endsAt).getTime();
  if (Number.isNaN(end)) return '';
  const diffMs = end - Date.now();
  if (diffMs <= 0) return 'Ended';
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 60) return `${diffMins}m left`;
  const diffHrs = Math.floor(diffMins / 60);
  if (diffHrs < 24) return `${diffHrs}h left`;
  return `${Math.floor(diffHrs / 24)}d left`;
}

const POLLS_WARM_PREFIX = 'arvdoul_polls_warm_';
const POLLS_WARM_TTL_MS = 10 * 60 * 1000;

function readWarmPolls(category, userId) {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(`${POLLS_WARM_PREFIX}${userId || 'anon'}_${category}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    if (Date.now() - (Number(parsed.ts) || 0) > POLLS_WARM_TTL_MS) return null;
    return parsed.items;
  } catch {
    return null;
  }
}

function writeWarmPolls(category, userId, items) {
  if (typeof window === 'undefined' || !window.localStorage || !Array.isArray(items)) return;
  try {
    window.localStorage.setItem(
      `${POLLS_WARM_PREFIX}${userId || 'anon'}_${category}`,
      JSON.stringify({ ts: Date.now(), items: items.slice(0, 30) })
    );
  } catch (error) { logIgnored('src/screens/Polls/PollsScreen.jsx:66')(error);
    /* best-effort cache */
  }
}

export default function PollsScreen() {
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { user } = useAuth();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const [selectedCategory, setSelectedCategory] = useState('All');
  const [polls, setPolls] = useState(() => readWarmPolls('All', user?.uid) || []);
  const [loading, setLoading] = useState(() => !(readWarmPolls('All', user?.uid)?.length > 0));
  const [loadError, setLoadError] = useState(null);
  const [votingPollId, setVotingPollId] = useState(null);

  // Create Poll modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [newQuestion, setNewQuestion] = useState('');
  const [newCategory, setNewCategory] = useState('Tech & Trends');
  const [newDurationHours, setNewDurationHours] = useState(168);
  const [optionsList, setOptionsList] = useState(['', '']);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadPolls = useCallback(async ({ silent = false } = {}) => {
    const warm = readWarmPolls(selectedCategory, user?.uid);
    if (warm && warm.length > 0) {
      setPolls(warm);
      setLoading(false);
      silent = true;
    } else if (!silent) {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const data = await pollService.getPolls(selectedCategory, user?.uid);
      setPolls(data);
      writeWarmPolls(selectedCategory, user?.uid, data);
    } catch (err) {
      if (!warm || warm.length === 0) {
        setLoadError(err?.message || 'Failed to load polls');
        toast.error('Failed to load polls');
      }
    } finally {
      setLoading(false);
    }
  }, [selectedCategory, user?.uid]);

  useEffect(() => {
    loadPolls();
  }, [loadPolls]);

  const handleVoteDirect = async (poll, optionId) => {
    if (!user?.uid) {
      toast.error('Please sign in to vote');
      return;
    }
    if (poll.hasVoted || votingPollId === poll.id) return;
    setVotingPollId(poll.id);

    try {
      const updated = await pollService.votePoll(poll.id, optionId, 0, 0, user);
      setPolls((prev) => {
        const next = prev.map((p) =>
          p.id === poll.id
            ? {
                ...p,
                ...updated,
                options: Array.isArray(updated?.options) ? updated.options : p.options,
                totalVotes: Number.isFinite(Number(updated?.totalVotes)) ? Number(updated.totalVotes) : p.totalVotes,
                hasVoted: updated?.hasVoted || optionId,
              }
            : p
        );
        writeWarmPolls(selectedCategory, user?.uid, next);
        return next;
      });
      toast.success('Your vote has been recorded!');
    } catch (err) {
      if (err?.alreadyVoted || String(err?.message || '').toLowerCase().includes('already voted')) {
        const confirmedOptionId = err?.votedOptionId || pollService.getCachedVote(user?.uid, poll.id);
        if (confirmedOptionId) {
          setPolls((prev) => {
            const next = prev.map((p) => (p.id === poll.id && !p.hasVoted ? { ...p, hasVoted: confirmedOptionId } : p));
            writeWarmPolls(selectedCategory, user?.uid, next);
            return next;
          });
        }
        pollService
          .getPolls(selectedCategory, user?.uid)
          .then((data) => {
            setPolls(data);
            writeWarmPolls(selectedCategory, user?.uid, data);
          })
          .catch((err) => logIgnored('src/screens/Polls/PollsScreen.jsx:164')(err));
      }
      toast.error(err?.message || 'Could not submit your vote');
    } finally {
      setVotingPollId(null);
    }
  };

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      const data = await pollService.getPolls(selectedCategory, user?.uid);
      setPolls(data);
      writeWarmPolls(selectedCategory, user?.uid, data);
      setLoadError(null);
    } catch {
      toast.error('Could not refresh polls');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleCreatePollSubmit = async (e) => {
    e.preventDefault();
    if (isCreating) return;
    if (!user?.uid) {
      toast.error('Please sign in to create a poll');
      return;
    }
    const cleanOptions = optionsList.map((o) => o.trim()).filter((o) => o.length > 0);
    if (!newQuestion.trim() || cleanOptions.length < 2) {
      toast.error('Please enter a question and at least 2 options.');
      return;
    }
    const normalized = cleanOptions.map((o) => o.toLowerCase().replace(/\s+/g, ' '));
    if (new Set(normalized).size !== normalized.length) {
      toast.error('Each poll option must be unique.');
      return;
    }

    setIsCreating(true);
    try {
      const created = await pollService.createPoll({
        question: newQuestion.trim(),
        category: newCategory,
        options: cleanOptions,
        creator: user,
        durationHours: newDurationHours,
      });
      if (selectedCategory === 'All' || selectedCategory === newCategory) {
        setPolls((prev) => {
          const next = [created, ...prev];
          writeWarmPolls(selectedCategory, user?.uid, next);
          return next;
        });
      } else {
        setSelectedCategory(newCategory);
      }
      setIsCreateOpen(false);
      setNewQuestion('');
      setNewDurationHours(168);
      setOptionsList(['', '']);
      toast.success('Your poll is now live!');
    } catch (err) {
      toast.error(err?.message || 'Failed to create poll');
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="min-h-[100dvh] pb-32 pt-2 max-w-5xl mx-auto px-3 sm:px-6">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-3xl p-6 sm:p-8 bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-info)_80%,transparent)] via-[color-mix(in_srgb,var(--arv-info)_80%,transparent)] to-[color-mix(in_srgb,var(--arv-brand-violet)_80%,transparent)] border border-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] shadow-2xl backdrop-blur mb-8">
        <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Sparkles className="w-4 h-4 text-[var(--arv-info)]" />
              <span className="text-xs font-bold text-[var(--arv-info)] uppercase tracking-wider">Community Voice & Insights</span>
            </div>
            <h1 className="text-2xl sm:text-4xl font-extrabold text-onmedia tracking-tight flex items-center gap-3">
              Community Polls <Vote className="w-7 h-7 text-[var(--arv-info)]" />
            </h1>
            <p className="text-arv-ink-muted text-xs sm:text-sm mt-1 max-w-xl">
              Ask the creator economy a question, vote on trending topics, and discover audience consensus.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              aria-label="Refresh polls"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-2xl border border-white/20 bg-white/10 hover:bg-white/15 text-onmedia transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setIsCreateOpen(true)}
              style={{ background: BRAND_GRADIENT }}
              className="min-h-[44px] flex items-center gap-2 px-5 py-3 rounded-2xl text-onmedia font-bold text-sm shadow-xl hover:opacity-95 transition-opacity whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Create a Poll
            </button>
          </div>
        </div>
      </div>

      {/* Category Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-3 mb-6 scrollbar-none">
        {CATEGORIES.map((cat) => (
          <button
            type="button"
            key={cat}
            onClick={() => setSelectedCategory(cat)}
            style={selectedCategory === cat ? { background: BRAND_GRADIENT } : undefined}
            className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
              selectedCategory === cat
                ? 'text-onmedia shadow-md'
                : isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_80%,transparent)] text-arv-ink-muted hover:text-onmedia' : 'bg-white text-arv-ink shadow-sm'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Poll Cards List */}
      {loading ? (
        <div className="space-y-6">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className={`p-6 sm:p-7 rounded-3xl border animate-pulse ${
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_40%,transparent)] border-[color-mix(in_srgb,var(--arv-border-strong)_60%,transparent)]' : 'bg-white/60 border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)]'
              }`}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-arv-surface-secondary dark:bg-white/10" />
                <div className="space-y-1.5 flex-1">
                  <div className="w-28 h-3.5 rounded-lg bg-arv-surface-secondary dark:bg-white/10" />
                  <div className="w-16 h-2.5 rounded-lg bg-arv-surface-secondary dark:bg-white/5" />
                </div>
              </div>
              <div className="w-3/4 h-5 rounded-lg bg-arv-surface-secondary dark:bg-white/10 mb-4" />
              <div className="space-y-2.5">
                <div className="h-11 rounded-2xl bg-arv-surface-secondary dark:bg-white/5" />
                <div className="h-11 rounded-2xl bg-arv-surface-secondary dark:bg-white/5" />
              </div>
            </div>
          ))}
        </div>
      ) : loadError ? (
        <div className={`p-8 rounded-3xl border text-center space-y-3 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_70%,transparent)] border-arv-line-strong text-onmedia' : 'bg-white border-arv-line text-arv-ink'}`}>
          <p className="text-sm font-semibold">{loadError}</p>
          <button
            type="button"
            onClick={() => loadPolls()}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia text-xs font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : polls.length === 0 ? (
        <div className={`p-8 rounded-3xl border text-center space-y-2 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_70%,transparent)] border-arv-line-strong text-arv-ink-muted' : 'bg-white border-arv-line text-arv-ink-secondary'}`}>
          <Vote className="w-8 h-8 mx-auto opacity-60" />
          <p className="text-sm font-semibold">No polls in {selectedCategory} yet.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {polls.map((poll) => {
            const hasVoted = Boolean(poll.hasVoted);
            const isExpired = formatEndsIn(poll.endsAt) === 'Ended' || poll.status === 'closed';
            const isVotingThis = votingPollId === poll.id;
            const totalVotes = Number(poll.totalVotes) || 0;

            return (
              <div
                key={poll.id}
                className={`p-6 sm:p-7 rounded-3xl border transition-all duration-200 ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_80%,transparent)] border-arv-line-strong' : 'bg-white border-arv-line shadow-md'
                }`}
              >
                {/* Poll Header */}
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div className="flex items-center gap-3">
                    {poll.creator?.avatar ? (
                      <LazyImage src={poll.creator.avatar} alt="" className="w-9 h-9 rounded-full object-cover" />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] flex items-center justify-center text-sm font-bold text-onmedia shrink-0">
                        {(poll.creator?.name || '?').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <span className={`text-xs font-bold block ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>{resolveActorName([poll.creator?.name], poll.creator?.id || poll.creatorId)}</span>
                      <span className={`text-[11px] ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{poll.creator?.username ? `${poll.creator.username} • ` : ''}{poll.category}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className={`text-xs flex items-center gap-1 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                      <Clock className="w-3.5 h-3.5" /> {formatEndsIn(poll.endsAt)}
                    </span>
                  </div>
                </div>

                <h3 className={`text-base sm:text-lg font-extrabold mb-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>{poll.question}</h3>

                {/* Options Bars */}
                <div className="space-y-3">
                  {(poll.options || []).map((opt) => {
                    const isSelected = poll.hasVoted === opt.id;
                    const optVotes = Number(opt.votes) || 0;
                    const optPercentage = Number(opt.percentage) || 0;
                    const isOptionDisabled = hasVoted || isVotingThis || isExpired;

                    return (
                      <button
                        type="button"
                        key={opt.id}
                        disabled={isOptionDisabled}
                        onClick={() => handleVoteDirect(poll, opt.id)}
                        className={`w-full min-h-[44px] text-left relative overflow-hidden p-4 rounded-2xl border transition-all ${
                          isOptionDisabled ? 'cursor-default' : 'cursor-pointer'
                        } ${
                          isSelected
                            ? 'border-[var(--arv-info)] bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] shadow-lg'
                            : isDark ? 'border-arv-line-strong bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_40%,transparent)] hover:border-arv-line-strong' : 'border-arv-line bg-arv-canvas-elevated hover:border-arv-line'
                        }`}
                      >
                        {/* Fill Percentage Bar */}
                        {(hasVoted || isExpired) && (
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${optPercentage}%` }}
                            transition={{ duration: 0.6, ease: 'easeOut' }}
                            className={`absolute inset-y-0 left-0 ${
                              isSelected ? 'bg-[color-mix(in_srgb,var(--arv-info)_25%,transparent)]' : isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_30%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_70%,transparent)]'
                            }`}
                          />
                        )}

                        <div className={`relative z-10 flex items-center justify-between gap-3 text-xs sm:text-sm font-bold ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                          <div className="flex items-center gap-2">
                            {isSelected && <Check className={`w-4 h-4 ${isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]'}`} />}
                            <span>{opt.text}</span>
                          </div>

                          {(hasVoted || isExpired) ? (
                            <span className={`font-extrabold ${isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]'}`}>{optPercentage}% ({optVotes.toLocaleString()})</span>
                          ) : (
                            <span className={`text-xs font-semibold ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{isVotingThis ? 'Voting…' : 'Tap to Vote →'}</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Footer metadata */}
                <div className={`flex items-center justify-between pt-4 mt-4 border-t text-xs ${isDark ? 'border-arv-line-strong text-arv-ink-muted' : 'border-arv-line text-arv-ink-secondary'}`}>
                  <span className="flex items-center gap-1.5">
                    <Users className={`w-3.5 h-3.5 ${isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]'}`} /> {totalVotes.toLocaleString()} Total Votes
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== CREATE POLL MODAL ==================== */}
      <AnimatePresence>
        {isCreateOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className={`w-full max-w-md p-6 rounded-3xl border ${isDark ? 'bg-[var(--arv-bg-dark)] border-arv-line-strong' : 'bg-white'} shadow-2xl space-y-4`}
            >
              <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-arv-line-strong' : 'border-arv-line'}`}>
                <h3 className={`text-lg font-bold flex items-center gap-2 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                  <Vote className={`w-5 h-5 ${isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]'}`} /> Create Community Poll
                </h3>
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(false)}
                  aria-label="Close modal"
                  className={isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleCreatePollSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Poll Question</label>
                  <input aria-label="Poll Question"
                    type="text"
                    required
                    maxLength={300}
                    placeholder="e.g. Which camera sensor is best for 2026?"
                    value={newQuestion}
                    onChange={(e) => setNewQuestion(e.target.value)}
                    className={`w-full p-3.5 rounded-xl text-sm border focus:ring-2 focus:ring-arvdoul-purple outline-none ${
                      isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'
                    }`}
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider">Category</label>
                  <select aria-label="Category"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className={`w-full p-3 rounded-xl text-xs border ${
                      isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'
                    }`}
                  >
                    {CATEGORIES.filter((c) => c !== 'All').map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider">Duration</label>
                  <select
                    aria-label="Poll duration"
                    value={newDurationHours}
                    onChange={(e) => setNewDurationHours(Number(e.target.value))}
                    className={`w-full p-3 rounded-xl text-xs border ${
                      isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink'
                    }`}
                  >
                    {DURATION_OPTIONS.map((opt) => (
                      <option key={opt.hours} value={opt.hours}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider">
                    Options ({optionsList.length}/10)
                  </label>
                  {optionsList.map((opt, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input
                        aria-label={`Option ${idx + 1}`}
                        type="text"
                        maxLength={120}
                        placeholder={`Option ${idx + 1}`}
                        value={opt}
                        onChange={(e) => {
                          const copy = [...optionsList];
                          copy[idx] = e.target.value;
                          setOptionsList(copy);
                        }}
                        className={`flex-1 p-3 rounded-xl text-xs border ${
                          isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink'
                        }`}
                      />
                      {optionsList.length > 2 && (
                        <button
                          type="button"
                          aria-label={`Remove option ${idx + 1}`}
                          onClick={() => setOptionsList(optionsList.filter((_, i) => i !== idx))}
                          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                            isDark ? 'text-arv-ink-muted hover:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]' : 'text-arv-ink-secondary hover:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]'
                          }`}
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  ))}
                  {optionsList.length < 10 && (
                    <button
                      type="button"
                      onClick={() => setOptionsList([...optionsList, ''])}
                      className="text-xs text-[var(--arv-info)] font-semibold hover:underline flex items-center gap-1 cursor-pointer min-h-[36px]"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Option
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isCreating}
                  style={{ background: BRAND_GRADIENT }}
                  className="w-full min-h-[48px] py-3.5 rounded-2xl font-bold text-onmedia shadow-xl hover:opacity-95 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer transition-opacity"
                >
                  {isCreating ? 'Publishing Poll…' : 'Publish Poll'}
                </button>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
