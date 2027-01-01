// src/components/Videos/VideoComments.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Heart, Reply, Send, BadgeCheck, Smile, Crown, Sparkles, Trash2, Pencil, Flag, Check, Loader2, Lock } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { formatTimeAgo, SPRING_ANIMATION } from '../../utils/videoUtils';
import { getSafeAvatarUrl } from '../../utils/avatarUtils';
import { pickDisplayName, deriveHandle } from '../../services/profileReadModel.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { toast } from 'sonner';
import PropTypes from 'prop-types';
import { LazyImage } from '../../components/Shared/LazyImage';
import RichText from '../../components/Shared/RichText.jsx';
import { CommentsSkeleton } from '../../components/UI/Skeleton.jsx';
import EmptyState from '../../design-system/EmptyState.jsx';
import ErrorState from '../../design-system/ErrorState.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

const EMOJI_PRESETS = ['🔥', '❤️', '👏', '😂', '🚀', '💡', '💯', '🙌'];
const REPORT_REASONS = [
  { id: 'spam', label: 'Spam' },
  { id: 'harassment', label: 'Harassment' },
  { id: 'inappropriate', label: 'Inappropriate' },
];

/**
 * VideoComments - Canonical Spark & legacy video comments drawer
 */
const VideoComments = memo(({
  isOpen = false,
  onClose,
  video,
  onCommentAdded,
  onCommentDeleted,
}) => {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { user, userProfile } = useAuth();
  const { tier: materialTier, motionEnabled } = useAdaptiveMaterial();
  const inputRef = useRef(null);
  const loadSeqRef = useRef(0);
  const [comments, setComments] = useState([]);
  const [newComment, setNewComment] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [expandedReplyParentId, setExpandedReplyParentId] = useState(null);
  const [loadingRepliesMap, setLoadingRepliesMap] = useState({});
  const [replyCursorMap, setReplyCursorMap] = useState({});
  const [sortBy, setSortBy] = useState('best');
  const [loading, setLoading] = useState(false);
  const [hasResolved, setHasResolved] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [currentUid, setCurrentUid] = useState(null);
  const [blockedUserIds, setBlockedUserIds] = useState(new Set());
  const [viewportHeight, setViewportHeight] = useState(null);

  const canonicalTargetId = video?.canonicalPostId || video?.id;
  const targetType = video?._sourceCollection === 'videos' && !video?.canonicalPostId
    ? 'legacy_video'
    : 'post';
  const expectedCommentsCount = Number(video?.stats?.comments ?? video?.commentsCount ?? video?.comments ?? 0) || 0;
  const creatorOwnerId = video?.userId || video?.authorId || video?.creatorId || video?.creator?.id || null;
  const commentsDisabled = video?.enableComments === false || video?.engagementControls?.comments === false;

  const currentUserAvatar = useMemo(() => {
    const uid = currentUid || user?.uid;
    if (!uid) return null;
    const rawPhoto = userProfile?.photoURL || user?.photoURL;
    const rawName = userProfile?.displayName || user?.displayName || userProfile?.username;
    return getSafeAvatarUrl(rawPhoto, rawName, uid);
  }, [currentUid, user?.uid, user?.photoURL, user?.displayName, userProfile?.photoURL, userProfile?.displayName, userProfile?.username]);

  const currentUserInitial = useMemo(() => {
    const name = pickDisplayName([userProfile?.displayName, user?.displayName, userProfile?.username], { fallback: null });
    return name ? name[0].toUpperCase() : '✦';
  }, [userProfile?.displayName, user?.displayName, userProfile?.username]);

  const replyToLabel = useMemo(
    () => (replyTo ? (replyTo.user.username ? `@${replyTo.user.username}` : replyTo.user.name) : ''),
    [replyTo]
  );

  const mapComment = useCallback((c, viewerUid) => {
    const mappedReplies = Array.isArray(c.replies) ? c.replies.map((r) => mapComment(r, viewerUid)) : [];
    const totalReplies = typeof c.repliesCount === 'number'
      ? c.repliesCount
      : (typeof c.replies === 'number' ? c.replies : mappedReplies.length);

    return {
      id: c.id,
      user: {
        id: c.userId,
        name: pickDisplayName([c.userName], { fallback: null }) || `user ${String(c.userId || '').slice(0, 6)}`,
        username: deriveHandle(c.userUsername),
        avatar: c.userAvatar || null,
        isVerified: !!c.isVerified,
        isCreator: Boolean(creatorOwnerId && c.userId === creatorOwnerId),
      },
      text: c.content || c.text || '',
      likes: typeof c.likes === 'number' ? c.likes : null,
      isLiked: Array.isArray(c.likesBy) && !!viewerUid
        ? (c.likesBy.includes(viewerUid) || Boolean(c.userLiked))
        : Boolean(c.userLiked),
      reactionCounts: c.reactionCounts && typeof c.reactionCounts === 'object' ? { ...c.reactionCounts } : {},
      userReaction: c.userReaction || null,
      isEdited: Boolean(c.isEdited),
      repliesCount: Math.max(totalReplies, mappedReplies.length),
      createdAt: c.createdAt instanceof Date
        ? c.createdAt.toISOString()
        : new Date(c.createdAt || Date.now()).toISOString(),
      replies: mappedReplies,
    };
  }, [creatorOwnerId]);

  useEffect(() => {
    loadSeqRef.current += 1;
    setComments([]);
    setReplyTo(null);
    setNewComment('');
    setExpandedReplyParentId(null);
    setLoadingRepliesMap({});
    setReplyCursorMap({});
    setHasMore(false);
    setNextCursor(null);
    setLoadError(null);
    setHasResolved(false);
  }, [canonicalTargetId]);

  useEffect(() => {
    if (isOpen && comments.length === 0) {
      setHasResolved(false);
      setLoadError(null);
    }
  }, [isOpen, comments.length]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const { getAuthInstance } = await import('../../firebase/firebase.js');
        const auth = await getAuthInstance();
        const uid = auth?.currentUser?.uid || null;
        if (!cancelled) setCurrentUid(uid);
        if (!uid) return;
        const { getSocialGraphService } = await import('../../services/socialGraphService.js');
        const ids = await getSocialGraphService().getHiddenAuthorIds(uid);
        if (!cancelled) {
          setBlockedUserIds(ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []));
        }
      } catch (err) {
        __log.warn('[VideoComments] hidden-authors load failed', err);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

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

  const handleNavigateProfile = useCallback((uid) => {
    if (!uid) return;
    onClose?.();
    navigate(`/profile/${uid}`);
  }, [navigate, onClose]);

  const visibleComments = useMemo(
    () => comments.filter((c) => !blockedUserIds.has(c.user?.id)),
    [comments, blockedUserIds]
  );

  const loadComments = useCallback(async ({ reset = true, cursor = null, silent = false } = {}) => {
    if (!canonicalTargetId) return;
    const reqSeq = ++loadSeqRef.current;
    if (reset) {
      if (!silent) setLoading(true);
      setLoadError(null);
    } else {
      setLoadingMore(true);
    }
    try {
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const viewerUid = auth?.currentUser?.uid || null;
      if (reqSeq !== loadSeqRef.current) return;
      setCurrentUid(viewerUid);
      const { getCommentService } = await import('../../services/commentService.js');
      const res = await getCommentService().getCommentsByPost(canonicalTargetId, {
        parentId: null,
        limit: 30,
        sortBy,
        targetType,
        expectedCount: expectedCommentsCount > 0 ? expectedCommentsCount : undefined,
        cacheFirst: reset && !cursor && !silent,
        knownPinnedCommentId: video?.pinnedCommentId ?? null,
        viewerId: viewerUid,
        ...(cursor ? { startAfter: cursor } : {}),
      });
      if (reqSeq !== loadSeqRef.current) return;
      if (res?.success === false) {
        throw new Error(res.error || 'Failed to load comments');
      }
      const mapped = (res.comments || []).map((c) => mapComment(c, viewerUid));
      setComments((prev) => {
        if (reset) return mapped;
        const seen = new Set(prev.map((item) => item.id));
        return [...prev, ...mapped.filter((item) => !seen.has(item.id))];
      });
      setHasMore(Boolean(res.hasMore && res.nextCursor));
      setNextCursor(res.hasMore ? res.nextCursor : null);
    } catch (err) {
      if (reqSeq !== loadSeqRef.current) return;
      __log.error('Failed to load comments:', err);
      if (reset && !silent) setLoadError(err?.message || 'Failed to load comments');
      if (!silent) toast.error('Failed to load comments');
    } finally {
      if (reqSeq === loadSeqRef.current) {
        if (reset) {
          setLoading(false);
          setHasResolved(true);
        } else {
          setLoadingMore(false);
        }
      }
    }
  }, [canonicalTargetId, expectedCommentsCount, mapComment, sortBy, targetType, video?.pinnedCommentId]);

  useEffect(() => {
    if (!isOpen || !canonicalTargetId) return undefined;
    loadComments({ reset: true });
    let cancelled = false;
    let commentSvc = null;
    let subscriptionId = null;
    let liveErrorShown = false;
    (async () => {
      try {
        const { getAuthInstance } = await import('../../firebase/firebase.js');
        const auth = await getAuthInstance();
        const viewerUid = auth?.currentUser?.uid || user?.uid || null;
        if (cancelled) return;
        const { getCommentService } = await import('../../services/commentService.js');
        if (cancelled) return;
        commentSvc = getCommentService();
        subscriptionId = commentSvc.subscribeToPostComments(
          canonicalTargetId,
          (update) => {
            if (cancelled) return;
            if (update?.type === 'error') {
              if (!liveErrorShown) {
                liveErrorShown = true;
                toast.error('Live comment updates are paused. Pull to refresh.');
              }
              setLoading(false);
              setHasResolved(true);
              return;
            }
            if (update?.type !== 'update' || !Array.isArray(update.comments)) return;
            const removedIds = new Set(update.removedIds || []);
            setComments((prev) => {
              const prevById = new Map(prev.map((item) => [item.id, item]));
              const incomingIds = new Set();
              const mergedIncoming = update.comments.map((fresh) => {
                incomingIds.add(fresh.id);
                const mapped = mapComment(fresh, viewerUid);
                const existing = prevById.get(fresh.id);
                if (existing?.replies?.length) {
                  return {
                    ...mapped,
                    replies: existing.replies,
                    repliesCount: Math.max(mapped.repliesCount || 0, existing.replies.length),
                  };
                }
                return mapped;
              });
              const trailing = prev.filter((item) => !incomingIds.has(item.id) && !removedIds.has(item.id) && !String(item.id).startsWith('local_'));
              const pendingLocal = prev.filter((item) => String(item.id).startsWith('local_') && !removedIds.has(item.id));
              return [...pendingLocal, ...mergedIncoming, ...trailing];
            });
            setLoading(false);
            setHasResolved(true);
          },
          { parentId: null, limit: 30, targetType, viewerId: viewerUid }
        );
      } catch (err) {
        __log.warn('[VideoComments] live comment subscription skipped', err?.message);
      }
    })();
    return () => {
      cancelled = true;
      if (subscriptionId) commentSvc?.unsubscribe?.(subscriptionId);
    };
  }, [isOpen, canonicalTargetId, loadComments, mapComment, targetType, user?.uid]);

  const handleLoadMoreComments = useCallback(() => {
    if (!hasMore || loadingMore || !nextCursor) return;
    loadComments({ reset: false, cursor: nextCursor });
  }, [hasMore, loadingMore, nextCursor, loadComments]);

  const handleLoadReplies = useCallback(async (parentCommentId, { reset = false } = {}) => {
    if (!parentCommentId || String(parentCommentId).startsWith('local_')) return;
    setLoadingRepliesMap((prev) => ({ ...prev, [parentCommentId]: true }));
    try {
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const viewerUid = auth?.currentUser?.uid || null;
      const { getCommentService } = await import('../../services/commentService.js');
      const cursor = reset ? null : replyCursorMap[parentCommentId];
      const res = await getCommentService().getReplies(parentCommentId, {
        viewerId: viewerUid,
        limit: 20,
        ...(cursor ? { startAfter: cursor } : {}),
      });
      if (res?.success) {
        const fetched = (res.replies || []).map((r) => mapComment(r, viewerUid));
        setComments((prev) =>
          prev.map((c) => {
            if (c.id !== parentCommentId) return c;
            const existing = reset ? [] : (c.replies || []);
            const seen = new Set(existing.map((item) => item.id));
            const merged = [...existing, ...fetched.filter((item) => !seen.has(item.id))];
            const serverTotal = typeof res.total === 'number' ? res.total : merged.length;
            return {
              ...c,
              replies: merged,
              repliesCount: Math.max(serverTotal, merged.length),
            };
          })
        );
        setReplyCursorMap((prev) => ({
          ...prev,
          [parentCommentId]: res.hasMore ? res.nextCursor : null,
        }));
      }
    } catch (err) {
      toast.error(err?.message || 'Could not load replies');
    } finally {
      setLoadingRepliesMap((prev) => ({ ...prev, [parentCommentId]: false }));
    }
  }, [mapComment, replyCursorMap]);

  const handleSubmit = async () => {
    if (commentsDisabled) {
      toast.info('Comments are turned off for this Spark');
      return;
    }
    if (!newComment.trim() || !canonicalTargetId || submitting) return;

    const textToSend = newComment.trim();
    const targetReply = replyTo;
    setSubmitting(true);

    try {
      const { getCommentService } = await import('../../services/commentService.js');
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const uid = auth?.currentUser?.uid;
      if (!uid) throw new Error('You must be signed in to comment');

      const authorName = pickDisplayName([userProfile?.displayName, auth.currentUser.displayName, userProfile?.username], { fallback: null })
        || `user ${String(uid).slice(0, 6)}`;
      const authorHandle = deriveHandle(userProfile?.username || auth.currentUser.username || auth.currentUser.email);
      const authorAvatar = userProfile?.photoURL || auth.currentUser.photoURL || null;

      const res = targetReply
        ? await getCommentService().replyToComment(
            targetReply.id,
            uid,
            textToSend,
            {
              userName: authorName,
              userUsername: authorHandle || authorName,
              userAvatar: authorAvatar,
              targetType,
            }
          )
        : await getCommentService().createComment(
            canonicalTargetId,
            uid,
            textToSend,
            {
              userName: authorName,
              userUsername: authorHandle || authorName,
              userAvatar: authorAvatar,
              targetType,
            }
          );

      if (res?.success === false && !res?.offlineQueued) {
        throw new Error(res.error || 'Failed to post comment');
      }

      if (res?.offlineQueued) {
        // Do not render an optimistic local comment for a queued write: the
        // realtime listener later delivers the real id, so a local copy would
        // remain as a second, permanently un-interactable duplicate.
        setNewComment('');
        setReplyTo(null);
        onCommentAdded?.(canonicalTargetId);
        toast.info('Comment queued and will sync when back online');
        return;
      }

      const persistedId = res?.commentId || res?.comment?.id || `local_${Date.now()}`;
      const postedItem = {
        id: persistedId,
        user: {
          id: uid,
          name: authorName,
          username: authorHandle,
          avatar: authorAvatar,
          isVerified: Boolean(userProfile?.isVerified),
          isCreator: Boolean(creatorOwnerId && uid === creatorOwnerId),
        },
        text: textToSend,
        likes: 0,
        isLiked: false,
        isEdited: false,
        repliesCount: 0,
        createdAt: new Date().toISOString(),
        replies: [],
        _pending: Boolean(res?.offlineQueued),
        ...(targetReply && { replyTo: targetReply.id }),
      };

      if (targetReply) {
        setComments((prev) =>
          prev.map((c) => {
            if (c.id !== targetReply.id) return c;
            const prevReplies = c.replies || [];
            if (prevReplies.some((r) => r.id === postedItem.id)) return c;
            const nextReplies = [...prevReplies, postedItem];
            return {
              ...c,
              replies: nextReplies,
              repliesCount: Math.max((c.repliesCount ?? 0) + 1, nextReplies.length),
            };
          })
        );
        setExpandedReplyParentId(targetReply.id);
      } else {
        setComments((prev) => (prev.some((c) => c.id === postedItem.id) ? prev : [postedItem, ...prev]));
      }

      setNewComment('');
      setReplyTo(null);
      onCommentAdded?.(canonicalTargetId);
      toast.success(targetReply ? 'Reply sent!' : 'Comment posted!');
    } catch (err) {
      __log.error('Failed to post comment:', err);
      toast.error(err.message || 'Failed to post comment');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmojiClick = (emoji) => {
    setNewComment((prev) => prev + emoji);
    inputRef.current?.focus();
  };

  const handleLike = async (commentId, isReply = false, parentId = null) => {
    if (!commentId) return;
    if (String(commentId).startsWith('local_')) {
      toast.info('This comment is still syncing');
      return;
    }

    const currentTarget = isReply && parentId
      ? comments.find((c) => c.id === parentId)?.replies?.find((r) => r.id === commentId)
      : comments.find((c) => c.id === commentId);

    if (!currentTarget) return;
    const wasLiked = Boolean(currentTarget.isLiked);

    const applyToggle = (prev, nextLiked) =>
      prev.map((c) => {
        if (isReply && parentId && c.id === parentId) {
          return {
            ...c,
            replies: (c.replies || []).map((r) =>
              r.id === commentId
                ? { ...r, isLiked: nextLiked, likes: Math.max(0, (r.likes ?? 0) + (nextLiked ? 1 : -1)) }
                : r
            ),
          };
        }
        if (!isReply && c.id === commentId) {
          return { ...c, isLiked: nextLiked, likes: Math.max(0, (c.likes ?? 0) + (nextLiked ? 1 : -1)) };
        }
        return c;
      });

    setComments((prev) => applyToggle(prev, !wasLiked));

    try {
      const { getCommentService } = await import('../../services/commentService.js');
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const uid = auth?.currentUser?.uid;
      if (!uid) {
        setComments((prev) => applyToggle(prev, wasLiked));
        toast.error('Sign in to like comments');
        return;
      }
      if (!wasLiked) {
        await getCommentService().likeComment(commentId, uid);
      } else {
        await getCommentService().removeLikeDislike(commentId, uid);
      }
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (!wasLiked && msg.includes('already liked')) {
        // Server already recorded this viewer's like; keep liked state without double counting.
        setComments((prev) =>
          prev.map((c) => {
            if (isReply && parentId && c.id === parentId) {
              return {
                ...c,
                replies: (c.replies || []).map((r) =>
                  r.id === commentId ? { ...r, isLiked: true, likes: currentTarget.likes } : r
                ),
              };
            }
            if (!isReply && c.id === commentId) {
              return { ...c, isLiked: true, likes: currentTarget.likes };
            }
            return c;
          })
        );
      } else {
        setComments((prev) => applyToggle(prev, wasLiked));
        __log.error('Failed to like comment:', err);
        toast.error('Could not update reaction');
      }
    }
  };

  const handleReactComment = async (commentId, emoji, isReply = false, parentId = null) => {
    if (!commentId || !emoji) return;
    if (String(commentId).startsWith('local_')) {
      toast.info('This comment is still syncing');
      return;
    }

    const currentTarget = isReply && parentId
      ? comments.find((c) => c.id === parentId)?.replies?.find((r) => r.id === commentId)
      : comments.find((c) => c.id === commentId);
    if (!currentTarget) return;

    const prevCounts = { ...(currentTarget.reactionCounts || {}) };
    const prevReaction = currentTarget.userReaction || null;
    const nextCounts = { ...prevCounts };
    if (prevReaction) {
      nextCounts[prevReaction] = Math.max(0, (nextCounts[prevReaction] || 0) - 1);
    }
    const nextReaction = prevReaction === emoji ? null : emoji;
    if (nextReaction) {
      nextCounts[nextReaction] = (nextCounts[nextReaction] || 0) + 1;
    }

    const patchReaction = (counts, userReaction) => {
      setComments((prev) =>
        prev.map((c) => {
          if (isReply && parentId && c.id === parentId) {
            return {
              ...c,
              replies: (c.replies || []).map((r) =>
                r.id === commentId ? { ...r, reactionCounts: counts, userReaction } : r
              ),
            };
          }
          if (!isReply && c.id === commentId) {
            return { ...c, reactionCounts: counts, userReaction };
          }
          return c;
        })
      );
    };

    patchReaction(nextCounts, nextReaction);

    try {
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const uid = auth?.currentUser?.uid;
      if (!uid) {
        patchReaction(prevCounts, prevReaction);
        toast.error('Sign in to react to comments');
        return;
      }
      const { getCommentService } = await import('../../services/commentService.js');
      const res = await getCommentService().addReaction(commentId, uid, emoji);
      if (res?.success && (res.previousReaction ?? null) !== prevReaction) {
        const reconciled = { ...prevCounts };
        if (res.previousReaction) {
          reconciled[res.previousReaction] = Math.max(0, (reconciled[res.previousReaction] || 0) - 1);
        }
        if (res.action !== 'removed') {
          reconciled[emoji] = (reconciled[emoji] || 0) + 1;
        }
        patchReaction(reconciled, res.action === 'removed' ? null : emoji);
      }
    } catch (err) {
      patchReaction(prevCounts, prevReaction);
      toast.error(err?.message || 'Could not update reaction');
    }
  };

  const handleEdit = async (commentId, nextText, isReply = false, parentId = null) => {
    const trimmed = nextText?.trim();
    if (!commentId || !trimmed) return false;
    if (String(commentId).startsWith('local_')) {
      toast.info('This comment is still syncing');
      return false;
    }

    const prevItem = isReply && parentId
      ? comments.find((c) => c.id === parentId)?.replies?.find((r) => r.id === commentId)
      : comments.find((c) => c.id === commentId);
    if (!prevItem || prevItem.text === trimmed) return true;

    const patchText = (textVal, editedFlag) => {
      setComments((prev) =>
        prev.map((c) => {
          if (isReply && parentId && c.id === parentId) {
            return {
              ...c,
              replies: (c.replies || []).map((r) =>
                r.id === commentId ? { ...r, text: textVal, isEdited: editedFlag } : r
              ),
            };
          }
          if (!isReply && c.id === commentId) {
            return { ...c, text: textVal, isEdited: editedFlag };
          }
          return c;
        })
      );
    };

    patchText(trimmed, true);

    try {
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const uid = auth?.currentUser?.uid;
      if (!uid) throw new Error('Sign in to edit comments');
      const { getCommentService } = await import('../../services/commentService.js');
      await getCommentService().updateComment(commentId, uid, { content: trimmed });
      toast.success('Comment updated');
      return true;
    } catch (err) {
      patchText(prevItem.text, prevItem.isEdited);
      toast.error(err?.message || 'Could not update comment');
      return false;
    }
  };

  const handleReportComment = async (commentId, reason) => {
    if (!commentId || !reason) return false;
    if (String(commentId).startsWith('local_')) {
      toast.info('This comment is still syncing');
      return false;
    }
    try {
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const uid = auth?.currentUser?.uid;
      if (!uid) {
        toast.error('Sign in to report comments');
        return false;
      }
      const { getCommentService } = await import('../../services/commentService.js');
      await getCommentService().reportComment(commentId, uid, reason);
      toast.success('Report submitted. Thank you for helping keep Arvdoul safe.');
      return true;
    } catch (err) {
      toast.error(err?.message || 'Could not submit report');
      return false;
    }
  };

  const handleDelete = async (commentId, isReply = false, parentId = null) => {
    if (!commentId) return;
    try {
      const { getAuthInstance } = await import('../../firebase/firebase.js');
      const auth = await getAuthInstance();
      const uid = auth?.currentUser?.uid;
      if (!uid) return;
      if (!String(commentId).startsWith('local_')) {
        const { getCommentService } = await import('../../services/commentService.js');
        await getCommentService().deleteComment(commentId, uid, false, { targetType });
      }
      setComments((prev) => {
        if (isReply && parentId) {
          return prev.map((c) => {
            if (c.id !== parentId) return c;
            const nextReplies = (c.replies || []).filter((r) => r.id !== commentId);
            return {
              ...c,
              replies: nextReplies,
              repliesCount: Math.max(0, Math.min(c.repliesCount ?? nextReplies.length, (c.repliesCount ?? 1) - 1)),
            };
          });
        }
        return prev.filter((c) => c.id !== commentId);
      });
      onCommentDeleted?.(canonicalTargetId);
      toast.success('Comment deleted');
    } catch (err) {
      toast.error(err?.message || 'Could not delete comment');
    }
  };

  const handleReply = (comment) => {
    setReplyTo(comment);
    inputRef.current?.focus();
  };

  const sortedComments = [...visibleComments].sort((a, b) => {
    switch (sortBy) {
      case 'newest':
        return new Date(b.createdAt) - new Date(a.createdAt);
      case 'best':
      default: {
        const scoreA = ((a.likes ?? 0) * 2) + ((a.repliesCount ?? 0) * 3);
        const scoreB = ((b.likes ?? 0) * 2) + ((b.repliesCount ?? 0) * 3);
        if (scoreB !== scoreA) return scoreB - scoreA;
        return new Date(b.createdAt) - new Date(a.createdAt);
      }
    }
  });

  const showSkeleton = (loading || !hasResolved) && sortedComments.length === 0 && !loadError;
  const displayHeaderCount = Math.max(visibleComments.length, expectedCommentsCount);

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={motionEnabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        exit={motionEnabled ? { opacity: 0 } : undefined}
        className="arv-media-overlay fixed inset-0 z-[120] flex justify-end flex-col"
        onClick={onClose}
      >
        <motion.div
          initial={motionEnabled ? { y: '100%' } : false}
          animate={{ y: 0 }}
          exit={motionEnabled ? { y: '100%' } : undefined}
          transition={motionEnabled ? SPRING_ANIMATION.bottomSheet : { duration: 0 }}
          onClick={(e) => e.stopPropagation()}
          data-material-tier={materialTier}
          style={{
            maxHeight: viewportHeight ? `${Math.round(viewportHeight * 0.92)}px` : '85dvh',
          }}
          className={`arv-glass-f w-full max-w-2xl mx-auto rounded-t-3xl overflow-hidden flex flex-col ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}
        >
          {/* Drag Handle */}
          <div className="w-full flex items-center justify-center pt-3 pb-1">
            <div className="w-12 h-1.5 rounded-full bg-arv-surface-secondary" />
          </div>

          {/* Header */}
          <div className={`flex items-center justify-between px-5 py-3 border-b ${isDark ? 'border-arv-line' : 'border-arv-line'}`}>
            <div className="flex items-center gap-3">
              <h2 className={`${isDark ? 'text-onmedia' : 'text-arv-ink'} font-extrabold text-base tracking-tight`}>
                Comments
                <span className={`ml-2 text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]'
                }`}>
                  {displayHeaderCount}
                </span>
              </h2>

              <div className={`flex items-center gap-1 p-0.5 rounded-xl border ${
                'bg-arv-surface-inset border-arv-line'
              }`}>
                {['best', 'newest'].map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setSortBy(mode)}
                    className={`min-h-[44px] px-3 py-1 rounded-lg text-xs font-semibold transition-all focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                      sortBy === mode
                        ? 'text-onmedia shadow-sm'
                        : isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                    }`}
                    style={sortBy === mode ? { background: BRAND_GRADIENT } : undefined}
                  >
                    {mode.charAt(0).toUpperCase() + mode.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className={`min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-colors focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                isDark ? 'bg-arv-surface-inset hover:bg-arv-surface-inset text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)] hover:text-onmedia' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_70%,transparent)] hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
              }`}
              aria-label="Close comments"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Comments List */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {showSkeleton ? (
              <CommentsSkeleton isDark={isDark} count={4} />
            ) : loadError && sortedComments.length === 0 ? (
              <ErrorState
                title="Couldn't load comments"
                message="Check your connection and try again."
                onRetry={() => loadComments({ reset: true })}
              />
            ) : sortedComments.length === 0 ? (
              <EmptyState
                icon={Sparkles}
                title={expectedCommentsCount > 0 ? 'No visible comments' : 'No comments yet'}
                description={
                  expectedCommentsCount > 0
                    ? 'Replies or hidden comments may not appear here. Refresh to check again.'
                    : 'Be the first to share your thoughts with the creator!'
                }
                action={
                  expectedCommentsCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => loadComments({ reset: true })}
                      className="min-h-[44px] px-5 py-2 rounded-full text-xs font-semibold text-onmedia bg-arvdoul-gradient shadow-sm"
                    >
                      Refresh comments
                    </button>
                  ) : null
                }
              />
            ) : (
              <>
                {sortedComments.map((comment) => (
                  <CommentItem
                    key={comment.id}
                    comment={comment}
                    isDark={isDark}
                    motionEnabled={motionEnabled}
                    currentUid={currentUid}
                    forceExpandReplies={expandedReplyParentId === comment.id}
                    loadingReplies={Boolean(loadingRepliesMap[comment.id])}
                    hasMoreReplies={Boolean(replyCursorMap[comment.id]) || ((comment.repliesCount || 0) > (comment.replies?.length || 0))}
                    blockedUserIds={blockedUserIds}
                    commentsDisabled={commentsDisabled}
                    onProfileClick={handleNavigateProfile}
                    onLike={handleLike}
                    onReact={handleReactComment}
                    onReply={() => handleReply(comment)}
                    onEdit={handleEdit}
                    onReport={handleReportComment}
                    onDelete={handleDelete}
                    onLoadReplies={handleLoadReplies}
                  />
                ))}
                {hasMore && (
                  <div className="pt-2 flex justify-center">
                    {loadingMore ? (
                      <CommentsSkeleton isDark={isDark} count={2} compact label="Loading more comments..." />
                    ) : (
                      <button
                        type="button"
                        onClick={handleLoadMoreComments}
                        className={`min-h-[44px] px-5 py-2 rounded-full text-xs font-semibold border transition-colors ${
                          isDark
                            ? 'bg-arv-surface-inset border-arv-line text-[var(--arv-brand-violet)] hover:bg-arv-surface-inset'
                            : 'bg-arv-surface-inset border-arv-line text-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-hover)]'
                        }`}
                      >
                        Load more comments
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Reply Indicator Bar */}
          {replyTo && !commentsDisabled && (
            <div className={`px-5 py-2 border-t flex items-center justify-between ${
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)]'
            }`}>
              <span className={`${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'} text-xs font-medium flex items-center gap-1.5 truncate`}>
                <Reply className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />
                Replying to <span className={`font-bold ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>{replyToLabel}</span>
              </span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                aria-label="Cancel reply"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)] rounded-full"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {commentsDisabled ? (
            <div className={`p-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-arv-line flex items-center justify-center gap-2 text-xs font-semibold bg-arv-surface-inset ${
              isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'
            }`}>
              <Lock className="w-4 h-4 shrink-0" />
              <span>Comments are turned off by the creator for this Spark</span>
            </div>
          ) : (
            <>
              {/* Quick Reaction Emojis Ribbon */}
              <div className={`px-5 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar border-t ${
                'border-arv-line bg-arv-surface-inset'
              }`}>
                <span className={`text-[11px] font-bold uppercase tracking-wider flex-shrink-0 flex items-center gap-1 ${
                  isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'
                }`}>
                  <Smile className="w-3.5 h-3.5" /> React:
                </span>
                {EMOJI_PRESETS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => handleEmojiClick(emoji)}
                    className={`min-h-[44px] px-3 py-1 rounded-full text-sm transition-transform hover:scale-110 active:scale-95 flex-shrink-0 ${
                      'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] border border-arv-line'
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {/* Input Bar */}
              <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-arv-line bg-arv-surface-inset">
                <div className="flex items-center gap-3">
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center text-onmedia font-bold text-xs shadow-sm shadow-black/20 shrink-0 overflow-hidden"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    {currentUserAvatar ? (
                      <LazyImage src={currentUserAvatar} alt="Your avatar" className="w-full h-full object-cover" />
                    ) : (
                      currentUserInitial
                    )}
                  </div>
                  <div className="flex-1 relative flex items-center">
                    <input
                      aria-label="Add a comment"
                      ref={inputRef}
                      type="text"
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                      placeholder={replyTo ? `Reply to ${replyToLabel}...` : 'Add a comment...'}
                      className={`w-full min-h-[44px] text-sm rounded-full pl-4 pr-12 py-2.5 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple border transition-all ${
                        isDark
                          ? 'bg-arv-surface-inset text-onmedia placeholder-white/40 border-arv-line'
                          : 'bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted border-arv-line'
                      }`}
                      maxLength={500}
                    />
                    {newComment.length > 0 && (
                      <span className={`absolute right-3 text-[10px] font-mono tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`}>
                        {500 - newComment.length}
                      </span>
                    )}
                  </div>
                  <motion.button
                    type="button"
                    whileTap={motionEnabled ? { scale: 0.9 } : undefined}
                    onClick={handleSubmit}
                    disabled={!newComment.trim() || submitting}
                    className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed text-onmedia shadow-md shadow-black/25 shrink-0 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                    style={{ background: BRAND_GRADIENT }}
                    aria-label="Send comment"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4 translate-x-0.5" />}
                  </motion.button>
                </div>
              </div>
            </>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
});

