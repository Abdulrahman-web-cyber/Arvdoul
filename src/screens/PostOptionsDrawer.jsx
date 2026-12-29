// src/screens/PostOptionsDrawer.jsx

import { logger as __log } from '../utils/Logger.js';
import { useState, useCallback, useEffect, useRef, useMemo, useReducer } from "react";
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { X, Trash2, Flag, Ban, Edit, Zap, BarChart2, Share2, Copy, Bookmark, AlertCircle, VolumeX, Pin, Archive, MessageSquareOff, Download, Coins, Gift, UserPlus, UserMinus, Loader2, CheckCircle, Sparkles, Users, Shield, ChevronDown, ChevronUp, BookmarkCheck, EyeOff, ThumbsDown, TrendingUp, Handshake } from "lucide-react";
import { VIRTUAL_GIFTS } from '../data/videoData';
import { GIFT_VALUES, BOOST_DAILY_RATE_COINS } from '../shared/levelConfig.cjs';
import firestoreService from '../services/firestoreService.js';
import * as userService from '../services/userService.js';
import { getBalance, sendGift, boostPost, getUserPosition } from '../services/monetizationService.js';
import creatorEarningsService from '../services/creatorEarningsService.js';
import feedService from '../services/feedService.js';
import { callFunction, FUNCTIONS } from '../services/callableService.js';
import { useTheme } from '../context/ThemeContext';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { LazyImage } from '../components/Shared/LazyImage';
import { downloadMediaFile, isHlsPlaylistUrl } from '../utils/mediaDownload.js';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { enqueueAction } from '../offline/syncEngine.js';
import { copyToClipboard, getPostUrl, shareUrl } from '../utils/shareUtils.js';
import { countersManager } from '../utils/CountersManager.js';
import { patchWarmFeedPost } from '../utils/localContentCache.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const cn = (...classes) => classes.filter(Boolean).join(' ');

const shadows = {
  soft: '0 4px 12px rgba(0,0,0,0.08)',
  mid: '0 8px 24px rgba(0,0,0,0.12)',
  strong: '0 20px 40px rgba(0,0,0,0.25)',
  card: '0 2px 8px rgba(0,0,0,0.06), 0 4px 16px rgba(0,0,0,0.04)',
  hover: '0 8px 20px rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.05)',
};

const authorMetaCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

// Offline persistence/replay is owned by the canonical syncEngine/OfflineQueue
// singleton. This drawer used to keep a third parallel IndexedDB action queue
// with its own replay loop, so queued saves and follows were invisible to every
// other offline path.
async function addToOfflineQueue(action, data) {
  if (navigator.onLine) return;
  if (action === 'save' || action === 'unsave') {
    await enqueueAction({
      type: action === 'save' ? 'post.save' : 'post.unsave',
      payload: { postId: data.postId, userId: data.userId },
      priority: 'high',
      ownerUid: data.userId || null,
    });
  } else if (action === 'follow' || action === 'unfollow') {
    await enqueueAction({
      type: action === 'follow' ? 'user.follow' : 'user.unfollow',
      payload: { followerId: data.userId, followingId: data.targetId },
      priority: 'high',
      ownerUid: data.userId || null,
    });
  }
}

async function callWithRetry(fn, maxRetries = 3) {
  for (let i = 0; i < maxRetries; i++) {
    try { return await fn(); }
    catch (err) {
      if (i === maxRetries - 1) throw err;
      await new Promise(r => setTimeout(r, 1000 * Math.pow(2, i)));
    }
  }
}

const initialState = {
  saved: false, saving: false,
  pinned: false, pinning: false,
  archived: false, archiving: false,
  commentsEnabled: true, commentsToggling: false,
  followState: null, followRequested: false, followLoading: false,
  loadingAction: null,
};

function uiReducer(state, action) {
  switch (action.type) {
    case 'SET_SAVED': return { ...state, saved: action.payload };
    case 'SET_SAVING': return { ...state, saving: action.payload };
    case 'SET_PINNED': return { ...state, pinned: action.payload };
    case 'SET_PINNING': return { ...state, pinning: action.payload };
    case 'SET_ARCHIVED': return { ...state, archived: action.payload };
    case 'SET_ARCHIVING': return { ...state, archiving: action.payload };
    case 'SET_COMMENTS_ENABLED': return { ...state, commentsEnabled: action.payload };
    case 'SET_COMMENTS_TOGGLING': return { ...state, commentsToggling: action.payload };
    case 'SET_FOLLOW_STATE': return { ...state, followState: action.payload };
    case 'SET_FOLLOW_REQUESTED': return { ...state, followRequested: action.payload };
    case 'SET_FOLLOW_LOADING': return { ...state, followLoading: action.payload };
    case 'SET_LOADING_ACTION': return { ...state, loadingAction: action.payload };
    default: return state;
  }
}

