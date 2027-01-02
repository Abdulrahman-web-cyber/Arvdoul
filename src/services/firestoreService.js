import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
// src/services/firestoreService.js

import { countersManager } from '../utils/CountersManager.js';
import { setLocalLike, patchWarmFeedPost, removeWarmFeedPost, removeWarmSaved } from '../utils/localContentCache.js';
import { cacheManager } from '../utils/CacheManager.js';
import { logger } from '../utils/Logger.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { errorHandler } from '../utils/ErrorHandler.js';
import { secureRandom } from '../lib/utils.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import { pickDisplayName, deriveHandle, resolveActorName } from './profileReadModel.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { extractHashtags as parseHashtags, extractMentions as parseMentions } from '../utils/entityParser.js';
import { buildPostSearchTokens } from '../utils/searchTokens.js';
import { logIgnored } from '../utils/logIgnored.js';
import { isPostExpired, filterExpiredPosts } from '../utils/postLifecycle.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';
import {
  resolveMediaUrls,
  extractSupabaseStoragePath,
  isSignedUrlExpiringSoon,
} from './supabaseMediaClient.js';


const recordedPostViewDays = new Set();

const CONFIG = {
  ALLOWED_REACTIONS: ['👍', '❤️', '😂', '😮', '😢', '😡', '🔥', '🎉', '👎', '👏', '🚀', '💯'],
  REACTIONS_SUBCOLLECTION: 'reactions',
  DAILY_STATS_SUBCOLLECTION: 'daily_stats',
  POST_VISIBILITY: {
    PUBLIC: 'public',
    FOLLOWERS: 'followers',
    FRIENDS: 'friends',
    ONLY_ME: 'only_me'
  },
  POST_EXPIRY_DAYS: 30,
};

// A profile viewer who follows the author may list followers-only posts (and a
// mutual friend friends-only posts) under `postListableShape`. A public-only
// filter hid exactly that eligible content.
function postVisibilityWhere(where, options = {}) {
  const scopes = ['public'];
  if (options.includeFollowersVisibility === true || options.isFollowing === true) scopes.push('followers');
  if (options.includeFriendsVisibility === true || options.isMutualFriend === true) scopes.push('friends');
  return scopes.length === 1
    ? where('visibility', '==', 'public')
    : where('visibility', 'in', scopes);
}

