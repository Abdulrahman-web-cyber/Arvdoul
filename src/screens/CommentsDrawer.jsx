// src/screens/CommentsDrawer.jsx

import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';
import { useState, useEffect, useCallback, useRef, useMemo, memo } from "react";
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { Virtuoso } from 'react-virtuoso';
import { toast } from 'sonner';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MessageCircle, X, Send, Loader2, Flag, Reply, Edit3, Trash2, Pin, Heart, ThumbsDown, MoreHorizontal, AlertTriangle, Search, ChevronDown, ChevronUp, Mic, StopCircle, ChevronsDown, RefreshCw, Link, Lock, SmilePlus, Play, Pause, Volume2 } from "lucide-react";
import { useTheme } from '../context/ThemeContext';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import commentService from '../services/commentService.js';
import notificationsService from '../services/notificationsService.js';
import { getSafeAvatarUrl, generateDefaultAvatarSvg } from '../utils/avatarUtils.js';
import { pickDisplayName, resolveActorName } from '../services/profileReadModel.js';
import userService from '../services/userService.js';
import storageService from '../services/storageService.js';
import { triggerHaptic } from '../utils/haptics';
import { openDB } from 'idb';
import LoadingSpinner from '../components/Shared/LoadingSpinner.jsx';
import { CommentsSkeleton } from '../components/UI/Skeleton.jsx';
import EmptyState from '../design-system/EmptyState.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { ErrorBoundary } from '../components/ErrorBoundary.jsx';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';
// One count formatter for the whole app (unknown -> '—'); a local copy drifted.
import { formatCount } from '../lib/searchUtils';
import { LazyImage } from '../components/Shared/LazyImage';
import { formatRelativeTime } from '../i18n/format.js';
import { useLocaleVersion } from '../i18n/useLocale.js';
import {
  LOCAL_COMMENTS_PREFIX,
  getLocalComments,
  saveLocalComment,
  removeLocalComment,
  readWarmComments,
  writeWarmComments,
} from '../utils/localContentCache.js';
import { getSocialGraphService } from '../services/socialGraphService.js';
import RichText from '../components/Shared/RichText.jsx';
import {
  createMediaRecorderWithBestAudio,
  createRecordedAudioBlobAndFile,
  inferAudioExtensionFromMime,
} from '../utils/audioRecorderUtils.js';

const isTransientNetworkError = (err) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  if (['unavailable', 'deadline-exceeded', 'aborted', 'network-request-failed'].some((c) => code.includes(c))) {
    return true;
  }
  if (
    msg.includes('validation') ||
    msg.includes('turned off') ||
    msg.includes('permission') ||
    msg.includes('not found') ||
    msg.includes('reply depth') ||
    msg.includes('too long') ||
    msg.includes('cannot be empty') ||
    msg.includes('sign in') ||
    msg.includes('rate limit') ||
    msg.includes('too fast')
  ) {
    return false;
  }
  return msg.includes('network') || msg.includes('offline') || msg.includes('fetch') || msg.includes('timeout');
};

/* ═══════════════════════════════════════════════════════════
   CONSTANTS
   ═══════════════════════════════════════════════════════════ */
const MAX_REPLY_DEPTH = 6;
const PROFILE_CACHE_TTL = 5 * 60 * 1000;
const PROFILE_CACHE_MAX = 200;
const ACTION_DEBOUNCE_MS = 500;
const MAX_RECORDING_SECONDS = 60;
const TYPING_USER_EXPIRY_MS = 5000;
const DRAFT_STORAGE_KEY = 'arvdoul_comment_draft';
const REPLIES_PAGE_SIZE = 10;
const COMMENTS_PAGE_SIZE = 30;
const FETCH_TIMEOUT = 30000;

/* ═══════════════════════════════════════════════════════════
   POLYFILLS
   ═══════════════════════════════════════════════════════════ */
const safeRandomUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
};

const safeCopy = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    __log.warn('Clipboard write failed');
    return false;
  }
};

/* ═══════════════════════════════════════════════════════════
   ZUSTAND STORE (normalised, childrenIds, stable updates)
   ═══════════════════════════════════════════════════════════ */
const MAX_CACHED_COMMENT_POSTS = 10;

function pruneCommentsByPost(map, activePostId = null, limit = MAX_CACHED_COMMENT_POSTS) {
  if (!map || typeof map !== 'object') return {};
  const entries = Object.entries(map).filter(([pid, entry]) => pid && entry);
  if (entries.length <= limit && !activePostId) return map;
  const result = {};
  const ordered = activePostId && map[activePostId]
    ? [...entries.filter(([pid]) => pid !== activePostId), [activePostId, map[activePostId]]]
    : entries;
  for (const [pid, entry] of ordered.slice(-limit)) {
    result[pid] = entry;
  }
  return result;
}

const safeCommentsStorage = {
  getItem: (name) => {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      return window.localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(name, value);
    } catch {
      try {
        window.localStorage.removeItem(name);
      } catch (error) { logIgnored('src/screens/CommentsDrawer.jsx:142')(error);
        /* ignore quota cleanup failure */
      }
    }
  },
  removeItem: (name) => {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.removeItem(name);
    } catch (error) { logIgnored('src/screens/CommentsDrawer.jsx:151')(error);
      /* ignore */
    }
  },
};

const useCommentsStore = create(
  persist(
    (set, get) => ({
      ownerUid: null,
      commentsByPost: {},

      syncOwner: (uid) => {
        const normalized = uid || null;
        if (get().ownerUid !== normalized) {
          set({ ownerUid: normalized, commentsByPost: {} });
        }
      },

      clearSession: () => set({ ownerUid: null, commentsByPost: {} }),

      getPostState: (postId) =>
        get().commentsByPost[postId] || {
          ids: [], byId: {}, pinnedId: null, hasMore: true, nextCursor: null,
          loadingInitial: false, loadingMore: false, hasLoadedOnce: false, ranking: 'best',
        },

      setComments: (postId, comments, ranking, pinnedId = null, hasMore = true, nextCursor = null) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          const prevById = existing?.byId || {};
          const byId = {};
          const ids = [];
          const now = Date.now();
          for (const c of comments) {
            const prevEntry = prevById[c.id];
            byId[c.id] = {
              ...c,
              childrenIds: prevEntry?.childrenIds?.length ? prevEntry.childrenIds : (c.childrenIds ?? []),
              ...(prevEntry?.hasMoreReplies !== undefined ? { hasMoreReplies: prevEntry.hasMoreReplies } : {}),
              ...(prevEntry?._justPostedAt ? { _justPostedAt: prevEntry._justPostedAt } : {}),
              repliesCount: Math.max(prevEntry?.repliesCount || 0, c.repliesCount || 0),
            };
            if (!c.parentId) ids.push(c.id);
          }
          for (const [prevId, prevEntry] of Object.entries(prevById)) {
            if (!prevEntry || byId[prevId]) continue;
            const isTemp = String(prevId).startsWith('temp_');
            const isJustPosted = Boolean(prevEntry._justPostedAt && now - prevEntry._justPostedAt < 60000);
            if (isTemp || isJustPosted) {
              byId[prevId] = prevEntry;
              if (!prevEntry.parentId && !ids.includes(prevId)) {
                ids.unshift(prevId);
              }
            }
          }
          for (const [prevId, prevEntry] of Object.entries(prevById)) {
            if (!prevEntry || byId[prevId]) continue;
            if (prevEntry.parentId && byId[prevEntry.parentId]) {
              byId[prevId] = prevEntry;
              const parentEntry = byId[prevEntry.parentId];
              if (parentEntry && !(parentEntry.childrenIds || []).includes(prevId)) {
                byId[prevEntry.parentId] = {
                  ...parentEntry,
                  childrenIds: [...(parentEntry.childrenIds || []), prevId],
                };
              }
            }
          }
          return {
            commentsByPost: pruneCommentsByPost(
              {
                ...state.commentsByPost,
                [postId]: { ids, byId, pinnedId, loadingInitial: false, loadingMore: false, hasLoadedOnce: true, hasMore, nextCursor, ranking },
              },
              postId
            ),
          };
        });
      },

      appendComments: (postId, newComments, hasMore, nextCursor) => {
        set((state) => {
          const existing = state.commentsByPost[postId] || get().getPostState(postId);
          const newById = { ...existing.byId };
          const newIds = [...existing.ids];
          for (const c of newComments) {
            if (!newById[c.id]) {
              newById[c.id] = { ...c, childrenIds: c.childrenIds ?? [] };
              if (!c.parentId) newIds.push(c.id);
            }
          }
          return {
            commentsByPost: pruneCommentsByPost(
              { ...state.commentsByPost, [postId]: { ...existing, byId: newById, ids: newIds, hasMore, nextCursor, loadingMore: false } },
              postId
            ),
          };
        });
      },

      prependRoot: (postId, comment) => {
        set((state) => {
          const existing = state.commentsByPost[postId] || get().getPostState(postId);
          if (existing.byId[comment.id]) return state;
          const entry = { ...comment, childrenIds: comment.childrenIds ?? [] };
          const nextIds = existing.ids.includes(comment.id)
            ? existing.ids
            : [comment.id, ...existing.ids];
          return {
            commentsByPost: pruneCommentsByPost(
              {
                ...state.commentsByPost,
                [postId]: {
                  ...existing,
                  byId: { [comment.id]: entry, ...existing.byId },
                  ids: nextIds,
                },
              },
              postId
            ),
          };
        });
      },

      addReply: (postId, reply) => {
        set((state) => {
          const existing = state.commentsByPost[postId] || get().getPostState(postId);
          if (existing.byId[reply.id]) return state;
          const newBy = { ...existing.byId, [reply.id]: { ...reply, childrenIds: reply.childrenIds ?? [] } };
          if (reply.parentId && newBy[reply.parentId]) {
            const parent = newBy[reply.parentId];
            const prevChildren = parent.childrenIds || [];
            const childrenIds = prevChildren.includes(reply.id) ? prevChildren : [...prevChildren, reply.id];
            newBy[reply.parentId] = { ...parent, childrenIds };
          }
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, byId: newBy } } };
        });
      },

      replaceTempComment: (postId, tempId, realComment) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          const temp = existing.byId[tempId];
          if (!temp) return state;
          const alreadyExists = existing.byId[realComment.id];
          const newById = { ...existing.byId };
          delete newById[tempId];
          newById[realComment.id] = {
            ...alreadyExists,
            ...realComment,
            childrenIds: alreadyExists?.childrenIds ?? realComment.childrenIds ?? [],
            repliesCount: Math.max(alreadyExists?.repliesCount || 0, realComment.repliesCount || 0),
          };
          let newIds = [...existing.ids];
          if (!temp.parentId) {
            if (newIds.includes(realComment.id)) {
              newIds = newIds.filter(id => id !== tempId);
            } else {
              const idx = newIds.indexOf(tempId);
              if (idx !== -1) newIds[idx] = realComment.id;
            }
          } else if (temp.parentId && newById[temp.parentId]) {
            const parent = newById[temp.parentId];
            if (parent.childrenIds) {
              const mapped = parent.childrenIds.includes(realComment.id)
                ? parent.childrenIds.filter(id => id !== tempId)
                : parent.childrenIds.map(id => (id === tempId ? realComment.id : id));
              newById[temp.parentId] = { ...parent, childrenIds: mapped };
            }
          }
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, byId: newById, ids: newIds } } };
        });
      },

      updateComment: (postId, commentId, updates) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          const old = existing.byId[commentId];
          if (!old) return state;
          return {
            commentsByPost: {
              ...state.commentsByPost,
              [postId]: { ...existing, byId: { ...existing.byId, [commentId]: { ...old, ...updates } } },
            },
          };
        });
      },

      deleteComment: (postId, commentId) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          const comment = existing.byId[commentId];
          if (!comment) return state;
          const newById = { ...existing.byId };
          const toDelete = new Set();
          const collect = (id) => {
            toDelete.add(id);
            (newById[id]?.childrenIds || []).forEach(cid => collect(cid));
          };
          collect(commentId);
          const parentId = comment.parentId;
          if (parentId && newById[parentId]) {
            const parent = newById[parentId];
            const childrenIds = parent.childrenIds?.filter(id => id !== commentId) || [];
            newById[parentId] = { ...parent, childrenIds, repliesCount: Math.max(0, (parent.repliesCount || 1) - 1) };
          }
          toDelete.forEach(id => delete newById[id]);
          let newIds = existing.ids;
          if (!comment.parentId) newIds = existing.ids.filter(id => id !== commentId);
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, byId: newById, ids: newIds } } };
        });
      },

      setPinned: (postId, commentId) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, pinnedId: commentId } } };
        });
      },

      setLoadingInitial: (postId, loading) => {
        set((state) => {
          const existing = state.commentsByPost[postId] || get().getPostState(postId);
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, loadingInitial: loading } } };
        });
      },

      setHasLoadedOnce: (postId, value) => {
        set((state) => {
          const existing = state.commentsByPost[postId] || get().getPostState(postId);
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, hasLoadedOnce: Boolean(value) } } };
        });
      },

      setLoadingMore: (postId, loading) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, loadingMore: loading } } };
        });
      },

      setHasMoreAndCursor: (postId, hasMore, nextCursor) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, hasMore, nextCursor } } };
        });
      },

      setRanking: (postId, ranking) => {
        set((state) => {
          const existing = state.commentsByPost[postId];
          if (!existing) return state;
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...existing, ranking } } };
        });
      },

      clearPost: (postId) =>
        set((state) => {
          const { [postId]: _, ...rest } = state.commentsByPost;
          return { commentsByPost: rest };
        }),
    }),
    {
      name: 'arvdoul_comments_store_v63',
      storage: safeCommentsStorage,
      partialize: (state) => {
        const entries = Object.entries(state.commentsByPost || {}).slice(-MAX_CACHED_COMMENT_POSTS);
        const sanitized = {};
        for (const [pid, postEntry] of entries) {
          if (!postEntry) continue;
          sanitized[pid] = {
            ...postEntry,
            loadingInitial: false,
            loadingMore: false,
            hasLoadedOnce: false,
          };
        }
        return { ownerUid: state.ownerUid, commentsByPost: sanitized };
      },
      merge: (persistedState, currentState) => {
        const incoming = persistedState?.commentsByPost || {};
        const sanitized = {};
        for (const [pid, postEntry] of Object.entries(incoming).slice(-MAX_CACHED_COMMENT_POSTS)) {
          if (!postEntry) continue;
          sanitized[pid] = {
            ...postEntry,
            loadingInitial: false,
            loadingMore: false,
            hasLoadedOnce: false,
          };
        }
        return {
          ...currentState,
          ...(persistedState || {}),
          commentsByPost: sanitized,
        };
      },
    }
  )
);

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('arvdoul:session-clear', () => {
    try {
      useCommentsStore.getState().clearSession();
    } catch (error) { logIgnored('src/screens/CommentsDrawer.jsx:463')(error);
      /* ignore */
    }
  });
}