export default function PostOptionsDrawer({
  isOpen,
  onClose,
  post,
  currentUser,
  theme,
  onAnalytics,
  onPostDeleted = undefined,
  onPostRemoved = undefined,
  onPostRestored = undefined,
  onPostUpdated = undefined,
}) {
  const navigate = useNavigate();
  const { theme: ctxTheme, resolvedTheme: ctxResolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const rawTheme = theme || ctxTheme || 'dark';
  const resolvedDark = rawTheme === 'dark' || rawTheme === 'midnight'
    ? true
    : rawTheme === 'light'
      ? false
      : (typeof ctxIsDark === 'boolean' ? ctxIsDark : (ctxResolvedTheme === 'dark' || ctxResolvedTheme === 'midnight'));
  const resolvedTheme = resolvedDark ? 'dark' : 'light';
  const safePost = post || {};

  const ownerId = safePost.authorId || safePost.userId || safePost.ownerId;
  const isAuthor = currentUser?.uid === ownerId;
  const mountedRef = useRef(true);

  const [isDesktop, setIsDesktop] = useState(
    typeof window !== 'undefined' && window.innerWidth >= 1024
  );
  const actionLastCallRef = useRef(new Map());
  const actionVersionRef = useRef(new Map());

  // Author metadata
  const [authorMeta, setAuthorMeta] = useState(() => {
    const cached = ownerId ? authorMetaCache.get(ownerId) : null;
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) return cached.data;
    return {
      position: null,
      // Unknown until the profile read resolves; a 0 here would claim the
      // author has no followers.
      followerCount: safePost.followerCount ?? null,
      isCreator: safePost.isCreator || false,
      isVerified: safePost.isVerified || false,
      creatorScore: null,
      loading: true,
    };
  });

  // UI reducer
  const [uiState, dispatchUI] = useReducer(uiReducer, {
    ...initialState,
    // `saved` is a per-viewer fact that lives in the viewer's own
    // `users/{uid}/saved_posts` doc, never on the post; it is hydrated by the
    // effect below. Seeding from an absent post-level save list always read false.
    saved: false,
    pinned: !!safePost.pinned,
    archived: safePost.archived === true,
    commentsEnabled:
      safePost.enableComments !== false &&
      safePost.commentsEnabled !== false &&
      safePost.allowComments !== false &&
      safePost.engagementControls?.enableComments !== false &&
      safePost.engagementControls?.commentMode !== 'off',
    followState: null,
    followRequested: false,
  });

  // Modals
  const [modal, setModal] = useState(null);
  const [reportReason, setReportReason] = useState('');
  const [coinBalance, setCoinBalance] = useState(null);
  const [safetyExpanded, setSafetyExpanded] = useState(false);
  const deleteTimerRef = useRef(null);
  const { dialogRef, handleKeyDown } = useDialogA11y({ open: isOpen, onClose });
  const modalRef = useRef(null);
  const dragControls = useDragControls();
  const abortControllerRef = useRef(null);
  const analyticsQueueRef = useRef([]);
  const analyticsTimerRef = useRef(null);

  const isDark = resolvedTheme === 'dark';
  const hasMedia = !!(safePost.media && safePost.media.length > 0);
  const mediaUrl = hasMedia ? safePost.media[0].url : null;
  const mediaType = safePost.type || (safePost.media?.[0]?.type);
  const isVideoPost = useMemo(() => {
    const normalizedType = String(safePost.type || '').toLowerCase();
    return (
      ['video', 'reel', 'spark'].includes(normalizedType) ||
      Boolean(safePost.isReel || safePost.isSpark || (safePost.canonicalPostId && (safePost.videoUrl || safePost.videoURL)))
    );
  }, [safePost.type, safePost.isReel, safePost.isSpark, safePost.canonicalPostId, safePost.videoUrl, safePost.videoURL]);
  const postUrl = useMemo(() => {
    try {
      return getPostUrl(safePost.id, {
        isVideo: isVideoPost,
        canonicalPostId: safePost.canonicalPostId,
      });
    } catch {
      return '';
    }
  }, [safePost.id, isVideoPost, safePost.canonicalPostId]);

  const prefersReducedMotion = useRef(
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const animationProps = prefersReducedMotion.current
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } }
    : { initial: { y: 80, scale: 0.96, opacity: 0 }, animate: { y: 0, scale: 1, opacity: 1 }, exit: { y: 80, scale: 0.96, opacity: 0 }, transition: { type: "spring", stiffness: 260, damping: 22 } };

  useEffect(() => {
    const handleResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const checkRateLimit = useCallback((actionId, cooldownMs = 2000) => {
    const map = actionLastCallRef.current;
    const last = map.get(actionId) || 0;
    if (Date.now() - last < cooldownMs) return false;
    map.set(actionId, Date.now());
    return true;
  }, []);

  const getNextVersion = useCallback((actionId) => {
    const current = actionVersionRef.current.get(actionId) || 0;
    const next = current + 1;
    actionVersionRef.current.set(actionId, next);
    return next;
  }, []);

  const isValidVersion = useCallback((actionId, version) => {
    return actionVersionRef.current.get(actionId) === version;
  }, []);

  const clearDeleteTimer = useCallback(() => {
    if (deleteTimerRef.current) {
      clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
  }, []);

  // Fetch author metadata
  useEffect(() => {
    if (!ownerId) return;
    const cached = authorMetaCache.get(ownerId);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      setAuthorMeta(cached.data);
      return;
    }
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    (async () => {
      try {
        const [position, profile] = await Promise.all([
          getUserPosition(ownerId),
          userService.getUserProfile(ownerId),
        ]);
        if (controller.signal.aborted || !mountedRef.current) return;
        // A derived "score" from follower count is a fabricated metric; only a
        // real creatorScore is shown, else the row stays hidden.
        const score = typeof profile?.creatorScore === 'number' ? profile.creatorScore : null;
        const data = {
          position,
          followerCount: profile?.followerCount ?? safePost.followerCount ?? null,
          isCreator: profile?.isCreator || safePost.isCreator || false,
          isVerified: Boolean(profile?.isVerified),
          creatorScore: score,
          loading: false,
        };
        authorMetaCache.set(ownerId, { data, timestamp: Date.now() });
        if (mountedRef.current) setAuthorMeta(data);
      } catch {
        if (controller.signal.aborted || !mountedRef.current) return;
        setAuthorMeta(prev => ({ ...prev, loading: false }));
      }
    })();
    return () => controller.abort();
  }, [ownerId, safePost.followerCount, safePost.isCreator]);

  // Follow state – refresh on drawer open
  useEffect(() => {
    if (!isOpen || !currentUser || isAuthor) return;
    let cancelled = false;
    const fetchFollow = async () => {
      try {
        const res = await userService.getFollowStatus(currentUser.uid, ownerId);
        if (!cancelled && mountedRef.current) {
          // A private target yields a pending request, not a follow: reconcile
          // both so the row offers "Cancel request" instead of a no-op Follow.
          dispatchUI({ type: 'SET_FOLLOW_STATE', payload: Boolean(res?.isFollowing) });
          dispatchUI({ type: 'SET_FOLLOW_REQUESTED', payload: res?.requestStatus === 'pending' });
        }
      } catch {
        if (!cancelled && mountedRef.current) {
          dispatchUI({ type: 'SET_FOLLOW_STATE', payload: false });
          dispatchUI({ type: 'SET_FOLLOW_REQUESTED', payload: false });
        }
      }
    };
    fetchFollow();
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail || detail.targetUserId !== ownerId || !detail.followState) return;
      if (detail.actorUserId && detail.actorUserId !== currentUser.uid) return;
      dispatchUI({ type: 'SET_FOLLOW_STATE', payload: detail.followState === 'following' });
      dispatchUI({ type: 'SET_FOLLOW_REQUESTED', payload: detail.followState === 'requested' });
    };
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
    };
  }, [isOpen, currentUser, ownerId, isAuthor]);

  // Saved state – refresh on drawer open from the viewer's own saved_posts doc.
  useEffect(() => {
    if (!isOpen || !currentUser?.uid || !safePost.id) return undefined;
    let cancelled = false;
    firestoreService.getPostViewerState?.(safePost.id, currentUser.uid)
      .then((state) => {
        if (!cancelled && mountedRef.current && state && state.resolved !== false) {
          dispatchUI({ type: 'SET_SAVED', payload: Boolean(state.saved) });
        }
      })
      .catch(() => { /* ignore transient saved-state lookup failure */ });
    return () => { cancelled = true; };
  }, [isOpen, currentUser?.uid, safePost.id]);

  // Coin balance for modals
  useEffect(() => {
    if (currentUser && (modal === 'tip' || modal === 'gift' || modal === 'boost')) {
      getBalance(currentUser.uid).then(setCoinBalance).catch(() => setCoinBalance(null));
    }
  }, [modal, currentUser]);

  // Cleanup delete timer on close
  useEffect(() => { if (!isOpen) clearDeleteTimer(); }, [isOpen, clearDeleteTimer]);

  // Analytics batching
  const flushAnalytics = useCallback(() => {
    if (analyticsQueueRef.current.length > 0) {
      onAnalytics?.('batch', { events: analyticsQueueRef.current });
      analyticsQueueRef.current = [];
    }
  }, [onAnalytics]);

  const debouncedAnalytics = useCallback((event, data) => {
    analyticsQueueRef.current.push({ event, data, timestamp: Date.now() });
    if (analyticsTimerRef.current) clearTimeout(analyticsTimerRef.current);
    analyticsTimerRef.current = setTimeout(() => flushAnalytics(), 3000);
  }, [flushAnalytics]);

  useEffect(() => {
    return () => {
      if (analyticsTimerRef.current) clearTimeout(analyticsTimerRef.current);
      flushAnalytics();
    };
  }, [flushAnalytics]);

  const requireAuth = (fn) => (...args) => {
    if (!currentUser) { toast.error('Please sign in'); return; }
    fn(...args);
  };

  const openModal = useCallback((modalName) => {
    setModal(modalName);
    setTimeout(() => modalRef.current?.querySelector('button')?.focus(), 100);
  }, []);

  const closeModal = useCallback(() => {
    setModal(null);
    setTimeout(() => dialogRef.current?.querySelector('button')?.focus(), 100);
  }, [dialogRef]);

  const allowShare = safePost.engagementControls?.enableShares !== false && safePost.allowSharing !== false;
  const allowSave = safePost.engagementControls?.enableSaves !== false;
  const allowDownload = isAuthor || (safePost.distributionSettings?.allowDownloads !== false && safePost.allowDownload !== false);
  const allowGifts =
    safePost.enableGifts !== false &&
    safePost.engagementControls?.enableGifts !== false &&
    safePost.creatorPrograms?.enableGiftsForPost !== false;

  const handleShare = requireAuth(async () => {
    if (!checkRateLimit('share')) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'share' });
    try {
      if (!postUrl) throw new Error('This post does not have a shareable link yet.');
      const result = await shareUrl(postUrl, { title: safePost.content?.slice(0, 100) || 'Arvdoul post' });
      const shared = result.shared || result.copied;
      if (result.copied) toast.success('Link copied!');
      if (shared && safePost.id) {
        const res = await callWithRetry(() =>
          firestoreService.sharePost(safePost.id, currentUser.uid, { channel: result.shared ? 'native' : 'copy' })
        ).catch((e) => {
          __log.warn('[PostOptions] share not recorded', e?.message);
          return null;
        });
        if (res?.counted === true) {
          const nextShares = (safePost.stats?.shares ?? 0) + 1;
          const nextStats = {
            ...(safePost.stats || {}),
            shares: nextShares,
          };
          countersManager.seedCachedCounts({ docPath: `posts/${safePost.id}`, stats: { shares: nextShares } });
          patchWarmFeedPost(currentUser.uid, safePost.id, (p) => ({
            ...p,
            stats: { ...(p.stats || {}), shares: nextShares },
          }));
          onPostUpdated?.(safePost.id, { stats: nextStats });
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
              detail: {
                type: 'shared',
                postId: safePost.id,
                counted: true,
                stats: nextStats,
              },
            }));
          }
        }
        debouncedAnalytics('post_option_click', { action: 'share', postId: safePost.id });
      }
    } catch (err) {
      if (err.name !== 'AbortError') toast.error('Share cancelled or failed');
    } finally {
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
    }
  });

  const handleSaveToggle = requireAuth(async () => {
    if (uiState.saving) return;
    if (!checkRateLimit('save')) return;
    const version = getNextVersion('save');
    dispatchUI({ type: 'SET_SAVING', payload: true });
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'save' });
    const newSaved = !uiState.saved;
    dispatchUI({ type: 'SET_SAVED', payload: newSaved });
    if (!navigator.onLine) {
      await addToOfflineQueue(newSaved ? 'save' : 'unsave', { postId: safePost.id, userId: currentUser.uid });
      toast.info('Saved offline');
      dispatchUI({ type: 'SET_SAVING', payload: false });
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
      return; // keep drawer open
    }
    try {
      if (newSaved) await callWithRetry(() => firestoreService.savePost(safePost.id, currentUser.uid));
      else await callWithRetry(() => firestoreService.unsavePost(safePost.id, currentUser.uid));
      if (!isValidVersion('save', version) || !mountedRef.current) return;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
          detail: {
            type: newSaved ? 'saved' : 'unsaved',
            postId: safePost.id,
            viewerId: currentUser.uid,
          },
        }));
      }
      toast.success(newSaved ? 'Saved' : 'Removed');
      debouncedAnalytics('post_option_click', { action: newSaved ? 'save' : 'unsave', postId: safePost.id });
    } catch (err) {
      if (!isValidVersion('save', version) || !mountedRef.current) return;
      dispatchUI({ type: 'SET_SAVED', payload: !newSaved });
      toast.error('Action failed');
    } finally {
      dispatchUI({ type: 'SET_SAVING', payload: false });
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
      // keep drawer open
    }
  });

  const handleCopyLink = useCallback(async () => {
    if (!checkRateLimit('copy')) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'copy' });
    try {
      if (!postUrl) throw new Error('This post does not have a shareable link yet.');
      await copyToClipboard(postUrl);
      toast.success('Link copied!');
      if (currentUser?.uid && safePost.id && allowShare && !firestoreService.hasUserSharedPost?.(safePost.id, currentUser.uid)) {
        const res = await callWithRetry(() =>
          firestoreService.sharePost(safePost.id, currentUser.uid, { channel: 'copy' })
        ).catch((e) => {
          __log.warn('[PostOptions] copy share not recorded', e?.message);
          return null;
        });
        if (res?.counted === true) {
          const nextShares = (safePost.stats?.shares ?? 0) + 1;
          const nextStats = {
            ...(safePost.stats || {}),
            shares: nextShares,
          };
          countersManager.seedCachedCounts({ docPath: `posts/${safePost.id}`, stats: { shares: nextShares } });
          patchWarmFeedPost(currentUser.uid, safePost.id, (p) => ({
            ...p,
            stats: { ...(p.stats || {}), shares: nextShares },
          }));
          onPostUpdated?.(safePost.id, { stats: nextStats });
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
              detail: {
                type: 'shared',
                postId: safePost.id,
                counted: true,
                stats: nextStats,
              },
            }));
          }
        }
      }
    } catch (err) {
      __log.warn('[PostOptions] copy link failed', { error: err?.message });
      toast.error('Could not copy the link. Please try again.');
    } finally {
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
    }
  }, [checkRateLimit, postUrl, currentUser?.uid, safePost.id, safePost.stats, allowShare, onPostUpdated]);

  const handleEdit = requireAuth(() => {
    if (!checkRateLimit('edit')) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'edit' });
    navigate(`/edit/${safePost.id}`);
    onClose(); // navigate away
  });

  const handleDelete = requireAuth(async () => {
    if (deleteTimerRef.current) return;
    if (!checkRateLimit('delete', 3000)) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'delete' });
    try {
      await callWithRetry(() => firestoreService.deletePost(safePost.id, currentUser.uid));
      if (!mountedRef.current) return;
      onPostRemoved?.(safePost.id, { reason: 'delete' });
      toast.success('Post hidden (undo 10s) – tap Undo', {
        duration: 10000,
        action: {
          label: 'Undo',
          onClick: () => {
            clearDeleteTimer();
            firestoreService.restorePost(safePost.id, currentUser.uid)
              .then(() => {
                onPostRestored?.(safePost);
                if (mountedRef.current) toast.success('Restored');
              });
            closeModal();
          },
        },
      });
      deleteTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          onPostDeleted?.(safePost.id);
          onClose();
        }
      }, 10000);
      debouncedAnalytics('post_option_click', { action: 'delete', postId: safePost.id });
    } catch { toast.error('Delete failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const handleReport = requireAuth(async () => {
    if (!reportReason) { toast.error('Select a reason'); return; }
    if (!checkRateLimit('report', 5000)) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'report' });
    try {
      await callWithRetry(() => callFunction(FUNCTIONS.REPORT_POST, { postId: safePost.id, reason: reportReason }));
      if (!mountedRef.current) return;
      toast.success('Report submitted');
      debouncedAnalytics('post_option_click', { action: 'report', postId: safePost.id, reason: reportReason });
      setReportReason('');
    } catch { toast.error('Report failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const handleBlock = requireAuth(async () => {
    if (!checkRateLimit('block', 3000)) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'block' });
    try {
      await callWithRetry(() => userService.blockUser(currentUser.uid, ownerId));
      if (!mountedRef.current) return;
      onPostRemoved?.(safePost.id, { authorId: ownerId, reason: 'block' });
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', {
        detail: { actorId: currentUser.uid, targetId: ownerId, authorId: ownerId, action: 'block' },
      }));
      toast.success(`Blocked @${safePost.authorUsername || 'user'}`);
      debouncedAnalytics('post_option_click', { action: 'block', postId: safePost.id, targetId: ownerId });
      onClose();
    } catch { toast.error('Block failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const handleMute = requireAuth(async () => {
    if (!checkRateLimit('mute', 2000)) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'mute' });
    try {
      await callWithRetry(() => userService.muteUser(currentUser.uid, ownerId));
      if (!mountedRef.current) return;
      onPostRemoved?.(safePost.id, { authorId: ownerId, reason: 'mute' });
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', {
        detail: { actorId: currentUser.uid, targetId: ownerId, authorId: ownerId, action: 'mute' },
      }));
      toast.success(`Muted @${safePost.authorUsername || 'user'}`);
      debouncedAnalytics('post_option_click', { action: 'mute', postId: safePost.id, targetId: ownerId });
      onClose();
    } catch { toast.error('Mute failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const handleHide = requireAuth(async () => {
    if (!checkRateLimit('hide')) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'hide' });
    try {
      await callWithRetry(() => feedService.demotePost(currentUser.uid, safePost.id, 'hide'));
      if (!mountedRef.current) return;
      onPostRemoved?.(safePost.id, { reason: 'hide' });
      window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', { detail: { type: 'hidden', postId: safePost.id } }));
      toast.success('Post hidden');
      debouncedAnalytics('post_option_click', { action: 'hide', postId: safePost.id });
      onClose();
    } catch { toast.error('Hide failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); }
  });

  const handleNotInterested = requireAuth(async () => {
    if (!checkRateLimit('not_interested')) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'not_interested' });
    try {
      await callWithRetry(() => feedService.demotePost(currentUser.uid, safePost.id, 'not_interested'));
      if (!mountedRef.current) return;
      onPostRemoved?.(safePost.id, { reason: 'not_interested' });
      window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', { detail: { type: 'hidden', postId: safePost.id } }));
      toast.success("We'll show fewer posts like this");
      debouncedAnalytics('post_option_click', { action: 'not_interested', postId: safePost.id });
      onClose();
    } catch { toast.error('Action failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); }
  });

  const handlePinToggle = requireAuth(async () => {
    if (!isAuthor) return;
    if (uiState.pinning) return;
    if (!checkRateLimit('pin')) return;
    const version = getNextVersion('pin');
    dispatchUI({ type: 'SET_PINNING', payload: true });
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'pin' });
    const newPinned = !uiState.pinned;
    dispatchUI({ type: 'SET_PINNED', payload: newPinned });
    try {
      await callWithRetry(() => firestoreService.updatePost(safePost.id, { pinned: newPinned }));
      if (!isValidVersion('pin', version) || !mountedRef.current) return;
      onPostUpdated?.(safePost.id, { pinned: newPinned });
      toast.success(newPinned ? 'Pinned' : 'Unpinned');
      debouncedAnalytics('post_option_click', { action: newPinned ? 'pin' : 'unpin', postId: safePost.id });
    } catch (err) {
      if (!isValidVersion('pin', version) || !mountedRef.current) return;
      dispatchUI({ type: 'SET_PINNED', payload: !newPinned });
      toast.error('Pin failed');
    } finally {
      dispatchUI({ type: 'SET_PINNING', payload: false });
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
    }
  });

  const handleArchiveToggle = requireAuth(async () => {
    if (!isAuthor) return;
    if (uiState.archiving) return;
    if (!checkRateLimit('archive')) return;
    const version = getNextVersion('archive');
    dispatchUI({ type: 'SET_ARCHIVING', payload: true });
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'archive' });
    const newArchived = !uiState.archived;
    dispatchUI({ type: 'SET_ARCHIVED', payload: newArchived });
    try {
      await callWithRetry(() => firestoreService.updatePost(safePost.id, { archived: newArchived }));
      if (!isValidVersion('archive', version) || !mountedRef.current) return;
      onPostUpdated?.(safePost.id, { archived: newArchived });
      toast.success(newArchived ? 'Archived' : 'Restored');
      debouncedAnalytics('post_option_click', { action: newArchived ? 'archive' : 'unarchive', postId: safePost.id });
    } catch (err) {
      if (!isValidVersion('archive', version) || !mountedRef.current) return;
      dispatchUI({ type: 'SET_ARCHIVED', payload: !newArchived });
      toast.error('Action failed');
    } finally {
      dispatchUI({ type: 'SET_ARCHIVING', payload: false });
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
    }
  });

  const handleCommentsToggle = requireAuth(async () => {
    if (!isAuthor) return;
    if (uiState.commentsToggling) return;
    if (!checkRateLimit('comments')) return;
    const version = getNextVersion('comments');
    dispatchUI({ type: 'SET_COMMENTS_TOGGLING', payload: true });
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'comments' });
    const newState = !uiState.commentsEnabled;
    dispatchUI({ type: 'SET_COMMENTS_ENABLED', payload: newState });
    try {
      await callWithRetry(() =>
        firestoreService.updatePost(safePost.id, {
          commentsEnabled: newState,
          enableComments: newState,
          allowComments: newState,
          'engagementControls.enableComments': newState,
          'engagementControls.commentMode': newState ? 'everyone' : 'off',
        })
      );
      if (!isValidVersion('comments', version) || !mountedRef.current) return;
      onPostUpdated?.(safePost.id, {
        commentsEnabled: newState,
        enableComments: newState,
        allowComments: newState,
        engagementControls: {
          ...(safePost.engagementControls || {}),
          enableComments: newState,
          commentMode: newState ? 'everyone' : 'off',
        },
      });
      toast.success(newState ? 'Comments on' : 'Comments off');
      debouncedAnalytics('post_option_click', { action: newState ? 'enable_comments' : 'disable_comments', postId: safePost.id });
    } catch (err) {
      if (!isValidVersion('comments', version) || !mountedRef.current) return;
      dispatchUI({ type: 'SET_COMMENTS_ENABLED', payload: !newState });
      toast.error('Action failed');
    } finally {
      dispatchUI({ type: 'SET_COMMENTS_TOGGLING', payload: false });
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
    }
  });

  const handleDownload = requireAuth(async () => {
    if (!hasMedia) { toast.info('No media'); return; }
    if (!checkRateLimit('download', 2000)) return;
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'download' });
    try {
      let url = mediaUrl, filename = `arvdoul_${safePost.id}.`, maxSize = 50;
      if (mediaType === 'video') {
        if (safePost.muxPlaybackId) {
          const data = await callWithRetry(() => callFunction(FUNCTIONS.GET_MUX_PLAYBACK_URL, {
            playbackId: safePost.muxPlaybackId,
            videoId: safePost.id,
            postId: safePost.id,
            watermarked: true,
            download: true,
          }));
          url = data?.url;
        } else if (safePost.downloadUrl && !isHlsPlaylistUrl(safePost.downloadUrl)) {
          url = safePost.downloadUrl;
        } else if (mediaUrl && !isHlsPlaylistUrl(mediaUrl)) {
          url = mediaUrl;
        } else {
          toast.error('No downloadable video source');
          return;
        }
        filename += 'mp4'; maxSize = 250;
      } else if (mediaType === 'audio') filename += 'mp3';
      else filename += 'jpg';
      await downloadMediaFile(url, filename, { maxSizeMB: maxSize });
      toast.success('Saved to your downloads');
      debouncedAnalytics('post_option_click', { action: 'download', postId: safePost.id });
    } catch (err) {
      toast.error(err?.message || 'Download failed');
    }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); }
  });

  const handleTip = requireAuth(async (amount) => {
    if (!checkRateLimit('tip', 5000)) return;
    const version = getNextVersion('tip');
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'tip' });
    try {
      const idempotencyKey = newIdempotencyKey();
      const result = await creatorEarningsService.sendTip({
        recipientUid: ownerId,
        amount,
        contextType: 'post',
        contextId: safePost.id,
        idempotencyKey,
      });
      if (!isValidVersion('tip', version) || !mountedRef.current) return;
      if (result.success) { toast.success(`Tipped ${amount} coins`); debouncedAnalytics('post_option_click', { action: 'tip', postId: safePost.id, amount }); }
      else toast.error(result.error || 'Tip failed');
    } catch { toast.error('Tip failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const getGiftValue = (giftType) => {
    const value = GIFT_VALUES[giftType];
    return typeof value === 'number' ? value : null;
  };

  const handleSendGift = requireAuth(async (giftType) => {
    if (!checkRateLimit('gift', 5000)) return;
    const value = getGiftValue(giftType);
    const version = getNextVersion('gift');
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'gift' });
    try {
      const idempotencyKey = newIdempotencyKey();
      const result = await callWithRetry(() =>
        sendGift(currentUser.uid, safePost.id, giftType, idempotencyKey)
      );
      if (!isValidVersion('gift', version) || !mountedRef.current) return;
      if (result.success) {
        const nextStats = {
          ...(safePost.stats || {}),
          gifts: (safePost.stats?.gifts ?? 0) + 1,
        };
        onPostUpdated?.(safePost.id, { stats: nextStats });
        feedService.clearUserCache?.(currentUser.uid);
        window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', { detail: { postId: safePost.id, action: 'gift', stats: nextStats } }));
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: currentUser.uid } }));
        toast.success(`Sent ${giftType}${value != null ? ` (${value} coins)` : ''}`);
        debouncedAnalytics('post_option_click', { action: 'gift', postId: safePost.id, giftType, value });
      }
      else toast.error(result.error || 'Gift failed');
    } catch { toast.error('Gift failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const handleBoost = requireAuth(async (days = 1) => {
    if (!isAuthor) { toast.error('Only author can boost'); return; }
    if (!checkRateLimit('boost', 10000)) return;
    const version = getNextVersion('boost');
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'boost' });
    try {
      const idempotencyKey = newIdempotencyKey();
      const result = await callWithRetry(() =>
        boostPost(currentUser.uid, safePost.id, days, idempotencyKey)
      );
      if (!isValidVersion('boost', version) || !mountedRef.current) return;
      if (result.success) {
        const boostExpiresAt = result.boostData?.expiresAt || result.expiresAt || new Date(Date.now() + Number(days) * 86400000).toISOString();
        onPostUpdated?.(safePost.id, { isBoosted: true, boostExpiresAt });
        feedService.clearUserCache?.(currentUser.uid);
        window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', { detail: { postId: safePost.id, action: 'boost', isBoosted: true, boostExpiresAt } }));
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: currentUser.uid } }));
        toast.success(`Boosted ${days} day(s)`);
        debouncedAnalytics('post_option_click', { action: 'boost', postId: safePost.id, days });
      }
      else toast.error(result.error || 'Boost failed');
    } catch { toast.error('Boost failed'); }
    finally { dispatchUI({ type: 'SET_LOADING_ACTION', payload: null }); closeModal(); }
  });

  const handleAnalytics = requireAuth(() => {
    if (!isAuthor) { toast.error('Only author'); return; }
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'analytics' });
    navigate(`/post/${safePost.id}/analytics`);
    onClose();
  });

  const handleFollowToggle = requireAuth(async () => {
    if (uiState.followLoading) return;
    if (!checkRateLimit('follow', 600)) return;
    const version = getNextVersion('follow');
    dispatchUI({ type: 'SET_FOLLOW_LOADING', payload: true });
    dispatchUI({ type: 'SET_LOADING_ACTION', payload: 'follow' });

    const wasRequested = uiState.followRequested;
    const prevFollowState = Boolean(uiState.followState);
    if (wasRequested) {
      dispatchUI({ type: 'SET_FOLLOW_REQUESTED', payload: false });
      try {
        const cancelRes = await userService.cancelFollowRequest(currentUser.uid, ownerId);
        if (!isValidVersion('follow', version) || !mountedRef.current) return;
        if (cancelRes && cancelRes.success === false) throw new Error(cancelRes.error || 'Action failed');
        window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
          detail: { actorUserId: currentUser.uid, targetUserId: ownerId, followState: 'none' },
        }));
        toast.success(cancelRes?.queued ? 'Cancellation queued — will sync when online' : 'Follow request withdrawn');
        debouncedAnalytics('post_option_click', { action: 'cancel_follow_request', postId: safePost.id });
      } catch {
        if (!isValidVersion('follow', version) || !mountedRef.current) return;
        dispatchUI({ type: 'SET_FOLLOW_REQUESTED', payload: true });
        toast.error('Action failed');
      } finally {
        dispatchUI({ type: 'SET_FOLLOW_LOADING', payload: false });
        dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
      }
      return;
    }

    const newState = !prevFollowState;
    dispatchUI({ type: 'SET_FOLLOW_STATE', payload: newState });
    try {
      if (newState) {
        const res = await userService.followUser(currentUser.uid, ownerId);
        if (!isValidVersion('follow', version) || !mountedRef.current) return;
        if (res && res.success === false) throw new Error(res.error || 'Action failed');
        if (res?.requested || res?.requestStatus === 'pending') {
          dispatchUI({ type: 'SET_FOLLOW_STATE', payload: false });
          dispatchUI({ type: 'SET_FOLLOW_REQUESTED', payload: true });
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: currentUser.uid, targetUserId: ownerId, followState: 'requested' },
          }));
          toast.success(res?.queued ? 'Follow request queued — will sync when online' : 'Follow request sent');
        } else {
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: currentUser.uid, targetUserId: ownerId, followState: 'following' },
          }));
          toast.success(res?.queued ? 'Follow queued — will sync when online' : `Following @${safePost.authorUsername || 'user'}`);
        }
        debouncedAnalytics('post_option_click', { action: 'follow', postId: safePost.id });
      } else {
        const res = await userService.unfollowUser(currentUser.uid, ownerId);
        if (!isValidVersion('follow', version) || !mountedRef.current) return;
        if (res && res.success === false) throw new Error(res.error || 'Action failed');
        window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
          detail: { actorUserId: currentUser.uid, targetUserId: ownerId, followState: 'none' },
        }));
        toast.success(res?.queued ? 'Unfollow queued — will sync when online' : `Unfollowed @${safePost.authorUsername || 'user'}`);
        debouncedAnalytics('post_option_click', { action: 'unfollow', postId: safePost.id });
      }
    } catch (err) {
      if (!isValidVersion('follow', version) || !mountedRef.current) return;
      dispatchUI({ type: 'SET_FOLLOW_STATE', payload: prevFollowState });
      toast.error(err?.message && /blocked|cannot/i.test(err.message) ? err.message : 'Action failed');
    } finally {
      dispatchUI({ type: 'SET_FOLLOW_LOADING', payload: false });
      dispatchUI({ type: 'SET_LOADING_ACTION', payload: null });
    }
  });

  const primaryRow = useMemo(() => [
    ...(allowShare ? [{ id: 'share', icon: Share2, label: 'Share', onClick: handleShare, primary: true, wide: true }] : []),
    ...(allowSave ? [{ id: 'save', icon: uiState.saved ? BookmarkCheck : Bookmark, label: uiState.saved ? 'Saved' : 'Save', onClick: handleSaveToggle, disabled: uiState.saving, primary: true, wide: true }] : []),
  ], [allowShare, allowSave, uiState.saved, uiState.saving, handleShare, handleSaveToggle]);

  const secondaryRow = useMemo(() => [
    ...(allowShare ? [{ id: 'copy', icon: Copy, label: 'Copy link', onClick: handleCopyLink, secondary: true }] : []),
    ...(!isAuthor ? [{
      id: 'follow',
      icon: uiState.followState ? UserMinus : UserPlus,
      label: uiState.followState ? 'Unfollow' : (uiState.followRequested ? 'Cancel request' : 'Follow'),
      onClick: handleFollowToggle,
      disabled: uiState.followLoading,
      primary: true,
    }] : []),
  ], [allowShare, isAuthor, uiState.followState, uiState.followRequested, uiState.followLoading, handleCopyLink, handleFollowToggle]);

  const tertiaryRow = useMemo(() => [
    ...(!isAuthor ? [{ id: 'tip', icon: Coins, label: 'Tip', onClick: () => openModal('tip'), primary: true }] : []),
    ...(!isAuthor && allowGifts ? [{ id: 'gift', icon: Gift, label: 'Gift', onClick: () => openModal('gift'), primary: true }] : []),
    ...(isAuthor ? [{ id: 'boost', icon: Zap, label: 'Boost', onClick: () => openModal('boost'), primary: true }] : []), // FIXED: only for author
    ...(hasMedia && currentUser && allowDownload ? [{ id: 'download', icon: Download, label: 'Download', onClick: handleDownload, secondary: true }] : []),
  ], [isAuthor, allowGifts, allowDownload, hasMedia, currentUser, handleDownload, openModal]);

  const handleOpenAdsCenter = requireAuth(() => {
    if (!isAuthor) { toast.error('Only author'); return; }
    navigate(`/ads/create?postId=${encodeURIComponent(safePost.id)}`);
    onClose();
  });

  const handleOpenPartnershipAuth = requireAuth(() => {
    if (!isAuthor) { toast.error('Only author'); return; }
    navigate(`/collaboration?tab=partnerships&postId=${encodeURIComponent(safePost.id)}`);
    onClose();
  });

  const creatorRow = useMemo(() => isAuthor ? [
    { id: 'edit', icon: Edit, label: 'Edit', onClick: handleEdit, secondary: true },
    { id: 'pin', icon: Pin, label: uiState.pinned ? 'Unpin' : 'Pin', onClick: handlePinToggle, disabled: uiState.pinning, secondary: true },
    { id: 'archive', icon: Archive, label: uiState.archived ? 'Restore' : 'Archive', onClick: handleArchiveToggle, disabled: uiState.archiving, secondary: true },
    { id: 'comments', icon: MessageSquareOff, label: uiState.commentsEnabled ? 'Off comments' : 'On comments', onClick: handleCommentsToggle, disabled: uiState.commentsToggling, secondary: true },
    { id: 'analytics', icon: BarChart2, label: 'Analytics', onClick: handleAnalytics, secondary: true },
    { id: 'promote_ads', icon: TrendingUp, label: 'Ads Center', onClick: handleOpenAdsCenter, secondary: true },
    { id: 'brand_collab', icon: Handshake, label: 'Brand Auth', onClick: handleOpenPartnershipAuth, secondary: true },
  ] : [], [isAuthor, uiState.pinned, uiState.pinning, uiState.archived, uiState.archiving, uiState.commentsEnabled, uiState.commentsToggling, handleEdit, handlePinToggle, handleArchiveToggle, handleCommentsToggle, handleAnalytics, handleOpenAdsCenter, handleOpenPartnershipAuth]);

  const safetyActions = useMemo(() => {
    const actions = [];
    if (!isAuthor) actions.push({ id: 'hide', icon: EyeOff, label: 'Hide post', onClick: handleHide, secondary: true });
    if (!isAuthor) actions.push({ id: 'not_interested', icon: ThumbsDown, label: 'Not interested', onClick: handleNotInterested, secondary: true });
    if (!isAuthor) actions.push({ id: 'mute', icon: VolumeX, label: 'Mute', onClick: () => openModal('mute'), secondary: true });
    if (!isAuthor) actions.push({ id: 'block', icon: Ban, label: 'Block', onClick: () => openModal('block'), danger: true });
    if (!isAuthor) actions.push({ id: 'report', icon: Flag, label: 'Report', onClick: () => openModal('report'), danger: true });
    if (isAuthor) actions.push({ id: 'delete', icon: Trash2, label: 'Delete', onClick: () => openModal('delete'), danger: true });
    return actions;
  }, [isAuthor, openModal, handleHide, handleNotInterested]);

  return (
    <AnimatePresence>
      {isOpen && post && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 arv-media-overlay z-[90]"
          />
          <motion.div
            ref={dialogRef}
            onKeyDown={handleKeyDown}
            tabIndex={-1}
            drag={!isDesktop ? "y" : false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={0.2}
            dragControls={dragControls}
            onDragEnd={(_, info) => { if (info.offset.y > 100) onClose(); }}
            {...animationProps}
            className={cn(
              isDesktop
                ? 'fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[92vw] max-w-5xl rounded-3xl'
                : 'fixed bottom-0 left-0 right-0 rounded-t-3xl',
              'arv-glass-f z-[91] overflow-visible', // overflow-visible to avoid clipping shadows
              isDark ? 'text-onmedia' : 'text-arv-ink'
            )}
            style={{ boxShadow: shadows.strong }}
            role="dialog" aria-modal="true" aria-label="Post options"
          >
            {/* Drag handle (mobile) */}
            {!isDesktop && (
              <div
                className="flex justify-center pt-3 pb-1 touch-none cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  dragControls.start(e);
                  e.preventDefault();
                }}
              >
                <div className="w-12 h-1.5 rounded-full" style={{ background: BRAND_GRADIENT }} />
              </div>
            )}

            {/* Header */}
            <div className="px-5 pt-5 pb-3 border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10">
              <div className="flex items-center gap-4">
                <button type="button" onClick={() => navigate(`/profile/${ownerId}`)} aria-label={`Visit ${safePost.authorName || 'author'}'s profile`} className="flex-shrink-0">
                  <LazyImage
                    src={userService.getAvatarUrl(ownerId, safePost.authorName, safePost.authorPhoto)}
                    alt={`${safePost.authorName || 'Author'}'s avatar`}
                    className="w-16 h-16 rounded-full object-cover ring-2 ring-arvdoul-purple/45 shadow-lg"
                  />
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-bold text-lg text-arv-ink dark:text-onmedia">{safePost.authorName}</h3>
                    {authorMeta.isVerified && <CheckCircle className="w-5 h-5 text-[var(--arv-info)]" aria-label="Verified" />}
                    {authorMeta.isCreator && <Sparkles className="w-5 h-5 text-[var(--arv-warning)]" aria-label="Creator" />}
                    {authorMeta.position && !authorMeta.loading && (
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full text-onmedia shadow-sm" style={{ background: BRAND_GRADIENT }}>
                        {authorMeta.position.title} {authorMeta.position.emoji}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-sm mt-1 text-arv-ink-secondary dark:text-arv-ink-secondary">
                    <span>@{safePost.authorUsername}</span>
                    <span>•</span>
                    <span className="flex items-center gap-1 tabular-nums"><Users className="w-4 h-4" aria-label="Followers" /> {authorMeta.followerCount == null ? '—' : authorMeta.followerCount.toLocaleString()}</span>
                  </div>
                  {authorMeta.isCreator && authorMeta.creatorScore > 0 && (
                    <div className="mt-2 flex items-center gap-2">
                      <div className="h-1.5 flex-1 bg-arv-surface-secondary dark:bg-[var(--arv-bg-dark-glass)] rounded-full overflow-hidden">
                        <div className="h-full rounded-full" style={{ width: `${Math.min(100, authorMeta.creatorScore)}%`, background: BRAND_GRADIENT }} />
                      </div>
                      <span className="text-xs font-semibold text-arvdoul-purple dark:text-arvdoul-glow-magenta tabular-nums">Creator Score {authorMeta.creatorScore}</span>
                    </div>
                  )}
                </div>
                <button type="button" onClick={onClose} className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors" aria-label="Close">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Actions – overflow-y-auto with visible overflow to show shadows */}
            <div className="p-5 overflow-y-auto max-h-[70vh] space-y-6">
              {/* Primary row */}
              <motion.div
                initial={prefersReducedMotion.current ? { opacity: 0 } : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.05 }}
                className="grid grid-cols-2 gap-4"
              >
                {primaryRow.map(act => (
                  <motion.button
                    type="button"
                    key={act.id}
                    onClick={act.onClick}
                    disabled={act.disabled || uiState.loadingAction === act.id}
                    whileTap={!prefersReducedMotion.current ? { scale: 0.97 } : {}}
                    className={cn(
                      'flex items-center justify-center gap-3 py-4 rounded-2xl transition-all',
                      act.primary
                        ? 'bg-arvdoul-gradient text-onmedia hover:opacity-95'
                        : 'bg-white/80 dark:bg-white/5 text-arv-ink dark:text-arv-ink border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10',
                      (act.disabled || uiState.loadingAction === act.id) && 'opacity-50 cursor-wait'
                    )}
                    style={{ boxShadow: shadows.card, transition: 'box-shadow 0.2s, transform 0.1s' }}
                    onMouseEnter={(e) => e.currentTarget.style.boxShadow = shadows.hover}
                    onMouseLeave={(e) => e.currentTarget.style.boxShadow = shadows.card}
                    aria-label={act.label}
                  >
                    {uiState.loadingAction === act.id ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <>
                        <act.icon className="w-5 h-5" aria-hidden="true" />
                        <span className="font-medium text-sm">{act.label}</span>
                      </>
                    )}
                  </motion.button>
                ))}
              </motion.div>

              {/* Secondary row */}
              {secondaryRow.length > 0 && (
                <motion.div
                  initial={prefersReducedMotion.current ? { opacity: 0 } : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.1 }}
                  className="grid grid-cols-2 gap-3"
                >
                  {secondaryRow.map(act => (
                    <motion.button
                      key={act.id}
                      onClick={act.onClick}
                      disabled={act.disabled || uiState.loadingAction === act.id}
                      whileTap={!prefersReducedMotion.current ? { scale: 0.95 } : {}}
                      className={cn(
                        'flex flex-col items-center justify-center min-h-[80px] p-3 rounded-xl transition-all',
                        act.primary
                          ? 'bg-arvdoul-gradient text-onmedia'
                          : 'bg-white/80 dark:bg-white/5 text-arv-ink dark:text-arv-ink border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10',
                        (act.disabled || uiState.loadingAction === act.id) && 'opacity-50 cursor-wait'
                      )}
                      style={{ boxShadow: shadows.card, transition: 'box-shadow 0.2s, transform 0.1s' }}
                      onMouseEnter={(e) => e.currentTarget.style.boxShadow = shadows.hover}
                      onMouseLeave={(e) => e.currentTarget.style.boxShadow = shadows.card}
                      aria-label={act.label}
                    >
                      {uiState.loadingAction === act.id ? (
                        <Loader2 className="w-5 h-5 mb-1 animate-spin" />
                      ) : (
                        <act.icon className="w-5 h-5 mb-1" aria-hidden="true" />
                      )}
                      <span className="text-xs text-center">{act.label}</span>
                    </motion.button>
                  ))}
                </motion.div>
              )}

              {/* Tertiary row */}
              {tertiaryRow.length > 0 && (
                <motion.div
                  initial={prefersReducedMotion.current ? { opacity: 0 } : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.15 }}
                  className="grid grid-cols-3 gap-3"
                >
                  {tertiaryRow.map(act => (
                    <motion.button
                      key={act.id}
                      onClick={act.onClick}
                      disabled={uiState.loadingAction === act.id}
                      whileTap={!prefersReducedMotion.current ? { scale: 0.95 } : {}}
                      className={cn(
                        'flex flex-col items-center justify-center min-h-[80px] p-3 rounded-xl transition-all',
                        act.primary
                          ? 'bg-arvdoul-gradient text-onmedia'
                          : 'bg-white/80 dark:bg-white/5 text-arv-ink dark:text-arv-ink border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10',
                        uiState.loadingAction === act.id && 'opacity-50 cursor-wait'
                      )}
                      style={{ boxShadow: shadows.card, transition: 'box-shadow 0.2s, transform 0.1s' }}
                      onMouseEnter={(e) => e.currentTarget.style.boxShadow = shadows.hover}
                      onMouseLeave={(e) => e.currentTarget.style.boxShadow = shadows.card}
                      aria-label={act.label}
                    >
                      {uiState.loadingAction === act.id ? (
                        <Loader2 className="w-5 h-5 mb-1 animate-spin" />
                      ) : (
                        <act.icon className="w-5 h-5 mb-1" aria-hidden="true" />
                      )}
                      <span className="text-xs text-center">{act.label}</span>
                    </motion.button>
                  ))}
                </motion.div>
              )}

              {/* Creator row */}
              {creatorRow.length > 0 && (
                <motion.div
                  initial={prefersReducedMotion.current ? { opacity: 0 } : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.2 }}
                  className="grid grid-cols-3 gap-3"
                >
                  {creatorRow.map(act => (
                    <motion.button
                      key={act.id}
                      onClick={act.onClick}
                      disabled={act.disabled || uiState.loadingAction === act.id}
                      whileTap={!prefersReducedMotion.current ? { scale: 0.95 } : {}}
                      className={cn(
                        'flex flex-col items-center justify-center min-h-[80px] p-3 rounded-xl transition-all bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-surface-raised)_70%,transparent)] text-arv-ink dark:text-arv-ink',
                        (act.disabled || uiState.loadingAction === act.id) && 'opacity-50 cursor-wait'
                      )}
                      style={{ boxShadow: shadows.card, transition: 'box-shadow 0.2s, transform 0.1s' }}
                      onMouseEnter={(e) => e.currentTarget.style.boxShadow = shadows.hover}
                      onMouseLeave={(e) => e.currentTarget.style.boxShadow = shadows.card}
                      aria-label={act.label}
                    >
                      {uiState.loadingAction === act.id ? (
                        <Loader2 className="w-5 h-5 mb-1 animate-spin" />
                      ) : (
                        <act.icon className="w-5 h-5 mb-1" aria-hidden="true" />
                      )}
                      <span className="text-xs text-center">{act.label}</span>
                    </motion.button>
                  ))}
                </motion.div>
              )}

              {/* Safety section – flawless styling, no cracks */}
              {safetyActions.length > 0 && (
                <motion.div
                  initial={prefersReducedMotion.current ? { opacity: 0 } : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.25 }}
                  className="overflow-visible" // ensure shadows not clipped
                >
                  <button type="button"
                    onClick={() => setSafetyExpanded(!safetyExpanded)}
                    className="w-full min-h-[44px] flex items-center justify-between px-4 py-3 rounded-2xl bg-white/80 dark:bg-white/5 border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 text-sm font-medium text-arv-ink dark:text-arv-ink transition-all hover:bg-white dark:hover:bg-white/10"
                  >
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
                      <span>Safety &amp; Controls</span>
                    </div>
                    {safetyExpanded ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
                  </button>
                  <AnimatePresence initial={false}>
                    {safetyExpanded && (
                      <motion.div
                        initial={{ opacity: 0, y: -6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.18 }}
                        className="pt-3"
                      >
                        <div className="grid grid-cols-3 gap-3">
                          {safetyActions.map(act => (
                            <motion.button
                              key={act.id}
                              onClick={act.onClick}
                              disabled={uiState.loadingAction === act.id}
                              whileTap={!prefersReducedMotion.current ? { scale: 0.95 } : {}}
                              className={cn(
                                'flex flex-col items-center justify-center min-h-[80px] p-3 rounded-xl transition-all',
                                act.danger
                                  ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]'
                                  : 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-surface-raised)_70%,transparent)] text-arv-ink dark:text-arv-ink',
                                uiState.loadingAction === act.id && 'opacity-50 cursor-wait'
                              )}
                              style={{ boxShadow: shadows.card, transition: 'box-shadow 0.2s, transform 0.1s' }}
                              onMouseEnter={(e) => e.currentTarget.style.boxShadow = shadows.hover}
                              onMouseLeave={(e) => e.currentTarget.style.boxShadow = shadows.card}
                              aria-label={act.label}
                            >
                              {uiState.loadingAction === act.id ? (
                                <Loader2 className="w-5 h-5 mb-1 animate-spin" />
                              ) : (
                                <act.icon className={cn('w-5 h-5 mb-1', act.danger && 'text-[var(--arv-error)]')} aria-hidden="true" />
                              )}
                              <span className="text-xs text-center">{act.label}</span>
                            </motion.button>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              )}
            </div>
          </motion.div>

          {/* Modals */}
          <AnimatePresence>
            {modal === 'delete' && (
              <div ref={modalRef}>
                <ConfirmModal
                  title="Delete Post?"
                  message="Hidden for 10s, then scheduled for permanent deletion."
                  confirmText="Delete"
                  danger
                  onConfirm={handleDelete}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'delete'}
                  theme={resolvedTheme}
                />
              </div>
            )}
            {modal === 'report' && (
              <div ref={modalRef}>
                <ReportModal
                  reasons={['Spam','Harassment','Inappropriate','Violence','Hate Speech','Misinformation','Scam','Impersonation','Copyright','Self Harm','Adult Content','Illegal Goods','Child Safety','Terrorism']}
                  value={reportReason}
                  onChange={setReportReason}
                  onConfirm={handleReport}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'report'}
                  theme={resolvedTheme}
                />
              </div>
            )}
            {modal === 'block' && (
              <div ref={modalRef}>
                <ConfirmModal
                  title={`Block @${safePost.authorUsername || 'user'}?`}
                  message="They won't be able to interact."
                  confirmText="Block"
                  danger
                  onConfirm={handleBlock}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'block'}
                  theme={resolvedTheme}
                />
              </div>
            )}
            {modal === 'mute' && (
              <div ref={modalRef}>
                <ConfirmModal
                  title={`Mute @${safePost.authorUsername || 'user'}?`}
                  message="You won't see their posts."
                  confirmText="Mute"
                  danger={false}
                  onConfirm={handleMute}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'mute'}
                  theme={resolvedTheme}
                />
              </div>
            )}
            {modal === 'tip' && (
              <div ref={modalRef}>
                <TipModal
                  onSelectAmount={handleTip}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'tip'}
                  coinBalance={coinBalance}
                  theme={resolvedTheme}
                />
              </div>
            )}
            {modal === 'gift' && (
              <div ref={modalRef}>
                <GiftModal
                  onSelectGift={handleSendGift}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'gift'}
                  coinBalance={coinBalance}
                  theme={resolvedTheme}
                />
              </div>
            )}
            {modal === 'boost' && (
              <div ref={modalRef}>
                <BoostModal
                  onSelectDays={handleBoost}
                  onCancel={closeModal}
                  loading={uiState.loadingAction === 'boost'}
                  coinBalance={coinBalance}
                  theme={resolvedTheme}
                  costPerDay={BOOST_DAILY_RATE_COINS}
                />
              </div>
            )}
          </AnimatePresence>
        </>
      )}
    </AnimatePresence>
  );
}

