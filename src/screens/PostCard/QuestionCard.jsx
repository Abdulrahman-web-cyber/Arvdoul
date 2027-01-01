// src/screens/PostCard/QuestionCard.jsx

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useConfirm } from '../../components/Shared/ConfirmProvider.jsx';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { unknownNumber } from '../../lib/unknownNumber.js';
import { HelpCircle, Star, ThumbsUp, ThumbsDown, Flag, Edit3, Trash2, Coins, Send, MessageCircle, X, Save, ChevronDown, ChevronUp, Lock, Sparkles, CheckCircle, Eye, EyeOff, AlertTriangle } from "lucide-react";
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { getReputationBand } from '../../services/levelSystemService.js';
import { resolveActorName } from '../../services/profileReadModel.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import RichText from '../../components/Shared/RichText.jsx';

const cn = (...classes) => classes.filter(Boolean).join(' ');

const QUESTION_CARD_STYLES = `
.qc-shell {
  --qc-tx: #FFFFFF;
  --qc-tx2: rgba(255, 255, 255, 0.72);
  --qc-base: rgba(12, 20, 62, 0.58);
  --qc-solid: #0B1233;
  --qc-border: rgba(255, 255, 255, 0.12);
  --qc-surface: rgba(255, 255, 255, 0.06);
  --qc-shadow: 0 16px 32px -22px rgba(0, 0, 0, 0.68), 0 2px 8px -3px rgba(0, 0, 0, 0.32);
  --qc-inset: inset 0 1px 1px rgba(255, 255, 255, 0.24), inset 0 -10px 18px -16px rgba(5, 91, 251, 0.30);
  --qc-rim: linear-gradient(140deg, rgba(255, 255, 255, 0.44), rgba(255, 255, 255, 0.10) 28%, rgba(255, 255, 255, 0.03) 56%, rgba(5, 91, 251, 0.40));
  --qc-layers:
    radial-gradient(120% 65% at 12% -12%, rgba(255, 255, 255, 0.24) 0%, rgba(255, 255, 255, 0.05) 36%, transparent 60%),
    radial-gradient(70% 55% at 104% 108%, rgba(5, 91, 251, 0.18) 0%, transparent 64%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.01));
  position: relative;
  isolation: isolate;
  box-sizing: border-box;
  border-radius: 20px;
  border: 1px solid var(--qc-border);
  background: var(--qc-layers), var(--qc-base);
  background-origin: border-box;
  box-shadow: var(--qc-shadow), var(--qc-inset);
  color: var(--qc-tx);
  -webkit-backdrop-filter: blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));
  backdrop-filter: blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));
}
.qc-shell[data-theme="light"] {
  --qc-tx: #111827;
  --qc-tx2: rgba(15, 23, 42, 0.66);
  --qc-base: rgba(255, 255, 255, 0.76);
  --qc-solid: #FFFFFF;
  --qc-border: rgba(15, 23, 42, 0.10);
  --qc-surface: rgba(15, 23, 42, 0.045);
  --qc-shadow: 0 14px 28px -20px rgba(40, 50, 130, 0.28), 0 1px 3px -1px rgba(30, 40, 110, 0.09);
  --qc-inset: inset 0 1px 1px #FFFFFF, inset 0 -10px 16px -14px rgba(5, 91, 251, 0.15);
  --qc-rim: linear-gradient(140deg, #FFFFFF, rgba(255, 255, 255, 0.58) 28%, rgba(68, 49, 247, 0.10) 56%, rgba(5, 91, 251, 0.28));
  --qc-layers:
    radial-gradient(120% 65% at 12% -12%, rgba(255, 255, 255, 0.92) 0%, rgba(255, 255, 255, 0.42) 36%, transparent 60%),
    radial-gradient(70% 55% at 104% 108%, rgba(5, 91, 251, 0.10) 0%, transparent 64%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.34), rgba(255, 255, 255, 0.05));
}
@supports ((-webkit-mask-composite: xor) or (mask-composite: exclude)) {
  .qc-shell { border-color: transparent; }
  .qc-shell::before {
    content: "";
    position: absolute;
    inset: -1px;
    padding: 1px;
    border-radius: inherit;
    pointer-events: none;
    z-index: 2;
    background: var(--qc-rim);
    -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    -webkit-mask-composite: xor;
    mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    mask-composite: exclude;
  }
}
html.arvdoul-lite-mode .qc-shell {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  background: var(--qc-solid);
}
@media (prefers-reduced-transparency: reduce) {
  .qc-shell {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    background: var(--qc-layers), var(--qc-solid);
  }
}
`;