/* ═══════════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════════ */
function rankComments(ids, byId, ranking, pinnedId = null) {
  const toMs = (val) => {
    if (!val) return 0;
    if (typeof val.toMillis === 'function') return val.toMillis();
    if (typeof val.toDate === 'function') return val.toDate().getTime();
    const ms = new Date(val).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };
  const replyCount = (c) => (
    typeof c?.repliesCount === 'number'
      ? c.repliesCount
      : (Array.isArray(c?.replies) ? c.replies.length : (Number(c?.replies) || 0))
  );
  const hasPinned = Boolean(pinnedId && byId[pinnedId] && ids.includes(pinnedId));
  const pinned = hasPinned ? byId[pinnedId] : null;
  const roots = ids
    .filter((id) => !hasPinned || id !== pinnedId)
    .map((id) => byId[id])
    .filter(Boolean);

  if (ranking === 'newest') {
    roots.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
  } else if (ranking === 'oldest') {
    roots.sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
  } else if (ranking === 'top' || ranking === 'popular') {
    roots.sort((a, b) => {
      const diff = ((b.likes || 0) - (b.dislikes || 0)) - ((a.likes || 0) - (a.dislikes || 0));
      return diff !== 0 ? diff : toMs(b.createdAt) - toMs(a.createdAt);
    });
  } else if (ranking === 'controversial') {
    roots.sort((a, b) => {
      const diff = ((b.likes || 0) + (b.dislikes || 0)) - ((a.likes || 0) + (a.dislikes || 0));
      return diff !== 0 ? diff : toMs(b.createdAt) - toMs(a.createdAt);
    });
  } else {
    roots.sort((a, b) => {
      const scoreA = ((a.likes || 0) * 2) + (replyCount(a) * 3) - (a.dislikes || 0);
      const scoreB = ((b.likes || 0) * 2) + (replyCount(b) * 3) - (b.dislikes || 0);
      return scoreB !== scoreA ? scoreB - scoreA : toMs(b.createdAt) - toMs(a.createdAt);
    });
  }
  const ordered = pinned ? [pinned, ...roots] : roots;
  return ordered.map((c) => c.id);
}

const formatCommentText = (text, navigate) => {
  if (!text) return null;
  return (
    <RichText
      text={text}
      onNavigate={navigate}
      linkClassName="text-[var(--arv-info)] hover:underline break-all"
      mentionClassName="text-[var(--arv-brand-violet)] font-medium hover:underline cursor-pointer"
      hashtagClassName="text-[var(--arv-info)] font-medium hover:underline cursor-pointer"
      stopPropagation
    />
  );
};

/* ═══════════════════════════════════════════════════════════
   PROFILE CACHE (simple Map with TTL)
   ═══════════════════════════════════════════════════════════ */
const profileCache = new Map();
async function _getCachedProfile(userId) {
  if (!userId) return null;
  if (profileCache.has(userId)) {
    const entry = profileCache.get(userId);
    if (Date.now() - entry.timestamp < PROFILE_CACHE_TTL) return entry.data;
    profileCache.delete(userId);
  }
  const profile = await userService.getUserProfile(userId);
  if (profile) {
    profileCache.set(userId, { data: profile, timestamp: Date.now() });
    if (profileCache.size > PROFILE_CACHE_MAX) {
      const oldest = profileCache.keys().next().value;
      profileCache.delete(oldest);
    }
  }
  return profile;
}

/* ═══════════════════════════════════════════════════════════
   OFFLINE QUEUE (IndexedDB, voice blob storage)
   ═══════════════════════════════════════════════════════════ */
let dbPromise = null;
let isFlushing = false;

async function getOfflineDB() {
  if (dbPromise) return dbPromise;
  dbPromise = await openDB('arvdoul_comments_offline_v63', 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('voice_blobs')) {
        const blobStore = db.createObjectStore('voice_blobs', { autoIncrement: true });
        blobStore.createIndex('expiresAt', 'expiresAt');
      }
    },
  });
  return dbPromise;
}

async function addToOfflineQueue(postId, userId, content, parentId = null, metadata = {}) {
  const db = await getOfflineDB();
  const id = safeRandomUUID();
  const tx = db.transaction('queue', 'readwrite');
  let blobId = null;
  if (metadata.type === 'voice' && metadata.mediaUrl instanceof Blob) {
    const blobTx = db.transaction('voice_blobs', 'readwrite');
    blobId = await blobTx.objectStore('voice_blobs').add({
      blob: metadata.mediaUrl,
      createdAt: Date.now(),
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });
    await blobTx.done;
    metadata.mediaUrl = `blob://${blobId}`;
  }
  await tx.store.put({
    id,
    postId, userId, content, parentId, metadata,
    timestamp: Date.now(),
    retries: 0,
  });
  await tx.done;
  return id;
}

async function flushOfflineQueue(postId, userId, onSuccess) {
  if (isFlushing) return;
  if (!navigator.onLine) return;
  isFlushing = true;
  const db = await getOfflineDB();
  try {
    const all = await db.getAll('queue');
    // Scope the flush to the signed-in account so a queued comment authored by
    // account A is never submitted under account B.
    const items = all.filter(item => item.postId === postId && item.userId === userId);
    for (const item of items) {
      try {
        let mediaUrl = null;
        if (item.metadata.type === 'voice' && item.metadata.mediaUrl?.startsWith('blob://')) {
          const blobId = parseInt(item.metadata.mediaUrl.split('://')[1]);
          const blobTx = db.transaction('voice_blobs', 'readonly');
          const record = await blobTx.objectStore('voice_blobs').get(blobId);
          await blobTx.done;
          if (record?.blob) {
            const mimeType = record.blob.type || 'audio/webm';
            const ext = inferAudioExtensionFromMime(mimeType);
            const file = new File([record.blob], `voice_${Date.now()}.${ext}`, { type: mimeType });
            const uploadResult = await storageService.uploadFile(file, `comments/${item.userId}/voice/${safeRandomUUID()}.${ext}`, { userId: item.userId });
            mediaUrl = uploadResult.downloadURL;
          }
        } else if (item.metadata.type === 'voice') {
          mediaUrl = item.metadata.mediaUrl;
        }
        const result = await commentService.createComment(item.postId, item.userId, item.content, {
          parentId: item.parentId,
          ...item.metadata,
          mediaUrl,
        });
        if (!result?.success) {
          throw new Error(result?.error || 'Comment sync failed');
        }
        if (onSuccess) onSuccess(result.comment, item.parentId, item.metadata.tempId);
        if (result?.comment) {
          saveLocalComment(item.postId, { ...result.comment, id: result.commentId || result.comment.id }, item.userId);
        }
        if (item.metadata?.tempId) {
          removeLocalComment(item.postId, item.metadata.tempId, item.userId);
        }
        await db.delete('queue', item.id);
        if (mediaUrl && item.metadata.mediaUrl?.startsWith('blob://')) {
          const blobId = parseInt(item.metadata.mediaUrl.split('://')[1]);
          await db.delete('voice_blobs', blobId);
        }
      } catch (err) {
        __log.warn('Offline flush failed', err);
        if (!isTransientNetworkError(err) || item.retries >= 3) {
          await db.delete('queue', item.id);
          if (item.metadata?.tempId) {
            removeLocalComment(item.postId, item.metadata.tempId, item.userId);
          }
        } else {
          await db.put('queue', { ...item, retries: item.retries + 1 });
        }
      }
    }
  } finally {
    isFlushing = false;
  }
}

/* ═══════════════════════════════════════════════════════════
   VOICE RECORDER (WhatsApp style, pointer capture released)
   ═══════════════════════════════════════════════════════════ */
const VoiceRecorder = memo(({ onRecordingComplete, onCancel }) => {
  const [recording, setRecording] = useState(false);
  const [locked, setLocked] = useState(false);
  const [duration, setDuration] = useState(0);
  const [cancelZone, setCancelZone] = useState(false);
  const cancelZoneRef = useRef(false);
  const mediaRecorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const startTimeRef = useRef(0);
  const rafIdRef = useRef(null);
  const pointerIdRef = useRef(null);
  const buttonRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    const button = buttonRef.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (mediaRecorderRef.current && recording) mediaRecorderRef.current.stop();
      if (streamRef.current) streamRef.current.getTracks().forEach(track => track.stop());
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      if (pointerIdRef.current !== null && button) {
        try { button.releasePointerCapture(pointerIdRef.current); } catch (e) {
          __log.warn('Pointer capture release failed', e?.message);
        }
      }
    };
  }, [recording]);

  const updateDuration = useCallback(() => {
    if (!recording || !mountedRef.current) return;
    const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
    setDuration(Math.min(elapsed, MAX_RECORDING_SECONDS));
    if (elapsed >= MAX_RECORDING_SECONDS && mediaRecorderRef.current) mediaRecorderRef.current.stop();
    else rafIdRef.current = requestAnimationFrame(updateDuration);
  }, [recording]);

  const startRecording = async () => {
    if (recording) return;
    try {
      cancelZoneRef.current = false;
      setCancelZone(false);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const { recorder, format } = createMediaRecorderWithBestAudio(stream);
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      recorder.onstop = async () => {
        if (cancelZoneRef.current) {
          chunksRef.current = [];
          cancelZoneRef.current = false;
          setCancelZone(false);
          onCancel?.();
          return;
        }
        const { blob } = createRecordedAudioBlobAndFile(
          chunksRef.current,
          recorder.mimeType,
          format,
          `voice_${Date.now()}`
        );
        onRecordingComplete(blob);
        chunksRef.current = [];
      };
      recorder.start(100);
      mediaRecorderRef.current = recorder;
      startTimeRef.current = Date.now();
      setRecording(true);
      rafIdRef.current = requestAnimationFrame(updateDuration);
      triggerHaptic('light');
    } catch (err) { toast.error('Microphone access denied'); }
  };

  const stopRecording = () => {
    if (!recording || !mediaRecorderRef.current) return;
    mediaRecorderRef.current.stop();
    if (streamRef.current) { streamRef.current.getTracks().forEach(track => track.stop()); streamRef.current = null; }
    setRecording(false); setLocked(false);
    if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    setDuration(0);
  };

  const handlePointerDown = (e) => {
    e.preventDefault();
    pointerIdRef.current = e.pointerId;
    buttonRef.current?.setPointerCapture(e.pointerId);
    startRecording();
  };
  const handlePointerMove = (e) => {
    if (!recording) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const deltaY = rect.top - e.clientY;
    const deltaX = e.clientX - rect.left;
    if (deltaY > 60 && !locked) {
      setLocked(true);
      triggerHaptic('medium');
      toast.info('Locked – release to stop');
    } else if (deltaY < -30 && locked) {
      setLocked(false);
      toast.info('Unlocked');
    }
    const nextCancel = deltaX < -60;
    cancelZoneRef.current = nextCancel;
    setCancelZone(nextCancel);
  };
  const handlePointerUp = () => {
    if (!recording) return;
    if (cancelZoneRef.current) { stopRecording(); toast.info('Recording cancelled'); }
    else stopRecording();
    if (pointerIdRef.current !== null && buttonRef.current) {
      try { buttonRef.current.releasePointerCapture(pointerIdRef.current); } catch (ex) {
        __log.warn('Pointer capture release failed', ex?.message);
      }
      pointerIdRef.current = null;
    }
  };

  return (
    <div className="flex items-center gap-3 p-2 bg-arv-surface-inset rounded-full backdrop-blur-sm">
      <button
        type="button"
        ref={buttonRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="flex items-center justify-center w-12 h-12 rounded-full transition-all touch-none bg-arvdoul-gradient text-onmedia shadow-md shadow-black/20 hover:scale-105 active:scale-95 focus:outline-none relative"
        style={{ minWidth: '44px', minHeight: '44px' }}
        aria-label="Voice message"
      >
        {recording ? <StopCircle className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
        {recording && !locked && (
          <div className="absolute -top-8 left-1/2 transform -translate-x-1/2 bg-black/70 text-onmedia text-[10px] px-2 py-0.5 rounded-full whitespace-nowrap">
            ↑ slide up to lock
          </div>
        )}
        {recording && locked && (
          <div className="absolute -top-8 left-1/2 transform -translate-x-1/2 bg-[var(--arv-success)] text-onmedia text-[10px] px-2 py-0.5 rounded-full whitespace-nowrap inline-flex items-center gap-1">
            <Lock className="w-3 h-3" aria-hidden="true" />
            <span>Locked</span>
          </div>
        )}
        {recording && cancelZone && (
          <div className="absolute -top-8 left-1/2 transform -translate-x-1/2 bg-[var(--arv-error)] text-onmedia text-[10px] px-2 py-0.5 rounded-full whitespace-nowrap">
            ← swipe left to cancel
          </div>
        )}
      </button>
      <span className="text-sm font-normal text-arv-ink-secondary">
        {recording ? `${duration}s` : 'Hold to record'}
      </span>
    </div>
  );
});

/* ═══════════════════════════════════════════════════════════
   COMMENT COMPOSER (voice + text, stable callbacks)
   ═══════════════════════════════════════════════════════════ */