const ConfirmModal = ({ title, message, confirmText, danger, onConfirm, onCancel, loading, theme }) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 arv-media-overlay" onClick={onCancel} />
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={cn('relative w-full max-w-md p-5 rounded-3xl shadow-2xl border backdrop-blur', isDark ? 'bg-arv-surface-raised border-white/10 text-onmedia' : 'bg-arv-canvas border-arv-line text-arv-ink')}
      >
        <AlertCircle className={cn('w-14 h-14 mx-auto mb-3', danger ? 'text-[var(--arv-error)]' : 'text-[var(--arv-warning)]')} />
        <h3 className="text-xl font-bold mb-2 text-center">{title}</h3>
        <p className="text-center text-arv-ink-secondary dark:text-arv-ink mb-5 text-sm">{message}</p>
        <div className="flex gap-3">
          <button type="button" onClick={onCancel} className="flex-1 py-2.5 rounded-xl border border-arv-line dark:border-white/15 text-sm">Cancel</button>
          <button type="button" onClick={onConfirm} disabled={loading} className={cn('flex-1 py-2.5 rounded-xl font-medium text-onmedia text-sm', danger ? 'bg-gradient-to-r from-[var(--arv-error)] to-[var(--arv-error)]' : 'bg-arvdoul-gradient', loading && 'opacity-50')}>{loading ? 'Processing...' : confirmText}</button>
        </div>
      </motion.div>
    </div>
  );
};