// Helper: format relative time
function formatRelativeTime(date) {
  if (!date) return '';
  const now = new Date();
  const diff = now - new Date(date);
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}

// Helper: get reputation badge from the canonical 0-100 reputation bands.
// A local threshold table (100/500/1000/5000) once diverged from the canonical
// 0-100 scale, so the badge could never fire below 100 and mislabelled above it.
function getReputationLevel(reputation) {
  if (reputation == null) return null;
  return getReputationBand(reputation);
}

// Upvote delta calculator matching functions/questions.js#castAnswerVote
// (upvotes and downvotes are stored as separate non-negative counters).
function getVoteDelta(previousVote, newVote) {
  if (previousVote === newVote) return 0;
  if (newVote === 'up' && previousVote !== 'up') return 1;
  if (previousVote === 'up' && newVote !== 'up') return -1;
  return 0;
}

// Expandable text component (resets expansion when text changes)
const ExpandableText = React.memo(({ text, maxLength = 200, tokens }) => {
  const [expanded, setExpanded] = useState(false);
  const safeText = text || '';

  // Reset expansion when text changes (important for answer edits)
  useEffect(() => {
    setExpanded(false);
  }, [safeText]);

  if (safeText.length <= maxLength) {
    return (
      <span className="text-sm whitespace-pre-wrap break-words" style={{ color: tokens.textSecondary }}>
        <RichText text={safeText} stopPropagation />
      </span>
    );
  }
  const displayText = expanded ? safeText : safeText.slice(0, maxLength) + '…';
  return (
    <div>
      <span className="text-sm whitespace-pre-wrap break-words" style={{ color: tokens.textSecondary }}>
        <RichText text={displayText} stopPropagation />
      </span>
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="min-h-[44px] px-1 text-xs font-semibold hover:underline ml-1 inline-flex items-center gap-0.5"
        style={{ color: tokens.primary }}
      >
        {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        {expanded ? 'Show less' : 'Show more'}
      </button>
    </div>
  );
});

// Single answer component (memoized with full content comparison)
const AnswerItem = React.memo(({
  answer,
  isAuthor,
  currentUserId,
  isBest,
  onVote,
  onMarkBest,
  onEdit,
  onDelete,
  onReport,
  tokens,
}) => {
  const confirm = useConfirm();
  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(answer.answer || '');
  const [userVote, setUserVote] = useState(answer.userVote || null);
  const [optimisticUpvotes, setOptimisticUpvotes] = useState(unknownNumber(answer.upvotes));
  const isAnswerAuthor = answer.userId === currentUserId;
  const canMarkBest = isAuthor && !isBest && !answer.isBest;
  const voteLock = useRef(false);
  const [markingBest, setMarkingBest] = useState(false);

  useEffect(() => {
    setUserVote(answer.userVote || null);
  }, [answer.userVote]);

  useEffect(() => {
    setOptimisticUpvotes(unknownNumber(answer.upvotes));
  }, [answer.upvotes]);

  useEffect(() => {
    if (!isEditing) setEditContent(answer.answer || '');
  }, [answer.answer, isEditing]);

  const handleVote = async (direction) => {
    if (voteLock.current) return;
    voteLock.current = true;
    const newVote = userVote === direction ? null : direction;
    const delta = getVoteDelta(userVote, newVote);
    setUserVote(newVote);
    setOptimisticUpvotes(prev => (prev === null ? null : prev + delta));
    try {
      await onVote(answer.id, newVote);
    } catch (err) {
      setUserVote(userVote);
      setOptimisticUpvotes(unknownNumber(answer.upvotes));
      toast.error(err?.message || 'Vote failed');
    } finally {
      voteLock.current = false;
    }
  };

  const handleEdit = async () => {
    if (!editContent.trim()) return;
    try {
      await onEdit(answer.id, editContent.trim());
      setIsEditing(false);
      toast.success('Answer updated');
    } catch (err) {
      toast.error(err?.message || 'Edit failed');
    }
  };

  const handleDelete = async () => {
    const ok = await confirm({ title: 'Delete this answer?', description: 'This answer will be permanently removed.', confirmText: 'Delete', tone: 'danger' });
    if (ok) {
      try {
        await onDelete(answer.id);
        toast.success('Answer deleted');
      } catch (err) {
        toast.error(err?.message || 'Delete failed');
      }
    }
  };

  const handleMarkBest = async () => {
    if (markingBest || typeof onMarkBest !== 'function') return;
    setMarkingBest(true);
    try {
      await onMarkBest(answer.id);
      toast.success('Marked as best answer');
    } catch (err) {
      toast.error(err?.message || 'Failed to mark best answer');
    } finally {
      setMarkingBest(false);
    }
  };

  const reputationLevel = getReputationLevel(unknownNumber(answer.userReputation));
  const timeAgo = formatRelativeTime(answer.createdAt);
  const safeUserName = resolveActorName([answer.userName], answer.userId);
  const safeUserPhoto = answer.userPhoto || '/assets/default-profile.png';

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      layout
      className={cn(
        "p-3 rounded-xl border transition-all",
        isBest && "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_50%,transparent)] shadow-md"
      )}
      style={{
        backgroundColor: isBest ? 'rgba(234,179,8,0.1)' : (tokens.cardBg || 'transparent'),
        borderColor: isBest ? tokens.gold : tokens.border,
      }}
    >
      <div className="flex items-start gap-3">
        <LazyImage src={safeUserPhoto} className="w-9 h-9 rounded-full object-cover" alt="" />
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold" style={{ color: tokens.text }}>{safeUserName}</span>
            {reputationLevel && (
              <span className="text-[11px] font-semibold tabular-nums" style={{ color: tokens.gold }}>
                · {reputationLevel.label}
              </span>
            )}
            {answer.isExpert && (
              <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold" style={{ color: tokens.primary }}>
                · <Sparkles className="w-3 h-3" /> Expert
              </span>
            )}
            {isBest && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--arv-warning)]">
                · <Star className="w-3 h-3" /> Best Answer
              </span>
            )}
            {timeAgo && (
              <span className="text-[11px] tabular-nums" style={{ color: tokens.textSecondary }}>· {timeAgo}</span>
            )}
          </div>
          {isEditing ? (
            <div className="mt-2 space-y-2">
              <textarea aria-label="Edit your answer"
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                className="w-full p-2.5 rounded-xl border text-sm"
                style={{ backgroundColor: tokens.cardBg, borderColor: tokens.border, color: tokens.text }}
                rows={3}
                autoFocus
              />
              <div className="flex gap-2">
                <button type="button" onClick={handleEdit} className="min-h-[44px] flex items-center gap-1.5 text-xs font-semibold px-4 rounded-xl bg-[var(--arv-success)] text-onmedia hover:opacity-90 transition">
                  <Save className="w-3.5 h-3.5" /> Save
                </button>
                <button type="button" onClick={() => setIsEditing(false)} className="min-h-[44px] flex items-center gap-1.5 text-xs font-semibold px-4 rounded-xl bg-[var(--arv-bg-dark-accent)] text-onmedia hover:opacity-90 transition">
                  <X className="w-3.5 h-3.5" /> Cancel
                </button>
              </div>
            </div>
          ) : (
            <ExpandableText text={answer.answer} maxLength={180} tokens={tokens} />
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 mt-2 ml-12">
        <button
          type="button"
          onClick={() => handleVote('up')}
          className={cn("min-h-[44px] px-2 flex items-center gap-1 text-xs transition tabular-nums", userVote === 'up' ? 'text-[var(--arv-success)]' : 'text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-[var(--arv-success)]')}
          aria-label="Upvote"
        >
          <ThumbsUp className="w-3.5 h-3.5" /> {optimisticUpvotes === null ? '—' : optimisticUpvotes}
        </button>
        <button
          type="button"
          onClick={() => handleVote('down')}
          className={cn("min-h-[44px] min-w-[44px] flex items-center justify-center gap-1 text-xs transition", userVote === 'down' ? 'text-[var(--arv-error)]' : 'text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-[var(--arv-error)]')}
          aria-label="Downvote"
        >
          <ThumbsDown className="w-3.5 h-3.5" />
        </button>
        {isAnswerAuthor && !isEditing && (
          <>
            <button type="button" onClick={() => setIsEditing(true)} className="min-h-[44px] min-w-[44px] flex items-center justify-center text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-[var(--arv-warning)] transition" aria-label="Edit">
              <Edit3 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={handleDelete} className="min-h-[44px] min-w-[44px] flex items-center justify-center text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-[var(--arv-error)] transition" aria-label="Delete">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </>
        )}
        {canMarkBest && (
          <button
            type="button"
            disabled={markingBest}
            onClick={handleMarkBest}
            className="min-h-[44px] px-2 hover:opacity-80 transition flex items-center gap-1 text-xs font-semibold disabled:opacity-50"
            style={{ color: tokens.primary }}
          >
            <Star className="w-3.5 h-3.5" /> {markingBest ? 'Marking…' : 'Mark Best'}
          </button>
        )}
        <button type="button" onClick={() => onReport(answer.id)} className="ml-auto min-h-[44px] min-w-[44px] flex items-center justify-center text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-[var(--arv-error)] transition" aria-label="Report">
          <Flag className="w-3.5 h-3.5" />
        </button>
      </div>
    </motion.div>
  );
}, (prev, next) => {
  // Deep comparison to avoid unnecessary re‑renders
  return (
    prev.answer.id === next.answer.id &&
    prev.answer.answer === next.answer.answer &&
    prev.answer.upvotes === next.answer.upvotes &&
    prev.answer.downvotes === next.answer.downvotes &&
    prev.answer.editedAt === next.answer.editedAt &&
    prev.answer.isBest === next.answer.isBest &&
    prev.answer.userVote === next.answer.userVote &&
    prev.answer.userReputation === next.answer.userReputation &&
    prev.answer.createdAt === next.answer.createdAt &&
    prev.isAuthor === next.isAuthor &&
    prev.currentUserId === next.currentUserId &&
    prev.isBest === next.isBest &&
    prev.tokens?.isDark === next.tokens?.isDark
  );
});