const CommentComposer = memo(({
  onSubmit,
  loading,
  placeholder = "Write a comment...",
  onTyping,
  parentId = null,
  replyTarget = null,
  onCancelReply = null,
  currentUser,
  draftKey = null,
  blurEnabled = true,
  isDark = true,
}) => {
  const [content, setContent] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const inputRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const lastActionTime = useRef(0);

  const activeParentId = replyTarget?.id || parentId || null;
  const scopedDraftKey = draftKey
    ? `${DRAFT_STORAGE_KEY}_${currentUser?.uid || 'anon'}_${draftKey}`
    : null;

  useEffect(() => {
    if (!scopedDraftKey) {
      setContent('');
      return;
    }
    const draft = localStorage.getItem(scopedDraftKey);
    setContent(draft || '');
  }, [scopedDraftKey]);

  useEffect(() => {
    if (replyTarget?.id) {
      const timer = setTimeout(() => inputRef.current?.focus(), 40);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [replyTarget?.id]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (!content) return;
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [content]);

  const handleChange = (e) => {
    const newContent = e.target.value;
    setContent(newContent);
    if (scopedDraftKey) localStorage.setItem(scopedDraftKey, newContent);
    if (onTyping) {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      onTyping(true);
      typingTimeoutRef.current = setTimeout(() => onTyping(false), TYPING_USER_EXPIRY_MS);
    }
  };

  const handleSubmit = useCallback((type = 'text', blob = null) => {
    if (type === 'text' && !content.trim()) return;
    const now = Date.now();
    if (now - lastActionTime.current < ACTION_DEBOUNCE_MS) return;
    lastActionTime.current = now;
    onSubmit(content, activeParentId, type, blob);
    setContent('');
    if (scopedDraftKey) localStorage.removeItem(scopedDraftKey);
  }, [content, activeParentId, scopedDraftKey, onSubmit]);

  const handleVoiceComplete = useCallback((blob) => {
    setIsRecording(false);
    if (!currentUser) { toast.error('Please sign in'); return; }
    handleSubmit('voice', blob);
  }, [currentUser, handleSubmit]);

  const handleVoiceCancel = useCallback(() => setIsRecording(false), []);

  const replyAuthorName = replyTarget
    ? resolveActorName([replyTarget.userName], replyTarget.userId)
    : '';
  const effectivePlaceholder = replyTarget
    ? `Reply to ${replyAuthorName}...`
    : placeholder;

  return (
    <div
      className={`border-t transition-colors ${
        isDark
          ? (blurEnabled ? 'border-arv-line bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] backdrop-blur' : 'border-arv-line bg-arv-surface-raised')
          : (blurEnabled ? 'border-arv-line bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] backdrop-blur' : 'border-arv-line bg-arv-canvas')
      }`}
    >
      {replyTarget && (
        <div
          className={`px-3.5 py-2 flex items-center justify-between gap-2 border-b text-xs ${
            'border-arv-line bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Reply className="w-3.5 h-3.5 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
            <span className="font-semibold truncate">Replying to @{replyAuthorName}</span>
            {replyTarget.content && (
              <span className="truncate opacity-70 hidden sm:inline">· {replyTarget.content}</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onCancelReply?.()}
            aria-label="Cancel reply"
            className={`min-w-[44px] min-h-[44px] -my-2 -mr-1.5 flex items-center justify-center rounded-full transition-colors ${
              isDark ? 'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-onmedia' : 'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="p-3 flex items-end gap-2.5">
        <LazyImage
          src={getSafeAvatarUrl(currentUser?.photoURL, pickDisplayName([currentUser?.displayName], { fallback: 'You' }), currentUser?.uid)}
          alt=""
          className="w-9 h-9 rounded-full object-cover ring-2 ring-[color-mix(in_srgb,var(--arv-focus-ring)_30%,transparent)] shrink-0 mb-0.5"
        />

        {isRecording ? (
          <div className="flex-1 min-w-0">
            <VoiceRecorder onRecordingComplete={handleVoiceComplete} onCancel={handleVoiceCancel} />
          </div>
        ) : (
          <div
            className={`flex-1 flex items-end gap-1.5 rounded-2xl border px-2 py-1 transition-shadow focus-within:ring-2 focus-within:ring-arvdoul-purple/50 ${
              isDark ? 'border-arv-line bg-arv-surface-inset' : 'border-arv-line bg-arv-surface-raised shadow-2xs'
            }`}
          >
            <textarea
              aria-label={replyTarget ? `Reply to ${replyAuthorName}` : 'Write a comment'}
              dir="auto"
              ref={inputRef}
              value={content}
              onChange={handleChange}
              placeholder={effectivePlaceholder}
              rows={1}
              style={{ minHeight: '40px', maxHeight: '112px' }}
              className="flex-1 min-w-0 bg-transparent px-2 py-2 text-sm text-arv-ink placeholder:text-arv-ink-muted placeholder:text-arv-ink-muted resize-none focus:outline-none overflow-y-auto"
              onKeyDown={(e) => {
                if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit('text');
                }
              }}
            />

            <div className="flex items-center gap-1 shrink-0 pb-0.5">
              <button
                type="button"
                onClick={() => setIsRecording(true)}
                className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)] ${
                  isDark ? 'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-onmedia' : 'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                }`}
                aria-label="Start voice comment"
                title="Voice comment"
              >
                <Mic className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => handleSubmit('text')}
                disabled={!content.trim() || loading}
                style={{ background: BRAND_GRADIENT }}
                className="min-w-[44px] min-h-[44px] rounded-full text-onmedia disabled:opacity-45 shadow-sm transition active:scale-95 hover:brightness-105 flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)]"
                aria-label="Send comment"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

/* ═══════════════════════════════════════════════════════════
   TYPING INDICATOR
   ═══════════════════════════════════════════════════════════ */
const TypingIndicator = ({ typingUsers }) => {
  if (!typingUsers.length) return null;
  const names = typingUsers.map(u => u.displayName || u.username);
  const text = names.length === 1 ? `${names[0]} is typing...` : `${names.length} people are typing...`;
  return (
    <div className="px-4 py-1.5 text-xs text-arv-ink-muted italic flex items-center gap-1.5">
      <div className="w-1.5 h-1.5 bg-[var(--arv-brand-violet)] rounded-full animate-bounce" />
      <div className="w-1.5 h-1.5 bg-[var(--arv-brand-violet)] rounded-full animate-bounce delay-75" />
      <div className="w-1.5 h-1.5 bg-[var(--arv-brand-violet)] rounded-full animate-bounce delay-150" />
      <span>{text}</span>
    </div>
  );
};

/* ═══════════════════════════════════════════════════════════
   SEARCH BAR (client‑side filter)
   ═══════════════════════════════════════════════════════════ */
const SearchBar = ({ onSearch, onClose, isDark = true }) => {
  const [query, setQuery] = useState('');
  const [filterUser, setFilterUser] = useState('');
  const [dateRange, setDateRange] = useState('all');
  const [searching, setSearching] = useState(false);
  const handleSearch = async () => { setSearching(true); await onSearch(query, filterUser, dateRange); setSearching(false); };
  return (
    <div className={`p-3 border-b ${isDark ? 'border-arv-line bg-arv-surface-raised' : 'border-arv-line bg-arv-surface-raised'}`}>
      <div className="flex flex-col sm:flex-row gap-2 mb-2">
        <input
          aria-label="Search comments..."
          type="text"
          placeholder="Search comments..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSearch();
            else if (e.key === 'Escape') onClose?.();
          }}
          className={`flex-1 min-h-[44px] px-3 py-2 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--arv-focus-ring)_50%,transparent)] ${
            isDark ? 'border-arv-line bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted' : 'border-arv-line bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted'
          }`}
          autoFocus
        />
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleSearch}
            disabled={searching}
            style={{ background: BRAND_GRADIENT }}
            className="min-h-[44px] px-4 py-2 rounded-xl text-onmedia text-sm font-semibold flex-1 hover:brightness-105 transition-all"
          >
            {searching ? 'Searching…' : 'Search'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comment search"
            className={`min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center ${
              isDark ? 'border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]' : 'border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <input
          aria-label="Filter by user"
          type="text"
          placeholder="Filter by author..."
          value={filterUser}
          onChange={(e) => setFilterUser(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSearch();
            else if (e.key === 'Escape') onClose?.();
          }}
          className={`flex-1 min-h-[44px] px-3 rounded-xl border ${
            isDark ? 'border-arv-line bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted' : 'border-arv-line bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted'
          }`}
        />
        <select
          aria-label="Date range"
          value={dateRange}
          onChange={(e) => setDateRange(e.target.value)}
          className={`min-h-[44px] px-3 rounded-xl border ${
            isDark ? 'border-arv-line bg-[var(--arv-surface-input)] text-onmedia' : 'border-arv-line bg-arv-surface-inset text-arv-ink'
          }`}
        >
          <option value="all">All time</option>
          <option value="today">Today</option>
          <option value="week">This week</option>
          <option value="month">This month</option>
        </select>
      </div>
    </div>
  );
};

/* ═══════════════════════════════════════════════════════════
   EDIT HISTORY MODAL
   ═══════════════════════════════════════════════════════════ */
const EditHistoryModal = ({ comment, onClose, isDark = true }) => {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    commentService.getCommentHistoryUI(comment.id).then(res => {
      if (cancelled) return;
      if (res?.success) {
        setHistory((res.edits || []).slice(0, 20));
      } else {
        setError('Unable to load edit history.');
      }
      setLoading(false);
    }).catch(() => {
      if (!cancelled) {
        setError('Unable to load edit history.');
        setLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, [comment.id]);
  return (
    <div className="arv-media-overlay fixed inset-0 z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div
        className={`arv-glass-f rounded-2xl max-w-md w-full max-h-[80vh] overflow-auto p-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}
        onClick={e => e.stopPropagation()}
      >
        <h3 className="text-lg font-bold mb-3">Edit History</h3>
        {loading && <LoadingSpinner size="sm" color="purple" />}
        {!loading && error && (
          <p className="text-sm text-[var(--arv-error)] py-2">{error}</p>
        )}
        {!loading && !error && history.length === 0 && (
          <p className="text-sm text-arv-ink-muted py-2">No previous versions recorded.</p>
        )}
        {!loading && !error && history.map((edit, idx) => (
          <div key={edit.id || idx} className="mb-3 p-2.5 border-l-2 border-[var(--arv-brand-violet)] rounded-r-xl bg-arv-surface-inset dark:bg-arv-surface-inset">
            <div className="text-xs text-arv-ink-muted mb-1">
              Version {edit.version ?? (history.length - idx)}
              {edit.editedAt ? ` - ${formatRelativeTime(edit.editedAt) || ''}` : ''}
            </div>
            <div className="text-sm whitespace-pre-wrap">{edit.previousContent ?? edit.content ?? ''}</div>
          </div>
        ))}
        <button
          type="button"
          onClick={onClose}
          style={{ background: BRAND_GRADIENT }}
          className="mt-4 w-full min-h-[44px] py-2 rounded-xl text-onmedia font-semibold hover:brightness-105 transition-all"
        >
          Close
        </button>
      </div>
    </div>
  );
};

/* ═══════════════════════════════════════════════════════════
   MANUAL COPY MODAL
   ═══════════════════════════════════════════════════════════ */
const ManualCopyModal = ({ text, onClose, isDark = true }) => (
  <div className="arv-media-overlay fixed inset-0 z-[250] flex items-center justify-center p-4" onClick={onClose}>
    <div
      className={`arv-glass-f rounded-2xl max-w-sm w-full p-5 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}
      onClick={e => e.stopPropagation()}
    >
      <h3 className="font-bold mb-2">Copy link</h3>
      <p className="text-sm text-arv-ink-secondary mb-3">Select and copy this comment link:</p>
      <div className={`p-2.5 rounded-xl text-xs break-all mb-4 select-all border ${
        isDark ? 'bg-arv-surface-inset border-arv-line text-arv-ink' : 'bg-arv-surface-inset border-arv-line text-arv-ink'
      }`}>{text}</div>
      <button
        type="button"
        onClick={onClose}
        style={{ background: BRAND_GRADIENT }}
        className="w-full min-h-[44px] py-2 rounded-xl text-onmedia font-semibold hover:brightness-105 transition-all"
      >
        Close
      </button>
    </div>
  </div>
);

/* ═══════════════════════════════════════════════════════════
   CUSTOM VOICE COMMENT PLAYER (light/dark parity)
   ═══════════════════════════════════════════════════════════ */
const CommentVoicePlayer = memo(({ src, isDark = true }) => {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);

  const formatAudioTime = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  return (
    <div
      className={`flex items-center gap-2.5 px-2.5 py-2 rounded-2xl border max-w-xs ${
        isDark ? 'bg-arv-surface-inset border-arv-line text-onmedia' : 'bg-arv-surface-inset border-arv-line text-arv-ink'
      }`}
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          if (el.duration > 0) {
            setProgress(Math.min(100, (el.currentTime / el.duration) * 100));
            setDuration(el.duration);
          }
        }}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        className="hidden"
      />
      <button
        type="button"
        onClick={togglePlay}
        aria-label={playing ? 'Pause voice comment' : 'Play voice comment'}
        style={{ background: BRAND_GRADIENT }}
        className="min-w-[44px] min-h-[44px] rounded-full text-onmedia flex items-center justify-center shrink-0 shadow-sm hover:brightness-105 transition"
      >
        {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
      </button>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between text-[11px] font-medium mb-1">
          <span className="inline-flex items-center gap-1 opacity-80">
            <Volume2 className="w-3 h-3 text-[var(--arv-brand-violet)]" aria-hidden="true" />
            Voice note
          </span>
          <span className="tabular-nums opacity-70">{duration > 0 ? formatAudioTime(duration) : 'Audio'}</span>
        </div>
        <div className={`h-1.5 rounded-full overflow-hidden ${isDark ? 'bg-arv-surface-inset' : 'bg-[var(--arv-surface-hover)]'}`}>
          <div
            className="h-full rounded-full transition-all"
            style={{ width: `${progress}%`, background: BRAND_GRADIENT }}
          />
        </div>
      </div>
    </div>
  );
});

/* ═══════════════════════════════════════════════════════════
   ERROR FALLBACK
   ═══════════════════════════════════════════════════════════ */
const CommentsErrorFallback = ({ resetErrorBoundary }) => (
  <div className="p-8 text-center">
    <AlertTriangle className="w-12 h-12 text-[var(--arv-error)] mx-auto mb-3" />
    <p className="text-arv-ink-secondary mb-4">Something went wrong rendering comments.</p>
    <button
      type="button"
      onClick={resetErrorBoundary}
      style={{ background: BRAND_GRADIENT }}
      className="min-h-[44px] px-5 py-2 text-onmedia rounded-full font-semibold hover:brightness-105 transition-all"
    >
      Try again
    </button>
  </div>
);

/* ═══════════════════════════════════════════════════════════
   COMMENT ITEM (fully optimised, stable selectors)
   ═══════════════════════════════════════════════════════════ */
const CommentItem = memo(({
  postId,
  commentId,
  depth = 0,
  currentUser,
  postAuthorId,
  onReply,
  onEdit,
  onDelete,
  onReport,
  onPin,
  onLike,
  onDislike,
  onReact,
  onLoadReplies,
  onToggleHistory,
  onCopyLink,
  blockedUserIds,
  replyLoadingMap,
  isPinned = false,
  expandedReplies = new Set(),
  blurEnabled = true,
  isDark = true,
  locale = 'en',
}) => {
  const navigate = useNavigate();
  // Stable selectors: only the needed comment fields and childrenIds
  const commentSelector = useCallback(
    (state) => {
      const post = state.commentsByPost[postId];
      if (!post) return { comment: null, childrenIds: [] };
      const comment = post.byId[commentId];
      return {
        comment,
        childrenIds: comment?.childrenIds ?? [],
        byId: post.byId,
      };
    },
    [postId, commentId]
  );
  const { comment, childrenIds, byId } = useCommentsStore(useShallow(commentSelector));

  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(comment?.content || '');
  const [showReplies, setShowReplies] = useState(() => expandedReplies.has(commentId) || childrenIds.length > 0);
  const prevChildrenCountRef = useRef(childrenIds.length);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [showActionSheet, setShowActionSheet] = useState(false);
  const [showReactionPicker, setShowReactionPicker] = useState(false);
  const reactionWrapRef = useRef(null);
  const touchStartX = useRef(0);
  const doubleTapTimer = useRef(null);
  const isAuthor = comment?.userId === currentUser?.uid;
  const isPostCreator = Boolean(postAuthorId && comment?.userId && comment.userId === postAuthorId);
  const canTogglePin = Boolean(currentUser?.uid && postAuthorId === currentUser.uid && depth === 0);
  const loadingReplies = replyLoadingMap?.[commentId] || false;

  useEffect(() => {
    if (!showReactionPicker) return undefined;
    const onPointerDown = (e) => {
      if (reactionWrapRef.current && !reactionWrapRef.current.contains(e.target)) {
        setShowReactionPicker(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [showReactionPicker]);

  useEffect(() => {
    if (expandedReplies.has(commentId) || childrenIds.length > prevChildrenCountRef.current) {
      setShowReplies(true);
    }
    prevChildrenCountRef.current = childrenIds.length;
  }, [expandedReplies, commentId, childrenIds.length]);

  useEffect(() => {
    if (isEditing) {
      setEditContent(comment?.content || '');
    }
  }, [isEditing, comment?.content]);

  // Memoised replies: derived from childrenIds and byId, stable when ids unchanged
  const replies = useMemo(() => {
    if (!comment) return [];
    const result = [];
    for (const id of childrenIds) {
      const reply = byId[id];
      if (reply && (!blockedUserIds || !blockedUserIds.has(reply.userId))) {
        result.push(reply);
      }
    }
    return result;
  }, [childrenIds, byId, blockedUserIds, comment]);

  const timeAgo = useMemo(() => {
    // No createdAt means the comment's age is unknown; return '' so the header
    // omits it rather than claiming the comment was posted "just now".
    if (!comment?.createdAt) return '';
    try {
      const date = comment.createdAt?.toDate?.() || new Date(comment.createdAt);
      if (Number.isNaN(date.getTime())) return '';
      return formatRelativeTime(date, { locale }) || '';
    } catch { return ''; }
  }, [comment?.createdAt, locale]);

  const commentDisplayName = resolveActorName([comment?.userName], comment?.userId);

  const avatarUrl = useMemo(() => {
    if (!comment) return '';
    if (comment.userAvatar && !comment.userAvatar.includes('default')) return comment.userAvatar;
    return userService.getAvatarUrl(comment.userId, comment.userName, comment.userAvatar);
  }, [comment]);

  if (!comment) return null;

  const isVoice = comment.type === 'voice';
  const likedByArray = comment.likesBy ?? [];
  const isCommentLiked = comment.userLiked !== undefined
    ? Boolean(comment.userLiked)
    : likedByArray.includes(currentUser?.uid);
  const dislikedByArray = comment.dislikesBy ?? [];
  const isCommentDisliked = comment.userDisliked !== undefined
    ? Boolean(comment.userDisliked)
    : dislikedByArray.includes(currentUser?.uid);

  const handleSaveEdit = async () => { await onEdit(commentId, editContent); setIsEditing(false); };
  const handleTouchStart = (e) => { touchStartX.current = e.touches[0].clientX; };
  const handleTouchMove = (e) => {
    const deltaX = e.touches[0].clientX - touchStartX.current;
    setSwipeOffset(deltaX > 30 ? Math.min(80, deltaX) : 0);
  };
  const handleTouchEnd = () => {
    if (swipeOffset > 60) { onReply(comment); triggerHaptic('light'); }
    setSwipeOffset(0);
  };
  const handleDoubleTap = (e) => {
    if (e?.target?.closest?.('button, a, audio, video, input, textarea, select, [role="button"]')) {
      return;
    }
    if (doubleTapTimer.current) clearTimeout(doubleTapTimer.current);
    doubleTapTimer.current = setTimeout(() => { onLike(commentId); triggerHaptic('light'); }, 100);
  };
  const indent = Math.min(depth * 12, 48);

  if (depth >= MAX_REPLY_DEPTH && comment.repliesCount > 0) {
    return (
      <div className={`relative ${depth > 0 ? 'pl-4 border-l-2 border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)]' : ''}`} style={{ marginLeft: `${indent}px` }}>
        <button
          type="button"
          onClick={() => onLoadReplies(commentId)}
          className="mt-2 min-h-[36px] px-2 -ml-2 rounded-lg text-xs text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] flex items-center gap-1 hover:text-[var(--arv-brand-violet)] transition-colors cursor-pointer"
        >
          <ChevronsDown className="w-3 h-3" /> View more replies
        </button>
      </div>
    );
  }

  return (
    <motion.div
      className={`relative ${depth > 0 ? 'pl-3.5 border-l-2 border-[color-mix(in_srgb,var(--arv-brand-violet)_25%,transparent)]' : ''}`}
      style={{ marginLeft: `${indent}px` }}
      animate={{ x: swipeOffset }}
      transition={{ type: 'spring', damping: 20 }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onDoubleClick={handleDoubleTap}
    >
      <div className="flex gap-2.5 py-2 group">
        <button
          type="button"
          onClick={() => navigate(`/profile/${encodeURIComponent(comment.userId)}`)}
          aria-label={`Visit ${commentDisplayName}'s profile`}
          className="shrink-0 self-start rounded-full focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)]"
        >
          <LazyImage
            src={getSafeAvatarUrl(avatarUrl, commentDisplayName, comment.userId)}
            alt=""
            className="w-9 h-9 rounded-full object-cover ring-1 ring-[color-mix(in_srgb,var(--arv-focus-ring)_50%,transparent)] dark:ring-[color-mix(in_srgb,var(--arv-focus-ring)_30%,transparent)]"
            onError={(e) => { e.target.src = generateDefaultAvatarSvg(comment.userId, comment.userName); }}
          />
        </button>

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-bold text-sm text-arv-ink truncate">{commentDisplayName}</span>
            {isPostCreator && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-violet)]">
                Creator
              </span>
            )}
            {isPinned && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                <Pin className="w-3 h-3" aria-hidden="true" />
                Pinned
              </span>
            )}
            {timeAgo && <span className="text-xs text-arv-ink-muted">{timeAgo}</span>}
            {comment.isEdited && (
              isAuthor ? (
                <button
                  type="button"
                  onClick={() => onToggleHistory(comment)}
                  className="min-h-[28px] px-1 text-[11px] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] underline hover:opacity-80 transition-opacity cursor-pointer"
                >
                  edited
                </button>
              ) : (
                <span className="text-[11px] text-arv-ink-muted">edited</span>
              )
            )}
          </div>

          {isEditing ? (
            <div className="mt-1.5 space-y-2">
              <textarea
                aria-label="Edit comment"
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setIsEditing(false);
                    setEditContent(comment.content || '');
                  } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && editContent.trim()) {
                    e.preventDefault();
                    handleSaveEdit();
                  }
                }}
                className={`w-full p-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--arv-focus-ring)_50%,transparent)] ${
                  isDark ? 'border-arv-line bg-arv-surface-inset text-arv-ink' : 'border-arv-line bg-arv-surface-raised text-arv-ink'
                }`}
                rows={2}
                autoFocus
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  disabled={!editContent.trim()}
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] px-4 py-1.5 rounded-xl text-onmedia text-xs font-semibold hover:brightness-105 transition disabled:opacity-45"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setEditContent(comment.content || '');
                  }}
                  className={`min-h-[44px] px-4 py-1.5 rounded-xl border text-xs font-semibold transition ${
                    isDark ? 'border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]' : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                  }`}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-1 break-words">
              {isVoice && <CommentVoicePlayer src={comment.mediaUrl} isDark={isDark} />}
              {!isVoice && (
                <p className="text-sm text-arv-ink whitespace-pre-wrap break-words leading-relaxed">
                  {formatCommentText(comment.content || '', navigate)}
                </p>
              )}
            </div>
          )}

          {/* Active reaction chips */}
          {Object.entries(comment.reactionCounts || {}).some(([, count]) => Number(count) > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {Object.entries(comment.reactionCounts || {})
                .filter(([, count]) => Number(count) > 0)
                .map(([emoji, count]) => {
                  const active = comment.userReaction === emoji;
                  return (
                    <button
                      key={`count-${emoji}`}
                      type="button"
                      onClick={() => onReact(commentId, emoji)}
                      aria-label={`Toggle ${emoji} reaction (${count})`}
                      aria-pressed={active}
                      className={`min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                        active
                          ? (isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]')
                          : (isDark ? 'bg-arv-surface-inset border-arv-line text-arv-ink hover:border-arv-line-strong' : 'bg-arv-surface-raised border-arv-line text-arv-ink hover:border-arv-line-strong')
                      }`}
                    >
                      <span>{emoji}</span>
                      <span className="tabular-nums">{formatCount(Number(count))}</span>
                    </button>
                  );
                })}
            </div>
          )}

          {/* Clean single-row actions */}
          <div className="flex flex-wrap items-center gap-1 mt-1 text-xs relative">
            <button
              type="button"
              onClick={() => onLike(commentId)}
              aria-label="Like comment"
              aria-pressed={isCommentLiked}
              className={`min-h-[44px] sm:min-h-[36px] px-2 flex items-center gap-1 rounded-xl transition-colors ${
                isCommentLiked
                  ? 'text-[var(--arv-error)] font-semibold'
                  : 'text-arv-ink-muted hover:text-[var(--arv-error)]'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${isCommentLiked ? 'fill-[var(--arv-error)] text-[var(--arv-error)]' : ''}`} />
              <span className="tabular-nums">{formatCount(comment.likes)}</span>
            </button>

            <button
              type="button"
              onClick={() => onDislike(commentId)}
              aria-label="Dislike comment"
              aria-pressed={isCommentDisliked}
              className={`min-h-[44px] sm:min-h-[36px] px-2 flex items-center gap-1 rounded-xl transition-colors ${
                isCommentDisliked
                  ? 'text-[var(--arv-warning)] font-semibold'
                  : 'text-arv-ink-muted hover:text-[var(--arv-warning)]'
              }`}
            >
              <ThumbsDown className={`w-3.5 h-3.5 ${isCommentDisliked ? 'fill-[var(--arv-warning)] text-[var(--arv-warning)]' : ''}`} />
              <span className="tabular-nums">{formatCount(comment.dislikes)}</span>
            </button>

            <div className="relative" ref={reactionWrapRef}>
              <button
                type="button"
                onClick={() => setShowReactionPicker((prev) => !prev)}
                aria-label="React to comment"
                aria-expanded={showReactionPicker}
                aria-haspopup="menu"
                className={`min-h-[44px] sm:min-h-[36px] px-2 flex items-center gap-1 rounded-xl transition-colors ${
                  comment.userReaction
                    ? 'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-violet)] font-semibold'
                    : 'text-arv-ink-muted hover:text-[var(--arv-brand-violet)]'
                }`}
              >
                {comment.userReaction ? <span>{comment.userReaction}</span> : <SmilePlus className="w-3.5 h-3.5" />}
                <span>React</span>
              </button>

              {showReactionPicker && (
                <div
                  role="menu"
                  aria-label="Choose a reaction"
                  className={`absolute left-0 bottom-full mb-1.5 z-30 flex items-center gap-1 p-1.5 rounded-2xl border shadow-xl ${
                    isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-arv-surface-raised border-arv-line'
                  }`}
                >
                  {['👍', '❤️', '😂', '😮', '😢', '😡', '🔥', '🎉'].map((emoji) => {
                    const isSelectedReaction = comment.userReaction === emoji;
                    return (
                      <button
                        type="button"
                        role="menuitem"
                        key={emoji}
                        onClick={() => {
                          onReact(commentId, emoji);
                          setShowReactionPicker(false);
                        }}
                        aria-pressed={isSelectedReaction}
                        aria-label={`React ${emoji}`}
                        className={`min-h-[44px] min-w-[38px] sm:min-h-[36px] sm:min-w-[34px] flex items-center justify-center rounded-xl text-base transition-transform hover:scale-110 ${
                          isSelectedReaction
                            ? (isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_25%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--arv-focus-ring)_60%,transparent)]' : 'bg-[var(--arv-surface-selected)] ring-1 ring-[color-mix(in_srgb,var(--arv-focus-ring)_60%,transparent)]')
                            : (isDark ? 'hover:bg-[var(--arv-surface-hover)]' : 'hover:bg-[var(--arv-surface-hover)]')
                        }`}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onReply(comment)}
              className="min-h-[44px] sm:min-h-[36px] px-2 flex items-center gap-1 rounded-xl text-arv-ink-muted hover:text-[var(--arv-brand-violet)] transition-colors"
            >
              <Reply className="w-3.5 h-3.5" />
              <span>Reply</span>
            </button>

            <button
              type="button"
              onClick={() => setShowActionSheet(true)}
              aria-label="More comment actions"
              className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:text-[var(--arv-brand-violet)] transition-colors ml-auto"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          </div>

          {comment.repliesCount > 0 && (
            <button
              type="button"
              onClick={() => {
                const next = !showReplies;
                setShowReplies(next);
                if (next && replies.length === 0) onLoadReplies(commentId);
              }}
              className="min-h-[44px] sm:min-h-[36px] px-1 text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] flex items-center gap-1 hover:opacity-80 transition-opacity"
            >
              {showReplies ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span className="tabular-nums">{comment.repliesCount} {comment.repliesCount === 1 ? 'reply' : 'replies'}</span>
            </button>
          )}

          {showReplies && (
            <div className="mt-1.5 space-y-1.5">
              {replies.map(reply => (
                <CommentItem
                  key={reply.id}
                  postId={postId}
                  commentId={reply.id}
                  depth={depth + 1}
                  currentUser={currentUser}
                  postAuthorId={postAuthorId}
                  onReply={onReply}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onReport={onReport}
                  onPin={onPin}
                  onLike={onLike}
                  onDislike={onDislike}
                  onReact={onReact}
                  onLoadReplies={onLoadReplies}
                  onToggleHistory={onToggleHistory}
                  onCopyLink={onCopyLink}
                  blockedUserIds={blockedUserIds}
                  replyLoadingMap={replyLoadingMap}
                  isPinned={false}
                  expandedReplies={expandedReplies}
                  blurEnabled={blurEnabled}
                  isDark={isDark}
                  locale={locale}
                />
              ))}
              {loadingReplies && <CommentsSkeleton count={2} compact label="Loading replies..." />}
              {comment.hasMoreReplies && !loadingReplies && (
                <button
                  type="button"
                  onClick={() => onLoadReplies(commentId, true)}
                  className="min-h-[44px] px-2 text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:opacity-80 transition-opacity"
                >
                  Load more replies
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {showActionSheet && (
        <div
          className="arv-media-overlay fixed inset-0 z-[150] flex items-end justify-center"
          onClick={() => setShowActionSheet(false)}
        >
          <div
            className={`arv-glass-f rounded-t-2xl w-full max-w-md p-4 animate-slide-up space-y-1 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}
            onClick={e => e.stopPropagation()}
          >
            {canTogglePin && (
              <button
                type="button"
                onClick={() => { onPin(commentId, !isPinned); setShowActionSheet(false); }}
                className={`w-full min-h-[44px] text-left py-2.5 px-4 flex items-center gap-3 rounded-xl transition-colors ${
                  isDark ? 'hover:bg-[var(--arv-surface-hover)]' : 'hover:bg-[var(--arv-surface-hover)]'
                }`}
              >
                <Pin className="w-5 h-5 text-[var(--arv-warning)]" />
                <span>{isPinned ? 'Unpin comment' : 'Pin comment'}</span>
              </button>
            )}
            {isAuthor && (
              <button
                type="button"
                onClick={() => { setIsEditing(true); setShowActionSheet(false); }}
                className={`w-full min-h-[44px] text-left py-2.5 px-4 flex items-center gap-3 rounded-xl transition-colors ${
                  isDark ? 'hover:bg-[var(--arv-surface-hover)]' : 'hover:bg-[var(--arv-surface-hover)]'
                }`}
              >
                <Edit3 className="w-5 h-5" />
                <span>Edit comment</span>
              </button>
            )}
            {comment.isEdited && isAuthor && (
              <button
                type="button"
                onClick={() => { onToggleHistory(comment); setShowActionSheet(false); }}
                className={`w-full min-h-[44px] text-left py-2.5 px-4 flex items-center gap-3 rounded-xl transition-colors ${
                  isDark ? 'hover:bg-[var(--arv-surface-hover)]' : 'hover:bg-[var(--arv-surface-hover)]'
                }`}
              >
                <RefreshCw className="w-5 h-5" />
                <span>View edit history</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => { onCopyLink(commentId); setShowActionSheet(false); }}
              className={`w-full min-h-[44px] text-left py-2.5 px-4 flex items-center gap-3 rounded-xl transition-colors ${
                isDark ? 'hover:bg-[var(--arv-surface-hover)]' : 'hover:bg-[var(--arv-surface-hover)]'
              }`}
            >
              <Link className="w-5 h-5" />
              <span>Copy link to comment</span>
            </button>
            {isAuthor ? (
              <button
                type="button"
                onClick={() => { onDelete(commentId); setShowActionSheet(false); }}
                className={`w-full min-h-[44px] text-left py-2.5 px-4 flex items-center gap-3 rounded-xl transition-colors text-[var(--arv-error)] ${
                  isDark ? 'hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]' : 'hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]'
                }`}
              >
                <Trash2 className="w-5 h-5" />
                <span>Delete comment</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => { onReport(comment); setShowActionSheet(false); }}
                className={`w-full min-h-[44px] text-left py-2.5 px-4 flex items-center gap-3 rounded-xl transition-colors text-[var(--arv-error)] ${
                  isDark ? 'hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]' : 'hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]'
                }`}
              >
                <Flag className="w-5 h-5" />
                <span>Report comment</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowActionSheet(false)}
              className={`w-full min-h-[44px] text-center py-2.5 mt-2 border-t font-semibold ${
                isDark ? 'border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]' : 'border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]'
              }`}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </motion.div>
  );
});

export default function CommentsDrawer({ isOpen, onClose, post, currentUser, theme, onCommentAdded = undefined, onCommentDeleted = undefined }) {
  const locale = useLocaleVersion();
  const [searchParams] = useSearchParams();
  const confirm = useConfirm();
  const { theme: ctxTheme, resolvedTheme: ctxResolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const rawTheme = theme || ctxTheme || 'dark';
  const isDark = rawTheme === 'dark' || rawTheme === 'midnight'
    ? true
    : rawTheme === 'light'
      ? false
      : (typeof ctxIsDark === 'boolean' ? ctxIsDark : (ctxResolvedTheme === 'dark' || ctxResolvedTheme === 'midnight'));
  const postId = post?.id;
  const deepLinkedCommentId = searchParams.get('commentId');

  const { tier: materialTier, blurEnabled } = useAdaptiveMaterial();

  // ── Store actions ─────────────────────────────────────
  const setComments = useCommentsStore(s => s.setComments);
  const appendComments = useCommentsStore(s => s.appendComments);
  const prependRoot = useCommentsStore(s => s.prependRoot);
  const addReply = useCommentsStore(s => s.addReply);
  const replaceTempComment = useCommentsStore(s => s.replaceTempComment);
  const updateComment = useCommentsStore(s => s.updateComment);
  const deleteCommentStore = useCommentsStore(s => s.deleteComment);
  const setPinned = useCommentsStore(s => s.setPinned);
  const setLoadingInitial = useCommentsStore(s => s.setLoadingInitial);
  const setHasLoadedOnce = useCommentsStore(s => s.setHasLoadedOnce);
  const setLoadingMore = useCommentsStore(s => s.setLoadingMore);
  const setRankingStore = useCommentsStore(s => s.setRanking);

  // ── Post state (stable selector) ─────────────────────
  const selectPostState = useCallback(s => s.getPostState(postId), [postId]);
  const postState = useCommentsStore(selectPostState);

  // ── Local state ──────────────────────────────────────
  const [ranking, setRankingLocal] = useState(postState.ranking);
  const [replyTarget, setReplyTarget] = useState(null);
  const [reportingComment, setReportingComment] = useState(null);
  const [reportReason, setReportReason] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [searchResults, setSearchResultsState] = useState(null);
  const [activeSearchFilter, setActiveSearchFilter] = useState(null);
  const [historyComment, setHistoryComment] = useState(null);
  const [manualCopyText, setManualCopyText] = useState(null);
  const [drawerHeight, setDrawerHeight] = useState(85);
  const [viewportHeight, setViewportHeight] = useState(null);
  const drawerHeightRef = useRef(drawerHeight);
  const [typingUsers, setTypingUsers] = useState([]);
  const [blockedUserIds, setBlockedUserIds] = useState(new Set());
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [initialLoadError, setInitialLoadError] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [replyLoadingMap, setReplyLoadingMap] = useState({});
  const [expandedReplies, setExpandedReplies] = useState(new Set());

  const virtuosoRef = useRef(null);
  const dragControls = useDragControls();
  const unsubscribeRef = useRef(null);
  const mountedRef = useRef(true);
  const flushAbortController = useRef(null);
  const pendingLikes = useRef(new Set());
  const pendingReactions = useRef(new Set());
  const replyCursorRef = useRef({});
  const reportLastTime = useRef(0);
  const lastHapticTime = useRef(0);
  const draftKey = postId ? `post_${postId}` : null;
  const typingTimeoutRef = useRef(null);
  const initialLoadLockRef = useRef(false);
  const revalidatedOnOpenRef = useRef(false);
  const fetchLockRef = useRef(false);
  const fetchLockTimeoutRef = useRef(null);
  const loadSeqRef = useRef(0);
  const deepLinkScrolledRef = useRef(false);
  const liveErrorShownRef = useRef(false);

  useEffect(() => { drawerHeightRef.current = drawerHeight; }, [drawerHeight]);
  useEffect(() => {
    replyCursorRef.current = {};
    revalidatedOnOpenRef.current = false;
    initialLoadLockRef.current = false;
    fetchLockRef.current = false;
    loadSeqRef.current += 1;
    setSearchResultsState(null);
    setActiveSearchFilter(null);
    setShowSearch(false);
    setReplyTarget(null);
    setInitialLoadError(false);
    setLoadMoreError(false);
    setIsSyncing(false);
    setRankingLocal(useCommentsStore.getState().getPostState(postId).ranking || 'best');
  }, [postId]);
  useEffect(() => {
    if (isOpen) {
      initialLoadLockRef.current = false;
      revalidatedOnOpenRef.current = false;
      deepLinkScrolledRef.current = false;
      setInitialLoadError(false);
      if (postId && !fetchLockRef.current && useCommentsStore.getState().getPostState(postId).ids.length === 0) {
        setHasLoadedOnce(postId, false);
      }
    }
  }, [isOpen, postId, setHasLoadedOnce]);

  // ── Load blocked users & comment eligibility ────────
  const [commentAccessAllowed, setCommentAccessAllowed] = useState(true);
  const [commentAccessNotice, setCommentAccessNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    const commentMode = post?.engagementControls?.commentMode || 'everyone';
    const commentsOff =
      post?.enableComments === false ||
      post?.commentsEnabled === false ||
      post?.allowComments === false ||
      post?.engagementControls?.enableComments === false ||
      commentMode === 'off';

    if (commentsOff) {
      setCommentAccessAllowed(false);
      setCommentAccessNotice('Comments are turned off for this post.');
      return () => { cancelled = true; };
    }
    if (
      !currentUser?.uid ||
      currentUser.uid === post?.authorId ||
      (commentMode !== 'followers' && commentMode !== 'friends')
    ) {
      setCommentAccessAllowed(true);
      setCommentAccessNotice('');
      return () => { cancelled = true; };
    }

    (async () => {
      try {
        const { getSocialGraphService } = await import('../services/socialGraphService.js');
        const rel = await getSocialGraphService().getRelationship(currentUser.uid, post.authorId);
        if (cancelled) return;
        if (commentMode === 'followers' && !rel?.isFollowing) {
          setCommentAccessAllowed(false);
          setCommentAccessNotice('Only followers of the author can comment on this post.');
        } else if (commentMode === 'friends' && (!rel?.isFollowing || !rel?.isFollower)) {
          setCommentAccessAllowed(false);
          setCommentAccessNotice('Only mutual friends of the author can comment on this post.');
        } else {
          setCommentAccessAllowed(true);
          setCommentAccessNotice('');
        }
      } catch {
        if (!cancelled) {
          setCommentAccessAllowed(true);
          setCommentAccessNotice('');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [currentUser?.uid, post?.authorId, post?.enableComments, post?.commentsEnabled, post?.allowComments, post?.engagementControls]);

  useEffect(() => {
    if (!currentUser?.uid) {
      setBlockedUserIds(new Set());
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        // Shares socialGraphService's warm bounded cache with commentService and
        // drops both blocked directions + muted authors consistently.
        const res = await getSocialGraphService().getHiddenAuthorIds(currentUser.uid);
        if (cancelled) return;
        const ids = res instanceof Set
          ? res
          : new Set(Array.isArray(res) ? res : (res?.ids || []));
        setBlockedUserIds(ids);
      } catch (err) {
        __log.warn('[Comments] hidden-authors load failed', err);
      }
    })();
    return () => { cancelled = true; };
  }, [currentUser?.uid]);

  // ── Load Comments ────────────────────────────────────
  const pendingSortRef = useRef(null);
  const loadComments = useCallback(async (reset = false, { silent = false, sortBy: sortByOverride = null, forceFresh = false } = {}) => {
    if (!postId || !isOpen) return;
    if (!reset && fetchLockRef.current) {
      return;
    }
    const reqSeq = ++loadSeqRef.current;
    fetchLockRef.current = true;
    if (fetchLockTimeoutRef.current) clearTimeout(fetchLockTimeoutRef.current);
    fetchLockTimeoutRef.current = setTimeout(() => {
      if (loadSeqRef.current === reqSeq) {
        fetchLockRef.current = false;
        __log.warn('Fetch lock released by timeout');
      }
    }, FETCH_TIMEOUT);

    const effectiveRanking = sortByOverride || ranking;

    if (reset && !silent) {
      setLoadingInitial(postId, true);
      setInitialLoadError(false);
    } else if (reset && silent) {
      setIsSyncing(true);
    }
    const preservedPinnedId =
      post?.pinnedCommentId ??
      useCommentsStore.getState().getPostState(postId).pinnedId ??
      null;
    const knownPinnedHint = post?.pinnedCommentId !== undefined
      ? (post.pinnedCommentId || null)
      : undefined;
    try {
      const result = await commentService.getCommentsByPost(postId, {
        parentId: null,
        limit: COMMENTS_PAGE_SIZE,
        sortBy: effectiveRanking,
        startAfter: reset ? null : postState.nextCursor,
        viewerId: currentUser?.uid,
        cacheFirst: reset && !forceFresh && !sortByOverride,
        expectedCount: post?.stats?.comments,
        knownPinnedCommentId: knownPinnedHint,
      });
      if (!mountedRef.current || loadSeqRef.current !== reqSeq) return;
      if (result.success) {
        if (reset) {
          setComments(postId, result.comments, effectiveRanking, preservedPinnedId, result.hasMore, result.nextCursor);
          writeWarmComments(postId, currentUser?.uid, {
            comments: result.comments,
            hasMore: result.hasMore,
            pinnedId: preservedPinnedId,
            ranking: effectiveRanking,
          });
        } else {
          appendComments(postId, result.comments, result.hasMore, result.nextCursor);
        }
        setLoadMoreError(false);
        setInitialLoadError(false);
      } else {
        throw new Error(result.error || 'Unknown error');
      }
    } catch (err) {
      if (!mountedRef.current || loadSeqRef.current !== reqSeq) return;
      __log.warn('Comment load fallback to local store:', err);
      let recoveredLocal = false;
      try {
        const localStored = getLocalComments(postId, currentUser?.uid);
        if (Array.isArray(localStored) && localStored.length > 0) {
          // Safety read failure withholds the local fallback: showing cached
          // comments without the hidden-author set can resurrect a blocked author.
          const hiddenAuthors = currentUser?.uid
            ? await getSocialGraphService().getHiddenAuthorIds(currentUser.uid)
            : new Set();
          if (!mountedRef.current || loadSeqRef.current !== reqSeq) return;
          const filteredLocal = hiddenAuthors.size > 0
            ? localStored.filter((c) => !hiddenAuthors.has(c.userId))
            : localStored;
          if (filteredLocal.length > 0) {
            recoveredLocal = true;
            if (reset) setComments(postId, filteredLocal, effectiveRanking, preservedPinnedId, false, null);
            else appendComments(postId, filteredLocal, false, null);
          }
        }
      } catch (e) {
        __log.warn('Local comment cache read failed', e?.message);
      }
      if (!silent) {
        if (reset) setInitialLoadError(!recoveredLocal);
        else setLoadMoreError(!recoveredLocal);
      }
    } finally {
      if (loadSeqRef.current === reqSeq) {
        if (reset && !silent) setLoadingInitial(postId, false);
        if (reset && silent && mountedRef.current) setIsSyncing(false);
        if (fetchLockTimeoutRef.current) clearTimeout(fetchLockTimeoutRef.current);
        fetchLockRef.current = false;
        const queuedSort = pendingSortRef.current;
        if (queuedSort && mountedRef.current && isOpen) {
          pendingSortRef.current = null;
          loadComments(true, { sortBy: queuedSort });
        }
      }
    }
  }, [postId, post?.pinnedCommentId, post?.stats?.comments, ranking, postState.nextCursor, currentUser?.uid, isOpen, setLoadingInitial, setComments, appendComments]);

  useEffect(() => {
    const prevOwner = useCommentsStore.getState().ownerUid;
    const nextOwner = currentUser?.uid || null;
    useCommentsStore.getState().syncOwner(nextOwner);
    if (prevOwner !== nextOwner) {
      initialLoadLockRef.current = false;
      revalidatedOnOpenRef.current = false;
      fetchLockRef.current = false;
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    if (!isOpen || !postId || postState.loadingInitial) return;
    if (postState.ids.length === 0 && !initialLoadLockRef.current) {
      const warm = readWarmComments(postId, currentUser?.uid);
      const localComments = getLocalComments(postId, currentUser?.uid);
      const cachedList = Array.isArray(warm?.comments) && warm.comments.length > 0
        ? warm.comments
        : (Array.isArray(localComments) && localComments.length > 0 ? localComments : null);
      if (cachedList && cachedList.length > 0) {
        setComments(
          postId,
          cachedList,
          warm?.ranking || ranking,
          post?.pinnedCommentId ?? warm?.pinnedId ?? null,
          Boolean(warm?.hasMore),
          null
        );
        initialLoadLockRef.current = true;
        revalidatedOnOpenRef.current = true;
        // Realtime subscription mounted right below reconciles the live page
        // immediately without firing a redundant parallel getCommentsByPost call.
        return;
      }
      initialLoadLockRef.current = true;
      revalidatedOnOpenRef.current = true;
      loadComments(true);
    } else if (postState.ids.length > 0 && !revalidatedOnOpenRef.current) {
      revalidatedOnOpenRef.current = true;
    }
  }, [isOpen, postId, postState.loadingInitial, postState.ids.length, loadComments, currentUser?.uid, post?.pinnedCommentId, ranking, setComments]);

  // Restore the server-persisted pin (`posts/{id}.pinnedCommentId`) so a pinned
  // comment stays pinned across reloads instead of only within the session.
  useEffect(() => {
    if (isOpen && postId && post?.pinnedCommentId) setPinned(postId, post.pinnedCommentId);
  }, [isOpen, postId, post?.pinnedCommentId, setPinned]);

  // ── Real‑time Subscription ──────────────────────────
  useEffect(() => {
    if (!isOpen || !postId) return;
    liveErrorShownRef.current = false;
    unsubscribeRef.current = commentService.subscribeToPostComments(postId, (update) => {
      if (update.type === 'error') {
        setIsSyncing(false);
        if (!liveErrorShownRef.current) {
          liveErrorShownRef.current = true;
          toast.error('Live comment updates are paused. Pull to refresh.');
        }
        return;
      }
      if (update.type === 'update') {
        // The subscription reports the full visible set, so an id it used to
        const currentSnapshot = useCommentsStore.getState().getPostState(postId);
        const now = Date.now();
        for (const goneId of update.removedIds || []) {
          if (String(goneId).startsWith('temp_')) continue;
          const goneEntry = currentSnapshot.byId[goneId];
          if (goneEntry?._justPostedAt && now - goneEntry._justPostedAt < 60000) continue;
          deleteCommentStore(postId, goneId);
        }
        for (const fresh of update.comments) {
          const currentState = useCommentsStore.getState().getPostState(postId);
          const existingEntry = currentState.byId[fresh.id];
          if (existingEntry) {
            const safePatch = {
              ...fresh,
              repliesCount: Math.max(existingEntry.repliesCount || 0, fresh.repliesCount || 0),
              ...(existingEntry.childrenIds?.length ? { childrenIds: existingEntry.childrenIds } : {}),
              ...(existingEntry.hasMoreReplies !== undefined ? { hasMoreReplies: existingEntry.hasMoreReplies } : {}),
              ...(existingEntry._justPostedAt ? { _justPostedAt: existingEntry._justPostedAt } : {}),
            };
            if (pendingLikes.current.has(fresh.id)) {
              delete safePatch.likes;
              delete safePatch.likesBy;
              delete safePatch.userLiked;
            }
            if ([...pendingReactions.current].some((k) => k.startsWith(`${fresh.id}_`))) {
              delete safePatch.reactionCounts;
              delete safePatch.userReaction;
            }
            updateComment(postId, fresh.id, safePatch);
          } else {
            if (!fresh.parentId) prependRoot(postId, fresh);
            else addReply(postId, fresh);
          }
        }
      }
    }, { parentId: null, limit: COMMENTS_PAGE_SIZE, viewerId: currentUser?.uid });
    return () => {
      if (unsubscribeRef.current) {
        commentService.unsubscribe?.(unsubscribeRef.current);
        unsubscribeRef.current = null;
      }
    };
  }, [isOpen, postId, prependRoot, addReply, updateComment, deleteCommentStore, currentUser?.uid]);

  // ── Offline queue ───────────────────────────────────
  useEffect(() => {
    if (!isOpen || !postId || !currentUser?.uid) return undefined;
    if (flushAbortController.current) flushAbortController.current.abort();
    flushAbortController.current = new AbortController();
    const signal = flushAbortController.current.signal;
    const onSuccess = (realComment, parentId, tempId) => {
      if (signal.aborted || !mountedRef.current) return;
      if (tempId) replaceTempComment(postId, tempId, realComment);
      else {
        if (!parentId) prependRoot(postId, realComment);
        else addReply(postId, realComment);
      }
    };
    const triggerFlush = () => flushOfflineQueue(postId, currentUser.uid, onSuccess);
    triggerFlush();
    window.addEventListener('online', triggerFlush);
    return () => {
      window.removeEventListener('online', triggerFlush);
      if (flushAbortController.current) flushAbortController.current.abort();
    };
  }, [isOpen, postId, currentUser?.uid, replaceTempComment, prependRoot, addReply]);

  // ── Pagination ──────────────────────────────────────
  const handleLoadMore = useCallback(async () => {
    if (!postState.hasMore || postState.loadingMore || fetchLockRef.current) return;
    fetchLockRef.current = true;
    setLoadingMore(postId, true);
    setLoadMoreError(false);
    try {
      const result = await commentService.getCommentsByPost(postId, {
        parentId: null,
        limit: COMMENTS_PAGE_SIZE,
        sortBy: ranking,
        startAfter: postState.nextCursor,
        viewerId: currentUser?.uid,
      });
      if (!mountedRef.current) return;
      if (result.success) appendComments(postId, result.comments, result.hasMore, result.nextCursor);
      else setLoadMoreError(true);
    } catch (err) {
      if (!mountedRef.current) return;
      toast.error('Failed to load more');
      setLoadMoreError(true);
    } finally {
      setLoadingMore(postId, false);
      fetchLockRef.current = false;
    }
  }, [postId, ranking, postState.hasMore, postState.loadingMore, postState.nextCursor, appendComments, setLoadingMore, currentUser?.uid]);

  // ── Submit comment (optimistic) ─────────────────────
  const handleSubmitComment = useCallback(async (content, parentId = null, type = 'text', blob = null) => {
    // Identity must come from the live session only. Fabricating a 'local_user'
    // fallback wrote comments under a phantom account.
    if (!currentUser?.uid) {
      toast.error('Please sign in to comment');
      return;
    }
    if (
      post?.enableComments === false ||
      post?.commentsEnabled === false ||
      post?.allowComments === false ||
      post?.engagementControls?.enableComments === false ||
      post?.engagementControls?.commentMode === 'off'
    ) {
      toast.error('Comments are turned off for this post');
      return;
    }
    if (!commentAccessAllowed) {
      toast.error(commentAccessNotice || 'You cannot comment on this post');
      return;
    }
    const activeUser = currentUser;
    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const optimistic = {
      id: tempId,
      content: type === 'text' ? (content || '') : '',
      type,
      mediaUrl: null,
      createdAt: new Date(),
      _justPostedAt: Date.now(),
      userId: activeUser.uid,
      userName: activeUser.displayName,
      userAvatar: activeUser.photoURL,
      likes: 0,
      repliesCount: 0,
      likesBy: [],
      parentId: parentId || null,
    };
    if (!parentId) prependRoot(postId, optimistic);
    else {
      addReply(postId, optimistic);
      const state = useCommentsStore.getState().getPostState(postId);
      const parent = state.byId[parentId];
      if (parent) updateComment(postId, parentId, { repliesCount: (parent.repliesCount || 0) + 1 });
      setExpandedReplies((prev) => {
        const next = new Set(prev);
        next.add(parentId);
        return next;
      });
    }
    onCommentAdded?.(postId, optimistic);

    if (!navigator.onLine) {
      await addToOfflineQueue(postId, activeUser.uid, content || '', parentId, {
        tempId,
        type,
        mediaUrl: type === 'voice' ? blob : null,
        userName: activeUser.displayName,
        userUsername: activeUser.username,
        userAvatar: activeUser.photoURL,
      });
      if (type !== 'voice') {
        if (LOCAL_COMMENTS_PREFIX) saveLocalComment(postId, optimistic, activeUser.uid);
      }
      toast.info('Comment queued and will sync when back online');
      setReplyTarget(null);
      return;
    }

    try {
      let result;
      if (type === 'voice') {
        const ext = inferAudioExtensionFromMime(blob?.type);
        const upload = await storageService.uploadFile(
          blob,
          `comments/${activeUser.uid}/voice/${safeRandomUUID()}.${ext}`,
          { userId: activeUser.uid }
        );
        const voiceOptions = {
          type,
          mediaUrl: upload.downloadURL,
          userName: activeUser.displayName,
          userUsername: activeUser.username,
          userAvatar: activeUser.photoURL,
        };
        result = parentId
          ? await commentService.replyToComment(parentId, activeUser.uid, '', voiceOptions)
          : await commentService.createComment(postId, activeUser.uid, '', voiceOptions);
      } else {
        const textOptions = {
          userName: activeUser.displayName,
          userUsername: activeUser.username,
          userAvatar: activeUser.photoURL,
        };
        result = parentId
          ? await commentService.replyToComment(parentId, activeUser.uid, content, textOptions)
          : await commentService.createComment(postId, activeUser.uid, content, textOptions);
      }
      if (!mountedRef.current) return;
      const real = {
        ...(result?.comment || {
          id: result?.commentId || tempId,
          postId,
          userId: activeUser.uid,
          userName: activeUser.displayName,
          userAvatar: activeUser.photoURL,
          content,
          parentId,
          createdAt: new Date(),
          likes: 0,
        }),
        _justPostedAt: Date.now(),
      };
      replaceTempComment(postId, tempId, real);
      const snapAfterSubmit = useCommentsStore.getState().getPostState(postId);
      writeWarmComments(postId, activeUser.uid, {
        comments: snapAfterSubmit.ids.map((id) => snapAfterSubmit.byId[id]).filter(Boolean),
        hasMore: snapAfterSubmit.hasMore,
        pinnedId: snapAfterSubmit.pinnedId,
        ranking: snapAfterSubmit.ranking,
      });
      toast.success(parentId ? 'Reply posted' : 'Comment posted', { id: `comment_${postId}` });
      if (
        parentId &&
        post?.authorId &&
        post.authorId !== currentUser.uid &&
        real?.replyToId !== post.authorId &&
        real.id
      ) {
        notificationsService.createCommentNotification?.(
          postId, currentUser.uid, post.authorId, real.id, 'reply'
        ).catch((e) => __log.warn('[Comments] comment notification failed', e?.message));
      }
      setReplyTarget(null);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isTransientNetworkError(err)) {
        __log.warn('Comment post error, queued for sync:', err);
        const qMeta = { tempId, type, mediaUrl: type === 'voice' ? blob : null, userName: activeUser.displayName, userUsername: activeUser.username, userAvatar: activeUser.photoURL };
        try {
          await addToOfflineQueue(postId, activeUser.uid, content || '', parentId, qMeta);
        } catch (queueErr) {
          __log.warn('Queue failed', queueErr?.message);
          deleteCommentStore(postId, tempId);
          onCommentDeleted?.(postId, tempId);
          toast.error('Could not queue this comment. Please try again.');
          return;
        }
        if (type !== 'voice') {
          saveLocalComment(postId, optimistic, activeUser.uid);
        }
        toast.info('Comment queued and will sync when back online');
        setReplyTarget(null);
      } else {
        deleteCommentStore(postId, tempId);
        onCommentDeleted?.(postId, tempId);
        toast.error(err?.message || 'Failed to post comment');
      }
    }
  }, [currentUser, postId, post, commentAccessAllowed, commentAccessNotice, prependRoot, addReply, replaceTempComment, updateComment, deleteCommentStore, onCommentAdded, onCommentDeleted]);

  // ── Load replies (pagination) ──────────────────────
  const loadReplies = useCallback(async (commentId, more = false) => {
    setReplyLoadingMap(prev => ({ ...prev, [commentId]: true }));
    try {
      const currentState = useCommentsStore.getState().getPostState(postId);
      const parent = currentState.byId[commentId];
      let startAfter = null;
      if (more) {
        const storedCursor = replyCursorRef.current[commentId];
        if (storedCursor) {
          startAfter = storedCursor;
        } else if (parent?.childrenIds?.length) {
          const serverIds = parent.childrenIds.filter((id) => id && !String(id).startsWith('temp_'));
          startAfter = serverIds.length ? serverIds[serverIds.length - 1] : null;
        }
      } else {
        delete replyCursorRef.current[commentId];
      }
      const result = await commentService.getReplies(commentId, {
        postId,
        limit: REPLIES_PAGE_SIZE,
        startAfter,
        viewerId: currentUser?.uid,
      });
      if (!mountedRef.current) return;
      if (result.success) {
        const newReplies = result.replies;
        replyCursorRef.current[commentId] = result.hasMore ? result.nextCursor : null;
        useCommentsStore.setState(state => {
          const post = state.commentsByPost[postId];
          if (!post) return state;
          const p = post.byId[commentId];
          if (!p) return state;
          const existingIds = p.childrenIds ?? [];
          const newIdsFromServer = newReplies.map(r => r.id);
          const serverSet = new Set(newIdsFromServer);
          const now = Date.now();
          const preservedIds = existingIds.filter((cid) => {
            if (serverSet.has(cid)) return false;
            if (more) return true;
            const entry = post.byId[cid];
            return Boolean(String(cid).startsWith('temp_') || (entry?._justPostedAt && now - entry._justPostedAt < 60000));
          });
          const mergedIds = more
            ? [...new Set([...existingIds, ...newIdsFromServer])]
            : [...new Set([...newIdsFromServer, ...preservedIds])];
          const newById = { ...post.byId };
          for (const r of newReplies) {
            const prevR = newById[r.id];
            newById[r.id] = prevR?._justPostedAt ? { ...r, _justPostedAt: prevR._justPostedAt } : r;
          }
          newById[commentId] = {
            ...p,
            childrenIds: mergedIds,
            repliesCount: Math.max(result.total || 0, mergedIds.length),
            hasMoreReplies: result.hasMore,
          };
          return { commentsByPost: { ...state.commentsByPost, [postId]: { ...post, byId: newById } } };
        });
        // Auto‑expand newly loaded replies
        setExpandedReplies(prev => {
          const next = new Set(prev);
          next.add(commentId);
          return next;
        });
      }
    } catch (err) {
      toast.error('Failed to load replies');
    } finally {
      setReplyLoadingMap(prev => ({ ...prev, [commentId]: false }));
    }
  }, [postId, currentUser?.uid]);

  // ── Like / React / Delete / Edit / Report / Pin ────
  const handleLike = useCallback(async (commentId) => {
    if (!currentUser) return;
    if (pendingLikes.current.has(commentId)) return;
    pendingLikes.current.add(commentId);
    const now = Date.now();
    if (now - lastHapticTime.current < 50) { pendingLikes.current.delete(commentId); return; }
    lastHapticTime.current = now;
    triggerHaptic('light');
    const comment = useCommentsStore.getState().getPostState(postId).byId[commentId];
    if (!comment) { pendingLikes.current.delete(commentId); return; }
    const wasLiked = comment.userLiked !== undefined
      ? Boolean(comment.userLiked)
      : (comment.likesBy ?? []).includes(currentUser.uid);
    const currentLikes = typeof comment.likes === 'number' ? comment.likes : 0;
    const newLikes = wasLiked ? Math.max(0, currentLikes - 1) : currentLikes + 1;
    const newLikedBy = wasLiked
      ? (comment.likesBy ?? []).filter(id => id !== currentUser.uid)
      : [...(comment.likesBy ?? []), currentUser.uid];
    updateComment(postId, commentId, { likes: newLikes, likesBy: newLikedBy, userLiked: !wasLiked });
    try {
      if (!wasLiked) await commentService.likeComment(commentId, currentUser.uid);
      else await commentService.removeLikeDislike(commentId, currentUser.uid);
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (!wasLiked && msg.includes('already liked')) {
        updateComment(postId, commentId, {
          likes: currentLikes,
          likesBy: [...new Set([...(comment.likesBy ?? []), currentUser.uid])],
          userLiked: true,
        });
      } else {
        toast.error(err?.message || 'Failed to update comment like', { id: `comment_like_${commentId}` });
        updateComment(postId, commentId, {
          likes: comment.likes,
          likesBy: comment.likesBy,
          userLiked: comment.userLiked,
        });
      }
    } finally {
      pendingLikes.current.delete(commentId);
    }
  }, [currentUser, postId, updateComment]);

  const handleDislike = useCallback(async (commentId) => {
    if (!currentUser) return;
    if (pendingLikes.current.has(commentId)) return;
    pendingLikes.current.add(commentId);
    const comment = useCommentsStore.getState().getPostState(postId).byId[commentId];
    if (!comment) { pendingLikes.current.delete(commentId); return; }
    const wasDisliked = comment.userDisliked !== undefined
      ? Boolean(comment.userDisliked)
      : (comment.dislikesBy ?? []).includes(currentUser.uid);
    const wasLiked = comment.userLiked !== undefined
      ? Boolean(comment.userLiked)
      : (comment.likesBy ?? []).includes(currentUser.uid);
    const currentDislikes = typeof comment.dislikes === 'number' ? comment.dislikes : 0;
    const currentLikes = typeof comment.likes === 'number' ? comment.likes : 0;
    const nextDislikes = wasDisliked ? Math.max(0, currentDislikes - 1) : currentDislikes + 1;
    const nextDislikesBy = wasDisliked
      ? (comment.dislikesBy ?? []).filter(id => id !== currentUser.uid)
      : [...new Set([...(comment.dislikesBy ?? []), currentUser.uid])];
    const nextLikes = wasLiked && !wasDisliked ? Math.max(0, currentLikes - 1) : currentLikes;
    const nextLikesBy = wasLiked && !wasDisliked
      ? (comment.likesBy ?? []).filter(id => id !== currentUser.uid)
      : (comment.likesBy ?? []);
    updateComment(postId, commentId, {
      dislikes: nextDislikes,
      dislikesBy: nextDislikesBy,
      userDisliked: !wasDisliked,
      likes: nextLikes,
      likesBy: nextLikesBy,
      userLiked: wasLiked && !wasDisliked ? false : comment.userLiked,
    });
    try {
      if (!wasDisliked) await commentService.dislikeComment(commentId, currentUser.uid);
      else await commentService.removeLikeDislike(commentId, currentUser.uid);
    } catch (err) {
      toast.error(err?.message || 'Failed to update comment dislike', { id: `comment_dislike_${commentId}` });
      updateComment(postId, commentId, {
        dislikes: comment.dislikes,
        dislikesBy: comment.dislikesBy,
        userDisliked: comment.userDisliked,
        likes: comment.likes,
        likesBy: comment.likesBy,
        userLiked: comment.userLiked,
      });
    } finally {
      pendingLikes.current.delete(commentId);
    }
  }, [currentUser, postId, updateComment]);

  const handleReact = useCallback(async (commentId, emoji) => {
    if (!currentUser) return;
    const key = `${commentId}_${emoji}`;
    if (pendingReactions.current.has(key)) return;
    pendingReactions.current.add(key);
    triggerHaptic('light');
    const comment = useCommentsStore.getState().getPostState(postId).byId[commentId];
    if (!comment) { pendingReactions.current.delete(key); return; }
    const baseCounts = { ...(comment.reactionCounts || {}) };
    const prevReaction = comment.userReaction || null;
    const optimisticCounts = { ...baseCounts };
    if (prevReaction) {
      optimisticCounts[prevReaction] = Math.max(0, (optimisticCounts[prevReaction] || 0) - 1);
    }
    const nextReaction = prevReaction === emoji ? null : emoji;
    if (nextReaction) {
      optimisticCounts[nextReaction] = (optimisticCounts[nextReaction] || 0) + 1;
    }
    updateComment(postId, commentId, {
      reactionCounts: optimisticCounts,
      userReaction: nextReaction,
    });
    try {
      const res = await commentService.addReaction(commentId, currentUser.uid, emoji);
      if (res?.success) {
        const serverPrev = res.previousReaction ?? null;
        if (serverPrev !== prevReaction) {
          const reconciledCounts = { ...baseCounts };
          if (serverPrev) {
            reconciledCounts[serverPrev] = Math.max(0, (reconciledCounts[serverPrev] || 0) - 1);
          }
          if (res.action !== 'removed') {
            reconciledCounts[emoji] = (reconciledCounts[emoji] || 0) + 1;
          }
          updateComment(postId, commentId, {
            reactionCounts: reconciledCounts,
            userReaction: res.action === 'removed' ? null : emoji,
          });
        }
      }
    } catch (err) {
      toast.error(err?.message || 'Reaction failed', { id: `comment_react_${commentId}` });
      updateComment(postId, commentId, {
        reactionCounts: comment.reactionCounts,
        userReaction: comment.userReaction ?? null,
      });
    } finally {
      pendingReactions.current.delete(key);
    }
  }, [currentUser, postId, updateComment]);

  const handleDelete = useCallback(async (commentId) => {
    if (!currentUser) return;
    const comment = useCommentsStore.getState().getPostState(postId).byId[commentId];
    if (!comment || comment.userId !== currentUser.uid) {
      toast.error('You can only delete your own comments');
      return;
    }
    const ok = await confirm({ title: 'Delete this comment?', description: 'This comment and its replies will be removed from the thread.', confirmText: 'Delete', tone: 'danger' });
    if (!ok) return;
    triggerHaptic('light');
    deleteCommentStore(postId, commentId);
    removeLocalComment(postId, commentId, currentUser.uid);
    try {
      await commentService.deleteComment(commentId, currentUser.uid);
      onCommentDeleted?.(postId, commentId);
      toast.success('Comment deleted');
    } catch (err) {
      toast.error(err?.message || 'Could not delete comment');
      initialLoadLockRef.current = false;
      loadComments(true);
    }
  }, [currentUser, postId, confirm, deleteCommentStore, loadComments, onCommentDeleted]);

  const handleEdit = useCallback(async (commentId, newContent) => {
    if (!currentUser) return;
    const comment = useCommentsStore.getState().getPostState(postId).byId[commentId];
    if (!comment || comment.userId !== currentUser.uid) {
      toast.error('You can only edit your own comments');
      return;
    }
    triggerHaptic('light');
    const oldContent = comment.content;
    const wasEdited = Boolean(comment.isEdited);
    updateComment(postId, commentId, { content: newContent, isEdited: true });
    try {
      await commentService.updateComment(commentId, currentUser.uid, { content: newContent });
      toast.success('Comment updated');
    } catch (err) {
      toast.error(err?.message || 'Could not update comment');
      updateComment(postId, commentId, { content: oldContent, isEdited: wasEdited });
    }
  }, [currentUser, postId, updateComment]);

  const handleReport = useCallback(async (comment) => {
    if (!currentUser?.uid) { toast.error('Please sign in to report comments'); return; }
    if (Date.now() - reportLastTime.current < 1000) { toast.info('Please wait'); return; }
    if (!reportReason) return;
    reportLastTime.current = Date.now();
    try {
      await commentService.reportComment(comment.id, currentUser.uid, reportReason);
      toast.success('Report submitted');
    } catch (err) {
      toast.error(err?.message || 'Report failed');
    }
    setReportingComment(null);
    setReportReason('');
  }, [currentUser, reportReason]);

  const handlePin = useCallback(async (commentId, nextPinned = true) => {
    if (!currentUser || currentUser.uid !== post?.authorId) {
      toast.error('Only the post author can pin comments');
      return;
    }
    try {
      await commentService.pinCommentToTarget('post', postId, commentId, currentUser.uid, nextPinned);
      setPinned(postId, nextPinned ? commentId : null);
      toast.success(nextPinned ? 'Pinned' : 'Unpinned');
    } catch (err) {
      toast.error(nextPinned ? 'Pin failed' : 'Unpin failed');
    }
  }, [currentUser, post?.authorId, postId, setPinned]);

  const handleCopyLink = useCallback(async (commentId) => {
    const url = `${window.location.origin}/post/${postId}?commentId=${commentId}`;
    const ok = await safeCopy(url);
    if (!ok) setManualCopyText(url);
    else toast.success('Comment link copied');
  }, [postId]);

  // ── Search ────────────────────────────────────────
  const handleSearch = useCallback(async (query, filterUser, dateRange) => {
    const all = Object.values(useCommentsStore.getState().getPostState(postId).byId)
      .filter((c) => !blockedUserIds.has(c.userId));
    const normalizedQuery = (query || '').toLowerCase();
    let filtered = normalizedQuery
      ? all.filter(c => (c.content || '').toLowerCase().includes(normalizedQuery))
      : all;
    if (filterUser) filtered = filtered.filter(c => c.userName?.toLowerCase().includes(filterUser.toLowerCase()));
    if (dateRange === 'today') filtered = filtered.filter(c => new Date(c.createdAt).toDateString() === new Date().toDateString());
    else if (dateRange === 'week') {
      const weekAgo = new Date(Date.now() - 7*24*3600000);
      filtered = filtered.filter(c => new Date(c.createdAt) >= weekAgo);
    } else if (dateRange === 'month') {
      const monthAgo = new Date(Date.now() - 30*24*3600000);
      filtered = filtered.filter(c => new Date(c.createdAt) >= monthAgo);
    }
    setSearchResultsState(filtered);
    setActiveSearchFilter({ query: query || '', filterUser: filterUser || '', dateRange: dateRange || 'all' });
    setShowSearch(false);
  }, [postId, blockedUserIds]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || !window.visualViewport) {
      setViewportHeight(null);
      return undefined;
    }
    const vv = window.visualViewport;
    const syncViewport = () => {
      if (Number.isFinite(vv.height) && vv.height > 0) {
        setViewportHeight(Math.round(vv.height));
      }
    };
    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
    };
  }, [isOpen]);

  // ── Typing indicator (proper timeout handling) ─────
  const handleTyping = useCallback((isTyping) => {
    if (!currentUser) return;
    if (isTyping) {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      setTypingUsers(prev => {
        if (prev.some(u => u.userId === currentUser.uid)) return prev;
        return [...prev, { userId: currentUser.uid, displayName: currentUser.displayName }];
      });
      typingTimeoutRef.current = setTimeout(() => {
        setTypingUsers(prev => prev.filter(u => u.userId !== currentUser.uid));
      }, TYPING_USER_EXPIRY_MS);
    } else {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      setTypingUsers(prev => prev.filter(u => u.userId !== currentUser.uid));
    }
  }, [currentUser]);

  // ── Ranking change ────────────────────────────────
  const setRanking = useCallback((newRank) => {
    setRankingLocal(newRank);
    setRankingStore(postId, newRank);
    initialLoadLockRef.current = false;
    loadComments(true, { sortBy: newRank });
  }, [postId, setRankingStore, loadComments]);

  // ── Drag handlers ─────────────────────────────────
  const handleDrag = useCallback((_, info) => {
    const deltaPercent = (info.offset.y / window.innerHeight) * 100;
    const newHeight = Math.min(100, Math.max(30, drawerHeightRef.current - deltaPercent));
    drawerHeightRef.current = newHeight;
    setDrawerHeight(newHeight);
  }, []);

  const handleDragEnd = useCallback((_, info) => {
    if (info.offset.y > 100) onClose();
    else if (info.offset.y < -50) setDrawerHeight(100);
    else setDrawerHeight(85);
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // ── Derived display list (fully memoised) ──────────
  const rootIds = useMemo(
    () => postState.ids.filter(id => !blockedUserIds.has(postState.byId[id]?.userId)),
    [postState.ids, postState.byId, blockedUserIds]
  );
  const sortedRootIds = useMemo(
    () => rankComments(rootIds, postState.byId, ranking, postState.pinnedId),
    [rootIds, postState.byId, ranking, postState.pinnedId]
  );
  const displayComments = useMemo(
    () => searchResults !== null ? searchResults : sortedRootIds.map(id => postState.byId[id]).filter(Boolean),
    [searchResults, sortedRootIds, postState.byId]
  );

  const isLoadingInitial = Boolean(
    isOpen &&
      postId &&
      (postState.loadingInitial ||
        (!postState.hasLoadedOnce &&
          displayComments.length === 0 &&
          !initialLoadError &&
          !searchResults))
  );
  const isEmpty =
    !isLoadingInitial &&
    Boolean(postState.hasLoadedOnce) &&
    displayComments.length === 0 &&
    !searchResults &&
    !initialLoadError;
  const showRetry = initialLoadError && !isLoadingInitial;
  const isTouchCoarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
  const overscan = isTouchCoarse ? 80 : 200;

  // ── Deep‑link scroll with thread auto‑expand ────────
  useEffect(() => {
    if (!isOpen || !deepLinkedCommentId || !postState.byId || deepLinkScrolledRef.current) return;
    if (displayComments.length === 0) return;

    // Build chain of ancestor IDs
    const chain = [];
    let current = postState.byId[deepLinkedCommentId];
    while (current) {
      chain.push(current.id);
      if (!current.parentId) break;
      current = postState.byId[current.parentId];
    }
    // Expand all ancestors (except the deepest? we want all parents to show children)
    setExpandedReplies(prev => {
      const next = new Set(prev);
      for (const id of chain) next.add(id);
      return next;
    });

    // Scroll to the root comment of the chain
    const targetRootId = chain[chain.length - 1];
    const index = displayComments.findIndex(c => c.id === targetRootId);
    if (index !== -1) {
      virtuosoRef.current?.scrollToIndex({ index, align: 'center' });
      deepLinkScrolledRef.current = true;
    }
  }, [isOpen, deepLinkedCommentId, postState.byId, displayComments]);

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={onClose}
            className="arv-media-overlay fixed inset-0 z-[90]"
          />
          <motion.div
            drag="y"
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={0.2}
            onDrag={handleDrag}
            onDragEnd={handleDragEnd}
            initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 300 }}
            data-material-tier={materialTier}
            className={`fixed bottom-0 left-0 right-0 sm:max-w-2xl sm:mx-auto z-[91] rounded-t-3xl flex flex-col arv-glass-f ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}
            style={{
              height: viewportHeight
                ? `${Math.min(Math.round((drawerHeight / 100) * viewportHeight), viewportHeight)}px`
                : `${drawerHeight}dvh`,
              maxHeight: viewportHeight ? `${viewportHeight}px` : '100dvh',
              paddingBottom: 'env(safe-area-inset-bottom)',
            }}
          >
            {/* Drag handle */}
            <div
              className="w-full flex justify-center pt-2 pb-1 cursor-grab active:cursor-grabbing touch-none"
              onPointerDown={(e) => dragControls.start(e)}
            >
              <div className="w-12 h-1.5 rounded-full" style={{ background: BRAND_GRADIENT }} />
            </div>

            {/* Header */}
            <div className="px-4 py-2.5 border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-arv-line flex justify-between items-center gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-2xl flex items-center justify-center shadow-sm shrink-0" style={{ background: BRAND_GRADIENT }}>
                  <MessageCircle className="w-4 h-4 text-onmedia" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-base sm:text-lg tracking-tight text-arv-ink truncate">Comments</h3>
                    {isSyncing && displayComments.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-arv-ink-muted">
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        <span>Syncing</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-arv-ink-muted tabular-nums">
                    {(() => {
                      const rawStat = post?.stats?.comments;
                      if (rawStat != null) {
                        const total = Math.max(0, Number(rawStat) || 0);
                        return `${formatCount ? formatCount(total) : total} total`;
                      }
                      // Without an authoritative counter the loaded page is only a
                      // page. It is a total only once there is no next page.
                      if (postState.hasMore) return isLoadingInitial ? 'Loading…' : '— total';
                      if (rootIds.length === 0) return isLoadingInitial ? 'Loading…' : '— total';
                      return `${formatCount ? formatCount(rootIds.length) : rootIds.length} total`;
                    })()}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <div
                  role="group"
                  aria-label="Sort comments"
                  className={`hidden sm:flex items-center p-0.5 rounded-xl border ${
                    isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-arv-surface-raised border-arv-line shadow-2xs'
                  }`}
                >
                  {[
                    { id: 'best', label: 'Best' },
                    { id: 'newest', label: 'Newest' },
                    { id: 'top', label: 'Top' },
                  ].map((mode) => {
                    const active = ranking === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => setRanking(mode.id)}
                        aria-pressed={active}
                        className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                          active
                            ? 'text-onmedia shadow-xs'
                            : isDark
                              ? 'text-arv-ink-secondary hover:text-onmedia'
                              : 'text-arv-ink-secondary hover:text-arv-ink'
                        }`}
                        style={active ? { background: BRAND_GRADIENT } : undefined}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>
                <select
                  aria-label="Sort comments"
                  value={ranking}
                  onChange={(e) => setRanking(e.target.value)}
                  className={`sm:hidden min-h-[44px] text-xs font-semibold rounded-xl px-2.5 py-1 border focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)] ${
                    isDark ? 'bg-arv-surface-inset border-arv-line text-onmedia' : 'bg-arv-surface-raised border-arv-line text-arv-ink'
                  }`}
                >
                  <option value="best">Best</option>
                  <option value="newest">Newest</option>
                  <option value="top">Top</option>
                </select>
                <button
                  type="button"
                  onClick={() => setShowSearch(!showSearch)}
                  aria-label="Toggle comment search"
                  aria-pressed={showSearch}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)] ${
                    showSearch
                      ? (isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]')
                      : 'hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'
                  }`}
                >
                  <Search className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close comments"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Search bar */}
            {showSearch && (
              <SearchBar
                onSearch={handleSearch}
                onClose={() => {
                  setShowSearch(false);
                  setSearchResultsState(null);
                  setActiveSearchFilter(null);
                }}
                isDark={isDark}
              />
            )}

            {searchResults !== null && (
              <div
                className={`px-4 py-2 border-b flex items-center justify-between gap-2 text-xs ${
                  isDark
                    ? 'border-arv-line bg-arv-surface-inset text-arv-ink'
                    : 'border-arv-line bg-arv-surface-inset text-arv-ink'
                }`}
              >
                <span className="truncate font-medium">
                  Showing {searchResults.length} matching {searchResults.length === 1 ? 'comment' : 'comments'}
                  {activeSearchFilter?.query ? ` for "${activeSearchFilter.query}"` : ''}
                  {activeSearchFilter?.filterUser ? ` by @${activeSearchFilter.filterUser}` : ''}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowSearch(true)}
                    className={`min-h-[36px] px-3 py-1 rounded-lg font-semibold cursor-pointer ${
                      isDark ? 'hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)]' : 'hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)]'
                    }`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchResultsState(null);
                      setActiveSearchFilter(null);
                      setShowSearch(false);
                    }}
                    className={`min-h-[36px] px-3 py-1 rounded-lg font-semibold cursor-pointer ${
                      isDark ? 'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] text-onmedia' : 'bg-arv-surface-raised border border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                    }`}
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {/* Content area */}
            <div className="flex-1 min-h-0 flex flex-col relative overflow-hidden">
              {isLoadingInitial && displayComments.length === 0 ? (
                <div className="flex-1 min-h-0 overflow-y-auto">
                  <CommentsSkeleton isDark={isDark} count={5} />
                </div>
              ) : showRetry ? (
                <div className="flex-1 flex items-center justify-center">
                  <ErrorState
                    title="Couldn't load comments"
                    message="Check your connection and try again."
                    onRetry={() => { initialLoadLockRef.current = false; loadComments(true, { forceFresh: true }); }}
                  />
                </div>
              ) : isEmpty ? (
                <div className="flex-1 flex items-center justify-center">
                  <EmptyState
                    icon={MessageCircle}
                    title={Number(post?.stats?.comments) > 0 ? 'No visible comments' : 'No comments yet'}
                    description={
                      Number(post?.stats?.comments) > 0
                        ? 'Replies or hidden comments may not appear here. Refresh to check again.'
                        : 'Be the first to share your thoughts'
                    }
                    action={
                      Number(post?.stats?.comments) > 0 ? (
                        <button
                          type="button"
                          onClick={() => { initialLoadLockRef.current = false; loadComments(true, { forceFresh: true }); }}
                          className="min-h-[44px] px-5 py-2 rounded-full bg-arvdoul-gradient text-onmedia text-xs font-semibold shadow-sm cursor-pointer hover:opacity-95 transition-opacity focus:outline-none focus:ring-2 focus:ring-[var(--arv-focus-ring)]"
                        >
                          Refresh comments
                        </button>
                      ) : null
                    }
                  />
                </div>
              ) : (
                <div className="flex-1 min-h-0 w-full relative">
                  <div className="absolute inset-0">
                    <ErrorBoundary fallback={({ reset }) => <CommentsErrorFallback resetErrorBoundary={reset} />}>
                      <Virtuoso
                        ref={virtuosoRef}
                        data={displayComments}
                        endReached={!searchResults && postState.hasMore && !postState.loadingMore ? handleLoadMore : undefined}
                        overscan={overscan}
                        style={{ height: '100%', width: '100%' }}
                        defaultItemHeight={120}
                        computeItemKey={(index, comment) => comment.id}
                        itemContent={(index, comment) => (
                          <div className="px-4 py-2">
                            <CommentItem
                              postId={postId}
                              commentId={comment.id}
                              depth={0}
                              currentUser={currentUser}
                              postAuthorId={post?.authorId}
                              onReply={setReplyTarget}
                              onEdit={handleEdit}
                              onDelete={handleDelete}
                              onReport={setReportingComment}
                              onPin={handlePin}
                              onLike={handleLike}
                              onDislike={handleDislike}
                              onReact={handleReact}
                              onLoadReplies={loadReplies}
                              onToggleHistory={(c) => setHistoryComment(c)}
                              onCopyLink={handleCopyLink}
                              blockedUserIds={blockedUserIds}
                              replyLoadingMap={replyLoadingMap}
                              isPinned={comment.id === postState.pinnedId}
                              expandedReplies={expandedReplies}
                              blurEnabled={blurEnabled}
                              isDark={isDark}
                              locale={locale}
                            />
                          </div>
                        )}
                        components={{
                          Footer: () => {
                            if (postState.loadingMore) {
                              return (
                                <div className="px-4 py-2">
                                  <CommentsSkeleton isDark={isDark} count={2} compact label="Loading more comments..." />
                                </div>
                              );
                            }
                            if (loadMoreError) return (
                              <div className="flex justify-center py-4">
                                <button type="button" onClick={handleLoadMore} className="min-h-[44px] px-4 flex items-center gap-2 text-[var(--arv-brand-violet)] text-sm hover:text-[var(--arv-brand-violet)] transition-colors">
                                  <RefreshCw className="w-4 h-4" /> Retry
                                </button>
                              </div>
                            );
                            if (!postState.hasMore && displayComments.length > 0 && !searchResults)
                              return <p className="text-center text-arv-ink-muted text-xs py-4">End of comments</p>;
                            return null;
                          },
                        }}
                      />
                    </ErrorBoundary>
                  </div>
                </div>
              )}
            </div>

            {/* Typing indicator */}
            <TypingIndicator typingUsers={typingUsers} />

            {/* Unified sticky composer */}
            {!commentAccessAllowed ? (
              <div className="px-4 py-3 border-t border-arv-line dark:border-arv-line text-center text-xs text-arv-ink-muted">
                {commentAccessNotice || 'Comments are turned off for this post.'}
              </div>
            ) : (
              <CommentComposer
                onSubmit={(content, pid, type, blob) => handleSubmitComment(content, pid, type, blob)}
                loading={false}
                replyTarget={replyTarget}
                onCancelReply={() => setReplyTarget(null)}
                onTyping={handleTyping}
                currentUser={currentUser}
                draftKey={replyTarget ? `reply_${replyTarget.id}` : draftKey}
                blurEnabled={blurEnabled}
                isDark={isDark}
              />
            )}

            {/* Modals */}
            {reportingComment && (
              <div className="arv-media-overlay fixed inset-0 z-[100] flex items-center justify-center p-4">
                <div className={`arv-glass-f p-6 rounded-3xl max-w-sm w-full ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                  <h3 className="text-lg font-bold mb-4">Report comment</h3>
                  <select aria-label="Report comment"
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    className={`w-full min-h-[44px] px-3 py-2 rounded-xl border mb-4 focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--arv-focus-ring)_50%,transparent)] ${
                      isDark ? 'border-arv-line bg-[var(--arv-surface-input)] text-onmedia' : 'border-arv-line-strong bg-arv-surface-raised text-arv-ink'
                    }`}
                  >
                    <option value="">Select reason...</option>
                    <option value="spam">Spam</option>
                    <option value="harassment">Harassment</option>
                    <option value="inappropriate">Inappropriate</option>
                    <option value="hate_speech">Hate speech</option>
                  </select>
                  <div className="flex gap-2 justify-end">
                    <button
                      type="button"
                      onClick={() => setReportingComment(null)}
                      className={`min-h-[44px] px-4 py-2 rounded-xl border font-semibold transition-colors ${
                        isDark ? 'border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]' : 'border-arv-line-strong text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                      }`}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleReport(reportingComment)}
                      disabled={!reportReason}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-error)] text-onmedia font-semibold disabled:opacity-50 hover:bg-[var(--arv-error)] transition-colors"
                    >
                      Submit
                    </button>
                  </div>
                </div>
              </div>
            )}

            {historyComment && <EditHistoryModal comment={historyComment} onClose={() => setHistoryComment(null)} isDark={isDark} />}
            {manualCopyText && <ManualCopyModal text={manualCopyText} onClose={() => setManualCopyText(null)} isDark={isDark} />}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}