const ReportModal = ({ reasons, value, onChange, onConfirm, onCancel, loading, theme }) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 arv-media-overlay" onClick={onCancel} />
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={cn('relative w-full max-w-md p-5 rounded-3xl shadow-2xl border backdrop-blur', isDark ? 'bg-arv-surface-raised border-white/10 text-onmedia' : 'bg-arv-canvas border-arv-line text-arv-ink')}
      >
        <h3 className="text-xl font-bold mb-4 text-center">Report Post</h3>
        <select aria-label="Report Post" value={value} onChange={(e) => onChange(e.target.value)} className="w-full p-2.5 rounded-xl border border-arv-line dark:border-white/15 bg-white dark:bg-white/5 mb-4 text-sm">
          <option value="">Select reason...</option>
          {reasons.map(r => <option key={r}>{r}</option>)}
        </select>
        <div className="flex gap-3">
          <button type="button" onClick={onCancel} className="flex-1 py-2.5 rounded-xl border border-arv-line dark:border-white/15 text-sm">Cancel</button>
          <button type="button" onClick={onConfirm} disabled={!value || loading} className="flex-1 py-2.5 rounded-xl bg-[var(--arv-error)] text-onmedia font-medium text-sm disabled:opacity-50">{loading ? 'Submitting...' : 'Submit'}</button>
        </div>
      </motion.div>
    </div>
  );
};