// MAIN COMPONENT
const QuestionCard = React.memo(({
  question,
  postId,
  currentUser,
  tokens,
  answers,
  userReputation = null,
  isAuthor,
  onSubmitAnswer,
  onVote,
  onMarkBest,
  onEditAnswer,
  onDeleteAnswer,
  onReport,
  isClosed = false,
}) => {
  const [answerText, setAnswerText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showAnswers, setShowAnswers] = useState(() => Array.isArray(answers) && answers.length > 0);
  const userToggledAnswersRef = useRef(false);
  const [showComposer, setShowComposer] = useState(true);
  const submitLock = useRef(false);
  // Retry-stable idempotency: `functions/questions.js#addAnswer` replays a stored
  // answer for a repeated (uid, post, key), so the key must survive a retry of the
  // same logical submit and only rotate once that submit succeeded.
  const submitKeyRef = useRef(null);

  // Compute actualClosed using useMemo
  const actualClosed = useMemo(
    () => isClosed || question?.closed === true,
    [isClosed, question?.closed]
  );

  // Stable ranking with clear rules: best answer first, then most upvotes, then newest
  const rankedAnswers = useMemo(() => {
    if (!answers) return [];
    return [...answers].sort((a, b) => {
      if (a.isBest && !b.isBest) return -1;
      if (!a.isBest && b.isBest) return 1;
      const upDiff = (b.upvotes || 0) - (a.upvotes || 0);
      if (upDiff !== 0) return upDiff;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
  }, [answers]);

  useEffect(() => {
    if (!userToggledAnswersRef.current && rankedAnswers.length > 0) {
      setShowAnswers(true);
    }
  }, [rankedAnswers.length]);

  const submitAnswer = useCallback(async () => {
    if (!currentUser) {
      toast.error('Sign in to answer');
      return;
    }
    if (actualClosed) {
      toast.error('Question is closed');
      return;
    }
    if (!answerText.trim()) return;
    if (isSubmitting || submitLock.current) return;

    submitLock.current = true;
    setIsSubmitting(true);
    if (!submitKeyRef.current) {
      submitKeyRef.current = `${currentUser.uid}_${postId}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    }
    try {
      await onSubmitAnswer(answerText.trim(), submitKeyRef.current);
      submitKeyRef.current = null;
      setAnswerText('');
      setShowAnswers(true);
      toast.success('Answer posted!');
    } catch (err) {
      toast.error(err?.message || 'Failed to post answer');
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  }, [currentUser, answerText, postId, onSubmitAnswer, isSubmitting, actualClosed]);

  // Persist composer visibility per post
  useEffect(() => {
    const saved = localStorage.getItem(`arvdoul_composer_${postId}`);
    if (saved !== null) setShowComposer(saved === 'true');
  }, [postId]);

  useEffect(() => {
    localStorage.setItem(`arvdoul_composer_${postId}`, String(showComposer));
  }, [showComposer, postId]);

  // An unknown bounty is `null` (no badge), never coerced to a fake 0/NaN.
  const bountyAmount = unknownNumber(question?.bounty);

  const brandButtonGradient = BRAND_GRADIENT;
  const buttonDepthShadow = 'inset 0 1px 0 rgba(255,255,255,0.28), 0 4px 12px rgba(10,16,38,0.18)';

  const reputationLevel = getReputationLevel(unknownNumber(userReputation));

  // Guard after hooks
  if (!question) {
    return (
      <div className="px-4 py-3 rounded-2xl border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] text-sm flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>Question data unavailable</span>
      </div>
    );
  }

  // Empty state component (defined inside to access tokens)
  const EmptyState = () => (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      className="text-center py-8 px-4 rounded-2xl border border-dashed"
      style={{ borderColor: tokens.border, backgroundColor: tokens.cardBg || 'transparent' }}
    >
      <MessageCircle className="w-12 h-12 mx-auto mb-3 opacity-40" style={{ color: tokens.textSecondary }} />
      <p className="text-sm font-medium" style={{ color: tokens.textSecondary }}>No answers yet</p>
      <p className="text-xs mt-1" style={{ color: tokens.textSecondary }}>Be the first to share your knowledge</p>
      {!actualClosed && currentUser && (
        <button
          type="button"
          onClick={() => setShowComposer(true)}
          className="mt-3 min-h-[44px] px-5 rounded-xl text-xs font-semibold text-onmedia transition active:scale-95"
          style={{ background: brandButtonGradient, boxShadow: buttonDepthShadow }}
        >
          Write an answer
        </button>
      )}
    </motion.div>
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      data-theme={tokens?.isDark === false ? 'light' : 'dark'}
      className="qc-shell arv-glass-c px-4 py-3.5 space-y-3"
      style={{ color: tokens.text }}
    >
      <style>{QUESTION_CARD_STYLES}</style>
      {/* Question header */}
      <div className="flex flex-wrap justify-between items-start gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <HelpCircle className="w-5 h-5 flex-shrink-0 mt-0.5" style={{ color: tokens.primary }} />
          <div className="min-w-0">
            <h4 className="font-bold text-base leading-snug break-words" style={{ color: tokens.text }}>
              {(typeof question === 'string' ? question : question.text) || 'Untitled Question'}
            </h4>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-xs font-semibold tabular-nums">
              {actualClosed ? (
                <span className="inline-flex items-center gap-1" style={{ color: tokens.textSecondary }}>
                  <Lock className="w-3.5 h-3.5" /> Closed
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                  <CheckCircle className="w-3.5 h-3.5" /> Open
                </span>
              )}
              {bountyAmount > 0 && !actualClosed && (
                <>
                  <span aria-hidden="true" style={{ color: tokens.textSecondary }}>·</span>
                  <span className="inline-flex items-center gap-1 text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                    <Coins className="w-3.5 h-3.5" /> {bountyAmount} bounty
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* User reputation line */}
      {currentUser && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs pb-1 tabular-nums" style={{ color: tokens.textSecondary }}>
          <span>Your reputation:</span>
          <span className="font-bold" style={{ color: tokens.gold }}>
            {unknownNumber(userReputation) ?? '—'}
          </span>
          {reputationLevel && (
            <span className="font-semibold" style={{ color: tokens.gold }}>
              · {reputationLevel.label}
            </span>
          )}
        </div>
      )}

      {/* Answer composer – collapsible, visible by default */}
      {!actualClosed && currentUser && (
        <div className="rounded-2xl border overflow-hidden transition-all" style={{ borderColor: tokens.border, backgroundColor: 'var(--qc-surface)' }}>
          <button
            type="button"
            onClick={() => setShowComposer(!showComposer)}
            className="w-full min-h-[44px] flex justify-between items-center px-3.5 py-2 text-sm font-semibold"
            style={{ color: tokens.text }}
          >
            <span className="flex items-center gap-2">
              <Sparkles className="w-4 h-4" style={{ color: tokens.primary }} />
              Write your answer
            </span>
            <ChevronDown className={cn("w-4 h-4 transition-transform", showComposer && "rotate-180")} />
          </button>
          <AnimatePresence initial={false}>
            {showComposer && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="p-3 pt-0 space-y-2"
              >
                <textarea
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  placeholder="Share your expertise..."
                  className="w-full rounded-xl border px-4 py-3 text-sm placeholder:text-arv-ink-muted resize-none focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                  style={{ borderColor: tokens.border, backgroundColor: tokens.cardBgAlt, color: tokens.text }}
                  rows={4}
                  aria-label="Write your answer"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={submitAnswer}
                    disabled={isSubmitting || !answerText.trim()}
                    className="min-h-[44px] flex items-center gap-2 px-5 rounded-xl text-onmedia text-sm font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed active:scale-95"
                    style={{ background: brandButtonGradient, boxShadow: buttonDepthShadow }}
                    aria-label="Post answer"
                  >
                    {isSubmitting ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> : <Send className="w-4 h-4" />}
                    Post Answer
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Toggle answers visibility – answers hidden by default */}
      <div className="flex justify-between items-center">
        <span className="text-xs font-semibold tabular-nums" style={{ color: tokens.textSecondary }}>
          {rankedAnswers.length} Answer{rankedAnswers.length !== 1 ? 's' : ''}
        </span>
        <button
          type="button"
          onClick={() => {
            userToggledAnswersRef.current = true;
            setShowAnswers((prev) => !prev);
          }}
          className="min-h-[44px] px-2 flex items-center gap-1 text-xs font-semibold hover:opacity-80 transition"
          style={{ color: tokens.primary }}
          aria-label={showAnswers ? 'Hide answers' : 'Show answers'}
        >
          {showAnswers ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          {showAnswers ? 'Hide' : 'Show'}
        </button>
      </div>

      {/* Answers list (collapsible) – initially hidden */}
      <AnimatePresence initial={false}>
        {showAnswers && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            {rankedAnswers.length > 0 ? (
              <div className="space-y-3">
                {rankedAnswers.map((answer) => (
                  <AnswerItem
                    key={answer.id}
                    answer={answer}
                    isAuthor={isAuthor}
                    currentUserId={currentUser?.uid}
                    isBest={answer.isBest === true}
                    onVote={onVote}
                    onMarkBest={onMarkBest}
                    onEdit={onEditAnswer}
                    onDelete={onDeleteAnswer}
                    onReport={onReport}
                    tokens={tokens}
                  />
                ))}
              </div>
            ) : (
              <EmptyState />
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
});

QuestionCard.displayName = 'QuestionCard';
export default QuestionCard;