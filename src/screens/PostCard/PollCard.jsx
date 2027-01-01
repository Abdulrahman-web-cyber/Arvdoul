// src/screens/PostCard/PollCard.jsx
import { logIgnored } from '../../utils/logIgnored.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertCircle, Check, Clock, Lock } from 'lucide-react';
import { BRAND_GRADIENT, tokens } from '../../design-system/tokens.js';

const GRADIENT = typeof BRAND_GRADIENT === 'string' && /gradient\(/i.test(BRAND_GRADIENT) && !/[;{}]/.test(BRAND_GRADIENT)
  ? BRAND_GRADIENT
  : undefined;

const STYLES = `
.plc{
  --plc-accent:${tokens.color.brand.indigo};--plc-grad:${GRADIENT || BRAND_GRADIENT};
  --plc-tx:#FFFFFF;--plc-text2:rgba(255,255,255,0.72);
  --plc-base:rgba(12,20,62,0.58);--plc-solid:#0B1233;--plc-border:rgba(255,255,255,0.12);
  --plc-opt-bg:rgba(255,255,255,0.06);--plc-opt-hover:rgba(255,255,255,0.11);--plc-opt-border:rgba(255,255,255,0.13);
  --plc-track:rgba(255,255,255,0.11);
  --plc-shadow:0 16px 32px -22px rgba(0,0,0,0.68),0 2px 8px -3px rgba(0,0,0,0.32);
  --plc-inset:inset 0 1px 1px rgba(255,255,255,0.24),inset 0 -10px 18px -16px rgba(8,51,207,0.32);
  --plc-rim:linear-gradient(140deg,rgba(255,255,255,0.44),rgba(255,255,255,0.10) 28%,rgba(255,255,255,0.03) 56%,rgba(8,51,207,0.40));
  --plc-layers:
    radial-gradient(120% 65% at 12% -12%,rgba(255,255,255,0.24) 0%,rgba(255,255,255,0.05) 36%,transparent 60%),
    radial-gradient(70% 55% at 104% 108%,rgba(8,51,207,0.18) 0%,transparent 64%),
    linear-gradient(180deg,rgba(255,255,255,0.06),rgba(255,255,255,0.01));
  position:relative;isolation:isolate;box-sizing:border-box;width:100%;min-width:0;padding:15px 16px;border-radius:20px;
  display:flex;flex-direction:column;gap:12px;color:var(--plc-tx);font-family:inherit;
  border:1px solid var(--plc-border);
  background:var(--plc-layers),var(--plc-base);background-origin:border-box;
  box-shadow:var(--plc-shadow),var(--plc-inset);
  -webkit-backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate));backdrop-filter:blur(var(--arv-glass-blur-heavy)) saturate(var(--arv-glass-saturate))}
.plc[data-theme="light"]{
  --plc-tx:#111827;--plc-text2:rgba(15,23,42,0.66);
  --plc-base:rgba(255,255,255,0.74);--plc-solid:#FFFFFF;--plc-border:rgba(15,23,42,0.10);
  --plc-opt-bg:rgba(15,23,42,0.045);--plc-opt-hover:rgba(15,23,42,0.075);--plc-opt-border:rgba(15,23,42,0.11);
  --plc-track:rgba(15,23,42,0.10);
  --plc-shadow:0 14px 28px -20px rgba(40,50,130,0.28),0 1px 3px -1px rgba(30,40,110,0.09);
  --plc-inset:inset 0 1px 1px #FFFFFF,inset 0 -10px 16px -14px rgba(8,51,207,0.15);
  --plc-rim:linear-gradient(140deg,#FFFFFF,rgba(255,255,255,0.58) 28%,rgba(79,25,237,0.10) 56%,rgba(8,51,207,0.28));
  --plc-layers:
    radial-gradient(120% 65% at 12% -12%,rgba(255,255,255,0.92) 0%,rgba(255,255,255,0.42) 36%,transparent 60%),
    radial-gradient(70% 55% at 104% 108%,rgba(8,51,207,0.10) 0%,transparent 64%),
    linear-gradient(180deg,rgba(255,255,255,0.34),rgba(255,255,255,0.05))}
@supports ((-webkit-mask-composite:xor) or (mask-composite:exclude)){
  .plc{border-color:transparent}
  .plc::before{content:"";position:absolute;inset:-1px;padding:1px;border-radius:inherit;pointer-events:none;z-index:2;background:var(--plc-rim);
    -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
    mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude}
}
.plc *,.plc *::before,.plc *::after{box-sizing:border-box}
.plc-head{display:flex;flex-direction:column;gap:6px;min-width:0}
.plc-q{margin:0;font-size:16.5px;line-height:1.35;font-weight:700;letter-spacing:-0.01em;overflow-wrap:anywhere;white-space:pre-wrap}
.plc-status{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;font-size:12px;line-height:1.2;font-weight:600;color:var(--plc-text2);font-variant-numeric:tabular-nums}
.plc-status svg{width:13px;height:13px;flex:none}
.plc-status[data-state='soon']{color:color-mix(in srgb,var(--plc-accent) 70%,var(--plc-tx))}
.plc-options{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.plc-opt{all:unset;box-sizing:border-box;position:relative;width:100%;min-height:48px;display:flex;flex-direction:column;justify-content:center;gap:8px;
  padding:11px 14px;border-radius:14px;cursor:pointer;color:inherit;-webkit-tap-highlight-color:transparent;touch-action:manipulation;
  border:1px solid var(--plc-opt-border);
  background:var(--plc-opt-bg);
  box-shadow:inset 0 1px 0 rgba(255,255,255,0.12);
  transition:background-color .16s ease,border-color .16s ease,transform .12s ease}
.plc-opt:focus-visible{outline:2px solid var(--plc-accent);outline-offset:2px}
@media (hover:hover) and (pointer:fine){
  .plc-opt[data-interactive='true']:hover{background:var(--plc-opt-hover);border-color:color-mix(in srgb,var(--plc-accent) 42%,var(--plc-opt-border))}
}
.plc-opt[data-interactive='true']:active{transform:scale(0.992);background:var(--plc-opt-hover)}
.plc-opt[data-interactive='false']{cursor:default}
.plc-opt[data-closed='true']{cursor:default}
.plc-opt[data-selected='true']{border-color:color-mix(in srgb,var(--plc-accent) 72%,transparent);background:color-mix(in srgb,var(--plc-accent) 12%,var(--plc-opt-bg));
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--plc-accent) 40%,transparent)}
.plc-opt[data-locked='true'][data-selected='false']{color:var(--plc-text2)}
.plc-row{display:flex;align-items:flex-start;gap:10px;min-width:0}
.plc-mark{flex:none;width:20px;height:20px;margin-top:1px;display:inline-flex;align-items:center;justify-content:center;border:1.5px solid color-mix(in srgb,var(--plc-tx) 36%,transparent);
  border-radius:50%}
.plc-opt[data-multi='true'] .plc-mark{border-radius:6px}
.plc-mark svg{width:13px;height:13px;stroke-width:3}
.plc-opt[data-selected='true'] .plc-mark{border-color:transparent;color:#fff;background-color:var(--plc-accent);background-image:var(--plc-grad)}
.plc-spin{width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,var(--plc-tx) 25%,transparent);border-top-color:var(--plc-accent);animation:plc-rot .8s linear infinite}
@keyframes plc-rot{to{transform:rotate(360deg)}}
.plc-label{flex:1;min-width:0;font-size:14.5px;line-height:1.35;font-weight:550;overflow-wrap:anywhere}
.plc-pct{flex:none;font-size:13px;line-height:1.35;font-weight:700;font-variant-numeric:tabular-nums;margin-left:8px}
.plc-meta{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;padding-left:30px;margin-top:-4px;font-size:12px;line-height:1.3;font-variant-numeric:tabular-nums;
  color:var(--plc-text2)}
.plc-tag{font-weight:700;color:color-mix(in srgb,var(--plc-accent) 72%,var(--plc-tx))}
.plc-track{position:relative;height:5px;margin-left:30px;border-radius:999px;overflow:hidden;background:var(--plc-track)}
.plc-fill{position:absolute;inset:0;border-radius:inherit;transform-origin:left center;background:color-mix(in srgb,var(--plc-tx) 32%,transparent);transition:transform .24s cubic-bezier(0.22,1,0.36,1)}
.plc-fill[data-lead='true']{background-color:var(--plc-accent);background-image:var(--plc-grad)}
.plc-foot{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:12px;line-height:1.35;font-weight:550;
  color:var(--plc-text2);font-variant-numeric:tabular-nums}
.plc-dot{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.5}
.plc-err{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:12px;font-size:12.5px;line-height:1.4;
  border:1px solid var(--plc-opt-border);background:var(--plc-opt-bg)}
.plc-err svg{width:15px;height:15px;flex:none}
.plc-err span{flex:1;min-width:0}
.plc-err button{all:unset;cursor:pointer;min-height:44px;padding:0 10px;font-weight:700;font-size:12px;color:color-mix(in srgb,var(--plc-accent) 70%,var(--plc-tx));border-radius:10px;display:inline-flex;align-items:center}
.plc-err button:focus-visible{outline:2px solid var(--plc-accent);outline-offset:1px}
.plc-note{display:flex;align-items:center;gap:8px;padding:12px 14px;border-radius:16px;font-size:13px;
  border:1px solid var(--plc-opt-border);background:var(--plc-opt-bg);color:var(--plc-text2)}
.plc-note svg{width:16px;height:16px;flex:none}
.plc-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@supports not ((-webkit-backdrop-filter:blur(1px)) or (backdrop-filter:blur(1px))){.plc{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--plc-layers),var(--plc-solid)}}
html.arvdoul-lite-mode .plc{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--plc-solid)}
@media (prefers-reduced-transparency: reduce){.plc{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--plc-layers),var(--plc-solid)}}
@media (prefers-reduced-motion:reduce){
  .plc-opt,.plc-fill{transition:none}
  .plc-opt[data-interactive='true']:active{transform:none}
  .plc-spin{animation:none;border-top-color:currentColor}
}
@media (forced-colors:active){
  .plc,.plc-opt,.plc-err,.plc-note{border-color:CanvasText;background:Canvas;box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none}
  .plc-opt[data-selected='true']{outline:2px solid Highlight;outline-offset:-2px}
  .plc-opt[data-selected='true'] .plc-mark{background:Highlight;color:HighlightText}
  .plc-fill{background:GrayText}.plc-fill[data-lead='true']{background:Highlight}
  .plc-track{background:Canvas;border:1px solid CanvasText}
}
`;

const toPollDate = (val) => {
  if (!val) return null;
  try {
    if (typeof val.toDate === 'function') {
      const d = val.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if (typeof val === 'object' && typeof val.seconds === 'number') return new Date(val.seconds * 1000);
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
};

const toCount = (value) => {
  let n = value;
  if (typeof n === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(n)) n = Number(n);
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

const validId = (v) => (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && Number.isFinite(v));

const labelOf = (opt) => {
  const raw = opt?.text ?? opt?.label;
  if (typeof raw === 'string') return raw.trim() || '—';
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return '—';
};

/** Options as { id, key, text, votes }. Duplicate ids are dropped so a vote can never target the wrong option. */
function normaliseOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return [];
  const seen = new Set();
  const out = [];
  rawOptions.forEach((opt, idx) => {
    const isString = typeof opt === 'string';
    const id = isString || !validId(opt?.id) ? `opt_${idx}` : opt.id;
    const key = String(id);
    if (seen.has(key)) return;
    seen.add(key);
    const entry = {
      id,
      key,
      text: opt?.text ?? opt?.label ?? '—',
      votes: isString ? 0 : toCount(opt?.votes),
    };
    entry.text = isString ? (opt.trim() || '—') : labelOf(opt);
    out.push(entry);
  });
  return out;
}

/** Always an array of unique string keys. Accepts a scalar id or an array of ids. */
function normaliseUserVote(vote) {
  const list = Array.isArray(vote) ? vote : [vote];
  const keys = [];
  list.forEach((v) => {
    if (validId(v) && !keys.includes(String(v))) keys.push(String(v));
  });
  return keys;
}

/** Percentages use max(declared total, sum of option votes) so a stale total can never push a share past 100%. */
function computeResults(options, declaredTotal) {
  const sum = options.reduce((acc, o) => acc + o.votes, 0);
  const total = Math.max(toCount(declaredTotal), sum);
  const maxVotes = options.reduce((m, o) => Math.max(m, o.votes), 0);
  const results = options.map((o) => {
    const share = total > 0 ? o.votes / total : 0;
    return { ...o, share: Math.min(1, share), percentLabel: o.votes > 0 && Math.round(share * 100) === 0 ? '<1%' : `${Math.round(share * 100)}%` };
  });
  const leaderKeys = maxVotes > 0 ? results.filter((o) => o.votes === maxVotes).map((o) => o.key) : [];
  return { results, leaderKeys, total };
}

function describeTime(closeMs, nowMs, closedByProp) {
  if (closedByProp || (closeMs !== null && closeMs <= nowMs)) return { closed: true, text: 'Closed', soon: false };
  if (closeMs === null) return { closed: false, text: 'Open', soon: false };
  const diff = closeMs - nowMs;
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const minutes = Math.floor((diff % 3600000) / 60000);
  let span;
  if (days > 0) span = `${days}d ${hours}h`;
  else if (hours > 0) span = `${hours}h ${minutes}m`;
  else span = minutes > 0 ? `${minutes}m` : '<1m';
  return { closed: false, text: `Closes in ${span}`, soon: diff < 3600000 };
}

const safeTrack = (fn, name, payload) => {
  try {
    if (typeof fn === 'function') fn(name, payload);
  } catch (error) { logIgnored('src/screens/PostCard/PollCard.jsx:211')(error);
    // Analytics must never affect voting.
  }
};

function userFacingError(err) {
  const code = String(err?.code || '').toLowerCase();
  const text = String(err?.message || '').toLowerCase();
  if (code.includes('unauthenticated')) return { message: 'Sign in to vote.', code: 'unauthenticated' };
  if (code.includes('permission')) return { message: 'You can’t vote in this poll.', code: 'permission-denied' };
  if (code.includes('already-exists') || text.includes('already voted')) {
    return { message: 'You’ve already voted in this poll.', code: 'already-exists' };
  }
  if (text.includes('closed') || text.includes('ended')) {
    return { message: 'This poll is closed.', code: 'poll-closed' };
  }
  if (code.includes('unavailable') || code.includes('network') || /network|offline|failed to fetch|timeout/.test(text)) {
    return { message: 'Network problem. Check your connection and try again.', code: 'network' };
  }
  if (code.includes('resource-exhausted') || /too many|rate/.test(text)) return { message: 'Too many attempts. Please wait a moment.', code: 'rate-limited' };
  return { message: 'Your vote didn’t go through. Please try again.', code: code || 'vote-failed' };
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const sameOptions = (a, b) => a.length === b.length && a.every((o, i) => o.key === b[i].key && o.votes === b[i].votes && o.text === b[i].text);
const sameView = (a, b) => a.total === b.total && sameList(a.userVote, b.userVote) && sameOptions(a.options, b.options);

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const PollCard = React.memo(({
  poll,
  postId,
  currentUser,
  tokens,
  onVote,
  onAnalytics,
  isPollClosed = false,
}) => {
  const t = tokens && typeof tokens === 'object' ? tokens : {};
  const isMulti = poll?.allowMultiple === true;
  const incomingOptions = useMemo(() => normaliseOptions(poll?.options), [poll?.options]);
  const incomingTotal = toCount(poll?.totalVotes);
  const incomingUserVote = useMemo(() => normaliseUserVote(poll?.userVote), [poll?.userVote]);

  const [view, setView] = useState(() => ({ options: incomingOptions, total: incomingTotal, userVote: incomingUserVote }));
  const [isVoting, setIsVoting] = useState(false);
  const [pendingKey, setPendingKey] = useState(null);
  const [error, setError] = useState(null);
  const [live, setLive] = useState('');
  const [trackedPost, setTrackedPost] = useState(postId);

  const pendingRef = useRef(false);
  const versionRef = useRef(0);
  const aliveRef = useRef(true);

  // A different post is a different poll: drop optimistic state, errors and any in-flight vote.
  if (trackedPost !== postId) {
    setTrackedPost(postId);
    setView({ options: incomingOptions, total: incomingTotal, userVote: incomingUserVote });
    setIsVoting(false);
    setPendingKey(null);
    setError(null);
    setLive('');
  }

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; versionRef.current += 1; };
  }, []);

  useEffect(() => {
    versionRef.current += 1;
    pendingRef.current = false;
  }, [postId]);

  // Adopt backend updates unless a vote is in flight; never regress to an older, smaller snapshot.
  useEffect(() => {
    if (pendingRef.current || isVoting) return;
    setView((prev) => {
      const regress = incomingTotal < prev.total && prev.options.length === incomingOptions.length;
      const next = {
        options: regress ? prev.options : incomingOptions,
        total: regress ? prev.total : incomingTotal,
        userVote: incomingUserVote.length === 0 && prev.userVote.length > 0 ? prev.userVote : incomingUserVote,
      };
      return sameView(prev, next) ? prev : next;
    });
  }, [incomingOptions, incomingTotal, incomingUserVote, isVoting]);

  // Countdown: one timer at a time, scheduled for the next minute boundary, stopped once closed.
  const closeMs = useMemo(() => {
    const d = toPollDate(poll?.closesAt);
    return d ? d.getTime() : null;
  }, [poll?.closesAt]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (closeMs === null || isPollClosed) return undefined;
    const current = Date.now();
    const remaining = closeMs - current;
    if (remaining <= 0) { setNow(current); return undefined; }
    const timer = setTimeout(() => setNow(Date.now()), Math.min(60050, (remaining % 60000) + 50 || 60050));
    return () => clearTimeout(timer);
  }, [closeMs, isPollClosed, now]);

  const time = describeTime(closeMs, closeMs !== null ? Math.max(now, Date.now()) : now, isPollClosed);
  const isClosed = time.closed;

  const { results, leaderKeys, total } = useMemo(() => computeResults(view.options, view.total), [view.options, view.total]);
  const showResults = total > 0;
  const hasVoted = view.userVote.length > 0;
  const hasSingleVoted = !isMulti && hasVoted;

  const handleVote = useCallback(async (option) => {
    if (pendingRef.current) return;
    if (!currentUser) { toast.error('Sign in to vote'); return; }
    if (typeof onVote !== 'function') { setError('Voting isn’t available right now.'); return; }
    if (isClosed) { setError('This poll is closed.'); return; }
    if (!view.options.some((o) => o.key === option.key)) return;
    if (view.userVote.includes(option.key)) return;
    if (hasSingleVoted) return;

    const version = ++versionRef.current;
    pendingRef.current = true;
    setIsVoting(true);
    setPendingKey(option.key);
    setError(null);
    setLive('');

    const prev = view;
    setView({
      options: prev.options.map((o) => (o.key === option.key ? { ...o, votes: o.votes + 1 } : o)),
      total: prev.total + 1,
      userVote: [...prev.userVote, option.key],
    });
    safeTrack(onAnalytics, 'poll_vote_optimistic', { postId, optionId: option.id, isMulti });

    const current = () => aliveRef.current && version === versionRef.current;
    try {
      const result = await onVote(postId, option.id);
      if (!current()) return;
      const voteResult = result && typeof result === 'object' ? result : null;
      const serverOptions = Array.isArray(voteResult?.options) ? normaliseOptions(voteResult.options) : null;
      const serverUserVote = voteResult?.userVote !== undefined && voteResult?.userVote !== null ? normaliseUserVote(voteResult.userVote) : null;
      const hasServerTotal = voteResult?.totalVotes !== undefined && voteResult?.totalVotes !== null;

      if (voteResult?.alreadyVoted) {
        setView({
          options: serverOptions && serverOptions.length ? serverOptions : prev.options,
          total: hasServerTotal ? toCount(voteResult.totalVotes) : prev.total,
          userVote: serverUserVote && serverUserVote.length ? serverUserVote : prev.userVote,
        });
        setError('You’ve already voted in this poll.');
        return;
      }
      setView((cur) => ({
        options: serverOptions && serverOptions.length ? serverOptions : cur.options,
        total: hasServerTotal ? toCount(voteResult.totalVotes) : cur.total,
        userVote: serverUserVote && serverUserVote.length ? serverUserVote : cur.userVote,
      }));
      setLive('Vote recorded');
      safeTrack(onAnalytics, 'poll_vote_success', { postId, optionId: option.id });
      toast.success('Vote recorded');
    } catch (err) {
      if (!current()) return;
      const { message, code } = userFacingError(err);
      setView(prev);
      setError(message);
      safeTrack(onAnalytics, 'poll_vote_error', { postId, optionId: option.id, error: code });
    } finally {
      if (current()) {
        pendingRef.current = false;
        setIsVoting(false);
        setPendingKey(null);
      }
    }
  }, [currentUser, onVote, onAnalytics, isClosed, isMulti, postId, hasSingleVoted, view]);

  const rootStyle = useMemo(() => {
    const style = {};
    if (GRADIENT) style['--plc-grad'] = GRADIENT;
    return style;
  }, []);
  const themeAttr = t.isDark === false ? 'light' : 'dark';

  const styleTag = <style href="arvdoul-poll-card-styles" precedence="medium">{STYLES}</style>;

  if (!poll || typeof poll !== 'object') {
    return (
      <div className="plc plc-note" data-theme={themeAttr} style={rootStyle}>
        {styleTag}
        <AlertCircle aria-hidden="true" focusable="false" />
        <span>Poll unavailable</span>
      </div>
    );
  }
  if (incomingOptions.length === 0) {
    return (
      <div className="plc plc-note" data-theme={themeAttr} style={rootStyle}>
        {styleTag}
        <AlertCircle aria-hidden="true" focusable="false" />
        <span>Voting options are unavailable</span>
      </div>
    );
  }

  const question = typeof poll.question === 'string' ? poll.question.trim() : '';
  const qid = `plc-q-${String(postId ?? 'poll').replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const footParts = [plural(total, 'vote', 'votes')];
  if (isMulti) footParts.push('Multiple selections');
  if (hasVoted) footParts.push('You voted');

  return (
    <section className="plc arv-glass-c" data-theme={themeAttr} style={rootStyle} aria-labelledby={question ? qid : undefined} aria-label={question ? undefined : 'Poll'}>
      {styleTag}
      <div className="plc-head">
        {question ? <p id={qid} className="plc-q">{question}</p> : null}
        <span className="plc-status" data-state={isClosed ? 'closed' : time.soon ? 'soon' : 'open'}>
          {isClosed ? <Lock aria-hidden="true" focusable="false" /> : <Clock aria-hidden="true" focusable="false" />}
          <span>{time.text}</span>
        </span>
      </div>

      <div className="plc-options" role="group" aria-labelledby={question ? qid : undefined} aria-label={question ? undefined : 'Poll options'}>
        {results.map((opt) => {
          const isSelected = view.userVote.includes(opt.key);
          const isLeader = showResults && leaderKeys.includes(opt.key);
          const isTie = isLeader && leaderKeys.length > 1;
          const isPending = pendingKey === opt.key;
          const locked = hasSingleVoted && !isSelected;
          const interactive = !isClosed && !isVoting && !isSelected && !hasSingleVoted;
          const tag = isLeader ? (isTie ? 'Tied' : 'Leading') : null;
          return (
            <button
              key={opt.key}
              type="button"
              className="plc-opt"
              disabled={isClosed}
              aria-pressed={isSelected}
              aria-busy={isPending ? 'true' : undefined}
              aria-disabled={!isClosed && !interactive ? 'true' : undefined}
              data-selected={isSelected ? 'true' : 'false'}
              data-interactive={interactive ? 'true' : 'false'}
              data-locked={locked ? 'true' : 'false'}
              data-closed={isClosed ? 'true' : 'false'}
              data-multi={isMulti ? 'true' : 'false'}
              onClick={interactive ? () => handleVote(opt) : undefined}
            >
              <span className="plc-row">
                <span className="plc-mark" aria-hidden="true">
                  {isPending ? <span className="plc-spin" /> : isSelected ? <Check focusable="false" /> : null}
                </span>
                <span className="plc-label">{opt.text}</span>
                {showResults ? <span className="plc-pct" aria-hidden="true">{opt.percentLabel}</span> : null}
              </span>
              {showResults ? (
                <>
                  <span className="plc-meta">
                    <span>{plural(opt.votes, 'vote', 'votes')}</span>
                    {tag ? <span className="plc-tag" aria-hidden="true">{tag}</span> : null}
                    {isPending ? <span>Submitting…</span> : null}
                  </span>
                  <span className="plc-track" aria-hidden="true">
                    <span className="plc-fill" data-lead={isLeader ? 'true' : 'false'} style={{ transform: `scaleX(${opt.share})` }} />
                  </span>
                </>
              ) : isPending ? (
                <span className="plc-meta"><span>Submitting…</span></span>
              ) : null}
              <span className="plc-sr">
                {`${showResults ? `, ${opt.percentLabel}, ${plural(opt.votes, 'vote', 'votes')}` : ''}${isSelected ? ', your vote' : ''}${tag ? `, ${tag.toLowerCase()}` : ''}${isPending ? ', submitting' : ''}`}
              </span>
            </button>
          );
        })}
      </div>

      <div className="plc-foot">
        {footParts.map((part, i) => (
          <React.Fragment key={part}>
            {i > 0 ? <span className="plc-dot" aria-hidden="true" /> : null}
            <span>{part}</span>
          </React.Fragment>
        ))}
      </div>

      {error ? (
        <div className="plc-err" role="alert">
          <AlertCircle aria-hidden="true" focusable="false" />
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>Dismiss</button>
        </div>
      ) : null}
      <span className="plc-sr" role="status" aria-live="polite">{live}</span>
    </section>
  );
});

PollCard.displayName = 'PollCard';

export default PollCard;