const TipModal = ({ onSelectAmount, onCancel, loading, coinBalance, theme }) => {
  const amounts = [5,20,50,100,200];
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 arv-media-overlay" onClick={onCancel} />
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={cn('relative w-full max-w-md p-5 rounded-3xl shadow-2xl border backdrop-blur', (theme === 'dark' || theme === 'midnight') ? 'bg-arv-surface-raised border-white/10 text-onmedia' : 'bg-arv-canvas border-arv-line text-arv-ink')}
      >
        <h3 className="text-xl font-bold mb-2 text-center">Tip Creator</h3>
        {coinBalance!==null && (
          <p className="text-center text-sm mb-4 inline-flex items-center justify-center gap-1 w-full">
            <span>Your balance: {coinBalance}</span>
            <Coins className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
          </p>
        )}
        <div className="grid grid-cols-3 gap-2.5 mb-5">
          {amounts.map(amt => (
            <button type="button" key={amt} onClick={()=>onSelectAmount(amt)} disabled={loading} className="py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia font-medium text-sm shadow-md inline-flex items-center justify-center gap-1">
              <span>{amt}</span>
              <Coins className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ))}
        </div>
        <button type="button" onClick={onCancel} className="w-full py-2.5 rounded-xl border border-arv-line dark:border-white/15 text-sm">Cancel</button>
      </motion.div>
    </div>
  );
};