function enhanceError(error, defaultMessage) {
  const errorMap = {
    'permission-denied': 'You do not have permission to perform this action.',
    'unauthenticated': 'Authentication required.',
    'not-found': 'Document not found.',
    'already-exists': 'Document already exists.',
    'resource-exhausted': 'Database quota exceeded.',
    'failed-precondition': 'Operation failed. Please refresh.',
    'deadline-exceeded': 'Request timeout.',
    'aborted': 'Operation aborted.',
    'unavailable': 'Service temporarily unavailable.',
    'internal': 'Something went wrong. Please try again.',
    'invalid-argument': 'Invalid data provided.',
    'out-of-range': 'Value out of acceptable range.',
    'unimplemented': 'Operation not available.',
    'data-loss': 'Data corruption detected.',
    'cancelled': 'Operation cancelled.'
  };
  const code = error?.code || 'unknown';
  const normalizedCode = String(code).replace(/^functions\//, '');
  const rawMsg = String(error?.message || '').trim();
  const isBareInternal = rawMsg.toLowerCase() === 'internal' || rawMsg.toLowerCase() === 'functions/internal';
  let message =
    errorMap[normalizedCode] ||
    (!error?.code && rawMsg && !isBareInternal ? rawMsg : null) ||
    defaultMessage ||
    'Database operation failed';
  if (normalizedCode === 'failed-precondition' && error.message?.includes('index')) {
    const match = error.message.match(/https:\/\/console\.firebase\.google\.com[^\s]*/);
    const url = match ? match[0] : 'Check Firebase console';
    logger.error(`[FirestoreService] Missing index: ${url}`);
    message = `Missing Firestore index. Please create it: ${url}`;
  }
  const enhanced = new Error(message);
  enhanced.code = code;
  enhanced.originalError = error;
  enhanced.timestamp = new Date().toISOString();
  return enhanced;
}

class EnterpriseFirestoreService {
  constructor() {
    this.firestore = null;
    this.initialized = false;
    this.cache = cacheManager.namespace('posts', 60000);
    // Per-viewer engagement state is a tiny, hot read (three point reads per
    // card). Coalesce concurrent lookups and keep a short TTL so a remount or a
    // second surface does not re-read the same viewer docs. Mutations patch
    // this entry immediately; account-scoped keys make cross-account replay
    // impossible.
    this.viewerStateCache = new Map();
    this.viewerStateInflight = new Map();
    this.inflightShares = new Map();
    this.localSharedPosts = new Map();
    this.subscriptions = new Map();
    // One underlying Firestore listener per post, fanned out to every consumer.
    // Replacing the previous callback on each subscribe silently stopped an
    // earlier card from receiving live stats.
    this.postSubscribers = new Map();
    this.postStatsSubscribers = new Map();
    this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    this.firestoreModule = null;
    this.firebaseApp = null;
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => { this.isOnline = true; logger.warn('// Firestore: Back online'); });
      window.addEventListener('offline', () => { this.isOnline = false; logger.warn('// Firestore: Offline mode'); });
    }
  }

  _recordUserEvent(type, data) {
    import('./userEventService.js')
      .then(({ getUserEventService }) => getUserEventService().record(type, data))
      .catch((err) => logger.debug('User event write skipped', { type, error: err?.message }));
  }

  _recordProductEvent(type, data) {
    import('./productAnalyticsService.js')
      .then(({ recordProductEvent }) => recordProductEvent(type, data))
      .catch((err) => logger.debug('Product event write skipped', { type, error: err?.message }));
  }

  async initialize() {
    if (this.initialized && this.firestore) return this.firestore;
    try {
      this.firebaseApp = await import('../firebase/firebase.js');
      this.firestore = await this.firebaseApp.getFirestoreInstance();
      if (!this.firestore) throw new Error('Failed to get Firestore instance');
      this.firestoreModule = await import('firebase/firestore');
      const {
        collection, addDoc, getDoc, getDocs, updateDoc, deleteDoc,
        query, where, orderBy, limit, startAfter, startAt,
        serverTimestamp, increment, arrayUnion, arrayRemove, doc,
        onSnapshot, runTransaction, writeBatch, Timestamp,
        setDoc, collectionGroup, documentId, getCountFromServer
      } = this.firestoreModule;
      this.firestoreMethods = {
        collection, addDoc, getDoc, getDocs, updateDoc, deleteDoc,
        query, where, orderBy, limit, startAfter, startAt,
        serverTimestamp, increment, arrayUnion, arrayRemove, doc,
        onSnapshot, runTransaction, writeBatch, Timestamp,
        setDoc, collectionGroup, documentId, getCountFromServer
      };
      // Offline persistence is configured once in src/firebase/firebase.js
      // (multi-tab persistent cache). Enabling it here would race that init and
      // throw once the instance has already served a query.
      this.initialized = true;
      return this.firestore;
    } catch (error) {
      logger.error('❌ Firestore initialization failed:', error);
      throw enhanceError(error, 'Failed to initialize database');
    }
  }

  async ensureInitialized() {
    if (!this.initialized || !this.firestore) {
      await this.initialize();
    }
    if (typeof countersManager?._ensure === 'function') {
      countersManager._ensure().catch(logIgnored('src/services/firestoreService.js:ensureCounters'));
    }
    return this.firestore;
  }

  async _ensureInitialized() {
    return this.ensureInitialized();
  }

  async saveDraft(draftId, userId, draftData) {
    await this.ensureInitialized();
    try {
      const { doc, setDoc, serverTimestamp } = this.firestoreMethods;
      const draftRef = doc(this.firestore, 'drafts', draftId || `draft_${Date.now()}`);
      const payload = {
        userId,
        ...draftData,
        updatedAt: serverTimestamp(),
      };
      await setDoc(draftRef, payload, { merge: true });
      auditLogger.log('content.draft_save', { userId, meta: { draftId } });
      return { success: true, draftId: draftRef.id };
    } catch (err) {
      logger.error('Failed to save draft:', err);
      throw enhanceError(err, 'Failed to save draft');
    }
  }

  async getDraft(draftId) {
    await this.ensureInitialized();
    try {
      const { doc, getDoc } = this.firestoreMethods;
      const draftRef = doc(this.firestore, 'drafts', draftId);
      const snap = await getDoc(draftRef);
      if (!snap.exists()) return null;
      return { id: snap.id, ...snap.data() };
    } catch (err) {
      logger.error('Failed to fetch draft:', err);
      throw enhanceError(err, 'Failed to fetch draft');
    }
  }

  async deleteDraft(draftId) {
    await this.ensureInitialized();
    try {
      const { doc, deleteDoc } = this.firestoreMethods;
      const draftRef = doc(this.firestore, 'drafts', draftId);
      await deleteDoc(draftRef);
      return { success: true };
    } catch (err) {
      logger.error('Failed to delete draft:', err);
      throw enhanceError(err, 'Failed to delete draft');
    }
  }

  async publishToPlatform(postId, platforms = []) {
    await this.ensureInitialized();
    // No cross-post provider is integrated, so there is nothing to publish to.
    // The previous implementation slept 600ms and returned fabricated
    // `https://<platform>.com/...` URLs as if the post had been shared. Report
    // the honest state instead of a fake success.
    logger.warn('publishToPlatform called but no cross-platform provider is integrated', { postId, platforms });
    throw new Error(
      'Cross-platform publishing is not available: no provider is integrated.'
    );
  }

  async createPost(postData) {
    await this.ensureInitialized();
    const startTime = Date.now();
    const operationId = `post_${Date.now()}_${secureRandom().toString(36).substr(2,9)}`;
    try {
      const auth = await this.getAuthInstance();
      let currentUser = auth?.currentUser;
      if (!currentUser && typeof auth?.authStateReady === 'function') {
        try {
          await raceWithTimeout(
            auth.authStateReady(),
            15000,
            { timeoutError: 'Auth state readiness timeout' },
          );
          currentUser = auth.currentUser;
        } catch (error) { logIgnored('src/services/firestoreService.js:236')(error);
          /* authStateReady raced the timeout; fall back to currentUser */
        }
      }
      if (!currentUser) {
        currentUser = await new Promise((resolve) => {
          const unsub = auth.onAuthStateChanged((u) => {
            unsub();
            resolve(u);
          });
          setTimeout(() => {
            unsub();
            resolve(auth.currentUser);
          }, adaptiveTimeoutMs(15000));
        });
      }
      // Fail closed on identity. The old code signed in ANONYMOUSLY (a throwaway
      // uid that owns the post but can never be the real author) and, failing
      // that, trusted a caller-supplied `postData.authorId`. Both fabricate an
      // author, so a post could be written under an identity that is not the
      // signed-in account. Arvdoul has no guest-authoring product flow, so a
      // missing session is an error, not something to paper over.
      if (!currentUser?.uid) throw new Error('User not authenticated. Please sign in to publish.');
      postData.authorId = currentUser.uid;
      const { collection, doc, getDoc, setDoc, serverTimestamp } = this.firestoreMethods;

      // Denormalise the author's privacy onto the post: the read rule gates a
      // private account's content on this field (rules cannot get() a user doc
      // during a list query). The create rule verifies it equals
      // users/{uid}.isPrivate, so it cannot be spoofed; a read failure defaults
      // to public and a genuinely-private author is then rejected (fail closed).
      let authorIsPrivate = false;
      let authorProfile = null;
      try {
        const authorSnap = await getDoc(doc(this.firestore, 'users', postData.authorId));
        if (authorSnap.exists()) {
          authorProfile = authorSnap.data() || {};
          authorIsPrivate = authorProfile.isPrivate === true;
        }
      } catch (privacyErr) {
        logger.warn('Author privacy lookup failed; defaulting post to public', { error: privacyErr?.message });
      }
      // The author identity is derived from the signed-in account's profile,
      // never from the composer payload. A client-supplied `authorName` let a
      // malicious writer publish under someone else's name.
      const authorDisplayName = pickDisplayName(
        [authorProfile?.displayName, authorProfile?.name, currentUser.displayName],
        { fallback: `user ${String(currentUser.uid).slice(0, 6)}` }
      );
      const authorHandle = deriveHandle(
        authorProfile?.username || authorProfile?.handle
      ) || '';
      const authorPhoto = authorProfile?.photoURL || currentUser.photoURL || null;

      const scheduledTime = postData.scheduledTime && !isNaN(new Date(postData.scheduledTime).getTime())
        ? new Date(postData.scheduledTime)
        : null;
      const isScheduled = Boolean(scheduledTime && scheduledTime > new Date());
      const status = isScheduled ? 'scheduled' : (postData.status || 'published');
      const expiresAt = postData.expiresAt && !isNaN(new Date(postData.expiresAt).getTime())
        ? new Date(postData.expiresAt)
        : null;

      const isSafeRemoteUrl = (val) => {
        if (typeof val !== 'string' || !val.trim()) return false;
        if (val.startsWith('blob:') || val.startsWith('data:')) return false;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
          return false;
        }
      };

      // Sanitize media items to ensure pure serializable objects. Session-scoped
      // `blob:` or `data:` URLs are stripped so broken previews never enter Firestore.
      const cleanMedia = (Array.isArray(postData.media) ? postData.media : []).map((m, idx) => {
        if (!m) return null;
        const url = typeof m === 'string' ? m : (m.url || m.preview || '');
        if (!isSafeRemoteUrl(url)) return null;
        if (typeof m === 'string') return { url, type: 'image', order: idx };
        const thumbnail = isSafeRemoteUrl(m.thumbnail) ? m.thumbnail : null;
        const coverUrl = isSafeRemoteUrl(m.coverUrl) ? m.coverUrl : null;
        return {
          url,
          type: m.type || 'image',
          name: m.name || '',
          alt: String(m.alt || '').slice(0, 200),
          order: typeof m.order === 'number' ? m.order : idx,
          ...(thumbnail ? { thumbnail } : {}),
          ...(coverUrl ? { coverUrl } : {}),
          ...(typeof m.duration === 'number' && Number.isFinite(m.duration) ? { duration: m.duration } : {}),
          ...(m.title ? { title: String(m.title).slice(0, 140) } : {}),
          ...(m.artist ? { artist: String(m.artist).slice(0, 100) } : {}),
          ...(m.genre ? { genre: String(m.genre).slice(0, 50) } : {}),
          ...(m.crop ? { crop: m.crop } : {}),
          ...(m.filter ? { filter: m.filter } : {}),
        };
      }).filter((m) => m && m.url);

      const firstMedia = cleanMedia[0] || null;
      const videoItem = cleanMedia.find(m => m.type === 'video') || null;
      const audioItem = cleanMedia.find(m => m.type === 'audio') || null;

      const sanitizeLink = (rawLink) => {
        if (!rawLink || typeof rawLink !== 'object') return null;
        const rawUrl = String(rawLink.url || '').trim();
        if (!isSafeRemoteUrl(rawUrl)) return null;
        let hostname = '';
        try { hostname = new URL(rawUrl).hostname; } catch { hostname = ''; }
        const meta = rawLink.metadata && typeof rawLink.metadata === 'object' ? rawLink.metadata : null;
        const candidateImage = rawLink.image || rawLink.thumbnail || meta?.image || '';
        return {
          url: rawUrl,
          title: String(rawLink.title || meta?.title || hostname || rawUrl).slice(0, 200),
          description: String(rawLink.description || meta?.description || '').slice(0, 500),
          image: isSafeRemoteUrl(candidateImage) ? candidateImage : '',
          domain: String(rawLink.domain || meta?.domain || hostname || '').slice(0, 120),
          author: rawLink.author ? String(rawLink.author).slice(0, 120) : '',
        };
      };

      const sanitizeEvent = (rawEvent) => {
        if (!rawEvent || typeof rawEvent !== 'object') return null;
        const coverImage = isSafeRemoteUrl(rawEvent.coverImage) ? rawEvent.coverImage : '';
        return {
          id: rawEvent.id || null,
          title: String(rawEvent.title || '').slice(0, 160),
          description: String(rawEvent.description || '').slice(0, 2000),
          date: rawEvent.date || null,
          endDate: rawEvent.endDate || null,
          location: String(rawEvent.location || '').slice(0, 240),
          locationData: rawEvent.locationData || null,
          coverImage,
          rsvpEnabled: rawEvent.rsvpEnabled !== false,
          capacity: typeof rawEvent.capacity === 'number' && rawEvent.capacity > 0 ? rawEvent.capacity : null,
          timezone: rawEvent.timezone || null,
          category: rawEvent.category || null,
        };
      };

      const sanitizeAudio = (rawAudio) => {
        const audioUrl = isSafeRemoteUrl(rawAudio?.url) ? rawAudio.url : (audioItem?.url || '');
        if (!audioUrl) return null;
        const coverUrl = isSafeRemoteUrl(rawAudio?.coverUrl)
          ? rawAudio.coverUrl
          : (audioItem?.coverUrl || null);
        return {
          url: audioUrl,
          title: String(rawAudio?.title || audioItem?.title || audioItem?.name || 'Untitled Audio').slice(0, 140),
          artist: String(rawAudio?.artist || audioItem?.artist || '').slice(0, 100),
          genre: String(rawAudio?.genre || audioItem?.genre || '').slice(0, 50),
          duration: typeof rawAudio?.duration === 'number' ? rawAudio.duration : (audioItem?.duration || 0),
          ...(coverUrl ? { coverUrl } : {}),
        };
      };

      const normalizedExplicitHashtags = (Array.isArray(postData.hashtags) ? postData.hashtags : [])
        .map((t) => String(t || '').trim().replace(/^#+/, '').toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 50);
      const mergedHashtags = [...new Set([...normalizedExplicitHashtags, ...this.extractHashtags(postData.content)])].slice(0, 30);

      const rawMentions = [
        ...(Array.isArray(postData.mentions) ? postData.mentions : []),
        ...(Array.isArray(postData.distributionSettings?.mentions) ? postData.distributionSettings.mentions : []),
      ];
      const mergedMentions = [...new Set([
        ...rawMentions.map((m) => String(m || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean),
        ...this.extractMentions(postData.content),
      ])].slice(0, 20);

      const collaboratorUids = Array.isArray(postData.identityMeta?.collaborators)
        ? postData.identityMeta.collaborators.map((c) => c?.uid || c?.id).filter(Boolean)
        : [];
      const mergedTaggedUsers = [...new Set([
        ...(Array.isArray(postData.taggedUsers) ? postData.taggedUsers : []),
        ...collaboratorUids,
      ].filter((uid) => typeof uid === 'string' && uid.trim()))].slice(0, 20);

      const rawVideo = postData.video && typeof postData.video === 'object' ? postData.video : {};
      const safeVideoUrl = isSafeRemoteUrl(rawVideo.url)
        ? rawVideo.url
        : (isSafeRemoteUrl(videoItem?.url) ? videoItem.url : '');
      const safeVideoThumbnail = isSafeRemoteUrl(rawVideo.thumbnail)
        ? rawVideo.thumbnail
        : (isSafeRemoteUrl(videoItem?.thumbnail) ? videoItem.thumbnail : null);
      const videoDurationRaw = Number(rawVideo.duration ?? videoItem?.duration ?? 0);
      const safeVideoDuration = Number.isFinite(videoDurationRaw)
        ? Math.max(0, Math.min(86400, Math.round(videoDurationRaw)))
        : 0;

      const postDoc = {
        type: postData.type || 'text',
        content: postData.content || '',
        contentJSON: postData.contentJSON || null,
        media: cleanMedia,
        mediaUrl: isSafeRemoteUrl(postData.mediaUrl) ? postData.mediaUrl : (firstMedia?.url || ''),
        videoUrl: isSafeRemoteUrl(postData.videoUrl) ? postData.videoUrl : (isSafeRemoteUrl(postData.video?.url) ? postData.video.url : (videoItem?.url || '')),
        thumbnailUrl: isSafeRemoteUrl(postData.thumbnailUrl) ? postData.thumbnailUrl : (firstMedia?.thumbnail || firstMedia?.coverUrl || firstMedia?.url || ''),
        authorId: postData.authorId,
        authorName: authorDisplayName,
        authorUsername: authorHandle,
        authorIsPrivate,
        authorPhoto: getSafeAvatarUrl(authorPhoto, authorDisplayName, postData.authorId),
        ...(postData.type === 'poll' && {
          poll: {
            question: String(postData.poll?.question || postData.content || '').slice(0, 300),
            options: Array.isArray(postData.poll?.options)
              ? postData.poll.options
                  .map((opt, idx) => {
                    if (typeof opt === 'string') {
                      const text = opt.trim().slice(0, 120);
                      return text ? { id: `opt_${idx}`, text, votes: 0 } : null;
                    }
                    if (opt && typeof opt === 'object') {
                      const text = String(opt.text || opt.label || '').trim().slice(0, 120);
                      if (!text) return null;
                      const optionId = String(opt.id || `opt_${idx}`)
                        .replace(/[^A-Za-z0-9_-]/g, '_')
                        .slice(0, 40) || `opt_${idx}`;
                      return {
                        ...opt,
                        id: optionId,
                        text,
                        // The create rule pins poll results to zero; the vote
                        // callable is the only writer after publish.
                        votes: 0,
                        percentage: 0,
                      };
                    }
                    return null;
                  })
                  .filter(Boolean)
              : [],
            totalVotes: 0,
            allowMultiple: !!postData.poll?.allowMultiple,
            closesAt: postData.poll?.closesAt || null,
          }
        }),
        ...(postData.type === 'question' && { question: this._normaliseQuestion(postData.question, postData.content) }),
        ...(postData.type === 'link' && { link: sanitizeLink(postData.link) }),
        ...(postData.type === 'event' && { event: sanitizeEvent(postData.event) }),
        ...(postData.type === 'video' && {
          video: {
            url: safeVideoUrl,
            duration: safeVideoDuration,
            ...(safeVideoThumbnail ? { thumbnail: safeVideoThumbnail } : {}),
          },
        }),
        ...(postData.type === 'audio' && { audio: sanitizeAudio(postData.audio) }),
        visibility: postData.visibility || CONFIG.POST_VISIBILITY.PUBLIC,
        enableComments: postData.enableComments !== false,
        enableGifts: postData.enableGifts !== false,
        location: postData.location || null,
        tags: postData.tags || [],
        hashtags: mergedHashtags,
        mentions: mergedMentions,
        taggedUsers: mergedTaggedUsers,
        searchTokens: buildPostSearchTokens({
          title: postData.title,
          content: postData.content,
          description: postData.description,
          authorName: authorDisplayName,
          authorUsername: authorHandle,
          hashtags: mergedHashtags,
          tags: postData.tags || [],
          location: postData.location || null,
          country: postData.country || null,
          state: postData.state || null,
          city: postData.city || null,
          event: postData.event,
          audio: postData.audio,
          question: postData.question,
          poll: postData.poll,
        }),
        status,
        isDeleted: false,
        identityMeta: postData.identityMeta || null,
        distributionSettings: postData.distributionSettings || null,
        engagementControls: postData.engagementControls || null,
        commercialDisclosure: postData.commercialDisclosure || null,
        partnership: postData.partnership || null,
        creatorPrograms: postData.creatorPrograms || null,
        safetyAccessibility: postData.safetyAccessibility || null,
        lifecycleSettings: postData.lifecycleSettings || null,
        // boostData and paid ad delivery fields are strictly server-owned
        // (firestore.rules pins them to null on create).
        scheduledTime: scheduledTime || null,
        publishedAt: (!isScheduled && status === 'published') ? serverTimestamp() : null,
        expiresAt: expiresAt || null,
        stats: {
          likes: 0, comments: 0, shares: 0, saves: 0, views: 0, gifts: 0, giftValue: 0,
          // Reactions start with no keys. The create rule forbids a seeded
          // map; the first reaction inserts its key through the bounded update
          // path, so a zero-filled map is rejected as fabricated engagement.
          reactions: {},
          pollVotes: 0,
        },
        gifts: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        version: 'v5',
        _operationId: operationId,
        _clientCreatedAt: new Date().toISOString()
      };

      // Helper to strip any undefined keys recursively so setDoc never rejects
      const sanitizeUndefined = (obj) => {
        if (obj === null || typeof obj !== 'object') return obj;
        if (obj instanceof Date) return obj;
        if (Array.isArray(obj)) return obj.map(sanitizeUndefined).filter(v => v !== undefined);
        if (obj._methodName || (obj.constructor && obj.constructor.name === 'FieldValue')) return obj;
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
          if (v !== undefined) {
            out[k] = sanitizeUndefined(v);
          }
        }
        return out;
      };

      const cleanPostDoc = sanitizeUndefined(postDoc);
      const postsRef = collection(this.firestore, 'posts');
      const requestedId = typeof (postData.id || postData.clientPostId) === 'string'
        ? (postData.id || postData.clientPostId).trim()
        : '';
      const validId = requestedId && !requestedId.includes('/') ? requestedId : '';
      const postRef = validId ? doc(postsRef, validId) : doc(postsRef);
      const postId = postRef.id;

      // Idempotency guard for retries / offline replays sharing a clientPostId:
      // if the document already exists for this author, return it instead of
      // failing `update` rules or creating a duplicate document.
      if (validId) {
        try {
          const existingSnap = await getDoc(postRef);
          if (existingSnap.exists()) {
            const existingData = existingSnap.data();
            if (existingData?.authorId === currentUser.uid) {
              return {
                success: true,
                postId,
                post: { ...existingData, id: postId },
                operationId,
                idempotentHit: true,
                duration: Date.now() - startTime
              };
            }
            // A deterministic id that belongs to someone else must never be
            // overwritten by this client. The rules should deny it too, but a
            // local check keeps the intent explicit and the error actionable.
            const conflict = new Error('This post id is already in use by another account.');
            conflict.code = 'post-id-conflict';
            throw conflict;
          }
        } catch (precheckErr) {
          if (precheckErr?.code === 'post-id-conflict') throw precheckErr;
          // Non-existing doc reads on private shapes may reject with permission-denied
          // before creation; proceed to deterministic create write.
          logger.debug('Pre-create existence check skipped', { postId, error: precheckErr?.code });
        }
      }

      await setDoc(postRef, cleanPostDoc);

      this.cache.set(postId, { ...cleanPostDoc, id: postId, _cachedAt: Date.now() });
      this.invalidateCachePattern(`user_posts_${postData.authorId}*`);
      import('./searchService.js')
        .then(({ getSearchService }) => getSearchService?.().invalidateSearchCache?.(postData.authorId))
        .catch(logIgnored('firestoreService:invalidate-search-cache'));

      // Level system: award post_created (and audio_track_created for audio posts) XP (best-effort, never breaks publish).
      try {
        const { levelSystemService } = await import('./levelSystemService.js');
        levelSystemService
          .awardExperience({ userId: postData.authorId, action: 'post_created', source: postId })
          .catch((err) => logger.warn('Post XP award failed', { postId, error: err?.message }));
        if (String(postData.type || '').toLowerCase() === 'audio') {
          levelSystemService
            .awardExperience({ userId: postData.authorId, action: 'audio_track_created', source: postId })
            .catch((err) => logger.warn('Audio track XP award failed', { postId, error: err?.message }));
        }
      } catch (e) {
        logger.warn('Post XP award failed', { postId, error: e?.message });
      }

      if (status === 'published') {
        this._recordUserEvent('post_created', {
          postId,
          authorId: postData.authorId,
          topics: mergedHashtags,
        });
        this._recordProductEvent('post_created', { targetId: postId });
      }

      return {
        success: true, postId, post: { ...cleanPostDoc, id: postId }, operationId,
        duration: Date.now() - startTime
      };
    } catch (error) {
      logger.error('❌ Create post failed:', error);
      throw enhanceError(error, 'Failed to create post');
    }
  }

  extractHashtags(content) {
    return parseHashtags(content);
  }

  extractMentions(content) {
    return parseMentions(content);
  }

  async _hydratePostsMediaUrls(posts = []) {
    if (!Array.isArray(posts) || posts.length === 0) return posts;
    const targets = [];
    const consider = (obj, key, fallbackPath = null) => {
      if (!obj || typeof obj !== 'object') return;
      const val = obj[key];
      const path = (typeof val === 'string' && val ? extractSupabaseStoragePath(val) : null) || fallbackPath;
      if (path && (!val || String(val).startsWith('supabase://') || isSignedUrlExpiringSoon(val))) {
        targets.push({ obj, key, candidate: path });
      }
    };

    for (const post of posts) {
      if (!post || typeof post !== 'object') continue;
      consider(post, 'mediaUrl', post.storagePath || null);
      consider(post, 'imageUrl', null);
      consider(post, 'videoUrl', post.storagePath || null);
      consider(post, 'audioUrl', null);
      consider(post, 'thumbnailUrl', null);
      if (Array.isArray(post.media)) {
        for (const m of post.media) {
          if (!m || typeof m !== 'object') continue;
          consider(m, 'url', m.storagePath || null);
          consider(m, 'thumbnailUrl', null);
          consider(m, 'thumbnail', null);
        }
      }
    }
    if (targets.length === 0) return posts;
    const resolved = await resolveMediaUrls(targets.map((t) => t.candidate), { expiresIn: 1800 }).catch(() => []);
    targets.forEach((t, idx) => {
      if (resolved[idx]) t.obj[t.key] = resolved[idx];
    });
    return posts;
  }

  /**
   * A cached post bypasses Firestore rules. Re-apply the author/visibility
   * decision before serving it, or an unfollow/privacy change leaves a
   * followers-only post readable from the cache.
   */
  async _resolveAuthorRelationships(viewerId, posts) {
    const edges = new Map();
    if (!viewerId || !Array.isArray(posts) || posts.length === 0) return edges;
    const authorIds = [...new Set(posts.map((p) => p?.authorId || p?.userId).filter((id) => id && id !== viewerId))];
    if (authorIds.length === 0) return edges;
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    await Promise.all(authorIds.map(async (authorId) => {
      try {
        edges.set(authorId, await graph.getRelationship(viewerId, authorId));
      } catch {
        // Fail closed for that author; _canViewerReadPost will deny.
        edges.set(authorId, null);
      }
    }));
    return edges;
  }

  async _canViewerReadPost(post, viewerId, relationship = null) {
    if (!post) return true;
    // Expiry is applied before the owner/anonymous short-circuits: the server
    // post-access gate denies an expired post to its author too, so a client
    // read must not keep serving it from a cache or a direct point read.
    if (isPostExpired(post)) return false;
    if (!viewerId) return true;
    const authorId = post.authorId || post.userId;
    if (!authorId || authorId === viewerId) return true;
    if (post.isDeleted) return false;
    if (post.status && post.status !== 'published') return false;
    const visibility = post.visibility || 'public';
    if (visibility === 'private' || visibility === 'only_me') return false;
    // A private author's content is readable only by an approved follower, on
    // every visibility branch. The community branch used to skip this check and
    // could serve a cached private-author post from a public community.
    let edge = relationship;
    if (post.authorIsPrivate !== false) {
      try {
        edge = edge || await (async () => {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          return getSocialGraphService().getRelationship(viewerId, authorId);
        })();
      } catch {
        return false;
      }
      if (!edge?.isFollowing) return false;
    }
    if (visibility === 'community') {
      if (!post.communityId) return false;
      const { doc, getDoc } = this.firestoreMethods;
      const communitySnap = await getDoc(doc(this.firestore, 'communities', post.communityId)).catch(() => null);
      if (!communitySnap?.exists?.()) return false;
      const community = communitySnap.data() || {};
      if ((community.privacy || 'public') === 'public') return true;
      return Boolean(community.members && community.members[viewerId]);
    }
    // Match the rules: a public post is readable without a follow only when
    // the author is explicitly public. A legacy document missing the flag is
    // not proof of a public author (the backfill stamps it), so resolve the
    // edge instead of failing open.
    if (visibility === 'public' && post.authorIsPrivate === false) return true;
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const resolvedEdge = edge || await getSocialGraphService().getRelationship(viewerId, authorId);
      if (visibility === 'public') return Boolean(resolvedEdge?.isFollowing);
      const edge = resolvedEdge;
      if (visibility === 'followers') return Boolean(edge?.isFollowing);
      if (visibility === 'friends' || visibility === 'connections') {
        return Boolean(edge?.isMutualFriend || (edge?.isFollowing && edge?.isFollower));
      }
      if (visibility === 'selected') {
        return Array.isArray(post.selectedUserIds) && post.selectedUserIds.includes(viewerId);
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * A saved/liked list is a snapshot the viewer wrote, not a grant of access.
   * Re-resolve the live post for every row so a post the author later made
   * private, followers-only, deleted or moderated disappears from the list.
   *
   * Point reads, not a `documentId in` list: a list query is denied wholesale
   * if any saved row is now private (rules are not filters), which would hide
   * every other saved post. Each point read is independently authorized and a
   * denied/deleted row is dropped. Bounded by the page size.
   */
  async _revalidateViewerListPosts(posts, viewerId) {
    await this.ensureInitialized();
    const list = Array.isArray(posts) ? posts.filter((p) => p && p.id) : [];
    if (!list.length) return [];
    const { doc, getDoc } = this.firestoreMethods;
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    const hidden = viewerId ? await graph.getHiddenAuthorIds(viewerId) : new Set();
    // One batched edge read for the whole page instead of one relationship
    // query set per row.
    const authorIds = viewerId
      ? [...new Set(list.map((post) => post.authorId || post.userId).filter((id) => id && id !== viewerId))]
      : [];
    const edges = viewerId && authorIds.length
      ? await graph.getEdgeSet(viewerId, authorIds)
      : new Map();
    const checked = await Promise.all(list.map(async (post) => {
      const snap = await getDoc(doc(this.firestore, 'posts', post.id)).catch(() => null);
      if (!snap?.exists?.()) return null;
      const live = snap.data() || {};
      if (live.isDeleted === true) return null;
      const merged = { ...post, ...live, id: post.id };
      if (viewerId && merged.authorId && merged.authorId !== viewerId && hidden.has(merged.authorId)) {
        return null;
      }
      if (!(await this._canViewerReadPost(merged, viewerId, edges.get(merged.authorId || merged.userId)))) return null;
      return merged;
    }));
    return checked.filter(Boolean);
  }

  async getPost(postId, options = {}) {
    await this.ensureInitialized();
    // A direct post read is a content surface too: a blocked/muted author's
    // post must not be returned just because the caller knows its id (or it is
    // still in the viewer-agnostic cache). Resolve the hidden set once.
    const viewerId = options.viewerId || this.auth?.currentUser?.uid || null;
    const hiddenAuthors = viewerId
      ? await (async () => {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          return getSocialGraphService().getHiddenAuthorIds(viewerId);
        })()
      : null;
    const isHiddenForViewer = (post) => {
      const authorId = post?.authorId || post?.userId;
      return Boolean(hiddenAuthors && authorId && authorId !== viewerId && hiddenAuthors.has(authorId));
    };
    if (options.cacheFirst !== false) {
      const cached = this.cache.get(postId);
      if (cached) {
        if (isHiddenForViewer(cached) || !(await this._canViewerReadPost(cached, viewerId))) {
          return { success: false, error: 'Post not found', code: 'not-found' };
        }
        countersManager.hydrateFromCache({
          items: [cached],
          collection: 'posts',
          fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
          scope: 'stats',
        });
        return { success: true, post: cached, cached: true };
      }
    }
    try {
      const { doc, getDoc } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      const postSnap = await getDoc(postRef);
      if (!postSnap.exists()) return { success: false, error: 'Post not found', code: 'not-found' };
      const postData = { id: postSnap.id, ...postSnap.data() };
      if (isHiddenForViewer(postData) || !(await this._canViewerReadPost(postData, viewerId))) {
        return { success: false, error: 'Post not found', code: 'not-found' };
      }
      // `comments` is sharded-incremented (docPath `posts/{id}`) by
      // commentService/firestoreService; omitting it here left the post-detail
      // view rendering the seeded `0` while the feed showed the real count.
      await countersManager.apply({ data: postData, docPath: `posts/${postId}`, fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'] });
      await this._hydratePostsMediaUrls([postData]).catch(logIgnored('firestoreService:hydrate-post-media'));
      this.cache.set(postId, { ...postData, _cachedAt: Date.now() });
      return { success: true, post: postData, cached: false };
    } catch (error) {
      return { success: false, error: enhanceError(error, 'Failed to fetch post').message };
    }
  }

  async getPostsByUser(userId, options = {}) {
    await this.ensureInitialized();
    const cacheKey = `user_posts_${userId}_${JSON.stringify(options)}`;
    if (options.cacheFirst !== false) {
      const cached = this.cache.get(cacheKey);
      // Return the whole cached result: returning only `posts` dropped
      // hasMore/nextCursor, so a cached first page looked like the entire feed
      // and pagination silently died.
      if (cached) {
        let cachedPosts = filterExpiredPosts(Array.isArray(cached.posts) ? cached.posts : []);
        const viewerId = options.viewerId || null;
        if (viewerId && cachedPosts.length > 0) {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          const hiddenAuthors = await getSocialGraphService().getHiddenAuthorIds(viewerId);
          // One relationship read per distinct author, not one per cached post.
          const edges = await this._resolveAuthorRelationships(viewerId, cachedPosts);
          const readable = await Promise.all(cachedPosts.map(async (post) => {
            const authorId = post.authorId || post.userId;
            return (!hiddenAuthors.has(authorId) || authorId === viewerId)
              && await this._canViewerReadPost(post, viewerId, edges.get(authorId) || null);
          }));
          cachedPosts = cachedPosts.filter((_, index) => readable[index]);
        }
        if (cachedPosts.length > 0) {
          countersManager.hydrateFromCache({
            items: cachedPosts,
            collection: 'posts',
            fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
            scope: 'stats',
          });
        }
        return { ...cached, posts: cachedPosts, cached: true };
      }
    }
    try {
      const { collection, query, where, getDocs, orderBy, limit, startAfter, doc, getDoc } = this.firestoreMethods;
      const postsRef = collection(this.firestore, 'posts');
      const viewerId = options.viewerId || null;
      // A perspective preview ("view as public/follower") is not the owner's
      // unfiltered view even though the session uid is the author.
      const isOwnerView = Boolean(viewerId && viewerId === userId && !options.viewAs);
      // The list rule admits three shapes (rules are not filters): the owner's
      // own shape (`authorId == uid()`), the public-feed shape
      // (`authorIsPrivate == false` + `visibility == 'public'` +
      // `status == 'published'` + `isDeleted == false`), and — for a private
      // author — the approved-follower shape, which must NOT constrain
      // `authorIsPrivate` (the rule evaluates the follower edge from the
      // constrained `authorId`). A caller that knows the viewer is an approved
      // follower passes `constrainAuthorIsPrivate: false`; everyone else keeps
      // the public shape, so drafts/scheduled/only-me posts stay invisible.
      const baseConditions = [
        where('authorId', '==', userId),
      ];
      if (options.type) baseConditions.push(where('type', '==', options.type));
      if (isOwnerView) {
        baseConditions.push(where('isDeleted', '==', false));
        if (options.status) baseConditions.push(where('status', '==', options.status));
      } else {
        if (options.constrainAuthorIsPrivate !== false) {
          baseConditions.push(where('authorIsPrivate', '==', false));
        }
        baseConditions.push(where('status', '==', 'published'));
        baseConditions.push(where('isDeleted', '==', false));
        baseConditions.push(postVisibilityWhere(where, options));
      }

      // Always bound: a caller that omits `limit` must not pull the author's
      // entire post history in one read.
      const effectiveLimit = Math.max(1, Number(options.limit) || 20);
      
      let lastDocSnap = null;
      // Callers pass the cursor as `cursor` (the store's public name); accept
      // `startAfter` too for backwards compatibility.
      const afterId = options.startAfter || options.cursor;
      if (afterId) {
        const lastDocRef = doc(this.firestore, 'posts', afterId);
        lastDocSnap = await getDoc(lastDocRef);
      }

      const hintKey = isOwnerView ? 'fs_user_posts_owner' : 'fs_user_posts_public';
      let snap;
      let usedUnorderedFallback = false;
      const runUnorderedFallback = async () => {
        usedUnorderedFallback = true;
        const fallbackCap = Math.min(80, Math.max(effectiveLimit * 2, 30));
        return getDocs(query(postsRef, ...baseConditions, limit(fallbackCap)));
      };

      if (!lastDocSnap?.exists?.() && hasSparkIndexHint(hintKey)) {
        snap = await runUnorderedFallback();
      } else {
        try {
          const orderedConditions = [...baseConditions, orderBy('createdAt', 'desc')];
          if (lastDocSnap?.exists?.()) {
            orderedConditions.push(startAfter(lastDocSnap));
          }
          snap = await getDocs(query(postsRef, ...orderedConditions, limit(effectiveLimit)));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing(hintKey);
          if (afterId) {
            snap = { docs: [] };
            usedUnorderedFallback = true;
          } else {
            snap = await runUnorderedFallback();
          }
        }
      }

      const orderedDocs = usedUnorderedFallback
        ? sortDocsByTimestampDesc(snap.docs, 'createdAt').slice(0, effectiveLimit)
        : snap.docs;
      let posts = filterExpiredPosts(orderedDocs.map((d) => ({ id: d.id, ...d.data() })));
      if (viewerId) {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const hiddenAuthors = await getSocialGraphService().getHiddenAuthorIds(viewerId);
        if (hiddenAuthors.size > 0) {
          posts = posts.filter((post) => !hiddenAuthors.has(post.authorId || post.userId));
        }
      }
      // Batched shard overlay (one `getAll` per field-chunk) — `comments` is
      // sharded-incremented too, so it must be in the field set (see getPost).
      await countersManager.applyAll({
        items: posts,
        collection: 'posts',
        fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
        scope: 'stats',
        maxSyncItems: 8,
        skipDeferred: true,
      });
      await this._hydratePostsMediaUrls(posts).catch(logIgnored('firestoreService:hydrate-user-posts-media'));
      const hasMore = !usedUnorderedFallback && snap.docs.length === effectiveLimit;
      const nextCursor = hasMore ? orderedDocs[orderedDocs.length - 1]?.id || null : null;
      
      const result = { success: true, posts, hasMore, nextCursor, total: posts.length };
      this.cache.set(cacheKey, result);
      return result;
    } catch (error) {
      throw enhanceError(error, `Failed to fetch posts for user ${userId}`);
    }
  }

  async getTaggedPostsByUser(userId, options = {}) {
    await this.ensureInitialized();
    const effectiveLimit = Math.max(1, Math.min(40, Number(options.limit) || 20));
    const cacheKey = `tagged_posts_${userId}_${options.viewerId || 'anon'}_${effectiveLimit}`;
    if (options.cacheFirst !== false && !options.forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        let cachedPosts = filterExpiredPosts(Array.isArray(cached.posts) ? cached.posts : []);
        const taggedViewerId = options.viewerId || null;
        if (taggedViewerId && cachedPosts.length > 0) {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          const hiddenAuthors = await getSocialGraphService().getHiddenAuthorIds(taggedViewerId);
          const edges = await this._resolveAuthorRelationships(taggedViewerId, cachedPosts);
          const readable = await Promise.all(cachedPosts.map(async (post) => {
            const authorId = post.authorId || post.userId;
            return (!hiddenAuthors.has(authorId) || authorId === taggedViewerId)
              && await this._canViewerReadPost(post, taggedViewerId, edges.get(authorId) || null);
          }));
          cachedPosts = cachedPosts.filter((_, index) => readable[index]);
        }
        if (cachedPosts.length > 0) {
          countersManager.hydrateFromCache({
            items: cachedPosts,
            collection: 'posts',
            fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
            scope: 'stats',
          });
        }
        return { ...cached, posts: cachedPosts };
      }
    }

    try {
      const { collection, query, where, orderBy, limit, getDocs } = this.firestoreMethods;
      const postsRef = collection(this.firestore, 'posts');
      const taggedFilters = [
        where('authorIsPrivate', '==', false),
        where('visibility', '==', 'public'),
        where('status', '==', 'published'),
        where('isDeleted', '==', false),
        where('taggedUsers', 'array-contains', userId),
      ];
      let snap;
      let usedUnordered = false;
      const runTaggedUnordered = () => {
        usedUnordered = true;
        return getDocs(query(postsRef, ...taggedFilters, limit(Math.min(60, Math.max(effectiveLimit * 2, 30)))));
      };
      if (hasSparkIndexHint('fs_tagged_posts_order')) {
        snap = await runTaggedUnordered();
      } else {
        try {
          snap = await getDocs(query(postsRef, ...taggedFilters, orderBy('createdAt', 'desc'), limit(effectiveLimit)));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing('fs_tagged_posts_order');
          snap = await runTaggedUnordered();
        }
      }
      const orderedDocs = usedUnordered
        ? sortDocsByTimestampDesc(snap.docs, 'createdAt').slice(0, effectiveLimit)
        : snap.docs;
      let posts = filterExpiredPosts(orderedDocs.map((d) => ({ id: d.id, ...d.data() })));
      if (options.viewerId) {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const hiddenAuthors = await getSocialGraphService().getHiddenAuthorIds(options.viewerId);
        if (hiddenAuthors.size > 0) {
          posts = posts.filter((p) => {
            const authorId = p?.authorId || p?.userId;
            return !authorId || !hiddenAuthors.has(authorId);
          });
        }
      }
      await countersManager.applyAll({
        items: posts,
        collection: 'posts',
        fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
        scope: 'stats',
        maxSyncItems: 8,
        skipDeferred: true,
      });
      await this._hydratePostsMediaUrls(posts).catch(logIgnored('firestoreService:hydrate-tagged-posts-media'));
      const result = { success: true, posts, hasMore: !usedUnordered && snap.docs.length === effectiveLimit };
      this.cache.set(cacheKey, result);
      return result;
    } catch (error) {
      throw enhanceError(error, `Failed to fetch tagged posts for user ${userId}`);
    }
  }

  async getUserPostsCount(userId, options = {}) {
    if (!userId) return null;
    const cacheKey = `user_posts_count_${userId}_${options.viewerId || 'anon'}_${options.viewAs || 'normal'}_${options.constrainAuthorIsPrivate === false ? 'priv_ok' : 'pub'}_${options.isFollowing === true ? 'f' : ''}_${options.isMutualFriend === true ? 'm' : ''}_${options.includeFollowersVisibility ? 'if' : ''}_${options.includeFriendsVisibility ? 'im' : ''}`;
    if (!options.forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (typeof cached === 'number') return cached;
    }
    try {
      await this.ensureInitialized();
      const { collection, query, where, getCountFromServer } = this.firestoreMethods || {};
      if (typeof getCountFromServer !== 'function') return null;

      const postsRef = collection(this.firestore, 'posts');
      const viewerId = options.viewerId || null;
      const isOwnerView = Boolean(viewerId && viewerId === userId && !options.viewAs);
      const conditions = [
        where('authorId', '==', userId),
        where('isDeleted', '==', false),
      ];
      if (!isOwnerView) {
        if (options.constrainAuthorIsPrivate !== false) {
          conditions.push(where('authorIsPrivate', '==', false));
        }
        conditions.push(where('status', '==', 'published'));
        conditions.push(postVisibilityWhere(where, options));
      }
      const snap = await getCountFromServer(query(postsRef, ...conditions));
      const count = snap?.data?.()?.count;
      if (typeof count === 'number' && Number.isFinite(count)) {
        this.cache.set(cacheKey, count);
        return count;
      }
      return null;
    } catch (error) {
      logger.debug('getUserPostsCount fallback to null', { userId, error: error?.message });
      return null;
    }
  }

  async getUserTotalPostLikes(userId, options = {}) {
    if (!userId) return null;
    const viewerId = options.viewerId || null;
    const isOwnerView = Boolean(viewerId && viewerId === userId && !options.viewAs);
    const cacheKey = `user_posts_likes_${userId}_${viewerId || 'anon'}_${options.viewAs || 'normal'}_${options.constrainAuthorIsPrivate === false ? 'priv_ok' : 'pub'}_${options.isFollowing === true ? 'f' : ''}_${options.isMutualFriend === true ? 'm' : ''}_${options.includeFollowersVisibility ? 'if' : ''}_${options.includeFriendsVisibility ? 'im' : ''}`;
    const preloadedLikes = Number(options.profileMetrics?.likesCount ?? options.profileMetrics?.totalLikes);
    const minimumExpected = Number(options.minimumExpected) || 0;
    if (!options.forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (typeof cached === 'number' && cached >= minimumExpected) {
        return cached;
      }
    }
    try {
      await this.ensureInitialized();
      const { collection, query, where, orderBy, limit, getDocs, doc, getDoc } = this.firestoreMethods || {};
      if (typeof getDocs !== 'function') return null;

      const postsRef = collection(this.firestore, 'posts');
      const baseConditions = [
        where('authorId', '==', userId),
      ];
      if (isOwnerView) {
        baseConditions.push(where('isDeleted', '==', false));
      } else {
        if (options.constrainAuthorIsPrivate !== false) {
          baseConditions.push(where('authorIsPrivate', '==', false));
        }
        baseConditions.push(where('status', '==', 'published'));
        baseConditions.push(where('isDeleted', '==', false));
        baseConditions.push(postVisibilityWhere(where, options));
      }

      const effectiveLimit = Math.min(250, Math.max(1, Number(options.limit) || 250));
      const hintKey = isOwnerView ? 'fs_user_likes_owner' : 'fs_user_likes_public';
      let snap;
      if (hasSparkIndexHint(hintKey)) {
        snap = await getDocs(query(postsRef, ...baseConditions, limit(effectiveLimit)));
      } else {
        try {
          snap = await getDocs(query(postsRef, ...baseConditions, orderBy('createdAt', 'desc'), limit(effectiveLimit)));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing(hintKey);
          snap = await getDocs(query(postsRef, ...baseConditions, limit(effectiveLimit)));
        }
      }
      const posts = snap.docs
        .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
        .filter((p) => p && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled');

      if (posts.length === 0) {
        this.cache.set(cacheKey, 0);
        return 0;
      }

      await countersManager.applyAll({
        items: posts,
        collection: 'posts',
        fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue'],
        scope: 'stats',
        skipDeferred: true,
      });

      let totalLikes = 0;
      for (const post of posts) {
        const statsLikes = Number(post?.stats?.likes);
        const fallbackLikes = Number(post?.likes ?? post?.stats?.likes ?? post?.likesCount ?? 0);
        const likes = Number.isFinite(statsLikes) ? statsLikes : fallbackLikes;
        if (Number.isFinite(likes) && likes > 0) {
          totalLikes += likes;
        }
      }

      // A truncated sample (>250 posts) is not a complete lifetime sum, so
      // check the server-side metrics aggregate only when truncated.
      if (snap.size >= effectiveLimit) {
        const profileSnap = await getDoc(doc(this.firestore, 'users', userId)).catch(() => null);
        const serverTotal = Number(profileSnap?.exists?.() ? (profileSnap.data()?.metrics?.likesCount ?? profileSnap.data()?.metrics?.totalLikes) : NaN);
        const safeFallback = Number.isFinite(serverTotal) && serverTotal >= 0
          ? serverTotal
          : (Number.isFinite(preloadedLikes) && preloadedLikes >= 0 ? preloadedLikes : NaN);
        if (Number.isFinite(safeFallback)) {
          const best = Math.max(safeFallback, totalLikes);
          this.cache.set(cacheKey, best);
          return best;
        }
        logger.debug('getUserTotalPostLikes: sample truncated, total unavailable', { userId });
        return null;
      }

      this.cache.set(cacheKey, totalLikes);
      return totalLikes;
    } catch (error) {
      logger.debug('getUserTotalPostLikes fallback to null', { userId, error: error?.message });
      return null;
    }
  }

  async getScheduledPosts(userId, limitCount = 20) {
    await this.ensureInitialized();
    if (!userId) return { success: false, posts: [] };
    const auth = await this.getAuthInstance();
    if (auth?.currentUser?.uid !== userId) {
      return { success: false, posts: [] };
    }
    try {
      const { collection, query, where, orderBy, limit, getDocs } = this.firestoreMethods;
      const postsRef = collection(this.firestore, 'posts');
      const cappedLimit = Math.min(Math.max(1, Number(limitCount) || 20), 50);
      const baseFilters = [
        where('authorId', '==', userId),
        where('isDeleted', '==', false),
        where('status', '==', 'scheduled'),
      ];
      let snap;
      let usedUnordered = false;
      if (hasSparkIndexHint('fs_scheduled_posts_order')) {
        usedUnordered = true;
        snap = await getDocs(query(postsRef, ...baseFilters, limit(cappedLimit)));
      } else {
        try {
          snap = await getDocs(query(postsRef, ...baseFilters, orderBy('createdAt', 'desc'), limit(cappedLimit)));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing('fs_scheduled_posts_order');
          usedUnordered = true;
          snap = await getDocs(query(postsRef, ...baseFilters, limit(cappedLimit)));
        }
      }
      const docs = usedUnordered ? sortDocsByTimestampDesc(snap.docs, 'createdAt') : snap.docs;
      const posts = docs.map((d) => ({ id: d.id, ...d.data() }));
      return { success: true, posts };
    } catch (error) {
      logger.warn('getScheduledPosts failed', { userId, error: error?.message });
      return { success: false, posts: [], error: error?.message };
    }
  }

  async updatePost(postId, updates) {
    await this.ensureInitialized();
    try {
      const { doc, updateDoc, serverTimestamp } = this.firestoreMethods;
      const IMMUTABLE_FIELDS = new Set([
        'id', 'authorId', 'createdAt', 'stats', 'gifts', 'boostData', 'poll',
        'moderationStatus', 'moderatedBy', 'moderatedAt', 'moderationScore', 'reportCount',
        'adReviewStatus', 'paidStats', 'sponsoredMetrics', 'adAttribution', 'monetizationLedgerRef',
      ]);
      const sanitizeUndefined = (obj) => {
        if (obj === null || typeof obj !== 'object') return obj;
        if (obj instanceof Date) return obj;
        if (Array.isArray(obj)) return obj.map(sanitizeUndefined).filter((v) => v !== undefined);
        if (obj._methodName || (obj.constructor && obj.constructor.name === 'FieldValue')) return obj;
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
          if (v !== undefined) out[k] = sanitizeUndefined(v);
        }
        return out;
      };
      const cleanUpdates = {};
      for (const [k, v] of Object.entries(updates || {})) {
        if (IMMUTABLE_FIELDS.has(k) || v === undefined) continue;
        cleanUpdates[k] = sanitizeUndefined(v);
      }
      if (Array.isArray(cleanUpdates.hashtags)) {
        cleanUpdates.hashtags = [...new Set(
          cleanUpdates.hashtags
            .map((t) => String(t || '').trim().replace(/^#+/, '').toLowerCase())
            .filter(Boolean)
        )].slice(0, 30);
      }
      if (Array.isArray(cleanUpdates.mentions)) {
        cleanUpdates.mentions = [...new Set(
          cleanUpdates.mentions
            .map((m) => String(m || '').trim().replace(/^@+/, '').toLowerCase())
            .filter(Boolean)
        )].slice(0, 20);
      }
      if (Array.isArray(cleanUpdates.taggedUsers)) {
        cleanUpdates.taggedUsers = [...new Set(
          cleanUpdates.taggedUsers
            .filter((uid) => typeof uid === 'string' && uid.trim())
            .map((uid) => uid.trim())
        )].slice(0, 20);
      }
      if (Array.isArray(cleanUpdates.tags)) {
        cleanUpdates.tags = [...new Set(
          cleanUpdates.tags
            .map((tag) => String(tag || '').trim().replace(/^#+/, '').toLowerCase())
            .filter(Boolean)
        )].slice(0, 20);
      }
      if (typeof cleanUpdates.content === 'string') {
        cleanUpdates.content = cleanUpdates.content.slice(0, 2200);
      }
      if (typeof cleanUpdates.title === 'string') {
        cleanUpdates.title = cleanUpdates.title.slice(0, 200);
      }
      const safeRemote = (value) =>
        typeof value === 'string' && /^https?:\/\//i.test(value.trim()) ? value.trim() : null;
      if (Array.isArray(cleanUpdates.media)) {
        cleanUpdates.media = cleanUpdates.media
          .filter((item) => item && typeof item === 'object')
          .slice(0, 10)
          .map((item) => {
            const clean = { ...item };
            for (const key of ['url', 'thumbnail', 'coverUrl']) {
              if (clean[key] === undefined) continue;
              const safe = safeRemote(clean[key]);
              if (safe) clean[key] = safe;
              else delete clean[key];
            }
            return clean;
          });
      }
      if (cleanUpdates.video && typeof cleanUpdates.video === 'object') {
        const url = safeRemote(cleanUpdates.video.url);
        if (url) {
          cleanUpdates.video = {
            url,
            ...(safeRemote(cleanUpdates.video.thumbnail)
              ? { thumbnail: cleanUpdates.video.thumbnail }
              : {}),
            duration: Math.max(0, Math.min(86400, Number(cleanUpdates.video.duration) || 0)),
          };
        } else {
          delete cleanUpdates.video;
        }
      }
      if (cleanUpdates.link && typeof cleanUpdates.link === 'object') {
        const url = safeRemote(cleanUpdates.link.url);
        if (url) {
          cleanUpdates.link = {
            url,
            title: String(cleanUpdates.link.title || '').slice(0, 200),
            description: String(cleanUpdates.link.description || '').slice(0, 1000),
          };
        } else {
          delete cleanUpdates.link;
        }
      }
      if (cleanUpdates.audio && typeof cleanUpdates.audio === 'object') {
        const url = safeRemote(cleanUpdates.audio.url);
        if (url) {
          cleanUpdates.audio = {
            url,
            title: String(cleanUpdates.audio.title || '').slice(0, 200),
            ...(safeRemote(cleanUpdates.audio.coverUrl) ? { coverUrl: cleanUpdates.audio.coverUrl } : {}),
          };
        } else {
          delete cleanUpdates.audio;
        }
      }
      if (cleanUpdates.event && typeof cleanUpdates.event === 'object') {
        cleanUpdates.event = {
          title: String(cleanUpdates.event.title || '').slice(0, 200),
          description: String(cleanUpdates.event.description || '').slice(0, 2000),
          location: String(cleanUpdates.event.location || '').slice(0, 200),
        };
      }
      if ('scheduledTime' in cleanUpdates) {
        const parsedScheduled =
          cleanUpdates.scheduledTime && !isNaN(new Date(cleanUpdates.scheduledTime).getTime())
            ? new Date(cleanUpdates.scheduledTime)
            : null;
        cleanUpdates.scheduledTime = parsedScheduled;
        if (parsedScheduled && parsedScheduled > new Date()) {
          cleanUpdates.status = 'scheduled';
        } else if (!('status' in cleanUpdates)) {
          cleanUpdates.status = 'published';
          cleanUpdates.publishedAt = serverTimestamp();
        }
      }
      if ('expiresAt' in cleanUpdates) {
        cleanUpdates.expiresAt =
          cleanUpdates.expiresAt && !isNaN(new Date(cleanUpdates.expiresAt).getTime())
            ? new Date(cleanUpdates.expiresAt)
            : null;
      }
      const postRef = doc(this.firestore, 'posts', postId);
      const SEARCHABLE_POST_KEYS = ['title', 'content', 'description', 'hashtags', 'tags', 'event', 'audio', 'question', 'poll'];
      if (SEARCHABLE_POST_KEYS.some((k) => cleanUpdates[k] !== undefined)) {
        let baseData = {};
        try {
          const existingSnap = await this.firestoreMethods.getDoc(postRef);
          if (existingSnap.exists()) baseData = existingSnap.data() || {};
        } catch (err) {
          logger.debug('updatePost existing doc read skipped for searchTokens', { postId, error: err?.message });
        }
        cleanUpdates.searchTokens = buildPostSearchTokens({ ...baseData, ...cleanUpdates });
      }
      await updateDoc(postRef, { ...cleanUpdates, updatedAt: serverTimestamp(), _clientUpdatedAt: new Date().toISOString() });
      this.cache.delete(postId);
      this.invalidateCachePattern(`user_posts_*`);
      this._emitPostMutation({ type: 'updated', postId, updates: cleanUpdates });
      return { success: true, postId };
    } catch (error) { throw enhanceError(error, 'Failed to update post'); }
  }

  async deletePost(postId, userId) {
    await this.ensureInitialized();
    try {
      const { doc, updateDoc, serverTimestamp } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      await updateDoc(postRef, {
        isDeleted: true, deletedAt: serverTimestamp(), updatedAt: serverTimestamp(),
        status: 'deleted', deletedBy: userId
      });
      this.cache.delete(postId);
      this.invalidateCachePattern(`user_posts_*`);
      this._emitPostMutation({ type: 'deleted', postId, viewerId: userId });
      return { success: true };
    } catch (error) { throw enhanceError(error, 'Failed to delete post'); }
  }

  async restorePost(postId, _userId) {
    await this.ensureInitialized();
    try {
      const { doc, getDoc, updateDoc, serverTimestamp } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      // Restoring a scheduled post must not publish it early: the scheduled
      // publisher is the only writer allowed to flip a due post to published.
      const snap = await getDoc(postRef);
      const scheduled = snap.exists() ? snap.data()?.scheduledTime : null;
      const scheduledMs = scheduled?.toMillis?.() ?? (scheduled ? new Date(scheduled).getTime() : NaN);
      const status = Number.isFinite(scheduledMs) && scheduledMs > Date.now() ? 'scheduled' : 'published';
      await updateDoc(postRef, {
        isDeleted: false, deletedAt: null, updatedAt: serverTimestamp(),
        status, deletedBy: null
      });
      this.cache.delete(postId);
      this.invalidateCachePattern(`user_posts_*`);
      return { success: true, status };
    } catch (error) { throw enhanceError(error, 'Failed to restore post'); }
  }

  async batchDeletePosts(postIds, userId, isAdmin = false) {
    await this.ensureInitialized();
    try {
      const { writeBatch, doc } = this.firestoreMethods;
      const batch = writeBatch(this.firestore);
      let deletedCount = 0;
      for (const postId of postIds) {
        const postRef = doc(this.firestore, 'posts', postId);
        const postSnap = await this.getPost(postId);
        if (!postSnap.success) continue;
        if (!isAdmin && postSnap.post.authorId !== userId) continue;
        batch.update(postRef, {
          isDeleted: true,
          deletedAt: this.firestoreMethods.serverTimestamp(),
          deletedBy: userId,
          status: 'deleted'
        });
        deletedCount++;
        this.cache.delete(postId);
      }
      await batch.commit();
      this.invalidateCachePattern('user_posts_*');
      for (const postId of postIds) {
        this._emitPostMutation({ type: 'deleted', postId, viewerId: userId });
      }
      return { success: true, deletedCount };
    } catch (error) { throw enhanceError(error, 'Failed to batch delete posts'); }
  }

  async savePost(postId, userId) {
    await this.ensureInitialized();
    try {
      const rl = rateLimiter.checkAndHit(`save:${userId}`, { max: 120, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Too many saves. Please slow down.'), { code: 5001, defaultMessage: 'Too many saves. Please slow down.' });
      }

      const { doc, runTransaction, serverTimestamp } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      const userSavedRef = doc(this.firestore, 'users', userId, 'saved_posts', postId);
      let alreadySaved;
      let savedHashtags = [];
      let savedAuthorId = null;
      await runTransaction(this.firestore, async (transaction) => {
        const postSnap = await transaction.get(postRef);
        if (!postSnap.exists()) throw new Error('Post not found');
        const savedSnap = await transaction.get(userSavedRef);
        alreadySaved = savedSnap.exists();
        if (!alreadySaved) {
          await countersManager.incrementInTransaction(transaction, { docPath: `posts/${postId}`, field: 'saves' });
          const postData = postSnap.data();
          savedHashtags = Array.isArray(postData.hashtags) ? postData.hashtags : [];
          savedAuthorId = postData.authorId || null;
          transaction.set(userSavedRef, {
            postId,
            savedAt: serverTimestamp(),
            snapshot: {
              id: postId,
              content: postData.content,
              type: postData.type,
              media: postData.media,
              authorId: postData.authorId,
              authorName: postData.authorName,
              authorPhoto: postData.authorPhoto,
              authorHandle: postData.authorHandle || postData.authorUsername || '',
              authorUsername: postData.authorUsername || postData.authorHandle || '',
              hashtags: Array.isArray(postData.hashtags) ? postData.hashtags : [],
              caption: postData.caption || '',
              createdAt: postData.createdAt
            }
          });
          const postSaveRef = doc(this.firestore, 'posts', postId, 'saves', userId);
          transaction.set(postSaveRef, { userId, savedAt: serverTimestamp() });
        }
      });
      const saveDelta = alreadySaved ? 0 : 1;
      this._patchViewerState(postId, userId, { saved: true });
      const saveSeedHint = this._getCachedPostStatSeed(postId, 'saves');
      this._patchCachedPostStat(postId, 'saves', saveDelta);
      countersManager.invalidate({
        docPath: `posts/${postId}`,
        field: 'saves',
        preserveOptimistic: true,
        delta: saveDelta,
        seedHint: saveSeedHint,
      });
      auditLogger.log('content.save', { userId, meta: { postId, alreadySaved } });
      removeWarmSaved(userId);
      if (!alreadySaved) {
        this._emitPostMutation({ type: 'saved', postId, viewerId: userId });
        this._recordUserEvent('save', { postId, authorId: savedAuthorId, topics: savedHashtags });
        this._recordProductEvent('content_saved', { targetId: postId });
      }
      return { success: true, alreadySaved };
    } catch (error) { throw enhanceError(error, 'Failed to save post'); }
  }

  async unsavePost(postId, userId) {
    await this.ensureInitialized();
    try {
      const { doc, runTransaction } = this.firestoreMethods;
      const userSavedRef = doc(this.firestore, 'users', userId, 'saved_posts', postId);
      let didUnsave = false;
      await runTransaction(this.firestore, async (transaction) => {
        const savedSnap = await transaction.get(userSavedRef);
        if (!savedSnap.exists()) return;
        didUnsave = true;
        await countersManager.incrementInTransaction(transaction, { docPath: `posts/${postId}`, field: 'saves', amount: -1 });
        transaction.delete(userSavedRef);
        const postSaveRef = doc(this.firestore, 'posts', postId, 'saves', userId);
        transaction.delete(postSaveRef);
      });
      const unsaveDelta = didUnsave ? -1 : 0;
      this._patchViewerState(postId, userId, { saved: false });
      const saveSeedHint = this._getCachedPostStatSeed(postId, 'saves');
      this._patchCachedPostStat(postId, 'saves', unsaveDelta);
      countersManager.invalidate({
        docPath: `posts/${postId}`,
        field: 'saves',
        preserveOptimistic: true,
        delta: unsaveDelta,
        seedHint: saveSeedHint,
      });
      auditLogger.log('content.unsave', { userId, meta: { postId } });
      removeWarmSaved(userId);
      this._emitPostMutation({ type: 'unsaved', postId, viewerId: userId });
      return { success: true };
    } catch (error) { throw enhanceError(error, 'Failed to unsave post'); }
  }

  /**
   * Cursor-page a viewer list (`saved_posts` / `liked_posts`) whose entries embed
   * a post snapshot. An entry whose snapshot is gone (deleted post, legacy row)
   * used to render as a blank card or a literal `undefined`; it is dropped, and
   * a page made only of tombstones refills (bounded) instead of showing an empty
   * screen with "load more" still true.
   */
  async _readViewerListPages({ collectionRef, orderField, docRefFor, mapEntry, options }) {
    const { query, orderBy, limit, startAfter, getDocs, getDoc } = this.firestoreMethods;
    const size = options.limit || 20;
    let cursor = options.startAfter || null;
    const posts = [];
    let hasMore = false;
    let nextCursor = null;
    for (let page = 0; page < 3; page++) {
      let q = query(collectionRef, orderBy(orderField, 'desc'), limit(size));
      if (cursor) {
        const cursorSnap = await getDoc(docRefFor(cursor));
        if (!cursorSnap.exists()) break;
        q = query(q, startAfter(cursorSnap));
      }
      const snap = await getDocs(q);
      hasMore = snap.docs.length === size;
      nextCursor = hasMore ? snap.docs[snap.docs.length - 1].id : null;
      snap.docs.forEach((d) => {
        const entry = mapEntry(d);
        if (entry && (entry.id || entry.postId)) posts.push(entry);
      });
      if (!hasMore || posts.length > 0) break;
      cursor = nextCursor;
    }
    return { success: true, posts, hasMore, nextCursor };
  }

  async getSavedPosts(userId, options = {}) {
    await this.ensureInitialized();
    const { collection, doc } = this.firestoreMethods;
    const result = await this._readViewerListPages({
      collectionRef: collection(this.firestore, 'users', userId, 'saved_posts'),
      orderField: 'savedAt',
      docRefFor: (id) => doc(this.firestore, 'users', userId, 'saved_posts', id),
      // Keep the save timestamp alongside the snapshot: it was dropped, so the
      // saved-items screen could never show when a post was saved.
      mapEntry: (d) => {
        const entry = d.data() || {};
        const snapshot = entry.snapshot;
        if (!snapshot || typeof snapshot !== 'object') {
          // Legacy/partial saves have no snapshot. Keep the row and hydrate it
          // from the post document instead of silently dropping the item.
          return { id: d.id, postId: d.id, savedAt: entry.savedAt || null, _needsHydration: true };
        }
        return { ...snapshot, id: snapshot.id || d.id, savedAt: entry.savedAt || null };
      },
      options,
    });

    const savedViewerId = options.viewerId || userId;
    result.posts = await this._revalidateViewerListPosts(result.posts, savedViewerId);
    if (result.posts.length > 0) {
      await countersManager.applyAll({
        items: result.posts,
        collection: 'posts',
        fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
        scope: 'stats',
        maxSyncItems: 8,
        skipDeferred: true,
      });
    }
    return result;
  }

  async likePost(postId, userId) {
    if (!postId || !userId) return { success: false, error: 'Missing postId or userId' };

    // A local-only post has no server document. A real post liked while
    // offline must be queued, or the optimistic heart never reaches the server.
    const isLocalOnly = postId.startsWith('local_') || postId.startsWith('offline_');
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isLocalOnly || isOffline) {
      if (isOffline && !isLocalOnly) {
        try {
          const { offlineQueue } = await import('../utils/OfflineQueue.js');
          await offlineQueue.enqueue({
            type: 'post.like',
            payload: { postId, userId },
            priority: 'high',
            ownerUid: userId,
          });
        } catch (queueErr) {
          logger.warn('Offline like could not be queued', { postId, error: queueErr?.message });
          return { success: false, error: 'Could not queue this like' };
        }
      }
      this._rememberLocalLike(postId, userId, true);
      this._patchViewerState(postId, userId, { liked: true });
      this._patchCachedPostStat(postId, 'likes', 1, { updateLikesTotal: true });
      return { success: true, alreadyLiked: false, localOnly: true, offlineQueued: isOffline && !isLocalOnly };
    }

    try {
      await this.ensureInitialized();
      const rl = rateLimiter.checkAndHit(`like:${userId}`, { max: 120, windowMs: 60000 });
      if (!rl.allowed) {
        return { success: false, error: 'Too many likes right now. Please slow down.' };
      }

      const { doc, runTransaction, serverTimestamp } = this.firestoreMethods;
      await countersManager._ensure?.();
      const postRef = doc(this.firestore, 'posts', postId);
      const userLikeRef = doc(this.firestore, 'users', userId, 'liked_posts', postId);
      const postLikeRef = doc(this.firestore, 'posts', postId, 'likes', userId);
      let alreadyLiked = false;
      let postExists = true;
      let authorId = null;
      let postHashtags = [];

      const stripUndefined = (val) => {
        if (val === undefined) return null;
        if (Array.isArray(val)) return val.map((item) => stripUndefined(item));
        if (val && typeof val === 'object' && Object.getPrototypeOf(val) === Object.prototype) {
          const out = {};
          for (const [k, v] of Object.entries(val)) {
            if (v !== undefined) out[k] = stripUndefined(v);
          }
          return out;
        }
        return val;
      };

      // No inner catch: a failed transaction surfaces as success:false so the
      // caller can roll back the optimistic heart instead of showing a like
      // that was never persisted.
      await runTransaction(this.firestore, async (transaction) => {
        const postSnap = await transaction.get(postRef);
        if (!postSnap.exists()) {
          postExists = false;
          return;
        }
        const postData = postSnap.data() || {};
        authorId = postData.authorId || null;
        postHashtags = Array.isArray(postData.hashtags) ? postData.hashtags : [];
        const likeSnap = await transaction.get(userLikeRef);
        alreadyLiked = likeSnap.exists();
        if (!alreadyLiked) {
          await countersManager.incrementInTransaction(transaction, { docPath: `posts/${postId}`, field: 'likes' });
          const cleanMedia = Array.isArray(postData.media) ? stripUndefined(postData.media) : [];
          transaction.set(userLikeRef, {
            postId,
            likedAt: serverTimestamp(),
            snapshot: {
              id: postId,
              content: typeof postData.content === 'string' ? postData.content : '',
              type: postData.type || 'text',
              media: cleanMedia,
              authorId: postData.authorId || '',
              authorName: postData.authorName || '',
              authorPhoto: postData.authorPhoto || '',
              createdAt: postData.createdAt || serverTimestamp(),
            },
          });
          transaction.set(postLikeRef, { userId, likedAt: serverTimestamp() });
        }
      });

      if (!postExists) {
        return { success: false, error: 'Post not found' };
      }

      const likeDelta = alreadyLiked ? 0 : 1;
      const likeSeedHint = this._getCachedPostStatSeed(postId, 'likes');
      this._rememberLocalLike(postId, userId, true);
      this._patchViewerState(postId, userId, { liked: true });
      this._patchCachedPostStat(postId, 'likes', likeDelta, { authorId, updateLikesTotal: true });
      countersManager.invalidate({
        docPath: `posts/${postId}`,
        field: 'likes',
        preserveOptimistic: true,
        delta: likeDelta,
        seedHint: likeSeedHint,
      });
      auditLogger.log('content.like', { userId, meta: { postId, alreadyLiked } });

      if (!alreadyLiked && authorId && authorId !== userId) {
        Promise.all([
          (async () => {
            try {
              const { getNotificationsService } = await import('./notificationsService.js');
              await getNotificationsService().createLikeNotification(postId, userId, authorId);
            } catch (e) { logger.warn('Like notification failed', { postId, userId, error: e?.message }); }
          })(),
          (async () => {
            try {
              const { levelSystemService } = await import('./levelSystemService.js');
              await levelSystemService.awardExperience({
                userId: authorId,
                action: 'like_received',
                source: postId,
              });
            } catch (e) { logger.warn('Like XP award failed', { postId, error: e?.message }); }
          })(),
        ]).catch((e) => {
          logger.warn('Post-like side effects failed', { postId, error: e?.message });
        });
      }

      if (!alreadyLiked) {
        this._emitPostMutation({ type: 'liked', postId, viewerId: userId });
        this._recordUserEvent('like', { postId, authorId, topics: postHashtags });
        this._recordProductEvent('creator_interaction', { targetId: postId });
      }

      return { success: true, alreadyLiked };
    } catch (error) {
      logger.warn('likePost failed', { postId, error: error?.message });
      return { success: false, error: error?.message || 'like-failed', localFallback: true };
    }
  }

  _getCachedPostStatSeed(postId, field) {
    if (!postId || !field) return null;
    try {
      const direct = this.cache.get(postId);
      if (direct) {
        const raw = direct.stats?.[field] ?? direct[field] ?? direct[`${field}Count`];
        if (raw !== undefined && raw !== null && Number.isFinite(Number(raw))) {
          return Math.max(0, Number(raw));
        }
      }
      if (typeof this.cache.entries === 'function') {
        for (const [key, value] of this.cache.entries()) {
          if (!key.startsWith('user_posts_') && !key.startsWith('tagged_posts_')) continue;
          if (!Array.isArray(value?.posts)) continue;
          const hit = value.posts.find((p) => p?.id === postId);
          if (hit) {
            const raw = hit.stats?.[field] ?? hit[field] ?? hit[`${field}Count`];
            if (raw !== undefined && raw !== null && Number.isFinite(Number(raw))) {
              return Math.max(0, Number(raw));
            }
          }
        }
      }
      const hydrated = { id: postId, stats: {} };
      countersManager.hydrateFromCache({
        items: [hydrated],
        collection: 'posts',
        fields: [field],
        scope: 'stats',
      });
      const cachedCount = hydrated.stats?.[field];
      if (cachedCount !== undefined && cachedCount !== null && Number.isFinite(Number(cachedCount))) {
        return Math.max(0, Number(cachedCount));
      }
    } catch (e) {
      logger.debug('_getCachedPostStatSeed ignored error', { postId, field, error: e?.message });
    }
    return null;
  }

  _patchCachedPostStat(postId, field, delta, { authorId = null, updateLikesTotal = false } = {}) {
    const numericDelta = Number(delta) || 0;
    if (!postId || !field || numericDelta === 0) return;
    let resolvedAuthorId = authorId || null;

    const patchItem = (item) => {
      if (!item) return item;
      if (!resolvedAuthorId && (item.authorId || item.userId)) {
        resolvedAuthorId = item.authorId || item.userId;
      }
      const nextStats = { ...(item.stats || {}) };
      const baseStat = Number(nextStats[field] ?? item[field] ?? item[`${field}Count`] ?? 0);
      const safeNext = Math.max(0, (Number.isFinite(baseStat) ? baseStat : 0) + numericDelta);
      nextStats[field] = safeNext;
      const updated = { ...item, stats: nextStats };
      if (typeof item[field] === 'number') updated[field] = safeNext;
      if (typeof item[`${field}Count`] === 'number') updated[`${field}Count`] = safeNext;
      return updated;
    };

    const cachedPost = this.cache.get(postId);
    if (cachedPost) {
      this.cache.set(postId, patchItem(cachedPost));
    }

    if (typeof this.cache.entries === 'function') {
      const entries = this.cache.entries();
      for (const [key, value] of entries) {
        if ((key.startsWith('user_posts_') || key.startsWith('tagged_posts_')) && Array.isArray(value?.posts)) {
          let changed = false;
          const nextPosts = value.posts.map((p) => {
            if (p?.id !== postId) return p;
            changed = true;
            return patchItem(p);
          });
          if (changed) {
            this.cache.set(key, { ...value, posts: nextPosts });
          }
        }
      }
      if (updateLikesTotal && field === 'likes') {
        if (resolvedAuthorId) {
          const likesPrefix = `user_posts_likes_${resolvedAuthorId}_`;
          for (const [key, value] of entries) {
            if (key.startsWith(likesPrefix) && typeof value === 'number' && Number.isFinite(value)) {
              this.cache.set(key, Math.max(0, value + numericDelta));
            }
          }
        } else {
          // If authorId was not stored on the cached snapshot, clear cached totals so the next read recomputes.
          for (const [key] of entries) {
            if (key.startsWith('user_posts_likes_')) {
              this.cache.delete(key);
            }
          }
        }
      }
    }
  }

  _emitPostMutation(detail) {
    if (typeof window === 'undefined' || !detail?.postId) return;
    let uid = detail.viewerId || null;
    if (!uid) {
      try {
        uid = this.auth?.currentUser?.uid || localStorage.getItem('arvdoul_uid') || localStorage.getItem('uid') || null;
      } catch (error) { logIgnored('src/services/firestoreService.js:1543')(error); /* ignore */ }
    }
    let warmPatched = false;
    try {
      if (detail.type === 'deleted' || detail.type === 'hidden') {
        removeWarmFeedPost(uid, detail.postId);
        warmPatched = true;
      } else if (detail.type === 'updated' && detail.updates) {
        patchWarmFeedPost(uid, detail.postId, detail.updates);
        warmPatched = true;
      } else if (detail.type === 'poll_voted' && detail.poll) {
        patchWarmFeedPost(uid, detail.postId, (p) => ({
          ...p,
          poll: { ...(p.poll || {}), ...detail.poll },
        }));
        warmPatched = true;
      } else if (detail.type === 'question_updated' && detail.question) {
        patchWarmFeedPost(uid, detail.postId, { question: detail.question });
        warmPatched = true;
      } else if (detail.type === 'liked') {
        patchWarmFeedPost(uid, detail.postId, (p) => ({
          ...p,
          stats: { ...(p.stats || {}), likes: (p.stats?.likes ?? 0) + 1 },
        }));
        warmPatched = true;
      } else if (detail.type === 'unliked') {
        patchWarmFeedPost(uid, detail.postId, (p) => ({
          ...p,
          stats: { ...(p.stats || {}), likes: Math.max(0, (p.stats?.likes ?? 1) - 1) },
        }));
        warmPatched = true;
      } else if (detail.type === 'comment_added') {
        patchWarmFeedPost(uid, detail.postId, (p) => ({
          ...p,
          stats: { ...(p.stats || {}), comments: (p.stats?.comments ?? 0) + 1 },
        }));
        warmPatched = true;
      } else if (detail.type === 'comment_deleted') {
        patchWarmFeedPost(uid, detail.postId, (p) => ({
          ...p,
          stats: { ...(p.stats || {}), comments: Math.max(0, (p.stats?.comments ?? 1) - 1) },
        }));
        warmPatched = true;
      } else if (detail.type === 'shared' && detail.counted !== false) {
        patchWarmFeedPost(uid, detail.postId, (p) => ({
          ...p,
          stats: { ...(p.stats || {}), shares: (p.stats?.shares ?? 0) + 1 },
        }));
        warmPatched = true;
      }
      window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', { detail: { ...detail, _warmPatched: warmPatched } }));
    } catch (error) { logIgnored('src/services/firestoreService.js:1594')(error); /* ignore */ }
  }

  _hasLocalSharedPost(postId, userId) {
    if (!postId || !userId) return false;
    try {
      const mem = this.localSharedPosts?.get(userId);
      if (mem?.has(postId)) return true;
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(`arvdoul_shared_posts_${userId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.includes(postId)) {
            if (!mem) this.localSharedPosts.set(userId, new Set(parsed));
            return true;
          }
        }
      }
    } catch (error) { logIgnored('src/services/firestoreService.js:1612')(error); /* ignore */ }
    return false;
  }

  _rememberLocalSharedPost(postId, userId) {
    if (!postId || !userId) return;
    try {
      let set = this.localSharedPosts?.get(userId);
      if (!set) {
        set = new Set();
        this.localSharedPosts.set(userId, set);
      }
      set.add(postId);
      if (typeof localStorage !== 'undefined') {
        const items = Array.from(set).slice(-300);
        localStorage.setItem(`arvdoul_shared_posts_${userId}`, JSON.stringify(items));
      }
    } catch (error) { logIgnored('src/services/firestoreService.js:1629')(error); /* ignore */ }
  }

  hasUserSharedPost(postId, userId) {
    return this._hasLocalSharedPost(postId, userId);
  }

  /**
   * Device-local likes registry, uid-scoped by `setLocalLike` so a like on a
   * shared device never bleeds into the next signed-in account.
   */
  _rememberLocalLike(postId, userId, liked) {
    setLocalLike(userId, postId, liked);
  }

  async unlikePost(postId, userId) {
    if (!postId || !userId) return { success: false };

    const isLocalOnly = postId.startsWith('local_') || postId.startsWith('offline_');
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isLocalOnly || isOffline) {
      if (isOffline && !isLocalOnly) {
        try {
          const { offlineQueue } = await import('../utils/OfflineQueue.js');
          await offlineQueue.enqueue({
            type: 'post.unlike',
            payload: { postId, userId },
            priority: 'high',
            ownerUid: userId,
          });
        } catch (queueErr) {
          logger.warn('Offline unlike could not be queued', { postId, error: queueErr?.message });
          return { success: false, error: 'Could not queue this unlike' };
        }
      }
      this._rememberLocalLike(postId, userId, false);
      this._patchViewerState(postId, userId, { liked: false });
      this._patchCachedPostStat(postId, 'likes', -1, { updateLikesTotal: true });
      return { success: true, localOnly: true, offlineQueued: isOffline && !isLocalOnly };
    }

    try {
      await this.ensureInitialized();
      const { doc, runTransaction } = this.firestoreMethods;
      await countersManager._ensure?.();
      const userLikeRef = doc(this.firestore, 'users', userId, 'liked_posts', postId);
      const postLikeRef = doc(this.firestore, 'posts', postId, 'likes', userId);

      // No inner catch: a failed transaction surfaces as success:false so the
      // optimistic UI can restore the like instead of pretending it persisted.
      let didRemove = false;
      let authorId = null;
      await runTransaction(this.firestore, async (transaction) => {
        const [likeSnap, postLikeSnap] = await Promise.all([
          transaction.get(userLikeRef),
          transaction.get(postLikeRef),
        ]);
        const userExists = Boolean(likeSnap?.exists?.());
        const postLikeExists = Boolean(postLikeSnap?.exists?.());
        if (userExists) {
          authorId = likeSnap.data()?.snapshot?.authorId || null;
        }
        if (!userExists && !postLikeExists) return;
        didRemove = true;
        await countersManager.incrementInTransaction(transaction, { docPath: `posts/${postId}`, field: 'likes', amount: -1 });
        if (userExists) transaction.delete(userLikeRef);
        if (postLikeExists) transaction.delete(postLikeRef);
      });

      const unlikeDelta = didRemove ? -1 : 0;
      const likeSeedHint = this._getCachedPostStatSeed(postId, 'likes');
      this._rememberLocalLike(postId, userId, false);
      this._patchViewerState(postId, userId, { liked: false });
      this._patchCachedPostStat(postId, 'likes', unlikeDelta, { authorId, updateLikesTotal: true });
      countersManager.invalidate({
        docPath: `posts/${postId}`,
        field: 'likes',
        preserveOptimistic: true,
        delta: unlikeDelta,
        seedHint: likeSeedHint,
      });
      auditLogger.log('content.unlike', { userId, meta: { postId } });
      this._emitPostMutation({ type: 'unliked', postId, viewerId: userId });
      return { success: true };
    } catch (error) {
      logger.warn('unlikePost failed', { postId, error: error?.message });
      return { success: false, error: error?.message || 'unlike-failed', localFallback: true };
    }
  }

  async getLikedPosts(userId, options = {}) {
    await this.ensureInitialized();
    const { collection, doc } = this.firestoreMethods;
    const result = await this._readViewerListPages({
      collectionRef: collection(this.firestore, 'users', userId, 'liked_posts'),
      orderField: 'likedAt',
      docRefFor: (id) => doc(this.firestore, 'users', userId, 'liked_posts', id),
      mapEntry: (d) => {
        const snapshot = d.data()?.snapshot;
        if (!snapshot || typeof snapshot !== 'object') return null;
        return { ...snapshot, id: snapshot.id || d.id };
      },
      options,
    });
    const likedViewerId = options.viewerId || userId;
    result.posts = await this._revalidateViewerListPosts(result.posts, likedViewerId);
    if (result.posts.length > 0) {
      await countersManager.applyAll({
        items: result.posts,
        collection: 'posts',
        fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
        scope: 'stats',
        maxSyncItems: 8,
        skipDeferred: true,
      });
    }
    return result;
  }

  async sharePost(postId, userId) {
    const channel = typeof arguments[2]?.channel === 'string' ? arguments[2].channel : 'share';
    if (!postId || !userId) return { success: false, counted: false };
    if (this._hasLocalSharedPost(postId, userId)) return { success: true, counted: false, alreadyShared: true };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return { success: true, counted: false, offline: true };
    const k = `${userId}_${postId}`;
    if (this.inflightShares.has(k)) return this.inflightShares.get(k);

    const task = (async () => {
      await this.ensureInitialized();
      try {
        const { collection, doc, serverTimestamp, getDoc, setDoc } = this.firestoreMethods;
        const shareRef = doc(collection(this.firestore, 'shares'), `${userId}_${postId}`);
        const userShareRef = doc(this.firestore, 'users', userId, 'shared_posts', postId);
        const [shareRes, userShareRes] = await Promise.allSettled([
          getDoc(shareRef),
          getDoc(userShareRef),
        ]);
        if (shareRes.status === 'rejected' && userShareRes.status === 'rejected') {
          throw shareRes.reason || userShareRes.reason;
        }
        const existingShare = shareRes.status === 'fulfilled' ? shareRes.value : null;
        const existingUserShare = userShareRes.status === 'fulfilled' ? userShareRes.value : null;
        const isNewShare = !existingShare?.exists?.() && !existingUserShare?.exists?.();
        if (isNewShare) {
          await setDoc(shareRef, { postId, userId, channel, sharedAt: serverTimestamp() }, { merge: true });
          await countersManager.increment({ docPath: `posts/${postId}`, field: 'shares' });
        }
        if (isNewShare || !existingUserShare?.exists?.()) {
          await setDoc(
            userShareRef,
            { postId, channel, sharedAt: serverTimestamp() },
            { merge: true }
          ).catch((err) => {
            logger.debug('userShareRef mirror skipped', { postId, error: err?.message });
          });
        }
        this._rememberLocalSharedPost(postId, userId);

        if (isNewShare) {
          const shareSeedHint = this._getCachedPostStatSeed(postId, 'shares');
          this._patchCachedPostStat(postId, 'shares', 1);
          countersManager.invalidate({
            docPath: `posts/${postId}`,
            field: 'shares',
            preserveOptimistic: true,
            delta: 1,
            seedHint: shareSeedHint,
          });
          auditLogger.log('content.share', { userId, meta: { postId, channel } });
          this._emitPostMutation({ type: 'shared', postId, viewerId: userId, counted: true, channel });
          // Best-effort XP; sharing is already recorded, so a failure must not fail
          // the share. `source` makes the award idempotent server-side.
          try {
            const { levelSystemService } = await import('./levelSystemService.js');
            levelSystemService
              .awardExperience({ userId, action: 'post_shared', source: postId })
              .catch((err) => logger.warn('Share XP award failed', { postId, error: err?.message }));
          } catch (e) {
            logger.warn('Share XP award failed', { postId, error: e?.message });
          }
          // Best-effort share notification to post author (reuse cached post doc when available)
          const cachedPost = this.cache?.get?.(postId) || null;
          const cachedAuthorId = cachedPost?.authorId || cachedPost?.userId || null;
          const resolveAuthorId = cachedAuthorId
            ? Promise.resolve(cachedAuthorId)
            : getDoc(doc(this.firestore, 'posts', postId)).then((postSnap) =>
                postSnap.exists() ? (postSnap.data().authorId || postSnap.data().userId) : null
              );
          resolveAuthorId.then((authorId) => {
            this._recordUserEvent('share', {
              postId,
              authorId,
              topics: Array.isArray(cachedPost?.hashtags) ? cachedPost.hashtags : [],
            });
            if (!authorId || authorId === userId) return;
            return import('./notificationsService.js').then(({ getNotificationsService }) =>
              getNotificationsService().sendNotification({
                type: 'share',
                recipientId: authorId,
                senderId: userId,
                title: 'Post shared',
                message: '',
                actionUrl: `/post/${postId}`,
                metadata: { postId },
              })
            );
          }).catch((err) => logger.warn('Share notification failed', { postId, error: err?.message }));
        }

        return { success: true, counted: isNewShare, alreadyShared: !isNewShare };
      } catch (error) {
        throw enhanceError(error, 'Failed to share post');
      } finally {
        if (this.inflightShares.get(k) === task) {
          this.inflightShares.delete(k);
        }
      }
    })();

    this.inflightShares.set(k, task);
    return task;
  }

  // A repost is a first-class post authored by the reposter that references the
  // original. The document id is deterministic (`repost_<uid>_<postId>`) so a
  // second repost is idempotent instead of a duplicate, and the reposter's post
  // count and the original's share counter are updated on success. The caller
  // must not report success unless this resolves — a `?.` call to a missing
  // method used to toast "Reposted" while nothing was written.
  async repostPost(postId, userId) {
    await this.ensureInitialized();
    try {
      const auth = await this.getAuthInstance();
      const uid = userId || auth?.currentUser?.uid;
      if (!uid) throw new Error('User not authenticated. Please sign in to repost.');
      if (!postId) throw new Error('A post id is required to repost.');

      const { collection, doc, getDoc, setDoc, addDoc, serverTimestamp } = this.firestoreMethods;

      const originalRef = doc(this.firestore, 'posts', postId);
      const originalSnap = await getDoc(originalRef);
      if (!originalSnap.exists() || originalSnap.data().isDeleted) {
        throw new Error('The original post no longer exists.');
      }
      const original = originalSnap.data();
      if (original.authorId && original.authorId !== uid) {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const hidden = await getSocialGraphService().getHiddenAuthorIds(uid);
        if (hidden.has(original.authorId)) {
          throw new Error('You cannot repost content from a hidden account.');
        }
      }

      const repostId = `repost_${uid}_${postId}`;
      const repostRef = doc(this.firestore, 'posts', repostId);
      const existing = await getDoc(repostRef);
      if (existing.exists()) {
        return { success: true, alreadyReposted: true, postId: repostId };
      }

      const userSnap = await getDoc(doc(this.firestore, 'users', uid));
      const me = userSnap.exists() ? userSnap.data() : {};
      const myName = resolveActorName([me.displayName, auth?.currentUser?.displayName, me.username], uid);

      // A repost copies the original's content, so reposting a private account's
      // post would publish that content to the reposter's (public) followers —
      // the exact leak the post read gate prevents. A legacy document without
      // the flag is not provably public, so fail closed.
      if (original.authorIsPrivate !== false && original.authorId !== uid) {
        throw new Error('You cannot repost content from a private account.');
      }
      if (original.status && original.status !== 'published') {
        throw new Error('Only published posts can be reposted.');
      }
      // A repost publishes a copy under the reposter's audience. A
      // followers/friends/community/only-me post must never be widened by it.
      if ((original.visibility || 'public') !== 'public') {
        throw new Error('Only public posts can be reposted.');
      }
      if (
        original.distributionSettings?.allowReposts === false ||
        original.engagementControls?.enableShares === false ||
        original.allowSharing === false
      ) {
        throw new Error('Reposting is disabled by the post author.');
      }

      const repostDoc = {
        type: 'repost',
        content: '',
        authorId: uid,
        authorName: myName,
        authorUsername: deriveHandle(me.username) || deriveHandle(me.email) || '',
        authorPhoto: getSafeAvatarUrl(me.photoURL, myName, uid),
        // Must mirror users/{uid}.isPrivate (the create rule enforces it).
        authorIsPrivate: me.isPrivate === true,
        originalPostId: postId,
        originalAuthorId: original.authorId || null,
        originalAuthorName: original.authorName || null,
        originalContent: (original.content || '').slice(0, 280),
        originalMedia: Array.isArray(original.media) ? original.media.slice(0, 4) : [],
        originalType: original.type || 'text',
        visibility: CONFIG.POST_VISIBILITY.PUBLIC,
        enableComments: true,
        enableGifts: true,
        isDeleted: false,
        stats: {
          likes: 0, comments: 0, shares: 0, saves: 0, views: 0, gifts: 0, giftValue: 0,
          // Reactions start with no keys. The create rule forbids a seeded
          // map; the first reaction inserts its key through the bounded update
          // path, so a zero-filled map is rejected as fabricated engagement.
          reactions: {},
          pollVotes: 0,
        },
        gifts: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        publishedAt: serverTimestamp(),
        version: 'v5',
      };

      await setDoc(repostRef, repostDoc);
      this.cache.set(repostId, { ...repostDoc, id: repostId, _cachedAt: Date.now() });
      this.invalidateCachePattern(`user_posts_${uid}*`);

      // Secondary metrics: the repost itself already exists, so these are
      // best-effort and never flip the result to a failure.
      try {
        await countersManager.increment({ docPath: `posts/${postId}`, field: 'shares' });
        countersManager.invalidate({
          docPath: `posts/${postId}`,
          field: 'shares',
          preserveOptimistic: true,
          delta: 1,
          seedHint: this._getCachedPostStatSeed(postId, 'shares'),
        });
        await addDoc(collection(this.firestore, 'shares'), {
          postId, userId: uid, type: 'repost', sharedAt: serverTimestamp(),
        });
      } catch (e) { logger.warn('Repost share-counter update failed:', e?.message); }
      this._emitPostMutation({ type: 'shared', postId, viewerId: uid, repostId });
      try {
        const { levelSystemService } = await import('./levelSystemService.js');
        // A repost is a share, not a creation: crediting `post_created` (10 XP,
        // 100/day) let a user farm creation XP by reposting other people's posts.
        levelSystemService
          .awardExperience({ userId: uid, action: 'post_shared', source: repostId })
          .catch((err) => logger.warn('Repost XP award failed', { repostId, error: err?.message }));
      } catch (e) {
        logger.warn('Repost XP award failed', { repostId, error: e?.message });
      }

      if (original.authorId && original.authorId !== uid) {
        import('./notificationsService.js')
          .then(({ getNotificationsService }) =>
            getNotificationsService().sendNotification({
              type: 'repost',
              recipientId: original.authorId,
              senderId: uid,
              title: 'New repost',
              message: `${myName} reposted your post`,
              actionUrl: `/post/${repostId}`,
              metadata: { postId: repostId, originalPostId: postId },
            })
          )
          .catch((err) => logger.warn('Repost notification failed', { postId, error: err?.message }));
      }
      auditLogger.log('content.repost', { userId: uid, meta: { postId, repostId } });
      return { success: true, alreadyReposted: false, postId: repostId };
    } catch (error) {
      throw enhanceError(error, 'Failed to repost');
    }
  }

  async addReaction(postId, userId, reactionType) {
    await this.ensureInitialized();
    if (!CONFIG.ALLOWED_REACTIONS.includes(reactionType)) {
      throw new Error(`Reaction type "${reactionType}" not allowed`);
    }
    try {
      const { doc, runTransaction, increment, serverTimestamp } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      const reactionDocRef = doc(this.firestore, 'posts', postId, CONFIG.REACTIONS_SUBCOLLECTION, userId);
      let action, oldReaction;
      await runTransaction(this.firestore, async (transaction) => {
        const postSnap = await transaction.get(postRef);
        const reactionSnap = await transaction.get(reactionDocRef);
        const currentReaction = reactionSnap.exists() ? reactionSnap.data().type : null;

        if (currentReaction === reactionType) {
          transaction.delete(reactionDocRef);
          if (postSnap.exists()) {
            transaction.update(postRef, {
              [`stats.reactions.${reactionType}`]: increment(-1),
              updatedAt: serverTimestamp()
            });
          }
          action = 'removed';
          oldReaction = reactionType;
        } else if (currentReaction) {
          transaction.set(reactionDocRef, { type: reactionType, updatedAt: serverTimestamp() }, { merge: true });
          if (postSnap.exists()) {
            transaction.update(postRef, {
              [`stats.reactions.${currentReaction}`]: increment(-1),
              [`stats.reactions.${reactionType}`]: increment(1),
              updatedAt: serverTimestamp()
            });
          }
          action = 'changed';
          oldReaction = currentReaction;
        } else {
          transaction.set(reactionDocRef, { type: reactionType, userId, createdAt: serverTimestamp() });
          if (postSnap.exists()) {
            transaction.update(postRef, {
              [`stats.reactions.${reactionType}`]: increment(1),
              updatedAt: serverTimestamp()
            });
          }
          action = 'added';
        }
      });
      this.cache.delete(postId);
      this._patchViewerState(postId, userId, { reaction: action === 'removed' ? null : reactionType });
      return { success: true, action, previousReaction: oldReaction };
    } catch (error) {
      logger.error(`❌ Add reaction failed for ${postId}:`, error);
      throw enhanceError(error, 'Failed to add reaction');
    }
  }

  async removeReaction(postId, userId) {
    await this.ensureInitialized();
    try {
      const { doc, runTransaction, increment, serverTimestamp } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      const reactionDocRef = doc(this.firestore, 'posts', postId, CONFIG.REACTIONS_SUBCOLLECTION, userId);
      let removedType;
      await runTransaction(this.firestore, async (transaction) => {
        const reactionSnap = await transaction.get(reactionDocRef);
        if (!reactionSnap.exists()) return;
        removedType = reactionSnap.data().type;
        transaction.delete(reactionDocRef);
        transaction.update(postRef, {
          [`stats.reactions.${removedType}`]: increment(-1),
          updatedAt: serverTimestamp()
        });
      });
      if (removedType) this.cache.delete(postId);
      if (removedType) this._patchViewerState(postId, userId, { reaction: null });
      return { success: true, removed: !!removedType };
    } catch (error) { throw enhanceError(error, 'Failed to remove reaction'); }
  }

  async getUserReaction(postId, userId) {
    await this.ensureInitialized();
    const reactionDocRef = this.firestoreMethods.doc(this.firestore, 'posts', postId, CONFIG.REACTIONS_SUBCOLLECTION, userId);
    const snap = await this.firestoreMethods.getDoc(reactionDocRef);
    return { success: true, reaction: snap.exists() ? snap.data().type : null };
  }

  /**
   * The viewer's own state for one post — liked, saved, and reaction. These
   * live in per-user subcollection docs (`posts/{id}/likes|saves|reactions/{uid}`)
   * that the post document itself never carries, so a card reading only the
   * post doc can never know the viewer already liked/saved/reacted (the like
   * only survived on the device-local registry, so it vanished on any other
   * device or after a storage clear). Three point reads of the viewer's own
   * docs, issued in parallel; a denied/absent read resolves to the negative.
   */
  async getPostViewerState(postId, userId) {
    if (!postId || !userId) return { liked: false, saved: false, reaction: null };
    const cacheKey = `${userId}:${postId}`;
    const cached = this.viewerStateCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30000) return { ...cached.state };
    const inflight = this.viewerStateInflight.get(cacheKey);
    if (inflight) return inflight;

    const promise = (async () => {
      await this.ensureInitialized();
      const { doc, getDoc } = this.firestoreMethods;
      let resolved = true;
      const read = async (subcollection) => {
        try {
          const snap = await getDoc(doc(this.firestore, 'posts', postId, subcollection, userId));
          return snap.exists() ? snap.data() : null;
        } catch {
          resolved = false;
          return null;
        }
      };
      const [like, save, reaction] = await Promise.all([
        read('likes'),
        read('saves'),
        read(CONFIG.REACTIONS_SUBCOLLECTION),
      ]);
      return { like, save, reaction, resolved };
    })().then(({ like, save, reaction, resolved }) => {
      const state = {
        liked: Boolean(like),
        saved: Boolean(save),
        reaction: reaction?.type || null,
        resolved,
      };
      // A failed read is "unknown", not "not liked". Caching it as false would
      // make a stale seed turn a real like into an unlike on the next tap.
      if (!resolved) return { ...state };
      if (this.viewerStateCache.size >= 500) {
        const oldest = this.viewerStateCache.keys().next().value;
        if (oldest) this.viewerStateCache.delete(oldest);
      }
      this.viewerStateCache.set(cacheKey, { state, at: Date.now() });
      return { ...state };
    }).finally(() => {
      if (this.viewerStateInflight.get(cacheKey) === promise) this.viewerStateInflight.delete(cacheKey);
    });
    this.viewerStateInflight.set(cacheKey, promise);
    return promise;
  }

  _patchViewerState(postId, userId, patch) {
    if (!postId || !userId) return;
    const cacheKey = `${userId}:${postId}`;
    const cached = this.viewerStateCache.get(cacheKey);
    if (cached) {
      this.viewerStateCache.set(cacheKey, {
        state: { ...cached.state, ...patch },
        at: Date.now(),
      });
    }
  }

  /**
   * Batch form of the `liked` half of `getPostViewerState` for a list of posts
   * (a profile grid). The viewer's likes live in their own
   * `users/{uid}/liked_posts` subcollection (the doc id IS the post id), which
   * the rules authorise on the path's owner alone — so a bounded
   * `documentId() in` read resolves the whole grid in one chunked query
   * instead of one point read per post. Returns a `Set` of liked post ids.
   */
  async getLikedPostIds(userId, postIds) {
    const ids = [...new Set((postIds || []).filter(Boolean))];
    if (!userId || ids.length === 0) return new Set();
    await this.ensureInitialized();
    const { collection, query, where, documentId, limit: fLimit, getDocs } = this.firestoreMethods;
    const liked = new Set();
    // A partial chunk read must not be mistaken for "none of these are liked";
    // callers use this flag to keep unresolved ids retryable.
    liked.complete = true;
    for (let i = 0; i < ids.length; i += 30) {
      const chunk = ids.slice(i, i + 30);
      try {
        const snap = await getDocs(query(
          collection(this.firestore, 'users', userId, 'liked_posts'),
          where(documentId(), 'in', chunk),
          fLimit(chunk.length)
        ));
        snap.forEach((d) => liked.add(d.id));
      } catch {
        liked.complete = false;
      }
    }
    return liked;
  }

  /**
   * Batch resolve whether the viewer has bookmarked each post in `postIds`
   * via `users/{uid}/saved_posts` `documentId() in` chunks of 30.
   */
  async getSavedPostIds(userId, postIds) {
    const ids = [...new Set((postIds || []).filter(Boolean))];
    if (!userId || ids.length === 0) return new Set();
    await this.ensureInitialized();
    const { collection, query, where, documentId, limit: fLimit, getDocs } = this.firestoreMethods;
    const saved = new Set();
    saved.complete = true;
    for (let i = 0; i < ids.length; i += 30) {
      const chunk = ids.slice(i, i + 30);
      try {
        const snap = await getDocs(query(
          collection(this.firestore, 'users', userId, 'saved_posts'),
          where(documentId(), 'in', chunk),
          fLimit(chunk.length)
        ));
        snap.forEach((d) => saved.add(d.id));
      } catch {
        saved.complete = false;
      }
    }
    return saved;
  }

  async incrementCommentCount(postId, delta = 1) {
    await this.ensureInitialized();
    try {
      // Route through the sharded counter: a direct `stats.comments` write on
      // the post doc is a non-author document write the rules now refuse, and
      // the sharded value is what `countersManager.apply` overlays on read.
      const commentSeedHint = this._getCachedPostStatSeed(postId, 'comments');
      await countersManager.increment({
        docPath: `posts/${postId}`,
        field: 'comments',
        amount: delta,
        seedHint: commentSeedHint,
      });
      this._patchCachedPostStat(postId, 'comments', delta);
      return { success: true };
    } catch (error) { throw enhanceError(error, 'Failed to increment comment count'); }
  }

  async getUserPollVote(postId, userId, options = {}) {
    await this.ensureInitialized();
    const { doc, getDoc } = this.firestoreMethods;
    const allowMultiple = options?.allowMultiple === true;
    const optionCount = Math.max(0, Math.min(10, Number(options?.optionCount) || 10));

    if (allowMultiple) {
      const explicitIds = Array.isArray(options?.optionIds) ? options.optionIds.filter(Boolean).slice(0, 10) : [];
      const candidateIds = explicitIds.length > 0
        ? explicitIds
        : Array.from(new Set([
            ...Array.from({ length: optionCount }, (_, idx) => `opt_${idx}`),
            ...Array.from({ length: optionCount }, (_, idx) => `opt-${idx}`),
          ]));
      const snaps = await Promise.all(
        candidateIds.map((candidateOptId) =>
          getDoc(doc(this.firestore, 'posts', postId, 'poll_votes', `${userId}_${candidateOptId}`)).catch(() => null)
        )
      );
      const optionIds = [];
      let firstIndex = null;
      snaps.forEach((snap, idx) => {
        if (snap && snap.exists()) {
          const data = snap.data() || {};
          const optId = data.optionId || candidateIds[idx];
          optionIds.push(optId);
          if (firstIndex === null) firstIndex = data.optionIndex ?? idx;
        }
      });
      if (optionIds.length > 0) {
        return { success: true, optionIndex: firstIndex, optionId: optionIds[0], optionIds };
      }
    }

    const voteRef = doc(this.firestore, 'posts', postId, 'poll_votes', userId);
    const snap = await getDoc(voteRef);
    if (!snap.exists()) return { success: true, optionIndex: null, optionId: null, optionIds: [] };
    const data = snap.data() || {};
    const optId = data.optionId ?? (data.optionIndex != null ? `opt_${data.optionIndex}` : null);
    return {
      success: true,
      optionIndex: data.optionIndex ?? null,
      optionId: optId,
      optionIds: optId ? [optId] : [],
    };
  }

  // ── Q&A (post-embedded questions) ───────────────────────────────────
  // Answers live on `posts/{id}.question.answers` and are mutated only by the
  // `functions/questions.js` callables (a direct client write is denied — an
  // answerer is not the post author — and would let a voter forge `isBest`).
  // The composer used to publish `question` as a bare string; normalise the
  // shape so QuestionCard's `question.text`/`answers` reads resolve.
  _normaliseQuestion(raw, fallbackText) {
    // A new question starts unanswered. Bounty, closure and accepted answers
    // are written by the answer/bounty callables after the post exists; seeding
    // them from the composer payload rendered fabricated answers and a fake
    // accepted answer on every viewer's card.
    const text = raw && typeof raw === 'object'
      ? (raw.text || raw.question || fallbackText || '')
      : ((typeof raw === 'string' && raw) || fallbackText || '');
    return {
      text: String(text).slice(0, 500),
      bounty: 0,
      closed: false,
      acceptedAnswerId: null,
      answers: [],
    };
  }

  async addAnswer(postId, answer, idempotencyKey) {
    const cleanPostId = typeof postId === 'string' ? postId.trim() : '';
    const cleanAnswer = typeof answer === 'string' ? answer.trim() : '';
    if (!cleanPostId) {
      const err = new Error('Post not found');
      err.code = 'invalid-argument';
      throw err;
    }
    if (!cleanAnswer) {
      const err = new Error('Answer cannot be empty');
      err.code = 'invalid-argument';
      throw err;
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.ADD_ANSWER, {
      postId: cleanPostId,
      answer: cleanAnswer,
      idempotencyKey,
    });
    if (result && result.success === false) {
      const err = new Error(result.error || result.message || 'Could not post your answer');
      err.code = result.code || 'failed-precondition';
      throw err;
    }
    this.cache.delete(cleanPostId);
    this.invalidateCachePattern('user_posts_*');
    this._emitPostMutation({ type: 'question_updated', postId: cleanPostId });
    return { success: true, answerId: result?.answerId ?? null };
  }

  async editAnswer(postId, answerId, answer) {
    const cleanPostId = typeof postId === 'string' ? postId.trim() : '';
    const cleanAnswer = typeof answer === 'string' ? answer.trim() : '';
    if (!cleanPostId || !answerId || !cleanAnswer) {
      const err = new Error('Invalid answer update');
      err.code = 'invalid-argument';
      throw err;
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.EDIT_ANSWER, { postId: cleanPostId, answerId, answer: cleanAnswer });
    if (result && result.success === false) {
      const err = new Error(result.error || 'Could not edit your answer');
      err.code = result.code || 'failed-precondition';
      throw err;
    }
    this.cache.delete(cleanPostId);
    this.invalidateCachePattern('user_posts_*');
    this._emitPostMutation({ type: 'question_updated', postId: cleanPostId });
    return { success: true };
  }

  async deleteAnswer(postId, answerId) {
    const cleanPostId = typeof postId === 'string' ? postId.trim() : '';
    if (!cleanPostId || !answerId) {
      const err = new Error('Invalid answer reference');
      err.code = 'invalid-argument';
      throw err;
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.DELETE_ANSWER, { postId: cleanPostId, answerId });
    if (result && result.success === false) {
      const err = new Error(result.error || 'Could not delete the answer');
      err.code = result.code || 'failed-precondition';
      throw err;
    }
    this.cache.delete(cleanPostId);
    this.invalidateCachePattern('user_posts_*');
    this._emitPostMutation({ type: 'question_updated', postId: cleanPostId });
    return { success: true };
  }

  async voteAnswer(postId, answerId, direction) {
    const cleanPostId = typeof postId === 'string' ? postId.trim() : '';
    if (!cleanPostId || !answerId) {
      const err = new Error('Invalid vote target');
      err.code = 'invalid-argument';
      throw err;
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.CAST_ANSWER_VOTE, { postId: cleanPostId, answerId, direction });
    if (result && result.success === false) {
      const err = new Error(result.error || 'Could not record your vote');
      err.code = result.code || 'failed-precondition';
      throw err;
    }
    this.cache.delete(cleanPostId);
    this.invalidateCachePattern('user_posts_*');
    this._emitPostMutation({ type: 'question_updated', postId: cleanPostId });
    return { success: true, answer: result?.answer ?? null, vote: result?.vote ?? null };
  }

  async acceptAnswer(postId, answerId) {
    const cleanPostId = typeof postId === 'string' ? postId.trim() : '';
    if (!cleanPostId || !answerId) {
      const err = new Error('Invalid answer selection');
      err.code = 'invalid-argument';
      throw err;
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.ACCEPT_ANSWER, { postId: cleanPostId, answerId });
    if (result && result.success === false) {
      const err = new Error(result.error || 'Could not mark the best answer');
      err.code = result.code || 'failed-precondition';
      throw err;
    }
    this.cache.delete(cleanPostId);
    this.invalidateCachePattern('user_posts_*');
    this._emitPostMutation({ type: 'question_updated', postId: cleanPostId });
    return { success: true };
  }

  // The viewer's own votes on a question's answers, as { answerId: 'up'|'down' }.
  // Bounded to the (small) answer_votes subcollection for this question.
  async getMyAnswerVotes(postId, userId) {
    if (!postId || !userId) return { success: true, votes: {} };
    await this.ensureInitialized();
    try {
      const { collection, query, where, getDocs, limit } = this.firestoreMethods;
      const ref = collection(this.firestore, 'posts', postId, 'answer_votes');
      const snap = await getDocs(query(ref, where('userId', '==', userId), limit(100)));
      const votes = {};
      snap.forEach((d) => { votes[d.data().answerId] = d.data().direction; });
      return { success: true, votes };
    } catch (error) {
      logger.warn('getMyAnswerVotes failed', { postId, error: error.message });
      // Fail closed: the caller must know the vote state is unknown so a
      // returning voter is not shown as having no vote (which would let the
      // server toggle their existing vote off).
      return { success: false, votes: {}, error: error?.message || 'answer-votes-failed' };
    }
  }

  // Post-embedded poll voting is server-authoritative: `functions/polls.js`
  // `votePostPoll` validates eligibility/expiry/option and records one vote per
  // viewer in a transaction. The posts update rule lets any signed-in user write
  // `poll`, so a client transaction here would let a voter forge counts (the
  // previous implementation did exactly that).
  async voteOnPoll(postId, userId, optionIndex, isMultiple = false, optionId = null) {
    await this.ensureInitialized();
    if (!userId) throw new Error('Sign in to vote');
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const data = await callFunction(FUNCTIONS.VOTE_POST_POLL, {
        postId,
        optionId: optionId || `opt_${optionIndex}`,
      });
      this.cache.delete(postId);
      this._emitPostMutation({
        type: 'poll_voted',
        postId,
        viewerId: userId,
        poll: { options: data?.options, totalVotes: data?.totalVotes },
      });
      return { success: true, alreadyVoted: false, options: data?.options, totalVotes: data?.totalVotes };
    } catch (error) {
      const code = String(error?.code || '').toLowerCase();
      const msg = String(error?.message || '').toLowerCase();
      if (code.includes('already-exists') || msg.includes('already voted') || msg.includes('already-exists')) {
        this.cache.delete(postId);
        try {
          const freshPostRes = await this.getPost(postId, { cacheFirst: false });
          const freshPoll = freshPostRes?.post?.poll || null;
          const voteRes = await this.getUserPollVote(postId, userId, {
            allowMultiple: isMultiple,
            optionCount: Array.isArray(freshPoll?.options) ? freshPoll.options.length : 10,
            optionIds: Array.isArray(freshPoll?.options)
              ? freshPoll.options.map((opt) => opt?.id).filter(Boolean)
              : [],
          });
          if (freshPoll) {
            this._emitPostMutation({
              type: 'poll_voted',
              postId,
              viewerId: userId,
              poll: { options: freshPoll.options, totalVotes: freshPoll.totalVotes },
            });
          }
          return {
            success: true,
            alreadyVoted: true,
            options: freshPoll?.options,
            totalVotes: freshPoll?.totalVotes,
            existingOptionIds: voteRes?.optionIds || [],
          };
        } catch {
          return { success: true, alreadyVoted: true };
        }
      }
      if (error?.message && (code.includes('failed-precondition') || code.includes('not-found') || code.includes('invalid-argument'))) {
        const preserved = new Error(error.message);
        preserved.code = error.code || 'unknown';
        preserved.originalError = error;
        throw preserved;
      }
      throw enhanceError(error, 'Failed to vote on poll');
    }
  }

  async recordPostView(postId, _userId) {
    await this.ensureInitialized();
    // Counting is server-authoritative. The client memo prevents a virtualized
    // card remount / feed revisit from re-issuing the same Edge request all day;
    // the server still enforces its own per-(post,viewer,day) idempotency.
    const viewerId = _userId || this.auth?.currentUser?.uid || 'session';
    const day = new Date().toISOString().slice(0, 10);
    const memoKey = `${viewerId}:${postId}:${day}`;
    if (recordedPostViewDays.has(memoKey)) {
      return { success: true, counted: false, deduped: true };
    }
    recordedPostViewDays.add(memoKey);
    if (recordedPostViewDays.size > 1000) {
      const oldest = recordedPostViewDays.values().next().value;
      if (oldest) recordedPostViewDays.delete(oldest);
    }
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const result = await callFunction(FUNCTIONS.RECORD_POST_VIEW, { postId });
      if (result?.counted) {
        countersManager.invalidate({ docPath: `posts/${postId}`, field: 'views' });
      }
      return { success: true, counted: Boolean(result?.counted) };
    } catch (error) {
      recordedPostViewDays.delete(memoKey);
      logger.warn('recordPostView failed', { postId, error: error.message });
      return { success: false, error: error.message };
    }
  }

  async getPostViewCount(postId) {
    await this.ensureInitialized();
    // The total is a sharded counter (`counter_shards`), summed client-side by
    // CountersManager — the same layout the recordPostView callable writes.
    const views = await countersManager.get({ docPath: `posts/${postId}`, field: 'views' });
    return { success: true, views };
  }

  async getPostDailyViews(postId, days = 7) {
    await this.ensureInitialized();
    const { collection, query, where, orderBy, getDocs, limit } = this.firestoreMethods;
    const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const statsRef = collection(this.firestore, 'posts', postId, CONFIG.DAILY_STATS_SUBCOLLECTION);
    const q = query(statsRef, where('date', '>=', startDate), orderBy('date', 'asc'), limit(Math.max(1, Number(days) || 7)));
    const snap = await getDocs(q);
    const dailyViews = snap.docs.map(doc => ({ date: doc.id, ...doc.data() }));
    return { success: true, dailyViews };
  }

  async getPostAnalytics(postId, days = 30) {
    await this.ensureInitialized();
    const dailyStats = await this.getPostDailyViews(postId, days);
    if (!dailyStats.success) return { success: false, error: dailyStats.error };
    const dailyTotalViews = dailyStats.dailyViews.reduce((sum, d) => sum + (unknownNumber(d.views) ?? 0), 0);
    const [post, shardedViews] = await Promise.all([
      this.getPost(postId),
      countersManager.get({ docPath: `posts/${postId}`, field: 'views', fallback: dailyTotalViews }).catch(() => dailyTotalViews),
    ]);
    const stats = post.success ? post.post.stats : {};
    const totalViews = dailyTotalViews > 0 || (typeof shardedViews === 'number' && shardedViews > 0)
      ? Math.max(dailyTotalViews, typeof shardedViews === 'number' ? shardedViews : 0)
      : dailyTotalViews;
    // An unread counter stays null (the panel renders '—'); coercing it to 0
    // fabricated "0 Likes" for a post whose stats were never loaded.
    return {
      success: true,
      analytics: {
        totalViews,
        totalLikes: unknownNumber(stats.likes),
        totalComments: unknownNumber(stats.comments),
        totalShares: unknownNumber(stats.shares),
        dailyBreakdown: dailyStats.dailyViews
      }
    };
  }

  subscribeToPost(postId, callback) {
    const subKey = `post_${postId}`;
    let listeners = this.postSubscribers.get(postId);
    if (!listeners) {
      listeners = new Set();
      this.postSubscribers.set(postId, listeners);
      const { doc, onSnapshot } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      const unsubscribe = onSnapshot(postRef, (snap) => {
        if (snap.exists()) {
          const data = { id: snap.id, ...snap.data() };
          this.cache.set(postId, data);
          for (const listener of [...(this.postSubscribers.get(postId) || [])]) {
            try { listener(data); } catch (err) {
              logger.warn('Post subscription listener failed', { postId, error: err?.message });
            }
          }
        } else {
          for (const listener of [...(this.postSubscribers.get(postId) || [])]) {
            try { listener(null); } catch (err) {
              logger.warn('Post subscription listener failed', { postId, error: err?.message });
            }
          }
        }
      }, error => {
        logger.error(`Post subscription error for ${postId}:`, error);
      });
      this.subscriptions.set(subKey, unsubscribe);
    }

    listeners.add(callback);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = this.postSubscribers.get(postId);
      if (!current) return;
      current.delete(callback);
      if (current.size === 0) {
        this.postSubscribers.delete(postId);
        const unsubscribe = this.subscriptions.get(subKey);
        this.subscriptions.delete(subKey);
        try { unsubscribe?.(); } catch (err) {
          logger.debug('Post subscription unsubscribe failed', { error: err?.message });
        }
      }
    };
  }

  // Engagement-only view of a post, for cards that render counts without the
  // whole document. Reuses `subscribeToPost` (one listener per post) and overlays
  // the sharded counters so document fields left at 0 never clobber real totals.
  subscribeToPostStats(postId, callback) {
    let channel = this.postStatsSubscribers.get(postId);
    if (!channel) {
      const listeners = new Set();
      let cancelled = false;
      const unsubscribePost = this.subscribeToPost(postId, async (data) => {
        if (!data) {
          for (const listener of [...listeners]) {
            try { listener(null); } catch (err) {
              logger.warn('Post stats listener failed', { postId, error: err?.message });
            }
          }
          return;
        }
        const overlaid = {
          ...data,
          stats: { ...(data.stats || {}) },
        };
        try {
          await countersManager.apply({
            data: overlaid,
            docPath: `posts/${postId}`,
            fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
            scope: 'stats',
          });
        } catch (err) {
          logger.debug('subscribeToPostStats shard overlay failed', { postId, error: err?.message });
        }
        if (cancelled) return;
        const stats = overlaid.stats || {};
        // A counter the post document never wrote is unknown, not a measured 0:
        // the card's reducer keeps its prior value for a null (`?? state.x`) and
        // renders '—' when nothing has ever been known.
        const payload = {
          likes: unknownNumber(stats.likes),
          comments: unknownNumber(stats.comments),
          shares: unknownNumber(stats.shares),
          gifts: unknownNumber(stats.gifts),
          views: unknownNumber(stats.views),
        };
        for (const listener of [...listeners]) {
          try { listener(payload); } catch (err) {
            logger.warn('Post stats listener failed', { postId, error: err?.message });
          }
        }
      });
      channel = { listeners, unsubscribePost, cancel: () => { cancelled = true; } };
      this.postStatsSubscribers.set(postId, channel);
    }

    channel.listeners.add(callback);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = this.postStatsSubscribers.get(postId);
      if (!current) return;
      current.listeners.delete(callback);
      if (current.listeners.size === 0) {
        current.cancel();
        current.unsubscribePost();
        this.postStatsSubscribers.delete(postId);
      }
    };
  }

  async getAuthInstance() {
    if (!this.firebaseApp) this.firebaseApp = await import('../firebase/firebase.js');
    return await this.firebaseApp.getAuthInstance();
  }

  invalidateCache(key) { this.cache.delete(key); }
  invalidateCachePattern(pattern) { this.cache?.invalidatePattern?.(pattern); }

  getStats() {
    return {
      cacheSize: this.cache.size,
      subscriptions: this.subscriptions.size,
      initialized: this.initialized,
      online: this.isOnline,
    };
  }

  clearCache() {
    this.cache.clear();
    this.viewerStateCache.clear();
    this.viewerStateInflight.clear();
    logger.warn('// Firestore cache cleared');
  }

  destroy() {
    for (const unsub of this.subscriptions.values()) try { unsub(); } catch (e) {
      logger.debug('Subscription unsubscribe failed', { error: e?.message });
    }
    this.subscriptions.clear();
    this.postSubscribers.clear();
    this.postStatsSubscribers.clear();
    this.clearCache();
    this.initialized = false;
    this.firestore = null;
    this.firestoreMethods = null;
    this.firebaseApp = null;
  }
}

let instance = null;
function getFirestoreService() {
  if (!instance) instance = new EnterpriseFirestoreService();
  return instance;
}

const firestoreService = {
  initialize: () => instance?.initialize() || getFirestoreService().initialize(),
  createPost: (data) => getFirestoreService().createPost(data),
  getPost: (id, opts) => getFirestoreService().getPost(id, opts),
  getPostsByUser: (uid, opts) => getFirestoreService().getPostsByUser(uid, opts),
  getTaggedPostsByUser: (uid, opts) => getFirestoreService().getTaggedPostsByUser(uid, opts),
  extractHashtags: (text, extra) => getFirestoreService().extractHashtags(text, extra),
  extractMentions: (text, extra) => getFirestoreService().extractMentions(text, extra),
  getScheduledPosts: (uid, limitCount) => getFirestoreService().getScheduledPosts(uid, limitCount),
  getUserPostsCount: (uid, opts) => getFirestoreService().getUserPostsCount(uid, opts),
  getUserTotalPostLikes: (uid, opts) => getFirestoreService().getUserTotalPostLikes(uid, opts),
  updatePost: (id, updates) => getFirestoreService().updatePost(id, updates),
  deletePost: (id, uid) => getFirestoreService().deletePost(id, uid),
  restorePost: (id, uid) => getFirestoreService().restorePost(id, uid),
  batchDeletePosts: (ids, uid, isAdmin) => getFirestoreService().batchDeletePosts(ids, uid, isAdmin),
  likePost: (pid, uid) => getFirestoreService().likePost(pid, uid),
  unlikePost: (pid, uid) => getFirestoreService().unlikePost(pid, uid),
  sharePost: (pid, uid, opts) => getFirestoreService().sharePost(pid, uid, opts),
  hasUserSharedPost: (pid, uid) => getFirestoreService().hasUserSharedPost(pid, uid),
  repostPost: (pid, uid) => getFirestoreService().repostPost(pid, uid),
  savePost: (pid, uid) => getFirestoreService().savePost(pid, uid),
  unsavePost: (pid, uid) => getFirestoreService().unsavePost(pid, uid),
  getSavedPosts: (uid, opts) => getFirestoreService().getSavedPosts(uid, opts),
  getLikedPosts: (uid, opts) => getFirestoreService().getLikedPosts(uid, opts),
  addReaction: (pid, uid, reactionType) => getFirestoreService().addReaction(pid, uid, reactionType),
  removeReaction: (pid, uid) => getFirestoreService().removeReaction(pid, uid),
  getUserReaction: (pid, uid) => getFirestoreService().getUserReaction(pid, uid),
  getPostViewerState: (pid, uid) => getFirestoreService().getPostViewerState(pid, uid),
  getLikedPostIds: (uid, ids) => getFirestoreService().getLikedPostIds(uid, ids),
  getSavedPostIds: (uid, ids) => getFirestoreService().getSavedPostIds(uid, ids),
  voteOnPoll: (pid, uid, optIdx, mult, optId) => getFirestoreService().voteOnPoll(pid, uid, optIdx, mult, optId),
  getUserPollVote: (pid, uid, opts) => getFirestoreService().getUserPollVote(pid, uid, opts),
  addAnswer: (pid, answer, key) => getFirestoreService().addAnswer(pid, answer, key),
  editAnswer: (pid, aid, answer) => getFirestoreService().editAnswer(pid, aid, answer),
  deleteAnswer: (pid, aid) => getFirestoreService().deleteAnswer(pid, aid),
  voteAnswer: (pid, aid, dir) => getFirestoreService().voteAnswer(pid, aid, dir),
  acceptAnswer: (pid, aid) => getFirestoreService().acceptAnswer(pid, aid),
  getMyAnswerVotes: (pid, uid) => getFirestoreService().getMyAnswerVotes(pid, uid),
  incrementCommentCount: (pid, delta) => getFirestoreService().incrementCommentCount(pid, delta),
  recordPostView: (pid, uid) => getFirestoreService().recordPostView(pid, uid),
  getPostViewCount: (pid) => getFirestoreService().getPostViewCount(pid),
  getPostDailyViews: (pid, days) => getFirestoreService().getPostDailyViews(pid, days),
  getPostAnalytics: (pid, days) => getFirestoreService().getPostAnalytics(pid, days),
  subscribeToPost: (pid, cb) => getFirestoreService().subscribeToPost(pid, cb),
  subscribeToPostStats: (pid, cb) => getFirestoreService().subscribeToPostStats(pid, cb),
  saveDraft: (did, uid, data) => getFirestoreService().saveDraft(did, uid, data),
  getDraft: (did) => getFirestoreService().getDraft(did),
  deleteDraft: (did) => getFirestoreService().deleteDraft(did),
  publishToPlatform: (pid, platforms) => getFirestoreService().publishToPlatform(pid, platforms),
  getService: getFirestoreService,
  clearCache: () => getFirestoreService().clearCache(),
  getStats: () => getFirestoreService().getStats(),
  ensureInitialized: () => getFirestoreService().ensureInitialized(),
};

export default firestoreService;
export { firestoreService, getFirestoreService };