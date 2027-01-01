// src/services/commentService.js

const COMMENTS_CONFIG = {
  MAX_DEPTH: 6,
  MAX_COMMENT_LENGTH: 1000,
  MIN_COMMENT_LENGTH: 1,
  CACHE_EXPIRY: 5 * 60 * 1000,
  PAGINATION_LIMIT: 50,
  MAX_FETCH_LIMIT: 200,
  REAL_TIME_UPDATE_INTERVAL: 2000,
  SPAM_CHECK_THRESHOLD: 3,
  MENTION_LIMIT: 10,
  REPLY_DEPTH_LIMIT: 4,
  REACTION_ARRAY_CAP: 200,
};

import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { cacheManager } from '../utils/CacheManager.js';
import {
  LOCAL_COMMENTS_PREFIX,
  getLocalComments,
  saveLocalComment,
  removeLocalComment,
} from '../utils/localContentCache.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import { pickDisplayName, deriveHandle, resolveActorName } from './profileReadModel.js';
import { countersManager } from '../utils/CountersManager.js';
import { offlineQueue } from '../utils/OfflineQueue.js';
import { logger } from '../utils/Logger.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { errorHandler } from '../utils/ErrorHandler.js';
import { extractHashtags, extractMentions, extractUrls, resolveHandlesToUsers } from '../utils/entityParser.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
} from '../utils/sparkIndexHints.js';

// Moderation states a reader may still see. `pending` is the pre-scan state and
// `pending_manual_review` is "flagged but shown until a human decides" (written
// with isHidden=false). Only `rejected`/`removed` hide, and those are always
// written together with isHidden=true. Excluding `pending_manual_review` here
// made a mildly-flagged comment vanish from the thread the moment the async
// moderation trigger flipped it off `pending` — a comment-reliability bug.
const VISIBLE_COMMENT_MODERATION_STATUSES = ['approved', 'pending', 'pending_manual_review'];

const COMMENT_REACTION_ARRAY_CAP = COMMENTS_CONFIG.REACTION_ARRAY_CAP;

class UltimateCommentService {
  constructor() {
    this.firestore = null;
    this.initialized = false;
    this.cache = cacheManager.namespace('comments', COMMENTS_CONFIG.CACHE_EXPIRY);
    this.viewerStateCache = new Map();
    this.viewerHydrationInflight = new Map();
    this.realtimeSubscriptions = new Map();
    this.activeUsers = new Map();
    this.batchOperations = [];
    this.lastCleanup = Date.now();
    this.cleanupInterval = null;
    this._spamWindow = new Map();

    logger.warn('// Ultimate Comment Service V10 - Billion‑User Scale');
  }

  async initialize() {
    if (this.initialized) return this.firestore;

    try {
      logger.warn('// Initializing Comment Service...');

      // Load Firebase
      const firebase = await import('../firebase/firebase.js');
      this.firestore = await firebase.getFirestoreInstance();

      if (!this.firestore) {
        throw new Error('Failed to get Firestore instance');
      }

      const firestoreModule = await import('firebase/firestore');
      this.firestoreModule = firestoreModule;

      this.firestoreMethods = {
        collection: firestoreModule.collection,
        addDoc: firestoreModule.addDoc,
        getDoc: firestoreModule.getDoc,
        getDocs: firestoreModule.getDocs,
        setDoc: firestoreModule.setDoc,
        updateDoc: firestoreModule.updateDoc,
        deleteDoc: firestoreModule.deleteDoc,
        query: firestoreModule.query,
        where: firestoreModule.where,
        orderBy: firestoreModule.orderBy,
        limit: firestoreModule.limit,
        startAfter: firestoreModule.startAfter,
        startAt: firestoreModule.startAt,
        endAt: firestoreModule.endAt,
        serverTimestamp: firestoreModule.serverTimestamp,
        increment: firestoreModule.increment,
        arrayUnion: firestoreModule.arrayUnion,
        arrayRemove: firestoreModule.arrayRemove,
        doc: firestoreModule.doc,
        writeBatch: firestoreModule.writeBatch,
        onSnapshot: firestoreModule.onSnapshot,
        getCountFromServer: firestoreModule.getCountFromServer,
        disableNetwork: firestoreModule.disableNetwork,
        enableNetwork: firestoreModule.enableNetwork,
        runTransaction: firestoreModule.runTransaction,
        sum: firestoreModule.sum,
        average: firestoreModule.average,
        count: firestoreModule.count
      };

      this.initialized = true;

      // Initialization is lazy: constructing the service must not open a
      // Firestore connection, so the periodic cache cleanup is armed on first
      // real use instead.
      if (!this.cleanupInterval) {
        this.cleanupInterval = unrefTimer(setInterval(() => this.cleanupStaleData(), 60 * 1000));
      }

      logger.warn('// Comment service initialized successfully');
      return this.firestore;

    } catch (error) {
      logger.error('❌ Comment service initialization failed:', error);
      throw this._enhanceError(error, 'Failed to initialize comment service');
    }
  }

  async _ensureInitialized() {
    if (!this.initialized || !this.firestore) {
      await this.initialize();
    }
    return this.firestore;
  }

  /**
   * The viewer whose block/mute relationships apply to a read. Prefers the
   * caller-supplied id (screens pass the live session uid) and falls back to
   * the live Firebase session, so no screen can leak a blocked author's
   * comments by simply omitting the option.
   */
  async _resolveViewerId(explicitViewerId) {
    if (explicitViewerId) return explicitViewerId;
    try {
      const { getAuthInstance } = await import('../firebase/firebase.js');
      if (typeof getAuthInstance !== 'function') return null;
      const auth = await getAuthInstance();
      return auth?.currentUser?.uid || null;
    } catch (err) {
      // Without a viewer we cannot prove the block/mute filter. Withhold the
      // comment read rather than returning unfiltered content.
      logger.error('Comment viewer resolution failed; withholding comments', { error: err?.message });
      throw err;
    }
  }

