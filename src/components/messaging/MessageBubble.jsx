// src/components/messaging/MessageBubble.jsx

import { logIgnored } from '../../utils/logIgnored.js';
import React, { useState, useRef, useMemo, useEffect } from 'react';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { formatCountUnknown } from '../../lib/displayValue.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { MESSAGING_CONFIG } from '../../services/messagesService.js';
import {
  sanitizeExternalUrl,
  extractFirstSafeUrl,
  resolveSharedContentRoute,
  MESSAGING_PART1_LIMITS,
  MESSAGE_DELIVERY_STATES,
  resolveMessageDeliveryState,
  toEpochMs,
} from '../../config/messagingContracts.js';
import {
  Copy,
  Reply,
  Share,
  Trash2,
  Edit3,
  Flag,
  Lock,
  MoreVertical,
  Check,
  CheckCheck,
  Clock,
  AlertCircle,
  Bookmark,
  Pin,
  MapPin,
  ExternalLink,
  User,
  Users,
  X,
  Play,
  Pause,
  Volume2,
  SmilePlus,
  FileText,
  EyeOff,
  RotateCcw,
  Globe,
  Sparkles,
  BarChart3,
  CheckSquare,
  Square as SquareIcon,
  Info,
  Forward,
  Plus,
  WifiOff,
  Phone,
  PhoneMissed,
  PhoneIncoming,
  PhoneOutgoing,
  Video,
  Search,
} from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { LazyImage } from '../../components/Shared/LazyImage';
import RichText from '../Shared/RichText.jsx';
import { tokenizeRichText } from '../../utils/entityParser.js';

const ALL_REACTION_EMOJIS =
  (MESSAGING_CONFIG && Array.isArray(MESSAGING_CONFIG.REACTION_TYPES) && MESSAGING_CONFIG.REACTION_TYPES.length > 0)
    ? MESSAGING_CONFIG.REACTION_TYPES
    : ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👏', '🙏', '💯', '🤩', '🤔', '🥂', '💜'];
const REACTION_EMOJIS = ALL_REACTION_EMOJIS.slice(0, 6);

const REACTION_CATALOG = [
  { emoji: '👍', label: 'thumbs up like approve yes ok', category: 'Gestures' },
  { emoji: '❤️', label: 'heart love red like', category: 'Love' },
  { emoji: '😂', label: 'laugh lol funny haha joy', category: 'Smileys' },
  { emoji: '😮', label: 'wow surprised omg shocked', category: 'Smileys' },
  { emoji: '😢', label: 'sad cry tear sorry', category: 'Smileys' },
  { emoji: '🔥', label: 'fire lit hot amazing', category: 'Vibes' },
  { emoji: '🎉', label: 'party celebrate congrats confetti', category: 'Celebrate' },
  { emoji: '👏', label: 'clap bravo applause kudos', category: 'Gestures' },
  { emoji: '🙏', label: 'please thanks pray grateful', category: 'Gestures' },
  { emoji: '💯', label: '100 hundred perfect facts agree', category: 'Vibes' },
  { emoji: '🤩', label: 'star struck excited wow', category: 'Smileys' },
  { emoji: '🤔', label: 'think hmm question ponder', category: 'Smileys' },
  { emoji: '🥂', label: 'cheers toast celebrate drink', category: 'Celebrate' },
  { emoji: '💜', label: 'purple heart arvdoul love', category: 'Love' },
  { emoji: '😍', label: 'heart eyes love adore', category: 'Love' },
  { emoji: '🥰', label: 'smiling hearts warm affection', category: 'Love' },
  { emoji: '😭', label: 'sob crying laughing emotional', category: 'Smileys' },
  { emoji: '🤯', label: 'mind blown shocked crazy', category: 'Smileys' },
  { emoji: '😎', label: 'cool sunglasses chill', category: 'Smileys' },
  { emoji: '🙌', label: 'raised hands celebrate praise', category: 'Gestures' },
  { emoji: '🤝', label: 'handshake deal agree respect', category: 'Gestures' },
  { emoji: '🫶', label: 'heart hands love care', category: 'Gestures' },
  { emoji: '🏆', label: 'trophy winner champion gold', category: 'Celebrate' },
  { emoji: '✨', label: 'sparkles shine magic clean', category: 'Vibes' },
  { emoji: '⚡', label: 'bolt energy fast lightning', category: 'Vibes' },
  { emoji: '👑', label: 'crown king queen royalty', category: 'Celebrate' },
  { emoji: '🚀', label: 'rocket launch moon fast', category: 'Vibes' },
  { emoji: '👀', label: 'eyes looking watch see', category: 'Vibes' },
];

const REACTION_CATEGORIES = ['All', 'Smileys', 'Love', 'Celebrate', 'Gestures', 'Vibes'];

function getRecentReactionStorageKey(uid) {
  return `arvdoul:chat:recent_reactions:${uid || 'anon'}`;
}