const GiftModal = ({ onSelectGift, onCancel, loading, coinBalance, theme }) => {
  const gifts = VIRTUAL_GIFTS.map((g) => ({
    name: g.name, value: g.type, coins: g.coins, icon: g.emoji,
  }));
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 arv-media-overlay" onClick={onCancel} />
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={cn('relative w-full max-w-md p-5 rounded-3xl shadow-2xl border backdrop-blur', (theme === 'dark' || theme === 'midnight') ? 'bg-arv-surface-raised border-white/10 text-onmedia' : 'bg-arv-canvas border-arv-line text-arv-ink')}
      >
        <h3 className="text-xl font-bold mb-2 text-center">Send a Gift</h3>
        {coinBalance!==null && (
          <p className="text-center text-sm mb-4 inline-flex items-center justify-center gap-1 w-full">
            <span>Balance: {coinBalance}</span>
            <Coins className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
          </p>
        )}
        <div className="grid grid-cols-2 gap-2.5 mb-5">
          {gifts.map(g => (
            <button type="button" key={g.value} onClick={()=>onSelectGift(g.value)} disabled={loading} className="py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia font-medium text-sm shadow-md flex items-center justify-center gap-1.5">
              <span>{g.icon}</span> <span>{g.name}</span>
            </button>
          ))}
        </div>
        <button type="button" onClick={onCancel} className="w-full py-2.5 rounded-xl border border-arv-line dark:border-white/15 text-sm">Cancel</button>
      </motion.div>
    </div>
  );
};