  /**
   * Creators whose comments must not surface for the viewer: blocked,
   * blocked-by and muted. Delegates to the graph spine (bounded, fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure must withhold comments, not show unfiltered ones.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async createComment(postId, userId, content, options = {}) {
    const startTime = Date.now();
    const operationId = `comment_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    try {
      await this._ensureInitialized();

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await offlineQueue.enqueue({
          type: 'comment.create',
          payload: { postId, userId, content, options },
          idempotencyKey: operationId,
          ownerUid: userId,
        });
        return { success: true, offlineQueued: true, operationId };
      }

      logger.debug('Creating comment', {
        operationId,
        postId,
        userId,
        contentLength: typeof content === 'string' ? content.length : 0,
        parentId: options.parentId || 'none'
      });

      const validation = this._validateComment(content, userId, options);
      if (!validation.valid) {
        throw new Error(`Comment validation failed: ${validation.errors.join(', ')}`);
      }

      // Enforce post-level comment permissions (enableComments / commentMode)
      let postAuthorId = null;
      let postHashtags = [];
      if (options.targetType !== 'legacy_video' && options.targetType !== 'story') {
        try {
          const postSnap = await this.firestoreMethods.getDoc(
            this.firestoreMethods.doc(this.firestore, 'posts', postId)
          );
          if (postSnap.exists()) {
            const p = postSnap.data() || {};
            postAuthorId = p.authorId || null;
            postHashtags = Array.isArray(p.hashtags) ? p.hashtags : [];
            const commentMode = p.engagementControls?.commentMode || 'everyone';
            const commentsOff =
              p.enableComments === false ||
              p.commentsEnabled === false ||
              p.allowComments === false ||
              p.engagementControls?.enableComments === false ||
              commentMode === 'off';
            if (commentsOff) {
              throw new Error('Comments are turned off for this post.');
            }
            if (p.authorId && p.authorId !== userId && (commentMode === 'followers' || commentMode === 'friends')) {
              const { getSocialGraphService } = await import('./socialGraphService.js');
              const rel = await getSocialGraphService().getRelationship(userId, p.authorId);
              if (commentMode === 'followers' && !rel?.isFollowing) {
                throw new Error('Only followers of the author can comment on this post.');
              }
              if (commentMode === 'friends' && (!rel?.isFollowing || !rel?.isFollower)) {
                throw new Error('Only friends (mutual followers) can comment on this post.');
              }
            }
          }
        } catch (permErr) {
          if (
            /turned off|Only followers|Only friends/i.test(permErr?.message || '')
          ) {
            throw permErr;
          }
          logger.warn('Comment permission lookup skipped', { postId, error: permErr?.message });
        }
      }

      const spamCheck = await this._checkSpamRate(userId);
      if (!spamCheck.allowed) {
        throw new Error(`Rate limit exceeded. Please wait ${spamCheck.waitTime} seconds`);
      }

      const safeText = typeof content === 'string' ? content : '';
      const extracted = this._extractMetadata(safeText);

      // Identity honesty: a missing name resolves to the real uid prefix
      // (never a generic word like "Creator"/"Member", which reads as an
      // invented person) and a missing handle stays empty (the UI omits the
      // `@handle`) — never a synthetic `user_<uid>` that reads as a real account.
      const commentAuthorName = resolveActorName([options.userName], userId);
      const commentData = {
        postId,
        targetId: postId,
        targetType: options.targetType || 'post',
        userId,
        userAvatar: getSafeAvatarUrl(options.userAvatar, commentAuthorName, userId),
        userName: commentAuthorName,
        userUsername: deriveHandle(options.userUsername) || '',
        content: safeText.trim(),
        type: options.type || 'text',
        ...(options.mediaUrl ? { mediaUrl: options.mediaUrl } : {}),
        parentId: options.parentId || null,
        replyToId: options.replyToId || null,
        replyToUsername: options.replyToUsername || null,
        depth: options.depth || 0,
        path: options.path || `${postId}.${Date.now()}`,

        mentions: extracted.mentions,
        hashtags: extracted.hashtags,
        links: extracted.links,
        language: extracted.language,

        likes: 0,
        dislikes: 0,
        replies: 0,
        likesBy: [],
        dislikesBy: [],

        isEdited: false,
        isDeleted: false,
        isPinned: false,
        isFeatured: false,
        isSpam: false,
        isHidden: false,
        isLocked: false,
        // Fail-open visibility default. The `moderateComment` onCreate trigger
        // (functions/comments.js) overwrites this with the real verdict; the
        // numeric `moderationScore` is server-written only (a client-seeded 0
        // presented "not yet scored" as a measured zero).
        moderationStatus: 'pending',

        createdAt: this.firestoreMethods.serverTimestamp(),
        updatedAt: this.firestoreMethods.serverTimestamp(),
        lastActivityAt: this.firestoreMethods.serverTimestamp(),

        version: 'v2',
        _operationId: operationId,
        _clientCreatedAt: new Date().toISOString()
      };

      const commentsRef = this.firestoreMethods.collection(this.firestore, 'comments');
      const docRef = await this.firestoreMethods.addDoc(commentsRef, commentData);
      const commentId = docRef.id;

      // The post-comment counter is a sharded counter on `posts/{postId}`.
      // Canonical Sparks live on `posts/{postId}` so their comments increment the
      // post shard directly; only un-migrated legacy `videos/{id}` items pass
      // `targetType: 'legacy_video'` (which are tallied by `aggregateVideoComments`).
      if (options.targetType !== 'legacy_video' && options.targetType !== 'video') {
        if (options.targetType !== 'story') {
          await countersManager.increment({ docPath: `posts/${postId}`, field: 'comments' });
        }
      }

      if (options.parentId) {
        await countersManager.increment({ docPath: `comments/${options.parentId}`, field: 'replies' });
        const parentRef = this.firestoreMethods.doc(this.firestore, 'comments', options.parentId);
        await this.firestoreMethods.updateDoc(parentRef, {
          updatedAt: this.firestoreMethods.serverTimestamp(),
          lastActivityAt: this.firestoreMethods.serverTimestamp()
        }).catch((e) => logger.warn('Parent comment timestamp update skipped', { parentId: options.parentId, error: e?.message }));
      }

      if (extracted.mentions.length > 0) {
        this._processMentions(extracted.mentions, {
          commentId,
          postId,
          targetType: options.targetType || 'post',
          userId,
          userName: options.userName,
          content: content.substring(0, 100)
        }).catch((e) => logger.warn('Comment mentions processing failed', { commentId, error: e?.message }));
      }

      // Social loop: notify the post author (top-level comments only - replies
      // have their own _notifyReply) + award comment_created XP to the author.
      // Both are best-effort and never break the comment write.
      if (!options.parentId && options.targetType !== 'story') {
        this._notifyPostAuthor(postId, userId, commentId, options.targetType).catch((e) =>
          logger.warn('Comment author notification failed', { commentId, error: e?.message }));
      }
      this._awardCommentXp(userId, commentId).catch((e) =>
        logger.warn('comment_created XP award failed', { commentId, error: e?.message }));

      this._invalidatePostCache(postId);

      const clientNow = new Date();
      const clientNowIso = clientNow.toISOString();
      const resolvedComment = {
        ...commentData,
        id: commentId,
        createdAt: clientNow,
        updatedAt: clientNow,
        lastActivityAt: clientNow,
      };

      if (typeof window !== 'undefined') {
        if (LOCAL_COMMENTS_PREFIX) {
          saveLocalComment(postId, {
            ...commentData,
            id: commentId,
            createdAt: clientNowIso,
            updatedAt: clientNowIso,
            lastActivityAt: clientNowIso,
          }, userId);
        }
        try {
          window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
            detail: {
              type: 'comment_added',
              postId,
              commentId,
              parentId: options.parentId || null,
              targetType: options.targetType || 'post',
            },
          }));
        } catch (error) { logIgnored('src/services/commentService.js:373')(error); /* ignore */ }
      }

      auditLogger.log('content.comment', { userId, meta: { commentId, postId, parentId: options.parentId || null } });
      import('./userEventService.js')
        .then(({ getUserEventService }) => getUserEventService().record('comment', {
          userId,
          postId,
          targetId: commentId,
          authorId: postAuthorId,
          topics: postHashtags,
        }))
        .catch((err) => logger.debug('Comment event write skipped', { commentId, error: err?.message }));
      import('./productAnalyticsService.js')
        .then(({ recordProductEvent }) => recordProductEvent('comment_created', { targetId: commentId }))
        .catch((err) => logger.debug('Product comment event skipped', { commentId, error: err?.message }));

      return {
        success: true,
        commentId,
        comment: resolvedComment,
        operationId,
        duration: Date.now() - startTime
      };

    } catch (error) {
      logger.error('Create comment failed', { error: error.message, postId, userId });
      throw this._enhanceError(error, 'Failed to create comment');
    }
  }

  async getCommentsByPost(postId, options = {}) {
    const startTime = Date.now();

    try {
      await this._ensureInitialized();

      // Block/mute enforcement: a blocked, blocked-by or muted author's
      // comments must not surface to the viewer. Every other read surface
      // (feed, notifications, search, ranking, stories, live, videos) resolves
      // this through the graph spine; the comment thread previously did not, so
      // blocking someone still showed their comments under a post.
      const viewerId = await this._resolveViewerId(options.viewerId);
      const {
        cacheFirst: _cacheFirstHint,
        expectedCount: _expectedCountHint,
        knownPinnedCommentId: _knownPinnedHint,
        ...cacheKeyOptions
      } = options;
      const cacheKey = `post_comments_${postId}_${viewerId || 'anon'}_${JSON.stringify(cacheKeyOptions)}`;

      if (options.cacheFirst !== false) {
        const cached = this.cache.get(cacheKey);
        const allowCachedEmpty = options.expectedCount === 0 && (!cached?.comments || cached.comments.length === 0);
        if (
          cached &&
          Date.now() - cached.timestamp < COMMENTS_CONFIG.CACHE_EXPIRY &&
          ((Array.isArray(cached.comments) && cached.comments.length > 0) || allowCachedEmpty)
        ) {
          return {
            success: true,
            comments: cached.comments,
            total: cached.total,
            // A cache hit must carry the pagination fields too: returning only
            // `comments` left `hasMore`/`nextCursor` undefined, which the
            // drawer reads as "no more" (load-more disabled on a warm cache).
            hasMore: cached.hasMore,
            nextCursor: cached.nextCursor,
            lastComment: cached.lastComment ?? null,
            cached: true,
            duration: Date.now() - startTime
          };
        }
      }

      const commentsRef = this.firestoreMethods.collection(this.firestore, 'comments');
      // Resolve the viewer's hidden-author set while the page query runs; both
      // are independent and awaiting them in series added a full round trip to
      // every comment open.
      const hiddenAuthorsPromise = this._getHiddenAuthors(viewerId);

      // Callers pass the cursor as `startAfter` (the drawer's name); accept
      // `cursor` too. The paginated query never applied a cursor, so the
      // drawer's "load more" re-fetched page 1 forever and (deduped by id)
      // never appended anything.
      const afterId = options.startAfter || options.cursor;
      const pageSize = Math.min(
        Number(options.limit) || COMMENTS_CONFIG.PAGINATION_LIMIT,
        COMMENTS_CONFIG.MAX_FETCH_LIMIT
      );

      // Kick off pinned-comment resolution concurrently with the page query so
      // it never adds a sequential round trip after getDocs resolves.
      let pinnedLookupPromise = null;
      if (!afterId && options.includePinned !== false) {
        if (options.knownPinnedCommentId === null) {
          pinnedLookupPromise = Promise.resolve(null);
        } else if (typeof options.knownPinnedCommentId === 'string' && options.knownPinnedCommentId) {
          const knownPid = options.knownPinnedCommentId;
          pinnedLookupPromise = this.firestoreMethods
            .getDoc(this.firestoreMethods.doc(this.firestore, 'comments', knownPid))
            .catch(() => null);
        } else {
          pinnedLookupPromise = this.firestoreMethods
            .getDoc(this.firestoreMethods.doc(this.firestore, 'posts', postId))
            .then((postSnap) => {
              const pid = postSnap.exists() ? postSnap.data()?.pinnedCommentId : null;
              if (!pid) return null;
              return this.firestoreMethods.getDoc(
                this.firestoreMethods.doc(this.firestore, 'comments', pid)
              );
            })
            .catch(() => null);
        }
      }

      let snapshot;
      let usedFallback = false;
      let firestoreQueryError = null;
      const runSimpleCommentsQuery = async () => {
        const probeFields = ['postId', 'targetId'];
        if (options.targetType === 'legacy_video' || options.targetType === 'video') {
          probeFields.push('videoId');
        } else if (options.targetType === 'story') {
          probeFields.push('storyId');
        }

        const results = await Promise.allSettled(
          probeFields.map((field) => {
            const simpleQ = this.firestoreMethods.query(
              commentsRef,
              this.firestoreMethods.where(field, '==', postId),
              this.firestoreMethods.limit(COMMENTS_CONFIG.MAX_FETCH_LIMIT)
            );
            return this.firestoreMethods.getDocs(simpleQ);
          })
        );
        let lastSnap = { forEach: () => {}, size: 0, empty: true, docs: [] };
        let firstErr = null;
        for (const res of results) {
          if (res.status === 'fulfilled') {
            lastSnap = res.value;
            if (res.value && !res.value.empty) {
              return res.value;
            }
          } else if (!firstErr) {
            firstErr = res.reason;
          }
        }
        if (firstErr && lastSnap.empty) {
          throw firstErr;
        }
        return lastSnap;
      };
      if (hasSparkIndexHint('comments_post_order')) {
        usedFallback = true;
        try {
          snapshot = await runSimpleCommentsQuery();
        } catch (innerErr) {
          logger.warn('Simple query error, continuing to local cache:', innerErr.message);
          firestoreQueryError = innerErr;
          snapshot = { forEach: () => {}, size: 0, empty: true, docs: [] };
        }
      } else {
        try {
          const conditions = [
            this.firestoreMethods.where('postId', '==', postId),
            this.firestoreMethods.where('isDeleted', '==', false),
            this.firestoreMethods.where('isHidden', '==', false),
            this.firestoreMethods.where('moderationStatus', 'in', VISIBLE_COMMENT_MODERATION_STATUSES),
          ];
          if (options.nested !== true && (options.parentId === null || options.parentId === undefined)) {
            conditions.push(this.firestoreMethods.where('parentId', '==', null));
          } else if (options.parentId && options.parentId !== 'all') {
            conditions.push(this.firestoreMethods.where('parentId', '==', options.parentId));
          }
          conditions.push(this.firestoreMethods.orderBy('createdAt', 'desc'));
          if (afterId) {
            const cursorRef = this.firestoreMethods.doc(this.firestore, 'comments', afterId);
            const cursorSnap = await this.firestoreMethods.getDoc(cursorRef);
            if (cursorSnap.exists()) {
              conditions.push(this.firestoreMethods.startAfter(cursorSnap));
            }
          }
          conditions.push(this.firestoreMethods.limit(pageSize));
          const q = this.firestoreMethods.query(commentsRef, ...conditions);
          snapshot = await this.firestoreMethods.getDocs(q);
          // Legacy/imported comment docs may omit `isHidden`, `moderationStatus`, or explicit `parentId: null`,
          // causing the strict compound query to return 0 rows even when comments exist (or stats lagged at 0).
          if (!afterId && snapshot?.empty && options.skipEmptyFallback !== true) {
            try {
              const simpleSnap = await runSimpleCommentsQuery();
              if (simpleSnap && !simpleSnap.empty) {
                snapshot = simpleSnap;
                usedFallback = true;
              }
            } catch (fallbackErr) {
              logger.debug('Empty-page comment fallback skipped', { postId, error: fallbackErr?.message });
            }
          }
        } catch (indexErr) {
          if (isMissingIndexError(indexErr)) markSparkIndexMissing('comments_post_order');
          logger.warn('Compound index query failed, using resilient simple query:', indexErr.message);
          usedFallback = true;
          try {
            snapshot = await runSimpleCommentsQuery();
          } catch (innerErr) {
            logger.warn('Simple query error, continuing to local cache:', innerErr.message);
            firestoreQueryError = innerErr;
            snapshot = { forEach: () => {}, size: 0, empty: true, docs: [] };
          }
        }
      }

      const hiddenAuthors = await hiddenAuthorsPromise;
      const comments = [];
      const commentMap = new Map();

      if (snapshot && !snapshot.empty) {
        snapshot.forEach(docSnap => {
          const data = docSnap.data();
          if (data.isDeleted || data.isHidden) return;
          if (data.moderationStatus === 'rejected' || data.moderationStatus === 'removed') return;
          if (hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId)) return;
          if (options.nested !== true && (options.parentId === null || options.parentId === undefined)) {
            if (data.parentId) return;
          } else if (options.parentId && options.parentId !== 'all') {
            if (data.parentId !== options.parentId) return;
          }
          const comment = {
            id: docSnap.id,
            ...data,
            createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
            updatedAt: data.updatedAt?.toDate?.() || new Date()
          };

          comments.push(comment);
          commentMap.set(docSnap.id, comment);
        });
      }

      // Merge local-first persistent comments from unified local cache
      if (typeof window !== 'undefined') {
        try {
          const localStored = getLocalComments(postId, viewerId);
          if (Array.isArray(localStored)) {
            localStored.forEach(lc => {
              if (lc && lc.id && !commentMap.has(lc.id)) {
                if (lc.isDeleted || lc.isHidden) return;
                if (lc.moderationStatus === 'rejected' || lc.moderationStatus === 'removed') return;
                if (hiddenAuthors.size > 0 && hiddenAuthors.has(lc.userId)) return;
                if (options.nested !== true && (options.parentId === null || options.parentId === undefined)) {
                  if (lc.parentId) return;
                } else if (options.parentId && options.parentId !== 'all') {
                  if (lc.parentId !== options.parentId) return;
                }
                const comment = {
                  ...lc,
                  createdAt: lc.createdAt ? new Date(lc.createdAt) : new Date(),
                  updatedAt: lc.updatedAt ? new Date(lc.updatedAt) : new Date()
                };
                comments.push(comment);
                commentMap.set(lc.id, comment);
              }
            });
          }
        } catch (e) {
          logger.warn('Local comment cache read failed', { error: e?.message });
        }
      }

      // The fallback query has no `parentId` filter, no ordering and a single
      // wide page, so the visible page must be built here: sort, then slice,
      // and let `hasMore` reflect what was actually cut (it previously compared
      // the 200-doc cap against a 30-doc page size and always said "no more",
      // leaving every root comment past the cap unreadable).
      let fallbackHasMore = false;
      let fallbackCursorMissing = false;
      let fallbackPageLastId = null;
      if (usedFallback) {
        comments.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        if (afterId) {
          const cursorIndex = comments.findIndex((c) => c.id === afterId);
          if (cursorIndex !== -1) {
            comments.splice(0, cursorIndex + 1);
          } else {
            // The cursor is older than the bounded fallback window. Replaying
            // page 1 under an advanced cursor would duplicate it forever.
            comments.length = 0;
            fallbackCursorMissing = true;
          }
        }
        if (comments.length > pageSize) {
          comments.length = pageSize;
          fallbackHasMore = true;
        }
        fallbackPageLastId = comments[comments.length - 1]?.id || null;
      }

      // A pinned comment is often older than page 1, and `rankComments` can
      // only promote a comment it has — include it if missing from page 1.
      if (pinnedLookupPromise) {
        try {
          const pinnedSnap = await pinnedLookupPromise;
          if (pinnedSnap && pinnedSnap.exists() && !commentMap.has(pinnedSnap.id)) {
            const data = pinnedSnap.data();
            const hiddenAuthor = hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId);
            const visible = !data.isDeleted && !data.isHidden
              && data.moderationStatus !== 'rejected' && data.moderationStatus !== 'removed'
              && !hiddenAuthor;
            if (visible) {
              const pinned = {
                id: pinnedSnap.id,
                ...data,
                createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
                updatedAt: data.updatedAt?.toDate?.() || new Date(),
              };
              comments.push(pinned);
              commentMap.set(pinnedSnap.id, pinned);
            }
          }
        } catch (pinnedErr) {
          logger.debug('Pinned comment lookup skipped', { postId, error: pinnedErr?.message });
        }
      }

      if (firestoreQueryError && comments.length === 0) {
        return {
          success: false,
          comments: [],
          error: firestoreQueryError.message || 'Failed to load comments',
          duration: Date.now() - startTime
        };
      }

      // Overlay first: viewer hydration decides whether a like/dislike doc is
      // worth reading from the counts, and the seeded `likes` field is 0 until
      // the sharded overlay lands. Running them together let the hydration read
      // a fabricated 0 and render an already-liked comment as unliked.
      await this._overlayReactionCounts(comments);
      await this._hydrateViewerState(comments, viewerId);

      let processedComments = comments;
      if (options.nested === true && (options.parentId === null || options.parentId === undefined || options.parentId === 'all')) {
        processedComments = this._buildNestedComments(comments);
      }

      if (options.sortBy) {
        processedComments = this._sortComments(processedComments, options.sortBy);
      }

      const hasMore = usedFallback ? (fallbackCursorMissing ? false : fallbackHasMore) : snapshot.size === pageSize;
      // In fallback mode `snapshot.docs` is the raw 200-doc window, not the
      // sorted/sliced page. Anchoring on its last doc pointed at a row that may
      // be filtered out of `comments`, so the next request could not find the
      // cursor and re-served page 1. Anchor on the last row actually served.
      const nextCursor = usedFallback
        ? (hasMore ? fallbackPageLastId : null)
        : (hasMore
            ? (snapshot.docs?.length ? snapshot.docs[snapshot.docs.length - 1].id : (comments[comments.length - 1]?.id || null))
            : null);

      if (!firestoreQueryError && processedComments.length > 0) {
        this.cache.set(cacheKey, {
          comments: processedComments,
          timestamp: Date.now(),
          count: processedComments.length,
          total: snapshot.size,
          hasMore,
          nextCursor,
          lastComment: comments.length > 0 ? comments[comments.length - 1] : null
        });
      }

      return {
        success: true,
        comments: processedComments,
        total: snapshot.size,
        hasMore,
        nextCursor,
        lastComment: comments.length > 0 ? comments[comments.length - 1] : null,
        cached: false,
        duration: Date.now() - startTime
      };

    } catch (error) {
      logger.error(`❌ Get comments for post ${postId} failed:`, error);
      return {
        success: false,
        comments: [],
        error: error.message,
        duration: Date.now() - startTime
      };
    }
  }

  async getComment(commentId, options = {}) {
    try {
      await this._ensureInitialized();
      const viewerId = await this._resolveViewerId(options.viewerId);
      const includeDeleted = options.includeDeleted === true;

      const cacheKey = `comment_${commentId}_${viewerId || 'anon'}`;
      if (!includeDeleted && options.cacheFirst !== false) {
        const cached = this.cache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < COMMENTS_CONFIG.CACHE_EXPIRY) {
          if (cached.comment?.isDeleted === true || cached.comment?.isHidden === true) {
            this.cache.delete(cacheKey);
          } else {
            return { success: true, comment: cached.comment, cached: true };
          }
        }
      }

      const commentRef = this.firestoreMethods.doc(this.firestore, 'comments', commentId);
      const commentSnap = await this.firestoreMethods.getDoc(commentRef);

      if (!commentSnap.exists()) {
        return { success: false, error: 'Comment not found', commentId };
      }

      const commentData = commentSnap.data();
      if (!includeDeleted && (commentData.isDeleted === true || commentData.isHidden === true)) {
        return { success: false, error: 'Comment not found', commentId };
      }
      const comment = {
        id: commentSnap.id,
        ...commentData,
        createdAt: commentData.createdAt?.toDate?.() || (commentData.createdAt ? new Date(commentData.createdAt) : new Date()),
        updatedAt: commentData.updatedAt?.toDate?.() || (commentData.updatedAt ? new Date(commentData.updatedAt) : new Date())
      };
      // A direct comment read is a content surface: a blocked/muted author's
      // comment must not be retrievable by id.
      if (viewerId && comment.userId && comment.userId !== viewerId) {
        const hidden = await this._getHiddenAuthors(viewerId);
        if (hidden.has(comment.userId)) {
          return { success: false, error: 'Comment not found', commentId };
        }
      }
      await this._overlayReactionCounts([comment]);
      await this._hydrateViewerState([comment], viewerId);

      this.cache.set(cacheKey, { comment, timestamp: Date.now() });

      return { success: true, comment, cached: false };

    } catch (error) {
      logger.error(`❌ Get comment ${commentId} failed:`, error);
      return { success: false, error: error.message, commentId };
    }
  }

  async updateComment(commentId, userId, updates) {
    try {
      await this._ensureInitialized();

      const comment = await this.getComment(commentId, { viewerId: userId });
      if (!comment.success || comment.comment.userId !== userId) {
        throw new Error('You can only edit your own comments');
      }

      if (comment.comment.isDeleted) {
        throw new Error('This comment has been deleted');
      }
      if (comment.comment.isLocked) {
        throw new Error('This comment thread has been locked');
      }

      if (updates.content !== undefined) {
        const validation = this._validateComment(updates.content, userId);
        if (!validation.valid) {
          throw new Error(`Comment validation failed: ${validation.errors.join(', ')}`);
        }

        // Store comment edit history subcollection record (v8.0)
        const historyRef = this.firestoreMethods.collection(this.firestore, 'comments', commentId, 'history');
        await this.firestoreMethods.addDoc(historyRef, {
          previousContent: comment.comment.content,
          editedAt: this.firestoreMethods.serverTimestamp(),
          editedBy: userId
        }).catch((e) => logger.warn('Comment edit-history record failed', { commentId, error: e?.message }));

        const extracted = this._extractMetadata(updates.content);
        updates.mentions = extracted.mentions;
        updates.hashtags = extracted.hashtags;
        updates.links = extracted.links;
        updates.isEdited = true;
      }

      const commentRef = this.firestoreMethods.doc(this.firestore, 'comments', commentId);

      // Edit is not a generic patch. Foreign keys, moderation fields and the
      // reaction tallies are rule-protected; the service must not try to write
      // them even if a caller passes a wider object.
      const EDITABLE_FIELDS = new Set(['content', 'isEdited', 'mentions', 'hashtags', 'links']);
      const cleanUpdates = {};
      for (const [key, value] of Object.entries(updates || {})) {
        if (EDITABLE_FIELDS.has(key) && value !== undefined) cleanUpdates[key] = value;
      }
      if (typeof cleanUpdates.content === 'string') {
        cleanUpdates.content = cleanUpdates.content.slice(0, COMMENTS_CONFIG.MAX_COMMENT_LENGTH);
      }

      await this.firestoreMethods.updateDoc(commentRef, {
        ...cleanUpdates,
        updatedAt: this.firestoreMethods.serverTimestamp(),
        lastActivityAt: this.firestoreMethods.serverTimestamp()
      });

      this._invalidateCommentCache(commentId);
      if (comment.comment.postId) {
        this._invalidatePostCache(comment.comment.postId);
        if (typeof window !== 'undefined' && LOCAL_COMMENTS_PREFIX) {
          const existingLocal = getLocalComments(comment.comment.postId, userId);
          if (Array.isArray(existingLocal) && existingLocal.some((lc) => lc?.id === commentId)) {
            saveLocalComment(comment.comment.postId, {
              ...comment.comment,
              ...updates,
              id: commentId,
              createdAt: comment.comment.createdAt instanceof Date
                ? comment.comment.createdAt.toISOString()
                : comment.comment.createdAt,
              updatedAt: new Date().toISOString(),
            }, userId);
          }
        }
      }

      return { success: true, commentId };

    } catch (error) {
      logger.error(`❌ Update comment ${commentId} failed:`, error);
      throw this._enhanceError(error, 'Failed to update comment');
    }
  }

  async deleteComment(commentId, userId, isAdmin = false, options = {}) {
    try {
      await this._ensureInitialized();

      // Deletion is idempotent: a retry must find the soft-deleted row and
      // succeed without decrementing the post/parent counters a second time.
      const comment = await this.getComment(commentId, { viewerId: userId, includeDeleted: true });
      if (!comment.success) {
        throw new Error('Comment not found');
      }

      if (!isAdmin && comment.comment.userId !== userId) {
        throw new Error('You can only delete your own comments');
      }
      // Retry/double-tap must not decrement the post and parent counters twice.
      if (comment.comment.isDeleted) {
        return { success: true, commentId, alreadyDeleted: true };
      }

      const commentRef = this.firestoreMethods.doc(this.firestore, 'comments', commentId);
      const postId = comment.comment.postId;
      const resolvedTargetType = options?.targetType || comment.comment.targetType || 'post';

      await this.firestoreMethods.updateDoc(commentRef, {
        isDeleted: true,
        deletedAt: this.firestoreMethods.serverTimestamp(),
        deletedBy: userId,
        deletedReason: isAdmin ? 'moderation' : 'user',
        updatedAt: this.firestoreMethods.serverTimestamp(),
        content: '[This comment has been deleted]',
        userName: '[Deleted User]',
        userUsername: '[deleted]',
        userAvatar: null
      });

      if (
        postId &&
        resolvedTargetType !== 'legacy_video' &&
        resolvedTargetType !== 'video' &&
        resolvedTargetType !== 'story'
      ) {
        await countersManager.increment({ docPath: `posts/${postId}`, field: 'comments', amount: -1 });
      }

      if (comment.comment.parentId) {
        await countersManager.increment({ docPath: `comments/${comment.comment.parentId}`, field: 'replies', amount: -1 });
      }

      this._invalidateCommentCache(commentId);
      if (postId) {
        this._invalidatePostCache(postId);
        if (typeof window !== 'undefined') {
          removeLocalComment(postId, commentId, userId);
          try {
            window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
              detail: { type: 'comment_deleted', postId, commentId },
            }));
          } catch (error) { logIgnored('src/services/commentService.js:889')(error); /* ignore */ }
        }
      }

      return { success: true, commentId };

    } catch (error) {
      logger.error(`❌ Delete comment ${commentId} failed:`, error);
      throw this._enhanceError(error, 'Failed to delete comment');
    }
  }

  async likeComment(commentId, userId) {
    try {
      await this._ensureInitialized();

      const rl = rateLimiter.checkAndHit(`comment:react:${userId}`, { max: 120, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Too many reactions. Please slow down.'), { code: 5001, defaultMessage: 'Too many reactions. Please slow down.' });
      }

      const { doc, runTransaction, serverTimestamp, arrayUnion, arrayRemove } = this.firestoreMethods;
      await countersManager._ensure?.();
      const commentRef = doc(this.firestore, 'comments', commentId);
      const likeRef = doc(this.firestore, 'comments', commentId, 'likes', userId);
      const dislikeRef = doc(this.firestore, 'comments', commentId, 'dislikes', userId);

      let removedDislike = false;
      await runTransaction(this.firestore, async (transaction) => {
        const [commentSnap, likeSnap, dislikeSnap] = await Promise.all([
          transaction.get(commentRef),
          transaction.get(likeRef),
          transaction.get(dislikeRef),
        ]);

        if (!commentSnap.exists()) {
          throw new Error('Comment not found');
        }
        if (likeSnap.exists()) {
          throw new Error('You have already liked this comment');
        }

        const hadDislike = dislikeSnap.exists();
        removedDislike = hadDislike;
        const updates = {
          likesBy: arrayUnion(userId),
          updatedAt: serverTimestamp(),
          lastActivityAt: serverTimestamp(),
        };

        transaction.set(likeRef, {
          userId,
          likedAt: serverTimestamp(),
        }, { merge: true });
        await countersManager.incrementInTransaction(transaction, { docPath: `comments/${commentId}`, field: 'likes' });

        if (hadDislike) {
          updates.dislikesBy = arrayRemove(userId);
          transaction.delete(dislikeRef);
          await countersManager.incrementInTransaction(transaction, { docPath: `comments/${commentId}`, field: 'dislikes', amount: -1 });
        }

        transaction.update(commentRef, updates);
      });

      await this._trimReactionArray(commentId, 'likesBy', COMMENT_REACTION_ARRAY_CAP);

      this.viewerStateCache.delete(`${commentId}:${userId}`);
      this._invalidateCommentCache(commentId);
      countersManager.invalidate({ docPath: `comments/${commentId}`, field: 'likes', preserveOptimistic: true, delta: 1 });
      countersManager.invalidate({ docPath: `comments/${commentId}`, field: 'dislikes', preserveOptimistic: true, delta: removedDislike ? -1 : 0 });

      return { success: true, commentId, action: 'liked' };

    } catch (error) {
      logger.error('Like comment failed', { error: error.message, commentId, userId });
      throw this._enhanceError(error, 'Failed to like comment');
    }
  }

  async dislikeComment(commentId, userId) {
    try {
      await this._ensureInitialized();

      const rl = rateLimiter.checkAndHit(`comment:react:${userId}`, { max: 120, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Too many reactions. Please slow down.'), { code: 5001, defaultMessage: 'Too many reactions. Please slow down.' });
      }

      const { doc, runTransaction, serverTimestamp, arrayUnion, arrayRemove } = this.firestoreMethods;
      await countersManager._ensure?.();
      const commentRef = doc(this.firestore, 'comments', commentId);
      const dislikeRef = doc(this.firestore, 'comments', commentId, 'dislikes', userId);
      const likeRef = doc(this.firestore, 'comments', commentId, 'likes', userId);

      let removedLike = false;
      await runTransaction(this.firestore, async (transaction) => {
        const [commentSnap, dislikeSnap, likeSnap] = await Promise.all([
          transaction.get(commentRef),
          transaction.get(dislikeRef),
          transaction.get(likeRef),
        ]);

        if (!commentSnap.exists()) {
          throw new Error('Comment not found');
        }
        if (dislikeSnap.exists()) {
          throw new Error('You have already disliked this comment');
        }

        const hadLike = likeSnap.exists();
        removedLike = hadLike;
        const updates = {
          dislikesBy: arrayUnion(userId),
          updatedAt: serverTimestamp(),
          lastActivityAt: serverTimestamp(),
        };

        transaction.set(dislikeRef, {
          userId,
          dislikedAt: serverTimestamp(),
        }, { merge: true });
        await countersManager.incrementInTransaction(transaction, { docPath: `comments/${commentId}`, field: 'dislikes' });

        if (hadLike) {
          updates.likesBy = arrayRemove(userId);
          transaction.delete(likeRef);
          await countersManager.incrementInTransaction(transaction, { docPath: `comments/${commentId}`, field: 'likes', amount: -1 });
        }

        transaction.update(commentRef, updates);
      });

      await this._trimReactionArray(commentId, 'dislikesBy', COMMENT_REACTION_ARRAY_CAP);

      this.viewerStateCache.delete(`${commentId}:${userId}`);
      this._invalidateCommentCache(commentId);
      countersManager.invalidate({ docPath: `comments/${commentId}`, field: 'likes', preserveOptimistic: true, delta: removedLike ? -1 : 0 });
      countersManager.invalidate({ docPath: `comments/${commentId}`, field: 'dislikes', preserveOptimistic: true, delta: 1 });

      return { success: true, commentId, action: 'disliked' };

    } catch (error) {
      logger.error('Dislike comment failed', { error: error.message, commentId, userId });
      throw this._enhanceError(error, 'Failed to dislike comment');
    }
  }

  async removeLikeDislike(commentId, userId) {
    try {
      await this._ensureInitialized();

      const { doc, runTransaction, serverTimestamp, arrayRemove } = this.firestoreMethods;
      await countersManager._ensure?.();
      const commentRef = doc(this.firestore, 'comments', commentId);
      const likeRef = doc(this.firestore, 'comments', commentId, 'likes', userId);
      const dislikeRef = doc(this.firestore, 'comments', commentId, 'dislikes', userId);

      let hadReaction = false;
      let removedLike = false;
      let removedDislike = false;
      await runTransaction(this.firestore, async (transaction) => {
        const [commentSnap, likeSnap, dislikeSnap] = await Promise.all([
          transaction.get(commentRef),
          transaction.get(likeRef),
          transaction.get(dislikeRef),
        ]);

        const hadLike = likeSnap.exists();
        const hadDislike = dislikeSnap.exists();
        if (!commentSnap.exists() || (!hadLike && !hadDislike)) {
          return;
        }
        hadReaction = true;
        removedLike = hadLike;
        removedDislike = hadDislike;

        const updates = {
          updatedAt: serverTimestamp(),
          lastActivityAt: serverTimestamp(),
        };

        if (hadLike) {
          updates.likesBy = arrayRemove(userId);
          transaction.delete(likeRef);
          await countersManager.incrementInTransaction(transaction, { docPath: `comments/${commentId}`, field: 'likes', amount: -1 });
        }

        if (hadDislike) {
          updates.dislikesBy = arrayRemove(userId);
          transaction.delete(dislikeRef);
          await countersManager.incrementInTransaction(transaction, { docPath: `comments/${commentId}`, field: 'dislikes', amount: -1 });
        }

        transaction.update(commentRef, updates);
      });

      if (!hadReaction) {
        return { success: true, commentId, action: 'none' };
      }

      this.viewerStateCache.delete(`${commentId}:${userId}`);
      this._invalidateCommentCache(commentId);
      countersManager.invalidate({ docPath: `comments/${commentId}`, field: 'likes', preserveOptimistic: true, delta: removedLike ? -1 : 0 });
      countersManager.invalidate({ docPath: `comments/${commentId}`, field: 'dislikes', preserveOptimistic: true, delta: removedDislike ? -1 : 0 });

      return { success: true, commentId, action: 'removed' };

    } catch (error) {
      logger.error('Remove like/dislike failed', { error: error.message, commentId, userId });
      throw this._enhanceError(error, 'Failed to remove reaction');
    }
  }

  /**
   * Persist an emoji reaction on a comment. The per-user choice lives in the
   * `reactions/{userId}` subcollection (mirroring post reactions) and the
   * aggregate `reactionCounts` map lives on the comment doc. Selecting the
   * same emoji again removes it. `CommentsDrawer` had called a
   * `commentService.addReaction` that did not exist, so every emoji tap was
   * dropped after the optimistic local update.
   */
  async addReaction(commentId, userId, emoji) {
    if (!commentId || !userId) throw new Error('commentId and userId are required');
    if (!emoji || typeof emoji !== 'string') throw new Error('A reaction emoji is required');
    try {
      await this._ensureInitialized();

      const rl = rateLimiter.checkAndHit(`comment:react:${userId}`, { max: 120, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Too many reactions. Please slow down.'), { code: 5001, defaultMessage: 'Too many reactions. Please slow down.' });
      }

      const { doc, runTransaction, serverTimestamp } = this.firestoreMethods;
      const commentRef = doc(this.firestore, 'comments', commentId);
      const reactionRef = doc(this.firestore, 'comments', commentId, 'reactions', userId);

      let action = 'added';
      let previous = null;
      await runTransaction(this.firestore, async (transaction) => {
        const reactionSnap = await transaction.get(reactionRef);
        previous = reactionSnap.exists() ? reactionSnap.data().emoji : null;
        const commentSnap = await transaction.get(commentRef);
        if (!commentSnap.exists()) throw new Error('Comment not found');

        const counts = { ...(commentSnap.data().reactionCounts || {}) };
        if (previous) counts[previous] = Math.max(0, (counts[previous] || 0) - 1);
        if (previous === emoji) {
          transaction.delete(reactionRef);
          action = 'removed';
        } else {
          transaction.set(reactionRef, { userId, emoji, updatedAt: serverTimestamp() }, { merge: true });
          counts[emoji] = (counts[emoji] || 0) + 1;
          action = previous ? 'changed' : 'added';
        }
        transaction.update(commentRef, {
          reactionCounts: counts,
          updatedAt: serverTimestamp(),
          lastActivityAt: serverTimestamp(),
        });
      });

      this.viewerStateCache.delete(`${commentId}:${userId}`);
      this._invalidateCommentCache(commentId);
      return { success: true, commentId, action, emoji, previousReaction: previous };
    } catch (error) {
      logger.error('Add comment reaction failed', { error: error.message, commentId, userId });
      throw this._enhanceError(error, 'Failed to react to comment');
    }
  }

  /**
   * Read the edit-history subcollection written by `updateComment`.
   * `CommentsDrawer`'s edit-history modal called a
   * `commentService.getCommentHistoryUI` that did not exist, so the modal
   * always showed an empty list.
   */
  async getCommentHistoryUI(commentId) {
    try {
      await this._ensureInitialized();
      const { collection, query, orderBy, limit, getDocs } = this.firestoreMethods;
      const historyRef = collection(this.firestore, 'comments', commentId, 'history');
      let snapshot;
      try {
        snapshot = await getDocs(query(historyRef, orderBy('editedAt', 'desc'), limit(20)));
      } catch {
        snapshot = await getDocs(query(historyRef, limit(20)));
      }
      const edits = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ...data,
          editedAt: data.editedAt?.toDate?.() || (data.editedAt ? new Date(data.editedAt) : null),
        };
      });
      return { success: true, edits };
    } catch (error) {
      logger.error('Get comment history failed', { error: error.message, commentId });
      // Fail closed: an empty edit list reported as success would render as
      // "never edited" and hide the failure.
      return { success: false, edits: [], error: error?.message || 'comment-history-failed' };
    }
  }

  /**
   * Pin/unpin a comment on its parent target. The pin marker is stored on the
   * TARGET document (`pinnedCommentId`) rather than on the comment, because a
   * post author pinning another user's comment is denied by the comment update
   * rule (non-authors may only touch reaction fields). The drawer had called a
   * `commentService.pinCommentToTarget` that did not exist, so pins were
   * local-only and vanished on reload.
   */
  async pinCommentToTarget(targetType, targetId, commentId, userId, pinned = true) {
    if (targetType !== 'post') throw new Error('Only post comments can be pinned');
    try {
      await this._ensureInitialized();
      const { doc, updateDoc, serverTimestamp } = this.firestoreMethods;
      const targetRef = doc(this.firestore, 'posts', targetId);
      await updateDoc(targetRef, {
        pinnedCommentId: pinned ? commentId : null,
        updatedAt: serverTimestamp(),
      });
      this._invalidatePostCache(targetId);
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
            detail: { type: 'pinned_comment', postId: targetId, pinnedCommentId: pinned ? commentId : null },
          }));
        } catch (error) { logIgnored('src/services/commentService.js:1218')(error); /* ignore */ }
      }
      return { success: true, targetId, commentId, pinned };
    } catch (error) {
      logger.error('Pin comment failed', { error: error.message, targetId, commentId });
      throw this._enhanceError(error, 'Failed to pin comment');
    }
  }

  /**
   * Comment read aliased to a generic target. The feed's inline comment
   * preview (`PostCard`) called `commentService.getCommentsByTarget`, which did
   * not exist, so the preview silently never rendered.
   */
  async getCommentsByTarget(targetType, targetId, options = {}, extra = {}) {
    const supportedTargets = new Set(['post', 'spark', 'video', 'legacy_video', 'story']);
    if (!targetId || !supportedTargets.has(targetType)) return { success: true, comments: [] };
    if (extra?.signal?.aborted) return { success: true, comments: [] };
    return this.getCommentsByPost(targetId, { ...options, targetType });
  }

  async replyToComment(parentCommentId, userId, content, options = {}) {
    try {
      await this._ensureInitialized();

      const parentComment = await this.getComment(parentCommentId);
      if (!parentComment.success) {
        throw new Error('Parent comment not found');
      }

      if (parentComment.comment.isLocked) {
        throw new Error('This comment thread has been locked');
      }

      if (parentComment.comment.depth >= COMMENTS_CONFIG.REPLY_DEPTH_LIMIT) {
        throw new Error('Maximum reply depth reached');
      }

      const replyOptions = {
        parentId: parentCommentId,
        replyToId: parentComment.comment.userId,
        replyToUsername: parentComment.comment.userUsername,
        depth: parentComment.comment.depth + 1,
        path: `${parentComment.comment.path}.${Date.now()}`,
        ...options
      };

      const result = await this.createComment(
        parentComment.comment.postId,
        userId,
        content,
        replyOptions
      );

      if (parentComment.comment.userId !== userId) {
        this._notifyReply({
          commentId: result.commentId,
          parentCommentId,
          replyToId: parentComment.comment.userId,
          replyAuthorId: userId,
          replyAuthorName: resolveActorName([options.userName], userId),
          postId: parentComment.comment.postId,
          targetType: parentComment.comment.targetType || 'post',
          content: content.substring(0, 100)
        }).catch((e) => logger.warn('Reply notification failed', { parentCommentId, error: e?.message }));
      }

      return result;

    } catch (error) {
      logger.error(`❌ Reply to comment ${parentCommentId} failed:`, error);
      throw this._enhanceError(error, 'Failed to reply to comment');
    }
  }

  async getReplies(commentId, options = {}) {
    try {
      await this._ensureInitialized();

      const viewerId = await this._resolveViewerId(options.viewerId);
      const hiddenAuthors = await this._getHiddenAuthors(viewerId);

      const commentsRef = this.firestoreMethods.collection(this.firestore, 'comments');
      const pageSize = options.limit || COMMENTS_CONFIG.PAGINATION_LIMIT;
      const afterId = options.startAfter || options.cursor;

      let replies = [];
      let rawCount = 0;
      let nextCursor = null;

      const runSimpleRepliesQuery = async () => {
        const simpleQ = this.firestoreMethods.query(
          commentsRef,
          this.firestoreMethods.where('parentId', '==', commentId),
          this.firestoreMethods.limit(COMMENTS_CONFIG.MAX_FETCH_LIMIT)
        );
        return this.firestoreMethods.getDocs(simpleQ);
      };

      if (hasSparkIndexHint('comments_reply_order')) {
        const snapshot = await runSimpleRepliesQuery();
        const allValid = [];
        snapshot.forEach(docSnap => {
          const data = docSnap.data();
          if (data.isDeleted || data.isHidden) return;
          if (data.moderationStatus === 'rejected' || data.moderationStatus === 'removed') return;
          if (hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId)) return;
          allValid.push({
            id: docSnap.id,
            ...data,
            createdAt: data.createdAt?.toDate?.() || new Date(),
            updatedAt: data.updatedAt?.toDate?.() || new Date()
          });
        });
        allValid.sort((a, b) => a.createdAt - b.createdAt);
        const startIdx = afterId ? Math.max(0, allValid.findIndex(r => r.id === afterId) + 1) : 0;
        replies = allValid.slice(startIdx, startIdx + pageSize);
        rawCount = Math.max(0, allValid.length - startIdx);
        nextCursor = (startIdx + pageSize < allValid.length && replies.length)
          ? replies[replies.length - 1].id
          : null;
      } else {
        try {
          const conditions = [
            this.firestoreMethods.where('parentId', '==', commentId),
            this.firestoreMethods.where('isDeleted', '==', false),
            this.firestoreMethods.where('isHidden', '==', false),
            this.firestoreMethods.orderBy('createdAt', 'asc')
          ];
          if (afterId) {
            const cursorRef = this.firestoreMethods.doc(this.firestore, 'comments', afterId);
            const cursorSnap = await this.firestoreMethods.getDoc(cursorRef);
            if (cursorSnap.exists()) {
              conditions.push(this.firestoreMethods.startAfter(cursorSnap));
            }
          }
          conditions.push(this.firestoreMethods.limit(pageSize));

          const q = this.firestoreMethods.query(commentsRef, ...conditions);
          const snapshot = await this.firestoreMethods.getDocs(q);
          rawCount = snapshot.size;
          nextCursor = (snapshot.size === pageSize && snapshot.docs.length)
            ? snapshot.docs[snapshot.docs.length - 1].id
            : null;

          snapshot.forEach(docSnap => {
            const data = docSnap.data();
            if (data.moderationStatus === 'rejected' || data.moderationStatus === 'removed') return;
            if (hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId)) return;
            replies.push({
              id: docSnap.id,
              ...data,
              createdAt: data.createdAt?.toDate?.() || new Date(),
              updatedAt: data.updatedAt?.toDate?.() || new Date()
            });
          });
        } catch (indexErr) {
          if (isMissingIndexError(indexErr)) markSparkIndexMissing('comments_reply_order');
          logger.warn('Replies compound query failed, using simple fallback:', indexErr?.message);
          const snapshot = await runSimpleRepliesQuery();
          const allValid = [];
          snapshot.forEach(docSnap => {
          const data = docSnap.data();
          if (data.isDeleted || data.isHidden) return;
          if (data.moderationStatus === 'rejected' || data.moderationStatus === 'removed') return;
          if (hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId)) return;
          allValid.push({
            id: docSnap.id,
            ...data,
            createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
            updatedAt: data.updatedAt?.toDate?.() || new Date()
          });
        });
        allValid.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        const startIdx = afterId ? Math.max(0, allValid.findIndex((r) => r.id === afterId) + 1) : 0;
        const page = allValid.slice(startIdx, startIdx + pageSize);
        replies = page;
        rawCount = page.length;
        nextCursor = (startIdx + page.length < allValid.length && page.length > 0)
          ? page[page.length - 1].id
          : null;
        }
      }

      // Merge recent local-first replies for this parent comment so newly posted
      // replies remain visible if Firestore snapshot/index propagation lags.
      if (!afterId && options.postId && typeof window !== 'undefined') {
        try {
          const localStored = getLocalComments(options.postId, viewerId);
          if (Array.isArray(localStored) && localStored.length > 0) {
            const existingIds = new Set(replies.map((r) => r.id));
            localStored.forEach((lc) => {
              if (!lc || !lc.id || existingIds.has(lc.id)) return;
              if (lc.parentId !== commentId) return;
              if (lc.isDeleted || lc.isHidden) return;
              if (lc.moderationStatus === 'rejected' || lc.moderationStatus === 'removed') return;
              if (hiddenAuthors.size > 0 && hiddenAuthors.has(lc.userId)) return;
              replies.push({
                ...lc,
                createdAt: lc.createdAt ? new Date(lc.createdAt) : new Date(),
                updatedAt: lc.updatedAt ? new Date(lc.updatedAt) : new Date(),
              });
              existingIds.add(lc.id);
            });
            replies.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
            rawCount = Math.max(rawCount, replies.length);
          }
        } catch (localErr) {
          logger.warn('Local reply cache merge failed', { commentId, error: localErr?.message });
        }
      }

      await this._overlayReactionCounts(replies);
      await this._hydrateViewerState(replies, viewerId);

      const hasMore = Boolean(nextCursor);
      // `rawCount` is only this page; the sharded `replies` counter is the
      // exact total (the drawer uses it for the expander label).
      const total = await countersManager.get({
        docPath: `comments/${commentId}`,
        field: 'replies',
        fallback: rawCount,
      });

      return {
        success: true,
        replies,
        total,
        parentCommentId: commentId,
        hasMore,
        nextCursor
      };

    } catch (error) {
      logger.error('Get replies failed', { error: error.message, commentId });
      return { success: false, replies: [], error: error.message };
    }
  }

  subscribeToPostComments(postId, callback, options = {}) {
    const subscriptionId = `post_${postId}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    let activeUnsub = () => {};
    let isDisposed = false;
    // Ids emitted last time, so the consumer can drop a comment that left the
    // visible set (deleted, hidden by moderation, or by a new block) instead of
    // keeping it on screen until the drawer is reopened.
    let lastEmittedIds = new Set();

    this.realtimeSubscriptions.set(subscriptionId, {
      unsubscribe: () => {
        isDisposed = true;
        try { activeUnsub(); } catch (error) { logIgnored('src/services/commentService.js:1439')(error); /* ignore */ }
      },
      postId,
      createdAt: Date.now(),
      callback
    });

    const setupSubscription = async () => {
      try {
        await this._ensureInitialized();
        if (isDisposed) return null;

        // Block/mute enforcement for the live thread: resolve the viewer's
        // hidden-author set once for the subscription and drop those authors
        // from every snapshot (the component-level filter only knew about
        // blocks, and never about mutes).
        const viewerId = await this._resolveViewerId(options.viewerId);
        const hiddenAuthors = await this._getHiddenAuthors(viewerId);
        if (isDisposed) return null;

        const commentsRef = this.firestoreMethods.collection(this.firestore, 'comments');
        const conditions = [
          this.firestoreMethods.where('postId', '==', postId),
          this.firestoreMethods.where('isDeleted', '==', false),
          this.firestoreMethods.where('isHidden', '==', false),
          this.firestoreMethods.where('moderationStatus', 'in', VISIBLE_COMMENT_MODERATION_STATUSES),
        ];

        const parentFilter = options.parentId === null || options.parentId === undefined
          ? null
          : (options.parentId !== 'all' ? options.parentId : undefined);

        if (parentFilter !== undefined) {
          conditions.push(this.firestoreMethods.where('parentId', '==', parentFilter));
        }

        conditions.push(this.firestoreMethods.orderBy('createdAt', 'desc'));

        if (options.limit) {
          conditions.push(this.firestoreMethods.limit(options.limit));
        }

        const q = this.firestoreMethods.query(commentsRef, ...conditions);

        const processSnapshot = async (snapshot, applyClientFilter = false) => {
          if (isDisposed) return;
          const comments = [];
          const commentMap = new Map();
          snapshot.forEach(docSnap => {
            const data = docSnap.data();
            if (hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId)) return;
            if (applyClientFilter) {
              if (data.isDeleted || data.isHidden) return;
              if (data.moderationStatus === 'rejected' || data.moderationStatus === 'removed') return;
              if (parentFilter !== undefined && (data.parentId ?? null) !== parentFilter) return;
            }
            const resolved = {
              id: docSnap.id,
              ...data,
              createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
              updatedAt: data.updatedAt?.toDate?.() || new Date()
            };
            comments.push(resolved);
            commentMap.set(docSnap.id, resolved);
          });

          this._mergeLocalCommentsIntoSnapshot(comments, commentMap, {
            postId,
            viewerId,
            hiddenAuthors,
            parentFilter,
            isFallbackOrEmpty: applyClientFilter || snapshot.empty,
          });

          if (applyClientFilter) {
            comments.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            if (options.limit && comments.length > options.limit) {
              comments.length = options.limit;
            }
          } else if (comments.length > 1) {
            comments.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
          }

          // The numeric reaction fields on the doc are never written (the counts
          // live in shards), so overlay the real sums before emitting — otherwise
          // the live update replaces an optimistic like count with the seeded 0.
          await this._overlayReactionCounts(comments);
          await this._hydrateViewerState(comments, viewerId);

          let processedComments = comments;
          if (options.nested === true) {
            processedComments = this._buildNestedComments(comments);
          }

          if (isDisposed) return;
          const nextIds = new Set(processedComments.map((c) => c.id));
          const removedCandidates = [...lastEmittedIds].filter((id) => !nextIds.has(id));
          // A limited realtime window slides as new comments arrive: the oldest
          // comment of the previous window is not deleted, it just fell out of
          // the query. Confirm each candidate before telling the UI to drop it.
          let removedIds = removedCandidates;
          if (removedCandidates.length > 0 && (options.limit || fallbackActivated)) {
            const confirmed = await Promise.all(removedCandidates.map(async (id) => {
              try {
                const snap = await this.firestoreMethods.getDoc(
                  this.firestoreMethods.doc(this.firestore, 'comments', id)
                );
                if (!snap?.exists?.()) return id;
                const data = snap.data() || {};
                if (data.postId && data.postId !== postId) return id;
                if (data.isDeleted || data.isHidden) return id;
                if (data.moderationStatus === 'rejected' || data.moderationStatus === 'removed') return id;
                if (hiddenAuthors.size > 0 && hiddenAuthors.has(data.userId)) return id;
                return null;
              } catch (error) {
                logIgnored('src/services/commentService.js:removal-check')(error);
                return null;
              }
            }));
            removedIds = confirmed.filter(Boolean);
          }
          if (isDisposed) return;
          lastEmittedIds = nextIds;
          callback({
            type: 'update',
            comments: processedComments,
            removedIds,
            count: processedComments.length,
            subscriptionId,
            timestamp: new Date().toISOString()
          });
        };

        let fallbackActivated = false;
        const subscribeQuery = (targetQuery, useClientFilter, onError) =>
          this.firestoreMethods.onSnapshot(
            targetQuery,
            (snapshot) => {
              // If the strict compound query emits empty (e.g. legacy comments missing
              // moderationStatus/isHidden/parentId:null), promote this single listener
              // slot to the simple client-filtered query once before emitting empty.
              if (!useClientFilter && snapshot.empty && !fallbackActivated && !isDisposed) {
                activateSimpleSubscription();
                return;
              }
              processSnapshot(snapshot, useClientFilter);
            },
            onError
          );

        const emitSubscriptionError = (err) => {
          callback({
            type: 'error',
            error: err.message,
            subscriptionId,
            timestamp: new Date().toISOString(),
          });
        };

        const activateSimpleSubscription = () => {
          if (fallbackActivated || isDisposed) return false;
          fallbackActivated = true;
          try { activeUnsub(); } catch (error) { logIgnored('src/services/commentService.js:1576')(error); /* ignore */ }
          const simpleQ = this.firestoreMethods.query(
            commentsRef,
            this.firestoreMethods.where('postId', '==', postId),
            this.firestoreMethods.limit(COMMENTS_CONFIG.MAX_FETCH_LIMIT)
          );
          activeUnsub = subscribeQuery(simpleQ, true, (innerError) => {
            logger.error(`❌ Comment subscription error for post ${postId}:`, innerError);
            emitSubscriptionError(innerError);
          });
          return true;
        };

        if (hasSparkIndexHint('comments_post_order')) {
          activateSimpleSubscription();
        } else {
          activeUnsub = subscribeQuery(q, false, (error) => {
            if (isMissingIndexError(error)) markSparkIndexMissing('comments_post_order');
            logger.warn(`Comment subscription falling back for post ${postId}:`, error?.message);
            if (!fallbackActivated && !isDisposed) {
              try {
                if (activateSimpleSubscription()) return;
              } catch (error) { logIgnored('src/services/commentService.js:1594')(error); /* fall through to error callback */ }
            }
            emitSubscriptionError(error);
          });
        }

        this.realtimeSubscriptions.set(subscriptionId, {
          unsubscribe: () => {
            isDisposed = true;
            try { activeUnsub(); } catch (error) { logIgnored('src/services/commentService.js:1602')(error); /* ignore */ }
          },
          postId,
          createdAt: Date.now(),
          callback
        });

        return subscriptionId;

      } catch (error) {
        logger.error(`❌ Setup subscription for post ${postId} failed:`, error);
        callback({
          type: 'error',
          error: error.message,
          subscriptionId,
          timestamp: new Date().toISOString()
        });
        return null;
      }
    };

    setupSubscription();
    return subscriptionId;
  }

  _mergeLocalCommentsIntoSnapshot(comments, commentMap, {
    postId,
    viewerId,
    hiddenAuthors,
    parentFilter,
    isFallbackOrEmpty,
  }) {
    if (typeof window === 'undefined') return;
    try {
      const localStored = getLocalComments(postId, viewerId);
      if (!Array.isArray(localStored)) return;
      const nowMs = Date.now();
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      localStored.forEach((lc) => {
        if (!lc || !lc.id || commentMap.has(lc.id)) return;
        if (lc.isDeleted || lc.isHidden) return;
        if (lc.moderationStatus === 'rejected' || lc.moderationStatus === 'removed') return;
        if (hiddenAuthors.size > 0 && hiddenAuthors.has(lc.userId)) return;
        if (parentFilter !== undefined && (lc.parentId ?? null) !== parentFilter) return;
        const createdMs = new Date(lc.createdAt || lc._clientCreatedAt || 0).getTime();
        const isFreshLocal = Number.isFinite(createdMs) && Math.abs(nowMs - createdMs) < 120000;
        if (!isFreshLocal && !isFallbackOrEmpty && !offline) return;
        const resolvedLocal = {
          ...lc,
          createdAt: lc.createdAt ? new Date(lc.createdAt) : new Date(),
          updatedAt: lc.updatedAt ? new Date(lc.updatedAt) : new Date(),
        };
        comments.push(resolvedLocal);
        commentMap.set(lc.id, resolvedLocal);
      });
    } catch (e) {
      logger.warn('Local comment snapshot merge failed', { error: e?.message });
    }
  }

  unsubscribe(subscriptionId) {
    const subscription = this.realtimeSubscriptions.get(subscriptionId);
    if (subscription) {
      try {
        subscription.unsubscribe();
        this.realtimeSubscriptions.delete(subscriptionId);
        return true;
      } catch (error) {
        return false;
      }
    }
    return false;
  }

  async reportComment(commentId, userId, reason, details = '') {
    await this._ensureInitialized();
    // Route through the reportContent callable like every other report type.
    // The direct write stamped `userId`, but firestore.rules authorises
    // `comment_reports` create/read on `reporterId`, so the write was denied and
    // the report never reached the moderator queue. The callable rate-limits,
    // de-duplicates and writes the queue-compatible record.
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const data = await callFunction(FUNCTIONS.REPORT_COMMENT, {
      targetId: commentId,
      reason,
      details,
    });
    return { success: true, commentId, reported: true, ...(data || {}) };
  }


  _validateComment(content, userId, options = {}) {
    const errors = [];
    const warnings = [];
    const isVoiceWithMedia = options?.type === 'voice' && Boolean(options?.mediaUrl);
    const text = typeof content === 'string' ? content : '';

    if (!isVoiceWithMedia && text.trim().length < COMMENTS_CONFIG.MIN_COMMENT_LENGTH) {
      errors.push('Comment cannot be empty');
    }

    if (text.length > COMMENTS_CONFIG.MAX_COMMENT_LENGTH) {
      errors.push(`Comment too long (max ${COMMENTS_CONFIG.MAX_COMMENT_LENGTH} characters)`);
    }

    const spamPatterns = [
      /(http|https):\/\/[^\s]+/g,
      /[A-Z]{5,}/g,
      /!{3,}/g,
      /\?{3,}/g,
      /\.{4,}/g
    ];

    let spamScore = 0;
    spamPatterns.forEach(pattern => {
      const matches = text.match(pattern);
      if (matches) spamScore += matches.length;
    });

    if (spamScore > 3) {
      warnings.push('Comment contains spam-like patterns');
    }

    const mentions = text.match(/@(\w+)/g) || [];
    if (mentions.length > COMMENTS_CONFIG.MENTION_LIMIT) {
      errors.push(`Too many mentions (max ${COMMENTS_CONFIG.MENTION_LIMIT})`);
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      spamScore,
      mentionCount: mentions.length
    };
  }

  _extractMetadata(content) {
    const mentions = extractMentions(content);
    const hashtags = extractHashtags(content);
    const links = extractUrls(content);

    return {
      mentions,
      hashtags,
      links,
      language: 'en'
    };
  }

  // Comment reaction counts are sharded counters: `likeComment`/`dislikeComment`/
  // `removeLikeDislike` increment `counter_shards` for `comments/{id}` (fields
  // `likes`/`dislikes`) and never write the numeric fields on the comment doc —
  // which stay at their create-time `0`. Every read path must therefore overlay
  // the shard sum (falling back to the raw field only when no shard exists), or
  // the UI renders a fabricated `0` likes on every comment (N439). `likesBy` is
  // NOT a substitute: it is capped at `REACTION_ARRAY_CAP`, so it undercounts
  // high-reaction comments.
  async _overlayReactionCounts(comments) {
    if (!Array.isArray(comments) || comments.length === 0) return comments;
    // The drawer's reply expander reads a derived `repliesCount` field, which no
    // read path ever populated — so a comment with pre-existing replies showed
    // no expander until the viewer replied themselves. Initialize it from the
    // doc and overlay the sharded `replies` count (`_buildNestedComments` later
    // overwrites `replies` with the child array, so the alias must be distinct).
    for (const c of comments) {
      if (c && c.repliesCount === undefined) c.repliesCount = 0;
    }
    try {
      await countersManager.applyAll({
        items: comments,
        collection: 'comments',
        fields: ['likes', 'dislikes', 'replies'],
        scope: 'top',
        fieldAliases: { replies: 'repliesCount' },
        maxSyncItems: 12,
        skipDeferred: true,
      });
    } catch (error) {
      logger.warn('Comment reaction-count overlay failed', { error: error?.message });
    }
    return comments;
  }

  async _hydrateViewerState(comments, viewerId) {
    if (!viewerId || !Array.isArray(comments) || comments.length === 0) return comments;
    const now = Date.now();
    const { doc, getDoc } = this.firestoreMethods;
    // Hydrate every rendered comment, using cached & uncapped comment-level
    // evidence before falling back to per-comment subcollection reads so
    // drawers don't emit 3xN redundant RPCs for comments with 0 reactions.
    await Promise.all(
      comments.map(async (c) => {
        if (!c?.id || String(c.id).startsWith('temp_')) return;
        const cacheKey = `${c.id}:${viewerId}`;
        const cached = this.viewerStateCache.get(cacheKey);
        if (cached && cached.expires > now) {
          c.userLiked = cached.userLiked;
          c.userDisliked = Boolean(cached.userDisliked);
          c.userReaction = cached.userReaction;
          return;
        }

        const inflight = this.viewerHydrationInflight.get(cacheKey);
        if (inflight) {
          const resolved = await inflight.catch(() => null);
          if (resolved) {
            c.userLiked = resolved.userLiked;
            c.userDisliked = Boolean(resolved.userDisliked);
            c.userReaction = resolved.userReaction;
          }
          return;
        }

        const likesArr = Array.isArray(c.likesBy) ? c.likesBy : null;
        const likesCount = Number(c.likes || 0);
        const likedInArr = Boolean(likesArr && likesArr.includes(viewerId));
        const definitelyNotLiked =
          !likedInArr &&
          ((likesCount <= 0 && (!likesArr || likesArr.length === 0)) ||
            (likesArr !== null && likesArr.length < COMMENT_REACTION_ARRAY_CAP && likesCount <= likesArr.length));
        const needLikeDoc = !likedInArr && !definitelyNotLiked;

        const dislikesArr = Array.isArray(c.dislikesBy) ? c.dislikesBy : null;
        const dislikesCount = Number(c.dislikes || 0);
        const dislikedInArr = Boolean(dislikesArr && dislikesArr.includes(viewerId));
        const definitelyNotDisliked =
          !dislikedInArr &&
          ((dislikesCount <= 0 && (!dislikesArr || dislikesArr.length === 0)) ||
            (dislikesArr !== null && dislikesArr.length < COMMENT_REACTION_ARRAY_CAP && dislikesCount <= dislikesArr.length));
        const needDislikeDoc = !dislikedInArr && !definitelyNotDisliked;

        const hasEmojiReactions = Boolean(
          c.reactionCounts &&
            typeof c.reactionCounts === 'object' &&
            Object.values(c.reactionCounts).some((n) => Number(n) > 0)
        );
        const needReactionDoc = hasEmojiReactions;

        if (!needLikeDoc && !needDislikeDoc && !needReactionDoc) {
          const state = {
            userLiked: likedInArr,
            userDisliked: dislikedInArr,
            userReaction: null,
            expires: now + 3 * 60_000,
          };
          c.userLiked = state.userLiked;
          c.userDisliked = state.userDisliked;
          c.userReaction = null;
          if (this.viewerStateCache.size > 500) this.viewerStateCache.clear();
          this.viewerStateCache.set(cacheKey, state);
          return;
        }

        const task = (async () => {
          try {
            const [likeRes, dislikeRes, reactionRes] = await Promise.allSettled([
              needLikeDoc ? getDoc(doc(this.firestore, 'comments', c.id, 'likes', viewerId)) : Promise.resolve(null),
              needDislikeDoc ? getDoc(doc(this.firestore, 'comments', c.id, 'dislikes', viewerId)) : Promise.resolve(null),
              needReactionDoc ? getDoc(doc(this.firestore, 'comments', c.id, 'reactions', viewerId)) : Promise.resolve(null),
            ]);
            const allRead = likeRes.status === 'fulfilled'
              && dislikeRes.status === 'fulfilled'
              && reactionRes.status === 'fulfilled';
            if (!allRead) {
              logger.warn('Comment viewer state partially unavailable; keeping existing flags', {
                commentId: c.id,
                likeRead: likeRes.status,
                dislikeRead: dislikeRes.status,
                reactionRead: reactionRes.status,
              });
            }

            let resolvedLiked = c.userLiked;
            if (!needLikeDoc) {
              resolvedLiked = likedInArr;
            } else if (likeRes.status === 'fulfilled' && likeRes.value) {
              resolvedLiked = likeRes.value.exists() ? true : likedInArr;
            }

            let resolvedDisliked = c.userDisliked;
            if (!needDislikeDoc) {
              resolvedDisliked = dislikedInArr;
            } else if (dislikeRes.status === 'fulfilled' && dislikeRes.value) {
              resolvedDisliked = dislikeRes.value.exists() ? true : dislikedInArr;
            }

            let resolvedReaction = c.userReaction ?? null;
            if (!needReactionDoc) {
              resolvedReaction = null;
            } else if (reactionRes.status === 'fulfilled' && reactionRes.value) {
              resolvedReaction = reactionRes.value.exists() ? (reactionRes.value.data()?.emoji || null) : null;
            }

            c.userLiked = resolvedLiked;
            c.userDisliked = resolvedDisliked;
            c.userReaction = resolvedReaction;

            if (!allRead) return null;
            const entry = {
              userLiked: Boolean(resolvedLiked),
              userDisliked: Boolean(resolvedDisliked),
              userReaction: resolvedReaction ?? null,
              expires: Date.now() + 3 * 60_000,
            };
            if (this.viewerStateCache.size > 500) this.viewerStateCache.clear();
            this.viewerStateCache.set(cacheKey, entry);
            return entry;
          } catch (err) {
            logger.warn('Comment viewer state hydration skipped', { commentId: c.id, error: err?.message });
            return null;
          } finally {
            this.viewerHydrationInflight.delete(cacheKey);
          }
        })();

        this.viewerHydrationInflight.set(cacheKey, task);
        await task;
      })
    );
    return comments;
  }

  _buildNestedComments(comments) {
    const commentMap = new Map();
    const rootComments = [];

    comments.forEach(comment => {
      comment.replies = [];
      commentMap.set(comment.id, comment);
    });

    comments.forEach(comment => {
      if (comment.parentId && commentMap.has(comment.parentId)) {
        const parent = commentMap.get(comment.parentId);
        if (parent) {
          parent.replies.push(comment);
          parent.replies.sort((a, b) => a.createdAt - b.createdAt);
        }
      } else {
        rootComments.push(comment);
      }
    });

    rootComments.sort((a, b) => b.createdAt - a.createdAt);

    return rootComments;
  }

  _sortComments(comments, sortBy) {
    const sorted = [...comments];
    const toMs = (val) => {
      if (!val) return 0;
      if (typeof val.toMillis === 'function') return val.toMillis();
      if (typeof val.toDate === 'function') return val.toDate().getTime();
      const ms = new Date(val).getTime();
      return Number.isNaN(ms) ? 0 : ms;
    };

    switch (sortBy) {
      case 'newest':
        sorted.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
        break;
      case 'oldest':
        sorted.sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
        break;
      case 'top':
      case 'popular':
        sorted.sort((a, b) => {
          const aScore = (a.likes || 0) - (a.dislikes || 0);
          const bScore = (b.likes || 0) - (b.dislikes || 0);
          if (bScore !== aScore) return bScore - aScore;
          return toMs(b.createdAt) - toMs(a.createdAt);
        });
        break;
      case 'best': {
        const replyCount = (c) => (
          typeof c?.repliesCount === 'number'
            ? c.repliesCount
            : (Array.isArray(c?.replies) ? c.replies.length : (Number(c?.replies) || 0))
        );
        sorted.sort((a, b) => {
          const aRank = ((a.likes || 0) * 2) + (replyCount(a) * 3) - (a.dislikes || 0);
          const bRank = ((b.likes || 0) * 2) + (replyCount(b) * 3) - (b.dislikes || 0);
          if (bRank !== aRank) return bRank - aRank;
          return toMs(b.createdAt) - toMs(a.createdAt);
        });
        break;
      }
      case 'controversial':
        sorted.sort((a, b) => {
          const aTotal = (a.likes || 0) + (a.dislikes || 0);
          const bTotal = (b.likes || 0) + (b.dislikes || 0);
          if (bTotal !== aTotal) return bTotal - aTotal;
          return toMs(b.createdAt) - toMs(a.createdAt);
        });
        break;
      default:
        break;
    }

    return sorted;
  }

  // Advisory, in-memory per-user throttle. This used to read and write the
  // server-only `rate_limits` collection (10 shard reads + 1 write per
  // comment); the rules deny every one of them, so it cost 11 failed rule
  // evaluations per comment and could never enforce anything. The real limit
  // is server-side; this only smooths a burst from an honest client.
  async _checkSpamRate(userId) {
    const now = Date.now();
    const windowMs = 60 * 1000;
    const threshold = COMMENTS_CONFIG.SPAM_CHECK_THRESHOLD;
    const key = String(userId || 'anonymous');
    const hits = (this._spamWindow.get(key) || []).filter((at) => now - at < windowMs);

    if (hits.length >= threshold) {
      this._spamWindow.set(key, hits);
      return {
        allowed: false,
        count: hits.length,
        waitTime: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)),
      };
    }

    hits.push(now);
    this._spamWindow.set(key, hits);
    if (this._spamWindow.size > 1000) {
      this._spamWindow.forEach((timestamps, id) => {
        if (!timestamps.length || now - timestamps[timestamps.length - 1] >= windowMs) {
          this._spamWindow.delete(id);
        }
      });
    }
    return { allowed: true, count: hits.length, waitTime: 0 };
  }

  _commentNotificationUrl(targetType, targetId) {
    if (!targetId) return null;
    if (targetType === 'story') return `/stories?vibeId=${encodeURIComponent(targetId)}`;
    if (targetType === 'video' || targetType === 'legacy_video') return `/sparks/${encodeURIComponent(targetId)}`;
    return `/post/${encodeURIComponent(targetId)}`;
  }

  async _processMentions(mentions, context) {
    if (!Array.isArray(mentions) || !mentions.length) return;

    try {
      await this._ensureInitialized();

      const resolvedUsers = await resolveHandlesToUsers(mentions, {
        excludeUid: context.userId,
        firestore: this.firestore,
      });
      if (!resolvedUsers.length) return;

      const { getNotificationsService } = await import('./notificationsService.js');
      const notifications = getNotificationsService();
      const senderLabel = pickDisplayName([context.userName], {
        fallback: `user ${String(context.userId || '').slice(0, 6)}`,
      });
      const actionUrl = this._commentNotificationUrl(context.targetType || 'post', context.postId);
      const snippet = String(context.content || '').slice(0, 120);

      for (const recipient of resolvedUsers) {
        try {
          await notifications.sendNotification({
            type: 'mention',
            recipientId: recipient.uid,
            senderId: context.userId,
            title: 'You were mentioned in a comment',
            message: `${senderLabel} mentioned you in a comment`,
            actionUrl,
            metadata: {
              commentId: context.commentId || null,
              postId: context.postId || null,
              authorId: context.userId,
              authorName: senderLabel,
              commentQuote: snippet,
              targetType: context.targetType || 'post',
              actionUrl,
            },
          });
        } catch (err) {
          logger.warn('Mention notification failed', { error: err?.message });
        }
      }
    } catch (error) {
      logger.warn('Mention processing failed', { error: error?.message });
    }
  }

  /** Notifies the post/video author when a top-level comment is created. */
  async _notifyPostAuthor(postId, userId, commentId, targetType = 'post') {
    try {
      await this._ensureInitialized();
      const postSnap = await this.firestoreMethods.getDoc(
        this.firestoreMethods.doc(this.firestore, 'posts', postId)
      );
      let authorId = postSnap.exists() ? (postSnap.data().authorId || postSnap.data().userId) : null;
      let resolvedTargetType = targetType || 'post';
      if (!authorId && (resolvedTargetType === 'video' || resolvedTargetType === 'legacy_video')) {
        const videoSnap = await this.firestoreMethods.getDoc(
          this.firestoreMethods.doc(this.firestore, 'videos', postId)
        );
        authorId = videoSnap.exists() ? (videoSnap.data().authorId || videoSnap.data().userId) : null;
        if (videoSnap.exists() && videoSnap.data().canonicalPostId) {
          resolvedTargetType = 'post';
        }
      }
      if (!authorId || authorId === userId) return;

      const { getNotificationsService } = await import('./notificationsService.js');
      await getNotificationsService().createCommentNotification(
        postId,
        userId,
        authorId,
        commentId,
        resolvedTargetType
      );
    } catch (err) {
      logger.warn('Post-author comment notification failed', { error: err.message });
    }
  }

  /** Best-effort comment_created XP award for the commenter. */
  async _awardCommentXp(userId, commentId) {
    try {
      const { levelSystemService } = await import('./levelSystemService.js');
      await levelSystemService.awardExperience({ userId, action: 'comment_created', source: commentId });
    } catch (err) {
      logger.debug('Comment XP award skipped', { error: err.message });
    }
  }

  async _notifyReply(context) {
    try {
      const { getNotificationsService } = await import('./notificationsService.js');
      const notifications = getNotificationsService();
      const actionUrl = this._commentNotificationUrl(context.targetType || 'post', context.postId);
      await notifications.sendNotification({
        type: 'reply',
        recipientId: context.replyToId,
        senderId: context.replyAuthorId,
        title: 'New reply to your comment',
        message: `${context.replyAuthorName} replied to your comment`,
        actionUrl,
        metadata: {
          commentId: context.commentId || null,
          parentCommentId: context.parentCommentId || null,
          postId: context.postId || null,
          authorId: context.replyAuthorId,
          authorName: context.replyAuthorName,
          commentQuote: String(context.content || '').slice(0, 120),
          actionUrl,
        },
      });
    } catch (err) {
      logger.warn('Reply notification failed', { error: err.message });
    }
  }




  _invalidateCommentCache(commentId) {
    this.cache.delete(`comment_${commentId}`);

    for (const [key] of this.cache.entries()) {
      if (key.startsWith(`comment_${commentId}_`) || key.includes('post_comments_')) {
        this.cache.delete(key);
      }
    }
  }

  _invalidatePostCache(postId) {
    for (const [key] of this.cache.entries()) {
      if (key.includes(`post_comments_${postId}`)) {
        this.cache.delete(key);
      }
    }
  }

  _enhanceError(error, defaultMessage) {
    const errorMap = {
      'permission-denied': 'You do not have permission to perform this action.',
      'unauthenticated': 'Please sign in to comment.',
      'not-found': 'Comment not found.',
      'already-exists': 'Comment already exists.',
      'failed-precondition': 'Operation failed. Please refresh.',
      'resource-exhausted': 'Rate limit exceeded. Please wait.',
      'deadline-exceeded': 'Request timeout. Please try again.',
      'aborted': 'Operation aborted.',
      'unavailable': 'Service temporarily unavailable.',
      'invalid-argument': 'Invalid comment data.',
      'cancelled': 'Operation was cancelled.',
      'data-loss': 'Unrecoverable data loss or corruption.',
      'out-of-range': 'Operation was attempted past the valid range.',
      'internal': 'Something went wrong. Please try again.',
      'unknown': 'An unknown error occurred.'
    };

    const normalizedCode = String(error?.code || '').replace(/^functions\//, '');
    const rawMsg = String(error?.message || '').trim();
    const isBareInternal = rawMsg.toLowerCase() === 'internal' || rawMsg.toLowerCase() === 'functions/internal';
    const enhanced = new Error(
      errorMap[normalizedCode] ||
      (!error?.code && rawMsg && !isBareInternal ? rawMsg : null) ||
      defaultMessage ||
      'Comment operation failed'
    );
    enhanced.code = error?.code || 'unknown';
    enhanced.originalError = error;
    enhanced.timestamp = new Date().toISOString();

    return enhanced;
  }

  async _trimReactionArray(commentId, field, cap) {
    try {
      const commentRef = this.firestoreMethods.doc(this.firestore, 'comments', commentId);
      const snap = await this.firestoreMethods.getDoc(commentRef);
      if (!snap.exists()) return;
      const arr = snap.data()[field] || [];
      if (arr.length <= cap) return;
      const trimmed = arr.slice(-cap);
      await this.firestoreMethods.updateDoc(commentRef, { [field]: trimmed });
    } catch (err) {
      logger.debug('Reaction array trim skipped', { error: err.message, commentId });
    }
  }

  cleanupStaleData() {
    const now = Date.now();

    cacheManager.purgeExpired();

    for (const [id, subscription] of this.realtimeSubscriptions.entries()) {
      if (now - subscription.createdAt > 30 * 60 * 1000) {
        this.unsubscribe(id);
      }
    }

    if (now - this.lastCleanup > 60 * 1000) {
      logger.warn('// Comment service cleanup completed');
      this.lastCleanup = now;
    }
  }

  async batchDeleteComments(commentIds, userId, isAdmin = false) {
    try {
      await this._ensureInitialized();

      const batch = this.firestoreMethods.writeBatch(this.firestore);
      const postUpdates = new Map();

      const chunkSize = 10;
      for (let i = 0; i < commentIds.length; i += chunkSize) {
        const chunk = commentIds.slice(i, i + chunkSize);

        const commentRefs = chunk.map(id => 
          this.firestoreMethods.doc(this.firestore, 'comments', id)
        );

        const snapshots = await Promise.all(
          commentRefs.map((ref) => this.firestoreMethods.getDoc(ref))
        );

        for (const snap of snapshots) {
          if (!snap.exists()) continue;

          const commentData = snap.data();
          const commentId = snap.id;

          if (!isAdmin && commentData.userId !== userId) {
            continue;
          }

          const commentRef = snap.ref;
          batch.update(commentRef, {
            isDeleted: true,
            deletedAt: this.firestoreMethods.serverTimestamp(),
            deletedBy: userId,
            deletedReason: isAdmin ? 'admin_batch_delete' : 'user_batch_delete',
            updatedAt: this.firestoreMethods.serverTimestamp(),
            content: '[This comment has been deleted]'
          });

          const postId = commentData.postId;
          if (postId) {
            const current = postUpdates.get(postId) || 0;
            postUpdates.set(postId, current + 1);
          }

          this._invalidateCommentCache(commentId);
        }
      }

      if (postUpdates.size > 0) {
        await batch.commit();

        for (const [postId, count] of postUpdates.entries()) {
          await countersManager.increment({ docPath: `posts/${postId}`, field: 'comments', amount: -count });
          this._invalidatePostCache(postId);
        }
      }

      return {
        success: true,
        deleted: Array.from(postUpdates.values()).reduce((a, b) => a + b, 0),
        total: commentIds.length,
        failed: commentIds.length - Array.from(postUpdates.values()).reduce((a, b) => a + b, 0)
      };

    } catch (error) {
      logger.error('❌ Batch delete comments failed:', error);
      throw this._enhanceError(error, 'Failed to batch delete comments');
    }
  }

  async getCommentStats(postId = null, userId = null) {
    try {
      await this._ensureInitialized();

      const commentsRef = this.firestoreMethods.collection(this.firestore, 'comments');
      const conditions = [];

      if (postId) {
        conditions.push(this.firestoreMethods.where('postId', '==', postId));
      }

      if (userId) {
        conditions.push(this.firestoreMethods.where('userId', '==', userId));
      }

      conditions.push(this.firestoreMethods.where('isDeleted', '==', false));

      const q = this.firestoreMethods.query(commentsRef, ...conditions);

      const snapshot = await this.firestoreMethods.getCountFromServer(q);

      // Only the server-side count is measured here. `averageLikes`,
      // `averageReplies` and `topCommenters` had no writer anywhere in the
      // codebase, so returning `0`/`[]` presented unwritten values as measured
      // statistics. Return them as `null` (unknown) instead.
      return {
        success: true,
        stats: {
          totalComments: snapshot.data().count,
          averageLikes: null,
          averageReplies: null,
          topCommenters: null,
        }
      };

    } catch (error) {
      logger.error('Get comment stats failed', { error: error.message });
      return { success: false, stats: null, error: error.message };
    }
  }

  getStats() {
    return {
      cacheSize: this.cache.size,
      subscriptions: this.realtimeSubscriptions.size,
      initialized: this.initialized,
      activeUsers: this.activeUsers.size
    };
  }

  clearCache() {
    this.cache.clear();
    logger.info('Comment service cache cleared');
  }

  /** Drop one viewer's cached threads/single comments after a graph mutation. */
  invalidateViewerCache(viewerId) {
    if (!viewerId) {
      this.clearCache();
      return;
    }
    for (const key of [...this.cache.keys()]) {
      if (key.includes(`_${viewerId}_`) || key.endsWith(`_${viewerId}`)) {
        this.cache.delete(key);
      }
    }
  }

  destroy() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }

    for (const subscriptionId of this.realtimeSubscriptions.keys()) {
      this.unsubscribe(subscriptionId);
    }

    this.clearCache();
    this.activeUsers.clear();

    this.initialized = false;
    this.firestore = null;
    this.firestoreMethods = null;
    this.firestoreModule = null;

    logger.warn('// Comment service destroyed');
  }
}

let commentServiceInstance = null;

function getCommentService() {
  if (!commentServiceInstance) {
    commentServiceInstance = new UltimateCommentService();
  }
  return commentServiceInstance;
}

const commentService = {
  initialize: () => getCommentService().initialize(),
  createComment: (postId, userId, content, options) =>
    getCommentService().createComment(postId, userId, content, options),
  getCommentsByPost: (postId, options) =>
    getCommentService().getCommentsByPost(postId, options),
  getComment: (commentId, options) =>
    getCommentService().getComment(commentId, options),
  updateComment: (commentId, userId, updates) =>
    getCommentService().updateComment(commentId, userId, updates),
  deleteComment: (commentId, userId, isAdmin, options) =>
    getCommentService().deleteComment(commentId, userId, isAdmin, options),
  likeComment: (commentId, userId) =>
    getCommentService().likeComment(commentId, userId),
  dislikeComment: (commentId, userId) =>
    getCommentService().dislikeComment(commentId, userId),
  removeLikeDislike: (commentId, userId) =>
    getCommentService().removeLikeDislike(commentId, userId),
  addReaction: (commentId, userId, emoji) =>
    getCommentService().addReaction(commentId, userId, emoji),
  getCommentHistoryUI: (commentId) =>
    getCommentService().getCommentHistoryUI(commentId),
  pinCommentToTarget: (targetType, targetId, commentId, userId, pinned) =>
    getCommentService().pinCommentToTarget(targetType, targetId, commentId, userId, pinned),
  getCommentsByTarget: (targetType, targetId, options, extra) =>
    getCommentService().getCommentsByTarget(targetType, targetId, options, extra),
  replyToComment: (parentCommentId, userId, content, options) =>
    getCommentService().replyToComment(parentCommentId, userId, content, options),
  getReplies: (commentId, options) =>
    getCommentService().getReplies(commentId, options),
  subscribeToPostComments: (postId, callback, options) =>
    getCommentService().subscribeToPostComments(postId, callback, options),
  unsubscribe: (subscriptionId) =>
    getCommentService().unsubscribe(subscriptionId),
  reportComment: (commentId, userId, reason, details) =>
    getCommentService().reportComment(commentId, userId, reason, details),
  batchDeleteComments: (commentIds, userId, isAdmin) =>
    getCommentService().batchDeleteComments(commentIds, userId, isAdmin),
  getCommentStats: (postId, userId) =>
    getCommentService().getCommentStats(postId, userId),
  getService: getCommentService,
  getStats: () => getCommentService().getStats(),
  clearCache: () => getCommentService().clearCache(),
  destroy: () => getCommentService().destroy(),
  ensureInitialized: () => getCommentService()._ensureInitialized()
};

export default commentService;
export { commentService, getCommentService };