VideoComments.displayName = 'VideoComments';

const CommentItem = memo(({
  comment,
  isDark,
  motionEnabled = true,
  currentUid,
  forceExpandReplies = false,
  loadingReplies = false,
  hasMoreReplies = false,
  blockedUserIds,
  commentsDisabled = false,
  onProfileClick,
  onLike,
  onReact,
  onReply,
  onEdit,
  onReport,
  onDelete,
  onLoadReplies,
}) => {
  const [showReplies, setShowReplies] = useState(forceExpandReplies);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [reportingId, setReportingId] = useState(null);
  const [reactionPickerFor, setReactionPickerFor] = useState(null);
  const reactionPickerRef = useRef(null);

  useEffect(() => {
    if (!reactionPickerFor) return undefined;
    const onPointerDown = (e) => {
      if (reactionPickerRef.current && !reactionPickerRef.current.contains(e.target)) {
        setReactionPickerFor(null);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setReactionPickerFor(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [reactionPickerFor]);

  useEffect(() => {
    if (forceExpandReplies) setShowReplies(true);
  }, [forceExpandReplies]);

  const replies = (comment.replies || []).filter((r) => !blockedUserIds?.has(r.user?.id));
  const replyCount = Math.max(replies.length, comment.repliesCount || 0);
  const isCommentOwner = Boolean(currentUid && comment.user?.id === currentUid);

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditDraft(item.text || '');
    setReportingId(null);
  };

  const submitEdit = async (targetId, isReply = false) => {
    if (!editDraft.trim() || savingEdit) return;
    setSavingEdit(true);
    const ok = await onEdit(targetId, editDraft, isReply, isReply ? comment.id : null);
    setSavingEdit(false);
    if (ok) {
      setEditingId(null);
      setEditDraft('');
    }
  };

  const toggleReplies = async () => {
    const next = !showReplies;
    setShowReplies(next);
    if (next && replies.length === 0 && replyCount > 0) {
      await onLoadReplies?.(comment.id, { reset: true });
    }
  };

  return (
    <div className="flex gap-3 group">
      <button
        type="button"
        onClick={() => onProfileClick?.(comment.user?.id)}
        aria-label={`View ${comment.user.username ? `@${comment.user.username}` : comment.user.name} profile`}
        className="w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center text-onmedia font-bold text-xs ring-1 ring-white/20 shadow-md overflow-hidden focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
        style={{ background: BRAND_GRADIENT }}
      >
        {comment.user.avatar ? (
          <LazyImage src={comment.user.avatar} alt={comment.user.name} className="w-full h-full rounded-full object-cover" />
        ) : (
          comment.user.name?.[0]?.toUpperCase() || '?'
        )}
      </button>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => onProfileClick?.(comment.user?.id)}
            className={`${isDark ? 'text-onmedia hover:text-[var(--arv-brand-violet)]' : 'text-arv-ink hover:text-[var(--arv-brand-violet)]'} font-bold text-xs tracking-tight transition-colors`}
          >
            {comment.user.username ? `@${comment.user.username}` : comment.user.name}
          </button>
          {comment.user.isCreator && (
            <span className={`px-1.5 py-0.5 rounded-md border text-[9px] font-bold flex items-center gap-0.5 ${
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] border-[var(--arv-brand-violet)]'
            }`}>
              <Crown className="w-2.5 h-2.5" /> Creator
            </span>
          )}
          {comment.user.isVerified && (
            <BadgeCheck className="w-3.5 h-3.5 text-[var(--arv-info)]" />
          )}
          {comment.isEdited && (
            <span className={`text-[10px] font-medium ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`}>
              (edited)
            </span>
          )}
          <span className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'} text-[11px] font-medium ml-auto`}>
            {formatTimeAgo(comment.createdAt)}
          </span>
        </div>

        {editingId === comment.id ? (
          <div className="mt-1.5 flex items-center gap-2">
            <input
              type="text"
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitEdit(comment.id, false)}
              maxLength={500}
              aria-label="Edit comment"
              className={`flex-1 text-xs rounded-xl px-3 py-1.5 border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                isDark ? 'bg-arv-surface-inset border-arv-line text-onmedia' : 'bg-arv-surface-inset border-arv-line text-arv-ink'
              }`}
            />
            <button
              type="button"
              disabled={savingEdit || !editDraft.trim()}
              onClick={() => submitEdit(comment.id, false)}
              aria-label="Save edited comment"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-onmedia cursor-pointer disabled:opacity-50"
              style={{ background: BRAND_GRADIENT }}
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              aria-label="Cancel edit"
              className={`min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg cursor-pointer ${isDark ? 'bg-arv-surface-inset text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]' : 'bg-arv-surface-secondary text-arv-ink-secondary'}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <p className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]' : 'text-arv-ink'} text-sm mt-1 leading-relaxed break-words font-normal`}>
            <RichText text={comment.text} stopPropagation />
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3 mt-2">
          <button
            type="button"
            onClick={() => onLike(comment.id, false, null)}
            className={`min-h-[32px] flex items-center gap-1 cursor-pointer transition-colors rounded px-1 -ml-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] hover:text-[var(--arv-error)]' : 'text-arv-ink-secondary hover:text-[var(--arv-error)]'}`}
          >
            <Heart
              className={`w-3.5 h-3.5 ${comment.isLiked ? 'fill-[var(--arv-error)] text-[var(--arv-error)] scale-110' : ''}`}
            />
            <span className="text-xs font-semibold tabular-nums">{comment.likes ?? '—'}</span>
          </button>

          {['❤️', '🔥', '👏', '😂'].map((emoji) => {
            const count = Number(comment.reactionCounts?.[emoji] || 0);
            const isReacted = comment.userReaction === emoji;
            if (count <= 0 && !isReacted) return null;
            return (
              <button
                key={emoji}
                type="button"
                onClick={() => onReact?.(comment.id, emoji, false, null)}
                aria-label={`Toggle ${emoji} reaction (${count})`}
                className={`min-h-[32px] inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border cursor-pointer transition-colors ${
                  isReacted
                    ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] text-[var(--arv-brand-violet)]'
                    : isDark
                      ? 'bg-arv-surface-inset border-arv-line text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:border-arv-line'
                      : 'bg-arv-surface-inset border-arv-line text-arv-ink hover:border-arv-line'
                }`}
              >
                <span>{emoji}</span>
                <span className="tabular-nums">{count}</span>
              </button>
            );
          })}

          <div className="relative" ref={reactionPickerRef}>
            <button
              type="button"
              onClick={() => setReactionPickerFor((prev) => (prev === comment.id ? null : comment.id))}
              aria-label="Choose reaction"
              aria-expanded={reactionPickerFor === comment.id}
              title="React"
              className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-full cursor-pointer text-xs transition-transform hover:scale-110 ${
                comment.userReaction ? 'opacity-100 text-[var(--arv-brand-violet)]' : 'opacity-60 hover:opacity-100'
              }`}
            >
              <Smile className="w-3.5 h-3.5" />
            </button>
            {reactionPickerFor === comment.id && (
              <div
                className={`absolute left-0 bottom-full mb-1.5 z-20 flex items-center gap-1 px-2 py-1 rounded-full border shadow-lg ${
                  isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-arv-surface-inset border-arv-line'
                }`}
              >
                {EMOJI_PRESETS.map((emoji) => (
                  <button
                    key={`pick-${emoji}`}
                    type="button"
                    onClick={() => {
                      setReactionPickerFor(null);
                      onReact?.(comment.id, emoji, false, null);
                    }}
                    aria-label={`React ${emoji}`}
                    className={`w-8 h-8 rounded-full flex items-center justify-center text-sm cursor-pointer hover:scale-125 transition-transform ${
                      comment.userReaction === emoji ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)]' : ''
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>

          {!commentsDisabled && (
            <button
              type="button"
              onClick={onReply}
              className={`min-h-[32px] px-1 flex items-center gap-1 cursor-pointer transition-colors text-xs font-semibold rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
              }`}
            >
              <Reply className="w-3.5 h-3.5" />
              <span>Reply</span>
            </button>
          )}

          {isCommentOwner ? (
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => startEdit(comment)}
                aria-label="Edit comment"
                className={`min-h-[32px] px-1 flex items-center gap-1 cursor-pointer transition-colors text-xs font-semibold ${
                  isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)] hover:text-onmedia' : 'text-arv-ink-muted hover:text-arv-ink'
                }`}
              >
                <Pencil className="w-3 h-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(comment.id, false, null)}
                aria-label="Delete comment"
                className={`min-h-[32px] px-1 flex items-center gap-1 cursor-pointer transition-colors text-xs font-semibold ${
                  isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)] hover:text-[var(--arv-error)]' : 'text-arv-ink-muted hover:text-[var(--arv-error)]'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          ) : currentUid ? (
            <button
              type="button"
              onClick={() => setReportingId((prev) => (prev === comment.id ? null : comment.id))}
              aria-label="Report comment"
              className={`min-h-[32px] px-1 flex items-center gap-1 cursor-pointer transition-colors text-xs font-semibold ml-auto ${
                isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)] hover:text-[var(--arv-warning)]' : 'text-arv-ink-muted hover:text-[var(--arv-warning)]'
              }`}
            >
              <Flag className="w-3 h-3" />
              <span>Report</span>
            </button>
          ) : null}
        </div>

        {reportingId === comment.id && (
          <div className={`mt-2 p-2 rounded-xl border flex flex-wrap items-center gap-1.5 ${
            isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-arv-surface-inset border-arv-line'
          }`}>
            <span className={`text-[11px] font-semibold mr-1 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`}>Reason:</span>
            {REPORT_REASONS.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={async () => {
                  await onReport(comment.id, r.id);
                  setReportingId(null);
                }}
                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors ${
                  isDark ? 'bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-onmedia' : 'bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-arv-ink'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        )}

        {replyCount > 0 && (
          <button
            type="button"
            onClick={toggleReplies}
            className={`min-h-[36px] text-xs font-bold mt-1.5 flex items-center gap-1.5 cursor-pointer rounded px-1 -ml-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              isDark ? 'text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)]'
            }`}
          >
            <span className="w-4 h-[1px] bg-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]" />
            {showReplies ? 'Hide' : 'View'} {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
          </button>
        )}

        <AnimatePresence>
          {showReplies && (replies.length > 0 || loadingReplies) && (
            <motion.div
              initial={motionEnabled ? { height: 0, opacity: 0 } : false}
              animate={{ height: 'auto', opacity: 1 }}
              exit={motionEnabled ? { height: 0, opacity: 0 } : undefined}
              className={`mt-3 pl-3 border-l space-y-3 ${isDark ? 'border-arv-line' : 'border-arv-line'}`}
            >
              {replies.map((reply) => {
                const isReplyOwner = Boolean(currentUid && reply.user?.id === currentUid);
                return (
                  <div key={reply.id} className="flex gap-2.5">
                    <button
                      type="button"
                      onClick={() => onProfileClick?.(reply.user?.id)}
                      aria-label={`View ${reply.user.username ? `@${reply.user.username}` : reply.user.name} profile`}
                      className="w-7 h-7 rounded-full flex-shrink-0 flex items-center justify-center text-onmedia font-bold text-[10px] overflow-hidden focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      {reply.user.avatar ? (
                        <LazyImage src={reply.user.avatar} alt={reply.user.name} className="w-full h-full rounded-full object-cover" />
                      ) : (
                        reply.user.name?.[0]?.toUpperCase() || '?'
                      )}
                    </button>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onProfileClick?.(reply.user?.id)}
                          className={`${isDark ? 'text-onmedia hover:text-[var(--arv-brand-violet)]' : 'text-arv-ink hover:text-[var(--arv-brand-violet)]'} font-semibold text-xs transition-colors`}
                        >
                          {reply.user.username ? `@${reply.user.username}` : reply.user.name}
                        </button>
                        {reply.user.isCreator && (
                          <span className={`px-1 py-0.5 rounded text-[8px] font-bold ${
                            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]'
                          }`}>
                            Creator
                          </span>
                        )}
                        {reply.isEdited && (
                          <span className={`text-[9px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`}>(edited)</span>
                        )}
                        <span className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'} text-[10px] ml-auto`}>
                          {formatTimeAgo(reply.createdAt)}
                        </span>
                      </div>

                      {editingId === reply.id ? (
                        <div className="mt-1 flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && submitEdit(reply.id, true)}
                            maxLength={500}
                            aria-label="Edit reply"
                            className={`flex-1 text-xs rounded-lg px-2.5 py-1 border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                              isDark ? 'bg-arv-surface-inset border-arv-line text-onmedia' : 'bg-arv-surface-inset border-arv-line text-arv-ink'
                            }`}
                          />
                          <button
                            type="button"
                            disabled={savingEdit || !editDraft.trim()}
                            onClick={() => submitEdit(reply.id, true)}
                            aria-label="Save edited reply"
                            className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md text-onmedia cursor-pointer disabled:opacity-50"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            <Check className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label="Cancel reply edit"
                            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md cursor-pointer ${isDark ? 'bg-arv-surface-inset text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]' : 'bg-arv-surface-secondary text-arv-ink-secondary'}`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <p className={`${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink'} text-xs mt-0.5 leading-relaxed break-words`}>
                          <RichText text={reply.text} stopPropagation />
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2.5 mt-1">
                        <button
                          type="button"
                          onClick={() => onLike(reply.id, true, comment.id)}
                          className={`min-h-[28px] flex items-center gap-1 cursor-pointer transition-colors ${
                            isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] hover:text-[var(--arv-error)]' : 'text-arv-ink-secondary hover:text-[var(--arv-error)]'
                          }`}
                        >
                          <Heart
                            className={`w-3 h-3 ${reply.isLiked ? 'fill-[var(--arv-error)] text-[var(--arv-error)]' : ''}`}
                          />
                          <span className="text-[10px] font-semibold tabular-nums">{reply.likes ?? '—'}</span>
                        </button>
                        {['❤️', '🔥', '👏', '😂'].map((emoji) => {
                          const count = Number(reply.reactionCounts?.[emoji] || 0);
                          const isReacted = reply.userReaction === emoji;
                          if (count <= 0 && !isReacted) return null;
                          return (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => onReact?.(reply.id, emoji, true, comment.id)}
                              aria-label={`Toggle ${emoji} reaction (${count})`}
                              className={`min-h-[28px] inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold border cursor-pointer transition-colors ${
                                isReacted
                                  ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] text-[var(--arv-brand-violet)]'
                                  : isDark
                                    ? 'bg-arv-surface-inset border-arv-line text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:border-arv-line'
                                    : 'bg-arv-surface-inset border-arv-line text-arv-ink hover:border-arv-line'
                              }`}
                            >
                              <span>{emoji}</span>
                              <span className="tabular-nums">{count}</span>
                            </button>
                          );
                        })}
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setReactionPickerFor((prev) => (prev === reply.id ? null : reply.id))}
                            aria-label="Choose reaction for reply"
                            aria-expanded={reactionPickerFor === reply.id}
                            title="React"
                            className={`min-w-[28px] min-h-[28px] flex items-center justify-center rounded-full cursor-pointer text-xs transition-transform hover:scale-110 ${
                              reply.userReaction ? 'opacity-100 text-[var(--arv-brand-violet)]' : 'opacity-60 hover:opacity-100'
                            }`}
                          >
                            <Smile className="w-3 h-3" />
                          </button>
                          {reactionPickerFor === reply.id && (
                            <div
                              className={`absolute left-0 bottom-full mb-1.5 z-20 flex items-center gap-1 px-2 py-1 rounded-full border shadow-lg ${
                                isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-arv-surface-inset border-arv-line'
                              }`}
                            >
                              {EMOJI_PRESETS.map((emoji) => (
                                <button
                                  key={`pick-reply-${emoji}`}
                                  type="button"
                                  onClick={() => {
                                    setReactionPickerFor(null);
                                    onReact?.(reply.id, emoji, true, comment.id);
                                  }}
                                  aria-label={`React ${emoji} to reply`}
                                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs cursor-pointer hover:scale-125 transition-transform ${
                                    reply.userReaction === emoji ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)]' : ''
                                  }`}
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        {isReplyOwner ? (
                          <>
                            <button
                              type="button"
                              onClick={() => startEdit(reply)}
                              aria-label="Edit reply"
                              className={`min-h-[28px] px-1 text-[10px] font-semibold cursor-pointer transition-colors ${
                                isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)] hover:text-onmedia' : 'text-arv-ink-muted hover:text-arv-ink'
                              }`}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => onDelete(reply.id, true, comment.id)}
                              aria-label="Delete reply"
                              className={`min-h-[28px] px-1 text-[10px] font-semibold cursor-pointer transition-colors ${
                                isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)] hover:text-[var(--arv-error)]' : 'text-arv-ink-muted hover:text-[var(--arv-error)]'
                              }`}
                            >
                              Delete
                            </button>
                          </>
                        ) : currentUid ? (
                          <button
                            type="button"
                            onClick={() => setReportingId((prev) => (prev === reply.id ? null : reply.id))}
                            aria-label="Report reply"
                            className={`min-h-[28px] px-1 text-[10px] font-semibold cursor-pointer transition-colors ${
                              isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)] hover:text-[var(--arv-warning)]' : 'text-arv-ink-muted hover:text-[var(--arv-warning)]'
                            }`}
                          >
                            Report
                          </button>
                        ) : null}
                      </div>

                      {reportingId === reply.id && (
                        <div className={`mt-1.5 p-1.5 rounded-lg border flex flex-wrap items-center gap-1 ${
                          isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-arv-surface-inset border-arv-line'
                        }`}>
                          {REPORT_REASONS.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={async () => {
                                await onReport(reply.id, r.id);
                                setReportingId(null);
                              }}
                              className={`min-h-[28px] px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                                isDark ? 'bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-onmedia' : 'bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-arv-ink'
                              }`}
                            >
                              {r.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {loadingReplies && (
                <div className="flex items-center gap-2 py-1 text-xs text-[var(--arv-brand-violet)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Loading replies...</span>
                </div>
              )}

              {!loadingReplies && hasMoreReplies && (
                <button
                  type="button"
                  onClick={() => onLoadReplies?.(comment.id, { reset: replies.length === 0 })}
                  className={`min-h-[36px] px-2 -ml-2 text-[11px] font-semibold cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                    isDark ? 'text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)]'
                  }`}
                >
                  Load more replies
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});

CommentItem.displayName = 'CommentItem';
CommentItem.propTypes = {
  comment: PropTypes.object.isRequired,
  isDark: PropTypes.bool,
  motionEnabled: PropTypes.bool,
  currentUid: PropTypes.string,
  forceExpandReplies: PropTypes.bool,
  loadingReplies: PropTypes.bool,
  hasMoreReplies: PropTypes.bool,
  blockedUserIds: PropTypes.instanceOf(Set),
  commentsDisabled: PropTypes.bool,
  onProfileClick: PropTypes.func,
  onLike: PropTypes.func.isRequired,
  onReact: PropTypes.func,
  onReply: PropTypes.func.isRequired,
  onEdit: PropTypes.func.isRequired,
  onReport: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  onLoadReplies: PropTypes.func,
};

VideoComments.propTypes = {
  isOpen: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  video: PropTypes.object,
  onCommentAdded: PropTypes.func,
  onCommentDeleted: PropTypes.func,
};

export default VideoComments;