function readRecentReactions(uid) {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(getRecentReactionStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((e) => typeof e === 'string' && e.length > 0).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function persistRecentReaction(uid, emoji) {
  if (typeof window === 'undefined' || !window.localStorage || !emoji) return [];
  try {
    const existing = readRecentReactions(uid).filter((e) => e !== emoji);
    const next = [emoji, ...existing].slice(0, 8);
    window.localStorage.setItem(getRecentReactionStorageKey(uid), JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

function toMillis(val) {
  return toEpochMs(val);
}

function buildWaveformBars(seedStr, count = 24) {
  const s = String(seedStr || 'arvdoul-voice');
  let hash = 2166136261;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars = [];
  for (let i = 0; i < count; i++) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const norm = Math.abs(hash) % 74;
    bars.push(24 + norm);
  }
  return bars;
}

function renderHighlightedSegments(text, query) {
  const raw = String(text || '');
  const needle = String(query || '').trim();
  if (!needle) return raw;
  const lower = raw.toLowerCase();
  const qLower = needle.toLowerCase();
  const parts = [];
  let cursor = 0;
  let idx = lower.indexOf(qLower, cursor);
  while (idx !== -1) {
    if (idx > cursor) parts.push(raw.slice(cursor, idx));
    parts.push(
      <mark key={`hl_${idx}`} className="rounded px-0.5 bg-amber-300/90 text-slate-950 font-semibold">
        {raw.slice(idx, idx + needle.length)}
      </mark>
    );
    cursor = idx + needle.length;
    idx = lower.indexOf(qLower, cursor);
  }
  if (cursor < raw.length) parts.push(raw.slice(cursor));
  return parts.length > 0 ? parts : raw;
}

const MessageBubble = React.memo(
  ({
    message,
    conversationId = null,
    isOwn,
    senderName,
    senderAvatar,
    currentUid = null,
    peerLastReadAt = null,
    peerLastDeliveredAt = null,
    groupReceipts: _groupReceipts = null,
    deletedMessageIds = null,
    onReaction,
    onReply,
    onForward,
    onEdit,
    onDelete,
    onReport,
    onSave,
    onPin,
    onRetry,
    onRemoveFailed,
    onViewHistory,
    onJumpToMessage,
    onOpenViewOnce,
    onVotePoll = null,
    onClosePoll = null,
    canClosePoll = false,
    onOpenMediaLightbox = null,
    onMessageInfo = null,
    selectionMode = false,
    isSelected = false,
    onToggleSelect = null,
    onEnterSelectionMode = null,
    openedViewOnceIds = null,
    onNavigate,
    isSaved = false,
    isPinned = false,
    theme,
    isGroup,
    isGroupStart = true,
    isGroupEnd = true,
    highlightQuery = '',
    preferMenuBelow = false,
    participantProfiles = null,
  }) => {
    const [showReactions, setShowReactions] = useState(false);
    const [showExtraEmojis, setShowExtraEmojis] = useState(false);
    const [reactionSearch, setReactionSearch] = useState('');
    const [reactionCategory, setReactionCategory] = useState('All');
    const [recentReactions, setRecentReactions] = useState(() => readRecentReactions(currentUid));
    const [showReactionDetails, setShowReactionDetails] = useState(false);
    const [showMenu, setShowMenu] = useState(false);
    const [showQuickActions, setShowQuickActions] = useState(false);
    const [previewImage, setPreviewImage] = useState(null);
    const [isPlayingAudio, setIsPlayingAudio] = useState(false);
    const [audioProgress, setAudioProgress] = useState(0);
    const [audioDuration, setAudioDuration] = useState(0);
    const [audioCurrentTime, setAudioCurrentTime] = useState(0);
    const [audioError, setAudioError] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(1);
    const [swipeOffsetX, setSwipeOffsetX] = useState(0);
    const audioRef = useRef(null);
    const longPressTimerRef = useRef(null);
    const touchStartRef = useRef(null);
    const swipeOffsetRef = useRef(0);
    const waveformBars = useMemo(
      () => buildWaveformBars(message?.id || message?.media?.url, 24),
      [message?.id, message?.media?.url]
    );

    useEffect(() => {
      if (!showReactions && !showReactionDetails) return undefined;
      const handleKeyDown = (evt) => {
        if (evt.key === 'Escape') {
          setShowReactions(false);
          setShowExtraEmojis(false);
          setShowReactionDetails(false);
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }, [showReactions, showReactionDetails]);

    const filteredReactionCatalog = useMemo(() => {
      const q = reactionSearch.trim().toLowerCase();
      const catalogSet = new Set(REACTION_CATALOG.map((item) => item.emoji));
      const extraFromConfig = ALL_REACTION_EMOJIS
        .filter((e) => !catalogSet.has(e))
        .map((e) => ({ emoji: e, label: e, category: 'Vibes' }));
      const combined = [...REACTION_CATALOG, ...extraFromConfig];
      return combined.filter((item) => {
        if (reactionCategory !== 'All' && item.category !== reactionCategory) return false;
        if (!q) return true;
        return item.emoji === q || item.label.toLowerCase().includes(q) || item.category.toLowerCase().includes(q);
      });
    }, [reactionSearch, reactionCategory]);

    const { blurEnabled } = useAdaptiveMaterial();

    if (!message) return null;

    const { id, type, content, media, reactions, isEdited, isDeleted, _pending, _failed, _queued, createdAt } = message;
    const isDark = theme === 'dark';

    const msgMs = toMillis(createdAt);
    const time = msgMs ? format(new Date(msgMs), 'p') : '';

    const canEditWithinWindow = Boolean(
      isOwn &&
      onEdit &&
      !_pending &&
      !_queued &&
      !_failed &&
      (type === 'text' || type === 'link') &&
      (!msgMs || (Date.now() - msgMs) <= MESSAGING_PART1_LIMITS.EDIT_WINDOW_MS)
    );

    const deliveryState = resolveMessageDeliveryState(message, {
      isOwn,
      peerLastDeliveredAt,
      peerLastReadAt,
    });

    const getStatusIcon = () => {
      if (deliveryState === MESSAGE_DELIVERY_STATES.FAILED) {
        return <AlertCircle className="w-3.5 h-3.5 text-red-500" aria-label="Failed to send" />;
      }
      if (deliveryState === MESSAGE_DELIVERY_STATES.QUEUED) {
        return <WifiOff className="w-3.5 h-3.5 text-amber-400" aria-label="Waiting for internet" />;
      }
      if (deliveryState === MESSAGE_DELIVERY_STATES.SENDING) {
        return <Clock className="w-3.5 h-3.5 text-slate-400" aria-label="Sending" />;
      }
      if (isOwn) {
        if (deliveryState === MESSAGE_DELIVERY_STATES.READ) {
          return <CheckCheck className="w-3.5 h-3.5 text-blue-400" aria-label="Read" />;
        }
        if (deliveryState === MESSAGE_DELIVERY_STATES.DELIVERED) {
          return <CheckCheck className="w-3.5 h-3.5 text-slate-400" aria-label="Delivered" />;
        }
        return <Check className="w-3.5 h-3.5 text-slate-400" aria-label="Sent" />;
      }
      return null;
    };

    const handleCopy = () => {
      if (content) {
        navigator.clipboard?.writeText(content);
        toast.success('Copied to clipboard');
        setShowMenu(false);
      }
    };

    const handleReaction = (emoji) => {
      onReaction?.(id, emoji);
      const updated = persistRecentReaction(currentUid, emoji);
      if (updated.length > 0) setRecentReactions(updated);
      setShowReactions(false);
      setShowExtraEmojis(false);
      setReactionSearch('');
    };

    const handleTouchStart = (e) => {
      const t = e.touches?.[0];
      if (t) {
        touchStartRef.current = { x: t.clientX, y: t.clientY };
      }
      longPressTimerRef.current = setTimeout(() => {
        setShowMenu(true);
      }, 500);
    };

    const handleTouchMove = (e) => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (!touchStartRef.current || !onReply || selectionMode) return;
      const t = e.touches?.[0];
      if (!t) return;
      const dx = t.clientX - touchStartRef.current.x;
      const dy = Math.abs(t.clientY - touchStartRef.current.y);
      if (dx > 12 && dy < 28) {
        const clamped = Math.min(60, dx - 12);
        swipeOffsetRef.current = clamped;
        setSwipeOffsetX(clamped);
      }
    };

    const handleTouchEnd = () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (swipeOffsetRef.current >= 46 && onReply) {
        onReply(message);
      }
      touchStartRef.current = null;
      swipeOffsetRef.current = 0;
      setSwipeOffsetX(0);
    };

    const handleToggleAudio = () => {
      const el = audioRef.current;
      if (!el) return;
      if (isPlayingAudio) {
        el.pause();
        setIsPlayingAudio(false);
      } else {
        if (audioError) {
          setAudioError(false);
          try { el.load(); } catch (error) { logIgnored('src/components/messaging/MessageBubble.jsx:390')(error); /* noop */ }
        }
        el.playbackRate = playbackRate;
        el
          .play()
          .then(() => {
            setAudioError(false);
            setIsPlayingAudio(true);
          })
          .catch(() => {
            setIsPlayingAudio(false);
            setAudioError(true);
          });
      }
    };

    const handleCycleSpeed = () => {
      const nextRate = playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
      setPlaybackRate(nextRate);
      if (audioRef.current) audioRef.current.playbackRate = nextRate;
    };

    const internalPathMatch = typeof content === 'string'
      ? content.match(/https?:\/\/[^/\s]+(\/(?:post|profile|user|vibes|stories|video|community|spaces)\/[^\s]+)/i)
      : null;
    const sharedInternalPath = internalPathMatch ? internalPathMatch[1] : null;
    const safeExternalUrl =
      sanitizeExternalUrl(message.linkPreview?.url) ||
      (type === 'link' || type === 'text' ? extractFirstSafeUrl(content) : null);

    let linkHost = null;
    if (safeExternalUrl) {
      try {
        linkHost = new URL(safeExternalUrl).hostname.replace(/^www\./, '');
      } catch {
        linkHost = null;
      }
    }

    const isReplyOriginalDeleted = Boolean(
      message.replyTo?.messageId &&
      deletedMessageIds &&
      typeof deletedMessageIds.has === 'function' &&
      deletedMessageIds.has(message.replyTo.messageId)
    );

    if (isDeleted) {
      return (
        <div className={cn('flex gap-2 mb-2', isOwn ? 'justify-end' : 'justify-start')}>
          <div
            className={cn(
              'max-w-xs px-3.5 py-2 rounded-2xl text-xs italic',
              isDark
                ? 'text-slate-400 bg-white/[0.04] border border-white/[0.08]'
                : 'text-slate-500 bg-slate-100 border border-slate-200'
            )}
          >
            This message was deleted
          </div>
        </div>
      );
    }

    return (
      <div
        className={cn(
          'flex gap-2.5 group relative items-end',
          isOwn ? 'justify-end' : 'justify-start',
          isGroupStart ? 'mt-3.5' : 'mt-1',
          isSelected && (isDark ? 'bg-purple-500/10 rounded-2xl px-1.5 py-0.5' : 'bg-purple-50 rounded-2xl px-1.5 py-0.5')
        )}
        style={swipeOffsetX > 0 ? { transform: `translateX(${swipeOffsetX}px)`, transition: 'transform 80ms linear' } : undefined}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchMove={handleTouchMove}
      >
        {swipeOffsetX > 8 && (
          <div
            aria-hidden="true"
            className={cn(
              'absolute -left-9 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center shadow-md pointer-events-none transition-transform',
              swipeOffsetX >= 46
                ? 'bg-arvdoul-purple text-white scale-110'
                : isDark ? 'bg-white/15 text-slate-200' : 'bg-slate-200 text-slate-700'
            )}
            style={{ opacity: Math.min(1, swipeOffsetX / 44) }}
          >
            <Reply className="w-3.5 h-3.5" />
          </div>
        )}
        {selectionMode && (
          <button
            type="button"
            onClick={() => onToggleSelect?.(message)}
            aria-label={isSelected ? 'Deselect message' : 'Select message'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full shrink-0 self-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {isSelected
              ? <CheckSquare className="w-5 h-5 text-arvdoul-purple" />
              : <SquareIcon className={cn('w-5 h-5', isDark ? 'text-slate-500' : 'text-slate-400')} />}
          </button>
        )}
        {!isOwn && isGroup && isGroupStart && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (message?.senderId && onNavigate) {
                onNavigate(`/profile/${message.senderId}`);
              }
            }}
            aria-label={`Open ${senderName}'s profile`}
            className="flex-shrink-0 mt-1 rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {senderAvatar ? (
              <LazyImage
                src={senderAvatar}
                alt={senderName}
                className="w-7 h-7 rounded-full object-cover border border-white/10"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-arvdoul-gradient text-[10px] text-white flex items-center justify-center font-bold">
                {(senderName?.[0] || '?').toUpperCase()}
              </div>
            )}
          </button>
        )}
        {!isOwn && isGroup && !isGroupStart && (
          <div className="w-7 shrink-0" aria-hidden="true" />
        )}

        <div
          className="flex flex-col gap-1 max-w-[85%] sm:max-w-md relative"
          onContextMenu={(e) => {
            e.preventDefault();
            setShowMenu(true);
          }}
        >
          {!isOwn && isGroup && isGroupStart && (
            <div
              className={cn(
                'text-[11px] font-semibold px-2 pt-0.5',
                isDark ? 'text-slate-400' : 'text-slate-600'
              )}
            >
              {senderName}
            </div>
          )}

          {/* Clickable reply quote */}
          {message.replyTo && (
            <button
              type="button"
              onClick={() => message.replyTo?.messageId && onJumpToMessage?.(message.replyTo.messageId)}
              className={cn(
                'w-full text-left px-3 py-1.5 text-xs rounded-xl border mb-0.5 transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isOwn
                  ? 'bg-purple-500/15 border-purple-400/30 text-purple-100'
                  : isDark
                    ? 'bg-white/[0.04] border-white/10 text-slate-300'
                    : 'bg-slate-100 border-slate-200 text-slate-700'
              )}
            >
              <div className="font-semibold text-[11px] text-purple-400">
                {message.replyTo.senderName || 'Reply'}
              </div>
              <div className={cn('truncate opacity-80 text-[11px]', isReplyOriginalDeleted && 'italic opacity-65')}>
                {isReplyOriginalDeleted
                  ? 'Original message deleted'
                  : (message.replyTo.content || message.replyTo.contentPreview || '').substring(0, 80)}
              </div>
            </button>
          )}

          <div className={cn('relative flex items-end gap-1.5', isOwn ? 'flex-row' : 'flex-row-reverse')}>
            {/* Action triggers — revealed on hover, focus, tap-to-reveal, or active popover */}
            <div
              className={cn(
                'opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-0.5 shrink-0 pb-0.5',
                (showReactions || showMenu || showQuickActions) ? '!opacity-100' : 'pointer-events-none group-hover:pointer-events-auto focus-within:pointer-events-auto'
              )}
            >
              <button
                type="button"
                onClick={() => {
                  setShowReactions(!showReactions);
                  setShowMenu(false);
                }}
                className={cn(
                  'min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark
                    ? 'hover:bg-white/10 text-slate-400 hover:text-white'
                    : 'hover:bg-slate-200 text-slate-500 hover:text-slate-900'
                )}
                aria-label="React to message"
                title="React"
              >
                <SmilePlus className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMenu(!showMenu);
                  setShowReactions(false);
                }}
                className={cn(
                  'min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark
                    ? 'hover:bg-white/10 text-slate-400 hover:text-white'
                    : 'hover:bg-slate-200 text-slate-500 hover:text-slate-900'
                )}
                aria-label="Message actions"
                title="More actions"
              >
                <MoreVertical className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* Bubble content */}
            <div
              onClick={(e) => {
                if (selectionMode) {
                  e.stopPropagation();
                  onToggleSelect?.(message);
                  return;
                }
                if (e.target.closest('button, a, audio, video, input')) return;
                setShowQuickActions((prev) => !prev);
              }}
              onDoubleClick={(e) => {
                if (selectionMode || !onReaction || _pending || _queued || _failed || type === 'call') return;
                if (e.target.closest('button, a, audio, video, input')) return;
                onReaction(id, '❤️');
              }}
              className={cn(
                'px-3.5 py-2.5 rounded-[20px] break-words transition-all relative overflow-hidden cursor-pointer sm:cursor-default',
                isOwn
                  ? cn(
                      'text-white shadow-sm',
                      isGroupStart && isGroupEnd
                        ? 'rounded-br-md'
                        : isGroupStart
                          ? 'rounded-br-md'
                          : isGroupEnd
                            ? 'rounded-tr-md rounded-br-md'
                            : 'rounded-r-md'
                    )
                  : cn(
                      blurEnabled && 'backdrop-blur-md',
                      isGroupStart && isGroupEnd
                        ? 'rounded-bl-md'
                        : isGroupStart
                          ? 'rounded-bl-md'
                          : isGroupEnd
                            ? 'rounded-tl-md rounded-bl-md'
                            : 'rounded-l-md',
                      isDark
                        ? 'bg-[#11193B]/90 text-white border border-white/[0.08] shadow-sm'
                        : 'bg-white/95 text-slate-900 border border-slate-200/80 shadow-xs'
                    ),
                _failed && 'ring-1 ring-red-400/70'
              )}
              style={isOwn ? { background: BRAND_GRADIENT } : undefined}
            >
              {message.forwardFrom && (
                <div className={cn('flex items-center gap-1 text-[10px] italic mb-1 opacity-75')}>
                  <Forward className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Forwarded</span>
                </div>
              )}

              {(type === 'text' || type === 'link' || type === 'reply') && (
                <div className="space-y-2">
                  {message.attachment?.type === 'vibe' && (() => {
                    const va = message.attachment || {};
                    const vibeId = va.vibeId || va.storyId || message.metadata?.vibeId || message.metadata?.storyId;
                    const isVibeReply = message.metadata?.type === 'vibe_reply';
                    const targetRoute = vibeId ? `/stories?vibeId=${encodeURIComponent(vibeId)}` : '/stories';
                    return (
                      <button
                        type="button"
                        disabled={!onNavigate}
                        onClick={() => onNavigate?.(targetRoute)}
                        className={cn(
                          'w-full text-left rounded-xl border p-2 flex items-center gap-2.5 min-w-[200px] transition-colors',
                          isOwn
                            ? 'bg-white/12 border-white/25 hover:bg-white/20'
                            : isDark
                              ? 'bg-white/[0.06] border-white/12 hover:bg-white/10'
                              : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                        )}
                      >
                        {va.previewUrl ? (
                          <LazyImage
                            src={va.previewUrl}
                            alt={va.caption || 'Vibe preview'}
                            className="w-11 h-14 rounded-lg object-cover shrink-0 border border-white/15"
                          />
                        ) : (
                          <div
                            className="w-11 h-14 rounded-lg flex items-center justify-center shrink-0 text-white border border-white/15"
                            style={{ background: va.backgroundColor || BRAND_GRADIENT }}
                          >
                            <Sparkles className="w-4 h-4" aria-hidden="true" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className={cn(
                            'text-[10px] font-bold uppercase tracking-wide',
                            isOwn ? 'text-white/80' : 'text-purple-500 dark:text-purple-300'
                          )}>
                            {isVibeReply ? 'Replied to Vibe' : 'Shared Vibe'}
                          </p>
                          <p className="text-xs font-medium truncate opacity-90">
                            {va.caption || 'Tap to view Vibe'}
                          </p>
                        </div>
                        <ExternalLink className="w-3.5 h-3.5 opacity-60 shrink-0" aria-hidden="true" />
                      </button>
                    );
                  })()}
                  {content && (
                    <p dir="auto" className="text-[14px] leading-relaxed whitespace-pre-wrap select-text">
                      {highlightQuery && String(content).toLowerCase().includes(highlightQuery.toLowerCase()) ? (
                        tokenizeRichText(content).map((token, tIdx) => {
                          if (token.type === 'mention') {
                            return (
                              <button
                                key={`hm_${tIdx}`}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onNavigate?.(`/profile/${encodeURIComponent(token.value)}`);
                                }}
                                className={isOwn ? 'font-semibold underline text-white cursor-pointer' : 'font-semibold text-purple-600 dark:text-purple-300 hover:underline cursor-pointer'}
                              >
                                {renderHighlightedSegments(token.raw, highlightQuery)}
                              </button>
                            );
                          }
                          if (token.type === 'hashtag') {
                            return (
                              <button
                                key={`hh_${tIdx}`}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onNavigate?.(`/search?q=${encodeURIComponent(`#${token.value}`)}`);
                                }}
                                className={isOwn ? 'font-semibold underline text-white/95 cursor-pointer' : 'font-semibold text-sky-600 dark:text-sky-300 hover:underline cursor-pointer'}
                              >
                                {renderHighlightedSegments(token.raw, highlightQuery)}
                              </button>
                            );
                          }
                          if (token.type === 'url') {
                            return (
                              <a
                                key={`hu_${tIdx}`}
                                href={token.value}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className={isOwn ? 'underline text-white break-all' : 'underline text-blue-600 dark:text-sky-300 break-all'}
                              >
                                {renderHighlightedSegments(token.display || token.value, highlightQuery)}
                              </a>
                            );
                          }
                          return (
                            <React.Fragment key={`ht_${tIdx}`}>
                              {renderHighlightedSegments(token.raw, highlightQuery)}
                            </React.Fragment>
                          );
                        })
                      ) : (
                        <RichText
                          text={content}
                          onNavigate={onNavigate}
                          mentionClassName={isOwn ? 'font-semibold underline text-white cursor-pointer' : 'font-semibold text-purple-600 dark:text-purple-300 hover:underline cursor-pointer'}
                          hashtagClassName={isOwn ? 'font-semibold underline text-white/95 cursor-pointer' : 'font-semibold text-sky-600 dark:text-sky-300 hover:underline cursor-pointer'}
                          linkClassName={isOwn ? 'underline text-white break-all' : 'underline text-blue-600 dark:text-sky-300 break-all'}
                          stopPropagation
                        />
                      )}
                    </p>
                  )}
                  {sharedInternalPath && onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate(sharedInternalPath)}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors',
                        isOwn
                          ? 'bg-white/15 border-white/25 text-white hover:bg-white/25'
                          : isDark
                            ? 'bg-purple-500/15 border-purple-500/30 text-purple-300 hover:bg-purple-500/25'
                            : 'bg-purple-50 border-purple-200 text-purple-700 hover:bg-purple-100'
                      )}
                    >
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      <span>Open in Arvdoul</span>
                    </button>
                  )}
                  {safeExternalUrl && !sharedInternalPath && (
                    <a
                      href={safeExternalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(
                        'flex items-center gap-2.5 p-2 rounded-xl border transition-colors',
                        isOwn
                          ? 'bg-white/10 border-white/20 hover:bg-white/15'
                          : isDark
                            ? 'bg-white/5 border-white/10 hover:bg-white/10'
                            : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                      )}
                    >
                      <div className="w-8 h-8 rounded-lg bg-purple-500/20 text-purple-300 flex items-center justify-center shrink-0">
                        <Globe className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold truncate">
                          {message.linkPreview?.title || linkHost || 'External link'}
                        </p>
                        <p className="text-[11px] opacity-75 truncate">{safeExternalUrl}</p>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 opacity-60 shrink-0" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}

              {type === 'shared_content' && (() => {
                const sc = message.sharedContent || {};
                const route = resolveSharedContentRoute(sc);
                const unavailable = Boolean(message.sharedContentUnavailable || !sc.contentId);
                const kindLabel = sc.contentType === 'spark' ? 'Spark Video' : sc.contentType === 'vibe' ? 'Vibe Story' : 'Post';
                return (
                  <button
                    type="button"
                    disabled={unavailable || !onNavigate}
                    onClick={() => !unavailable && onNavigate?.(route)}
                    className={cn(
                      'w-full text-left rounded-xl border p-2.5 space-y-2 min-w-[210px] transition-colors',
                      isOwn
                        ? 'bg-white/10 border-white/20 hover:bg-white/15'
                        : isDark
                          ? 'bg-white/5 border-white/10 hover:bg-white/10'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100',
                      unavailable && 'opacity-65 cursor-default'
                    )}
                  >
                    {sc.thumbnailUrl && !unavailable && (
                      <LazyImage
                        src={sc.thumbnailUrl}
                        alt={sc.title || kindLabel}
                        className="w-full h-32 rounded-lg object-cover"
                      />
                    )}
                    <div className="flex items-start gap-2">
                      <Sparkles className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-bold uppercase tracking-wide opacity-80">
                          {unavailable ? 'Content unavailable' : kindLabel}
                        </p>
                        <p className="text-xs font-semibold truncate">
                          {unavailable
                            ? 'This shared item was removed or is private.'
                            : (sc.title || content || `View ${kindLabel.toLowerCase()}`)}
                        </p>
                        {sc.authorName && !unavailable && (
                          <p className="text-[11px] opacity-75 truncate">by {sc.authorName}</p>
                        )}
                      </div>
                      {!unavailable && <ExternalLink className="w-3.5 h-3.5 opacity-60 shrink-0 mt-0.5" aria-hidden="true" />}
                    </div>
                  </button>
                );
              })()}

              {type === 'view_once' && (() => {
                const isOpened = Boolean(
                  openedViewOnceIds?.[id] ||
                  (Array.isArray(message.deletedFor) && currentUid && message.deletedFor.includes(currentUid)) ||
                  (!isOwn && Array.isArray(message.readBy) && currentUid && message.readBy.includes(currentUid))
                );
                const kindLabel = (media?.mimeType?.startsWith('video/') || media?.type?.startsWith('video/') || /video/i.test(content || ''))
                  ? 'Video'
                  : 'Photo';
                return (
                  <button
                    type="button"
                    disabled={isOpened || isOwn || !media?.url || !onOpenViewOnce}
                    onClick={() => onOpenViewOnce?.(message)}
                    className={cn(
                      'flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left transition-all min-w-[180px]',
                      isOpened || isOwn
                        ? isOwn
                          ? 'bg-white/10 border-white/20 opacity-85 cursor-default'
                          : isDark
                            ? 'bg-white/[0.04] border-white/10 text-slate-400 cursor-default'
                            : 'bg-slate-100 border-slate-200 text-slate-500 cursor-default'
                        : isDark
                          ? 'bg-purple-500/15 border-purple-500/40 text-purple-200 hover:bg-purple-500/25'
                          : 'bg-purple-50 border-purple-200 text-purple-800 hover:bg-purple-100'
                    )}
                  >
                    <div className={cn(
                      'w-8 h-8 rounded-full flex items-center justify-center shrink-0',
                      isOpened || isOwn ? 'bg-white/15' : 'bg-arvdoul-gradient text-white'
                    )}>
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold truncate">
                        {isOpened
                          ? 'Opened'
                          : isOwn
                            ? `View-once ${kindLabel.toLowerCase()}`
                            : `${kindLabel} · Tap to view`}
                      </p>
                      <p className="text-[11px] opacity-75 truncate">
                        {isOpened ? 'Disappeared after viewing' : isOwn ? 'Visible once by recipient' : 'Disappears after opening'}
                      </p>
                    </div>
                  </button>
                );
              })()}

              {type === 'image' && media?.url && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => (onOpenMediaLightbox ? onOpenMediaLightbox(message) : setPreviewImage(media.url))}
                    aria-label="View full size image"
                    className="block rounded-xl overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <LazyImage
                      src={media.url}
                      alt="Shared image"
                      className="max-w-xs sm:max-w-sm rounded-xl max-h-72 object-cover hover:opacity-95 transition-opacity"
                      loading="lazy"
                    />
                  </button>
                  {content && (
                    <p dir="auto" className="text-[14px] leading-relaxed whitespace-pre-wrap">
                      {renderHighlightedSegments(content, highlightQuery)}
                    </p>
                  )}
                </div>
              )}

              {type === 'gif' && (media?.url || content) && (
                <button
                  type="button"
                  onClick={() => (onOpenMediaLightbox ? onOpenMediaLightbox(message) : setPreviewImage(media?.url || content))}
                  aria-label="View GIF"
                  className="block rounded-xl overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <LazyImage
                    src={media?.url || content}
                    alt="GIF"
                    className="max-w-xs rounded-xl max-h-64 object-cover"
                    loading="lazy"
                  />
                </button>
              )}

              {type === 'poll' && (() => {
                const options = Array.isArray(message.pollOptions) ? message.pollOptions : [];
                const results = message.pollResults || { options: [], counts: [], totalVotes: 0, myVotes: [] };
                const rawOptions = Array.isArray(results.options) ? results.options : [];
                const counts = rawOptions.length > 0
                  ? rawOptions.map((o) => Number(o?.count) || 0)
                  : (Array.isArray(results.counts) ? results.counts.map((n) => Number(n) || 0) : []);
                const myVotes = Array.isArray(results.myVotes) ? results.myVotes : [];
                const totalSelections = counts.reduce((acc, n) => acc + (Number(n) || 0), 0);
                const isClosed = Boolean(message.pollClosed);

                const handlePollOptionClick = (idx) => {
                  if (isClosed || !onVotePoll) return;
                  let nextVotes;
                  if (message.allowMultiple) {
                    nextVotes = myVotes.includes(idx)
                      ? myVotes.filter((v) => v !== idx)
                      : [...myVotes, idx];
                  } else {
                    nextVotes = myVotes.includes(idx) ? [] : [idx];
                  }
                  onVotePoll(message.id, nextVotes);
                };

                return (
                  <div className="min-w-[230px] sm:min-w-[260px] space-y-2.5">
                    <div className="flex items-start gap-2">
                      <BarChart3 className={cn('w-4 h-4 shrink-0 mt-0.5', isOwn ? 'text-white/90' : 'text-purple-400')} aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold leading-snug">{message.pollQuestion || content || 'Poll'}</p>
                        <p className="text-[11px] opacity-75">
                          {isClosed ? 'Poll closed' : message.allowMultiple ? 'Select one or more' : 'Select one'}
                          {message.anonymousVotes ? ' · Anonymous' : ''}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      {options.map((opt, idx) => {
                        const count = Number(counts[idx]) || 0;
                        const pct = rawOptions[idx]?.percentage != null
                          ? Number(rawOptions[idx].percentage)
                          : (totalSelections > 0 ? Math.round((count / totalSelections) * 100) : 0);
                        const picked = myVotes.includes(idx);
                        const label = typeof opt === 'object' ? opt.label : String(opt);
                        return (
                          <button
                            key={opt?.id || idx}
                            type="button"
                            disabled={isClosed || !onVotePoll}
                            onClick={() => handlePollOptionClick(idx)}
                            className={cn(
                              'w-full relative overflow-hidden rounded-xl border px-3 py-2 text-left text-xs transition-colors',
                              isOwn
                                ? picked
                                  ? 'border-white/70 bg-white/20'
                                  : 'border-white/25 bg-white/10 hover:bg-white/15'
                                : picked
                                  ? 'border-purple-500 bg-purple-500/15'
                                  : isDark
                                    ? 'border-white/12 bg-white/5 hover:bg-white/10'
                                    : 'border-slate-200 bg-slate-50 hover:bg-slate-100',
                              isClosed && 'cursor-default opacity-85'
                            )}
                          >
                            <div
                              className={cn(
                                'absolute inset-y-0 left-0 transition-all duration-300',
                                isOwn ? 'bg-white/20' : 'bg-purple-500/20'
                              )}
                              style={{ width: `${pct}%` }}
                            />
                            <div className="relative z-10 flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 font-medium truncate">
                                {picked && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                                <span className="truncate">{label}</span>
                              </span>
                              <span className="tabular-nums text-[11px] opacity-85 shrink-0">
                                {count} · {pct}%
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between text-[11px] opacity-80 pt-0.5">
                      <span className="tabular-nums">{formatCountUnknown(results.totalVotes)} voter{results.totalVotes === 1 ? '' : 's'}</span>
                      {!isClosed && canClosePoll && onClosePoll && (
                        <button
                          type="button"
                          onClick={() => onClosePoll(message.id)}
                          className="font-semibold underline hover:opacity-100"
                        >
                          Close poll
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}

              {type === 'video' && media?.url && (
                <div className="space-y-1.5">
                  <video
                    src={media.url}
                    controls
                    className="max-w-xs sm:max-w-sm rounded-xl max-h-72"
                    preload="metadata"
                  />
                  {content && (
                    <p dir="auto" className="text-[14px] leading-relaxed whitespace-pre-wrap">
                      {renderHighlightedSegments(content, highlightQuery)}
                    </p>
                  )}
                </div>
              )}

              {(type === 'voice' || type === 'audio') && media?.url && (() => {
                const formatAudioClock = (sec) => {
                  const s = Math.max(0, Math.floor(Number(sec) || 0));
                  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
                };
                const totalDur = Number(media.durationSec) > 0
                  ? Number(media.durationSec)
                  : audioDuration > 0
                    ? audioDuration
                    : 0;
                const timeLabel = audioError
                  ? 'Tap to retry'
                  : isPlayingAudio && totalDur > 0
                    ? `${formatAudioClock(audioCurrentTime)} / ${formatAudioClock(totalDur)}`
                    : totalDur > 0
                      ? formatAudioClock(totalDur)
                      : 'Voice note';
                return (
                  <div className="flex items-center gap-2.5 py-1 min-w-[225px]">
                    <audio
                      ref={audioRef}
                      src={media.url}
                      preload="metadata"
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) setAudioDuration(d);
                        setAudioError(false);
                      }}
                      onTimeUpdate={(e) => {
                        const el = e.currentTarget;
                        setAudioCurrentTime(el.currentTime || 0);
                        if (el.duration > 0) {
                          setAudioProgress(Math.min(100, (el.currentTime / el.duration) * 100));
                        }
                      }}
                      onError={() => {
                        setIsPlayingAudio(false);
                        setAudioError(true);
                      }}
                      onEnded={() => {
                        setIsPlayingAudio(false);
                        setAudioCurrentTime(0);
                        setAudioProgress(0);
                      }}
                    />
                    <button
                      type="button"
                      onClick={handleToggleAudio}
                      className={cn(
                        'min-w-[44px] min-h-[44px] sm:w-10 sm:h-10 sm:min-w-[40px] sm:min-h-[40px] rounded-full flex items-center justify-center transition-transform active:scale-95 shadow-sm shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        audioError
                          ? 'bg-rose-500/25 text-rose-200 hover:bg-rose-500/35'
                          : isOwn
                            ? 'bg-white text-purple-700 hover:bg-white/90'
                            : 'text-white hover:brightness-105'
                      )}
                      style={!isOwn && !audioError ? { background: BRAND_GRADIENT } : undefined}
                      aria-label={audioError ? 'Retry voice message' : isPlayingAudio ? 'Pause voice message' : 'Play voice message'}
                    >
                      {audioError ? (
                        <RotateCcw className="w-4 h-4" />
                      ) : isPlayingAudio ? (
                        <Pause className="w-4 h-4 fill-current" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      )}
                    </button>
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1">
                          <Volume2 className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
                          {type === 'voice' ? 'Voice note' : 'Audio'}
                        </span>
                        <span className={cn('text-[11px] tabular-nums', audioError ? 'text-rose-300 font-medium' : 'opacity-80')}>
                          {timeLabel}
                        </span>
                      </div>
                      <button
                        type="button"
                        aria-label="Seek voice note"
                        onClick={(e) => {
                          const el = audioRef.current;
                          if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                          el.currentTime = ratio * el.duration;
                          setAudioCurrentTime(el.currentTime);
                          setAudioProgress(ratio * 100);
                        }}
                        className="w-full h-6 flex items-center gap-[2px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
                      >
                        {waveformBars.map((barHeight, barIdx) => {
                          const thresholdPct = ((barIdx + 0.5) / waveformBars.length) * 100;
                          const isPlayed = audioProgress >= thresholdPct;
                          return (
                            <span
                              key={barIdx}
                              className={cn(
                                'flex-1 rounded-full transition-colors duration-100',
                                isPlayed
                                  ? isOwn ? 'bg-white' : 'bg-purple-500 dark:bg-purple-400'
                                  : isOwn ? 'bg-white/30' : isDark ? 'bg-white/15' : 'bg-slate-300'
                              )}
                              style={{ height: `${barHeight}%` }}
                            />
                          );
                        })}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleCycleSpeed}
                      aria-label={`Playback speed ${playbackRate}x`}
                      className={cn(
                        'min-h-[44px] min-w-[44px] px-2 rounded-lg text-[10px] font-bold tabular-nums shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        isOwn ? 'bg-white/20 text-white hover:bg-white/30' : isDark ? 'bg-white/10 text-slate-200 hover:bg-white/15' : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                      )}
                    >
                      {playbackRate}x
                    </button>
                  </div>
                );
              })()}

              {type === 'location' && (() => {
                const safeMapUrl = sanitizeExternalUrl(
                  content ||
                  (media?.location
                    ? `https://maps.google.com/?q=${media.location.latitude},${media.location.longitude}`
                    : '')
                ) || '#';
                return (
                  <a
                    href={safeMapUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className={cn(
                      'block p-2 rounded-xl transition-colors border group/loc',
                      isOwn
                        ? 'bg-white/10 border-white/20 hover:bg-white/15'
                        : isDark
                          ? 'bg-white/5 border-white/10 hover:bg-white/10'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                        <MapPin className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold truncate">Shared Location</p>
                        <p className="text-[11px] opacity-75 truncate">Open in Maps</p>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 opacity-60 group-hover/loc:opacity-100" aria-hidden="true" />
                    </div>
                  </a>
                );
              })()}

              {type === 'contact' && (() => {
                const contactUid = typeof content === 'string' && content.startsWith('profile:')
                  ? content.slice('profile:'.length).trim()
                  : null;
                return (
                  <button
                    type="button"
                    disabled={!contactUid || !onNavigate}
                    onClick={() => contactUid && onNavigate?.(`/profile/${contactUid}`)}
                    className={cn(
                      'w-full text-left p-2.5 rounded-xl border flex items-center gap-2.5 min-w-[200px] transition-colors',
                      isOwn
                        ? 'bg-white/10 border-white/20 hover:bg-white/15'
                        : isDark
                          ? 'bg-white/5 border-white/10 hover:bg-white/10'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                    )}
                  >
                    <div className="w-9 h-9 rounded-full bg-purple-500/20 text-purple-400 flex items-center justify-center shrink-0">
                      <User className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold truncate">Arvdoul Profile Card</p>
                      <p className="text-[11px] opacity-75 truncate">{contactUid ? 'Tap to view profile' : content || 'User Profile'}</p>
                    </div>
                    {contactUid && <ExternalLink className="w-3.5 h-3.5 opacity-60 shrink-0" aria-hidden="true" />}
                  </button>
                );
              })()}

              {type === 'file' && media && (() => {
                const safeFileUrl = sanitizeExternalUrl(media.url) || '#';
                return (
                  <a
                    href={safeFileUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className={cn(
                      'flex items-center gap-2.5 p-2 rounded-xl border transition-colors',
                      isOwn
                        ? 'bg-white/10 border-white/20 hover:bg-white/15'
                        : isDark
                          ? 'bg-white/5 border-white/10 hover:bg-white/10'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                    )}
                  >
                    <div className="w-8 h-8 rounded-lg bg-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                      <FileText className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold truncate">{media.name || 'Attachment'}</div>
                      <div className="text-[11px] opacity-75 tabular-nums">{media.size || 'File'}</div>
                    </div>
                  </a>
                );
              })()}

              {type === 'call' && (() => {
                const callData = message.callData || {};
                const callType = callData.callType === 'video' ? 'video' : 'audio';
                const callStatus = String(callData.status || '').toLowerCase();
                const isMissed = callStatus === 'missed' || callStatus === 'timed_out' || (!callStatus && /missed/i.test(content || ''));
                const isDeclined = callStatus === 'rejected' || /declined/i.test(content || '');
                const isCancelled = callStatus === 'cancelled' || /cancelled/i.test(content || '');
                const isFailed = callStatus === 'failed';
                const isUnanswered = isMissed || isDeclined || isCancelled || isFailed;
                const callConvId = conversationId || message.conversationId;
                const rawDur = Math.max(0, Math.round(Number(callData.durationSeconds) || 0));
                const formattedDur = rawDur > 0
                  ? `${Math.floor(rawDur / 60)}:${String(rawDur % 60).padStart(2, '0')}`
                  : null;
                const CallIcon = isMissed || isDeclined
                  ? PhoneMissed
                  : callType === 'video'
                    ? Video
                    : isOwn
                      ? PhoneOutgoing
                      : PhoneIncoming;
                const kindLabel = callType === 'video' ? 'video call' : 'voice call';
                const defaultSummary = isMissed
                  ? `Missed ${kindLabel}`
                  : isDeclined
                    ? `Declined ${kindLabel}`
                    : isCancelled
                      ? `Cancelled ${kindLabel}`
                      : callType === 'video'
                        ? 'Video call'
                        : 'Voice call';
                const subtitle = isMissed
                  ? (isOwn ? 'No answer' : 'Tap to call back')
                  : isDeclined
                    ? 'Declined'
                    : isCancelled
                      ? 'Cancelled'
                      : isFailed
                        ? 'Connection failed'
                        : formattedDur
                          ? formattedDur
                          : 'Call ended';
                return (
                  <div className="flex items-center gap-3 min-w-[225px]">
                    <div
                      className={cn(
                        'w-10 h-10 rounded-full flex items-center justify-center shrink-0',
                        isUnanswered
                          ? (isOwn ? 'bg-rose-500/25 text-rose-100' : 'bg-rose-500/15 text-rose-400')
                          : isOwn
                            ? 'bg-white/20 text-white'
                            : isDark
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-emerald-50 text-emerald-600'
                      )}
                    >
                      <CallIcon className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className={cn(
                        'text-xs font-bold truncate',
                        isMissed && !isOwn && (isDark ? 'text-rose-300' : 'text-rose-600')
                      )}>
                        {content || defaultSummary}
                      </p>
                      <p className="text-[11px] opacity-80 truncate tabular-nums">
                        {subtitle}
                      </p>
                    </div>
                    {callConvId && onNavigate && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigate(`/call/${callConvId}?type=${callType}`);
                        }}
                        aria-label={isMissed ? `Call back (${callType})` : `Call again (${callType})`}
                        className={cn(
                          'min-h-[40px] px-3 rounded-xl text-[11px] font-bold shrink-0 inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white',
                          isOwn
                            ? 'bg-white/20 hover:bg-white/30 text-white'
                            : isDark
                              ? 'bg-white/10 hover:bg-white/15 text-white'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-900'
                        )}
                      >
                        {callType === 'video' ? (
                          <Video className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>{isMissed ? 'Call back' : 'Redial'}</span>
                      </button>
                    )}
                  </div>
                );
              })()}

              {isEdited && (
                <button
                  type="button"
                  onClick={() => onViewHistory?.(message)}
                  className="text-[11px] opacity-75 ml-1.5 italic underline decoration-dotted hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white rounded"
                  title="View edit history"
                >
                  (edited)
                </button>
              )}
            </div>
          </div>

          {/* Reactions + Who Reacted Breakdown Trigger */}
          {reactions && Object.keys(reactions).length > 0 && (
            <div className={cn('relative flex flex-wrap items-center gap-1 px-1', isOwn ? 'justify-end' : 'justify-start')}>
              {Object.entries(
                Object.values(reactions).reduce((acc, emoji) => {
                  acc[emoji] = (acc[emoji] || 0) + 1;
                  return acc;
                }, {})
              ).map(([emoji, count]) => {
                const reactedByMe = Boolean(currentUid && reactions[currentUid] === emoji);
                return (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => handleReaction(emoji)}
                    aria-label={`Toggle ${emoji} reaction`}
                    className={cn(
                      'min-h-[28px] px-2.5 py-0.5 rounded-full text-xs flex items-center gap-1 border transition-transform active:scale-95 tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      reactedByMe
                        ? (isDark
                          ? 'bg-purple-500/25 border-purple-400 text-purple-200'
                          : 'bg-purple-50 border-purple-400 text-purple-700 font-semibold')
                        : isDark
                          ? 'bg-[#121B3A] text-white border-white/10 hover:border-purple-400/50'
                          : 'bg-white text-slate-800 border-slate-200 hover:border-purple-400'
                    )}
                  >
                    <span>{emoji}</span>
                    {count > 1 && <span className="text-[11px] font-semibold opacity-80">{count}</span>}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setShowReactionDetails((prev) => !prev)}
                aria-label="View who reacted"
                title="View who reacted"
                className={cn(
                  'min-h-[28px] px-2 py-0.5 rounded-full text-[11px] font-semibold flex items-center gap-1 border transition-colors tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark
                    ? 'bg-[#121B3A] text-slate-300 border-white/10 hover:border-purple-400/50 hover:text-white'
                    : 'bg-white text-slate-600 border-slate-200 hover:border-purple-400 hover:text-slate-900'
                )}
              >
                <Users className="w-3 h-3" aria-hidden="true" />
                <span>{Object.keys(reactions).length}</span>
              </button>

              {showReactionDetails && (
                <>
                  <button
                    type="button"
                    aria-label="Close reaction breakdown"
                    className="fixed inset-0 z-40 cursor-default bg-black/20 sm:bg-transparent"
                    onClick={() => setShowReactionDetails(false)}
                  />
                  <div
                    role="dialog"
                    aria-label="Message reactions breakdown"
                    className={cn(
                      'fixed inset-x-3 bottom-3 sm:absolute sm:inset-auto z-50 sm:w-64 rounded-2xl border shadow-2xl p-3 space-y-2',
                      blurEnabled && 'backdrop-blur-2xl',
                      preferMenuBelow ? 'sm:top-full sm:mt-2' : 'sm:bottom-full sm:mb-2',
                      isOwn ? 'sm:right-0' : 'sm:left-0',
                      isDark
                        ? (blurEnabled ? 'bg-[#080F2E]/95 border-white/15 text-slate-100' : 'bg-[#080F2E] border-white/15 text-slate-100')
                        : (blurEnabled ? 'bg-white/95 border-slate-200 text-slate-900' : 'bg-white border-slate-200 text-slate-900')
                    )}
                  >
                    <div className="flex items-center justify-between pb-1.5 border-b border-slate-200/60 dark:border-white/10">
                      <span className="text-xs font-bold">
                        Reactions · {Object.keys(reactions).length}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowReactionDetails(false)}
                        aria-label="Close reaction details"
                        className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="max-h-52 overflow-y-auto space-y-1">
                      {Object.entries(reactions).map(([reactorUid, emoji]) => {
                        const isMe = Boolean(currentUid && reactorUid === currentUid);
                        const profile = participantProfiles?.[reactorUid] || null;
                        const label = isMe
                          ? 'You'
                          : (profile?.displayName || profile?.username || (reactorUid === message?.senderId ? senderName : null) || 'Member');
                        const initial = String(label || '?').trim().charAt(0).toUpperCase() || '?';
                        return (
                          <button
                            key={`${reactorUid}_${emoji}`}
                            type="button"
                            onClick={() => {
                              if (isMe) {
                                handleReaction(emoji);
                                setShowReactionDetails(false);
                              }
                            }}
                            disabled={!isMe}
                            className={cn(
                              'w-full min-h-[40px] px-2 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors',
                              isMe
                                ? (isDark ? 'hover:bg-white/10 cursor-pointer' : 'hover:bg-slate-100 cursor-pointer')
                                : 'cursor-default'
                            )}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {profile?.photoURL ? (
                                <LazyImage
                                  src={profile.photoURL}
                                  alt=""
                                  referrerPolicy="no-referrer"
                                  className="w-6 h-6 rounded-full object-cover shrink-0"
                                />
                              ) : (
                                <span
                                  className={cn(
                                    'w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0',
                                    isDark ? 'bg-white/10 text-slate-200' : 'bg-slate-200 text-slate-700'
                                  )}
                                >
                                  {initial}
                                </span>
                              )}
                              <div className="min-w-0">
                                <p className="text-xs font-semibold truncate">{label}</p>
                                {isMe && (
                                  <p className={cn('text-[10px]', isDark ? 'text-purple-300' : 'text-purple-600')}>
                                    Tap to remove
                                  </p>
                                )}
                              </div>
                            </div>
                            <span className="text-base shrink-0">{emoji}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Timestamp, E2EE lock, delivery status */}
          <div
            className={cn(
              'flex items-center gap-1.5 text-[11px] px-1 tabular-nums flex-wrap',
              isOwn
                ? isDark
                  ? 'justify-end text-slate-400'
                  : 'justify-end text-slate-500'
                : isDark
                  ? 'justify-start text-slate-400'
                  : 'justify-start text-slate-500'
            )}
          >
            {message.encrypted && <Lock className="w-3 h-3 text-emerald-400" aria-label="End-to-end encrypted" />}
            {isPinned && <Pin className="w-3 h-3 text-purple-400 rotate-45" aria-label="Pinned" />}
            {(deliveryState === MESSAGE_DELIVERY_STATES.QUEUED || _queued) && (
              <span className="text-amber-400 font-medium">Queued · Waiting for internet</span>
            )}
            <span>{time}</span>
            {getStatusIcon()}
          </div>

          {_failed && isOwn && (
            <div className="flex items-center justify-end gap-2 px-1 text-[11px]">
              <span className="text-red-500 font-medium">{message._error || 'Not delivered'}</span>
              {onRetry && (
                <button
                  type="button"
                  onClick={() => onRetry(message)}
                  className="min-h-[44px] px-2 inline-flex items-center gap-1 font-semibold text-purple-400 hover:text-purple-300"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              )}
              {onRemoveFailed && (
                <button
                  type="button"
                  onClick={() => onRemoveFailed(message)}
                  className="min-h-[44px] px-2 inline-flex items-center font-medium text-slate-400 hover:text-slate-200"
                >
                  Remove
                </button>
              )}
            </div>
          )}

          {/* Reactions Picker Popover / Viewport-Safe Reaction Drawer */}
          {showReactions && (
            <>
              <button
                type="button"
                aria-label="Close reactions picker"
                className="fixed inset-0 z-40 cursor-default bg-black/25 sm:bg-transparent"
                onClick={() => {
                  setShowReactions(false);
                  setShowExtraEmojis(false);
                  setReactionSearch('');
                }}
              />
              <div
                role="dialog"
                aria-label="Choose a reaction"
                className={cn(
                  'fixed inset-x-3 bottom-3 sm:absolute sm:inset-auto z-50 rounded-2xl shadow-2xl border',
                  showExtraEmojis ? 'sm:w-[320px] p-2.5' : 'sm:w-auto p-1.5',
                  blurEnabled && 'backdrop-blur-2xl',
                  preferMenuBelow ? 'sm:top-full sm:mt-2' : 'sm:bottom-full sm:mb-2',
                  isOwn ? 'sm:right-0' : 'sm:left-0',
                  isDark
                    ? (blurEnabled ? 'bg-[#080F2E]/95 border-white/15 text-slate-100' : 'bg-[#080F2E] border-white/15 text-slate-100')
                    : (blurEnabled ? 'bg-white/95 border-slate-200 text-slate-900' : 'bg-white border-slate-200 text-slate-900')
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                    {REACTION_EMOJIS.map((emoji) => {
                      const isActive = Boolean(currentUid && reactions?.[currentUid] === emoji);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => handleReaction(emoji)}
                          aria-label={`React with ${emoji}`}
                          aria-pressed={isActive}
                          className={cn(
                            'w-10 h-10 rounded-xl flex items-center justify-center text-lg hover:scale-110 active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple shrink-0',
                            isActive && (isDark ? 'bg-purple-500/30 ring-1 ring-purple-400' : 'bg-purple-100 ring-1 ring-purple-500')
                          )}
                        >
                          {emoji}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowExtraEmojis((v) => !v)}
                    aria-label={showExtraEmojis ? 'Collapse reaction drawer' : 'More reactions'}
                    aria-expanded={showExtraEmojis}
                    className={cn(
                      'w-9 h-9 rounded-xl flex items-center justify-center transition-colors shrink-0',
                      showExtraEmojis
                        ? 'bg-purple-500/20 text-purple-400'
                        : isDark ? 'hover:bg-white/10 text-slate-300' : 'hover:bg-slate-100 text-slate-600'
                    )}
                  >
                    {showExtraEmojis ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                  </button>
                </div>

                {showExtraEmojis && (
                  <div className={cn('pt-2 mt-2 border-t space-y-2', isDark ? 'border-white/10' : 'border-slate-200')}>
                    <div className={cn(
                      'flex items-center gap-2 px-2.5 py-1.5 rounded-xl border',
                      isDark ? 'bg-white/5 border-white/10' : 'bg-slate-50 border-slate-200'
                    )}>
                      <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                      <input
                        type="search"
                        value={reactionSearch}
                        onChange={(e) => setReactionSearch(e.target.value)}
                        placeholder="Search reactions..."
                        aria-label="Search reactions"
                        className={cn(
                          'w-full bg-transparent text-xs focus:outline-none',
                          isDark ? 'text-white placeholder-slate-400' : 'text-slate-900 placeholder-slate-500'
                        )}
                      />
                      {reactionSearch && (
                        <button
                          type="button"
                          onClick={() => setReactionSearch('')}
                          aria-label="Clear reaction search"
                          className="text-slate-400 hover:text-slate-200"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    {recentReactions.length > 0 && !reactionSearch.trim() && (
                      <div className="space-y-1">
                        <p className={cn('text-[10px] font-semibold uppercase tracking-wider px-0.5', isDark ? 'text-slate-400' : 'text-slate-500')}>
                          Recently used
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {recentReactions.map((emoji) => {
                            const isActive = Boolean(currentUid && reactions?.[currentUid] === emoji);
                            return (
                              <button
                                key={`recent-${emoji}`}
                                type="button"
                                onClick={() => handleReaction(emoji)}
                                aria-label={`React with recent ${emoji}`}
                                className={cn(
                                  'w-9 h-9 rounded-xl flex items-center justify-center text-base hover:scale-110 active:scale-95 transition-transform',
                                  isActive
                                    ? (isDark ? 'bg-purple-500/30 ring-1 ring-purple-400' : 'bg-purple-100 ring-1 ring-purple-500')
                                    : (isDark ? 'bg-white/5 hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')
                                )}
                              >
                                {emoji}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                      {REACTION_CATEGORIES.map((category) => (
                        <button
                          key={category}
                          type="button"
                          onClick={() => setReactionCategory(category)}
                          className={cn(
                            'px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors',
                            reactionCategory === category
                              ? 'text-white'
                              : isDark
                                ? 'bg-white/5 text-slate-300 hover:bg-white/10'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          )}
                          style={reactionCategory === category ? { background: BRAND_GRADIENT } : undefined}
                        >
                          {category}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-7 gap-1 max-h-44 overflow-y-auto pr-0.5">
                      {filteredReactionCatalog.map((item) => {
                        const isActive = Boolean(currentUid && reactions?.[currentUid] === item.emoji);
                        return (
                          <button
                            key={item.emoji}
                            type="button"
                            onClick={() => handleReaction(item.emoji)}
                            aria-label={`React with ${item.emoji}`}
                            aria-pressed={isActive}
                            className={cn(
                              'w-9 h-9 rounded-xl flex items-center justify-center text-lg hover:scale-110 active:scale-95 transition-transform',
                              isActive
                                ? (isDark ? 'bg-purple-500/30 ring-1 ring-purple-400' : 'bg-purple-100 ring-1 ring-purple-500')
                                : (isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100')
                            )}
                          >
                            {item.emoji}
                          </button>
                        );
                      })}
                      {filteredReactionCatalog.length === 0 && (
                        <p className={cn('col-span-7 text-center py-4 text-xs', isDark ? 'text-slate-400' : 'text-slate-500')}>
                          No matching reactions
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* More Actions Menu Popover */}
          {showMenu && (
            <>
              <button
                type="button"
                aria-label="Close message menu"
                className="fixed inset-0 z-40 cursor-default"
                onClick={() => setShowMenu(false)}
              />
              <div
                className={cn(
                  'absolute z-50 w-48 rounded-2xl shadow-2xl overflow-hidden border p-1.5',
                  blurEnabled && 'backdrop-blur-2xl',
                  preferMenuBelow ? 'top-full mt-2' : 'bottom-full mb-2',
                  isOwn ? 'right-0' : 'left-0',
                  isDark
                    ? (blurEnabled ? 'bg-[#0B1230]/95 border-white/15 text-slate-200' : 'bg-[#0B1230] border-white/15 text-slate-200')
                    : (blurEnabled ? 'bg-white/95 border-slate-200 text-slate-800' : 'bg-white border-slate-200 text-slate-800')
                )}
              >
                <button
                  type="button"
                  onClick={handleCopy}
                  className={cn(
                    'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2.5 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                  )}
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy Text</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onReply?.(message);
                    setShowMenu(false);
                  }}
                  className={cn(
                    'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                    isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                  )}
                >
                  <Reply className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reply</span>
                </button>

                {type !== 'view_once' && (
                  <button
                    type="button"
                    onClick={() => {
                      onForward?.(message);
                      setShowMenu(false);
                    }}
                    className={cn(
                      'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                      isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                    )}
                  >
                    <Share className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Forward</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onSave?.(message);
                    setShowMenu(false);
                  }}
                  className={cn(
                    'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                    isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                  )}
                >
                  <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isSaved ? 'Unsave' : 'Save'}</span>
                </button>

                {onPin && (
                  <button
                    type="button"
                    onClick={() => {
                      onPin(message);
                      setShowMenu(false);
                    }}
                    className={cn(
                      'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                      isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                    )}
                  >
                    <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isPinned ? 'Unpin' : 'Pin'}</span>
                  </button>
                )}

                {canEditWithinWindow && (
                  <button
                    type="button"
                    onClick={() => {
                      onEdit?.(message);
                      setShowMenu(false);
                    }}
                    className={cn(
                      'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                      isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                    )}
                  >
                    <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Edit</span>
                  </button>
                )}

                {isEdited && onViewHistory && (
                  <button
                    type="button"
                    onClick={() => {
                      onViewHistory(message);
                      setShowMenu(false);
                    }}
                    className={cn(
                      'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                      isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                    )}
                  >
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Edit history</span>
                  </button>
                )}

                {onMessageInfo && (
                  <button
                    type="button"
                    onClick={() => {
                      onMessageInfo(message);
                      setShowMenu(false);
                    }}
                    className={cn(
                      'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                      isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                    )}
                  >
                    <Info className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Message info</span>
                  </button>
                )}

                {onEnterSelectionMode && (
                  <button
                    type="button"
                    onClick={() => {
                      onEnterSelectionMode(message);
                      setShowMenu(false);
                    }}
                    className={cn(
                      'w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors',
                      isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                    )}
                  >
                    <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Select</span>
                  </button>
                )}

                {onDelete && (
                  <button
                    type="button"
                    onClick={() => {
                      onDelete(message);
                      setShowMenu(false);
                    }}
                    className="w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors text-red-500 hover:bg-red-500/15"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isOwn ? 'Delete' : 'Delete for me'}</span>
                  </button>
                )}

                {!isOwn && onReport && (
                  <button
                    type="button"
                    onClick={() => {
                      onReport(message);
                      setShowMenu(false);
                    }}
                    className="w-full min-h-[44px] text-left px-3 py-2 text-xs font-medium flex items-center gap-2 rounded-xl transition-colors text-red-500 hover:bg-red-500/15"
                  >
                    <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Report</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {/* Full image preview modal */}
        {previewImage && (
          <div
            className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Image preview"
          >
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              aria-label="Close image preview"
              className="fixed inset-0 cursor-default"
            />
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              className="absolute top-4 right-4 z-10 min-w-[44px] min-h-[44px] rounded-full bg-white/15 backdrop-blur-md text-white hover:bg-white/25 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              aria-label="Close image preview button"
            >
              <X className="w-6 h-6" aria-hidden="true" />
            </button>
            <LazyImage
              src={previewImage}
              alt="Preview"
              className="relative z-10 max-w-full max-h-[90vh] rounded-2xl object-contain shadow-2xl"
            />
          </div>
        )}
      </div>
    );
  }
);

MessageBubble.displayName = 'MessageBubble';

export default MessageBubble;