const BoostModal = ({ onSelectDays, onCancel, loading, coinBalance, theme, costPerDay = BOOST_DAILY_RATE_COINS }) => {
  const days = [1,3,7,30];
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 arv-media-overlay" onClick={onCancel} />
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={cn('relative w-full max-w-md p-5 rounded-3xl shadow-2xl border backdrop-blur', (theme === 'dark' || theme === 'midnight') ? 'bg-arv-surface-raised border-white/10 text-onmedia' : 'bg-arv-canvas border-arv-line text-arv-ink')}
      >
        <h3 className="text-xl font-bold mb-2 text-center">Boost Post</h3>
        <p className="text-center text-sm mb-2">Reach more people with coins</p>
        {coinBalance!==null && (
          <p className="text-center text-sm mb-4 inline-flex items-center justify-center gap-1 w-full">
            <span>Balance: {coinBalance}</span>
            <Coins className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
          </p>
        )}
        <div className="grid grid-cols-2 gap-2.5 mb-5">
          {days.map(d => {
            const total = d * costPerDay;
            const insufficient = coinBalance !== null && total > coinBalance;
            return (
              <button type="button" key={d} onClick={()=>onSelectDays(d)} disabled={loading || insufficient} className={cn('py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia font-medium text-sm shadow-md inline-flex items-center justify-center gap-1', insufficient && 'opacity-50 cursor-not-allowed')}>
                <span>{d} day{d!==1?'s':''} ({total}</span>
                <Coins className="w-3.5 h-3.5" aria-hidden="true" />
                <span>)</span>
              </button>
            );
          })}
        </div>
        <button type="button" onClick={onCancel} className="w-full py-2.5 rounded-xl border border-arv-line dark:border-white/15 text-sm">Cancel</button>
      </motion.div>
    </div>
  );
};
