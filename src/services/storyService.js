import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
// src/services/storyService.js

import { cacheManager } from '../utils/CacheManager.js';
import { settingsService } from './settingsService.js';
import { logger } from '../utils/Logger.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { getFirestoreInstance, getAuthInstance } from '../firebase/firebase.js';
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, startAfter, serverTimestamp,
  increment, writeBatch, runTransaction, Timestamp, onSnapshot, addDoc,
  documentId
} from 'firebase/firestore';
import { storageService } from './storageService.js';
import { resolveMediaUrls, isSignedUrlExpiringSoon, extractSupabaseStoragePath } from './supabaseMediaClient.js';
import {
  extractHashtags,
  extractMentions,
  resolveHandleToUser,
  resolveHandlesToUsers,
  mergeTaggedUsers,
} from '../utils/entityParser.js';
import { removeWarmStories } from '../utils/localContentCache.js';
import { resolveActorName } from './profileReadModel.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';

import {
  VIBE_AUDIENCES,
  VIBE_REACTIONS,
  VIBE_LIMITS,
  VIBE_UPLOAD_STATES,
  VIBE_POLICY_SCOPES,
  VIBE_DEFAULT_SETTINGS,
  normalizeVibeReactionKey,
  buildVibeDeepLink,
  calculateVibeDuration,
  sanitizeTextOverlays,
  sanitizeDrawingPaths,
  createVibeIdempotencyKey,
} from '../config/vibeContracts.js';

//  CONFIGURATION – tuned for global scale
const STORY_CONFIG = {
  EXPIRY_HOURS: 24,
  MAX_DURATION_SECONDS: 60,
  MAX_IMAGE_SIZE_MB: 10,
  MAX_VIDEO_SIZE_MB: 50,
  MAX_AUDIO_SIZE_MB: 25,
  ALLOWED_MEDIA_TYPES: ['image', 'video', 'audio', 'text', 'event'],
  VISIBILITY: {
    PUBLIC: VIBE_AUDIENCES.PUBLIC,
    FOLLOWERS: VIBE_AUDIENCES.FOLLOWERS,
    CONNECTIONS: VIBE_AUDIENCES.CONNECTIONS,
    CLOSE_CIRCLE: VIBE_AUDIENCES.CLOSE_CIRCLE,
    SELECTED: VIBE_AUDIENCES.SELECTED,
    PRIVATE: VIBE_AUDIENCES.PRIVATE,
  },
  REACTION_TYPES: ['❤️', '🔥', '😂', '😢', '😮', '👍'],
  FEED: {
    LIMIT: 50,
    AD_INTERVAL: 5,
    CACHE_TTL: 90000, // 90s for freshness while avoiding repeated multi-leg scans
    PRELOAD_COUNT: 3,
    SCORE_WEIGHTS: {
      recency: 0.4,
      engagement: 0.4,
      affinity: 0.2,
    },
    // Diversity guard: at most N Vibes per creator in discovery (spec §38).
    MAX_STORIES_PER_CREATOR: 4,
    // Optional discovery legs (peer-audience pull, personalized callable) must
    // not hold the first page for the full multi-query duration. When one
    // exceeds this budget the first page renders with the legs already
    // resolved, the slow leg continues, and a Vibes update event refreshes the
    // surfaces from its cache. This is a bounded, observable degradation, not
    // a silent timeout: the cache and event still carry the late result.
    OPTIONAL_LEG_WAIT_MS: 6000,
    // The pull fallback resolves per-author visibility, so it can require one
    // bounded equality query per peer. The first paint uses OPTIONAL_LEG_WAIT_MS
    // and refreshes when the complete peer pass lands; do not reduce this to a
    // recent window again (that hid mutual friends beyond the window).
    PEER_AUDIENCE_PAGE_LIMIT: 300,
    PEER_AUDIENCE_FIRST_PAINT_LIMIT: 20,
    PEER_AUDIENCE_CONCURRENCY: 20,
    EDGE_CACHE_ENABLED: true,
  },
  VIEW_TRACKING: {
    ENABLED: true,
    STORE_VIEWERS: true,
    VIEWER_LIST_LIMIT: 1000,
  },
  RATE_LIMIT: {
    CREATE_STORY: { max: 5, windowMs: 60000 },
    REACT: { max: 20, windowMs: 60000 },
    COMMENT: { max: 10, windowMs: 60000 },
  },
  CACHE: {
    FOLLOWED_USERS_TTL: 300000,
    MAX_FOLLOWED_USERS_FOR_FEED: 200, // increased for larger follow graphs
    SPONSORED_STORIES_POOL_SIZE: 10,
    SPONSORED_STORIES_REFRESH_MS: 120000,
    ARCHIVED_STORIES_TTL: 300000,
    HIGHLIGHTS_TTL: 300000,
  },
  SHARDED_COUNTERS: {
    VIEW_SHARDS: 10,
    REACTION_SHARDS: 10,
  },
  ADS: {
    FREQ_CAP_MINUTES: 30,
    TARGETING_FIELDS: ['age', 'gender', 'interests'],
  },
  IMAGE_COMPRESSION: {
    ENABLED: true,
    MAX_WIDTH: 1080,
    MAX_HEIGHT: 1920,
    QUALITY: 0.85,
  },
  ARCHIVE: {
    ENABLED: true,
    AUTO_ARCHIVE_AFTER_EXPIRY: true,
  },
  HIGHLIGHTS: {
    MAX_STORIES_PER_HIGHLIGHT: 100,
  },
  MODERATION: {
    PROFANITY_LIST: [], // server‑side
    BLOCKED_HASHTAGS: [],
  },
  BATCH_SIZE: {
    USER_PROFILES: 30,
    SEEN_STORIES: 10,
    STORY_FETCH: 30,
  },
  // Interactive stickers
  STICKER_TYPES: ['poll', 'quiz', 'countdown', 'emoji_slider'],
  COLLABORATION: {
    ENABLED: true,
    MAX_CONTRIBUTORS: 10,
  },
  AI_CAPTION: {
    ENABLED: true,
    CLOUD_FUNCTION: 'generateCaptionForImage',
  },
  ANALYTICS: {
    ENABLED: true,
    TRACK_COMPLETION_RATE: true,
    TRACK_FORWARD_BACK_TAPS: true,
  },
};

//  ERROR ENHANCER
function enhanceError(err, defaultMsg) {
  const code = err?.code || 'unknown';
  const msgs = {
    'permission-denied': 'You do not have permission.',
    'unauthenticated': 'Please sign in.',
    'not-found': 'Story not found.',
    'already-exists': 'Already exists.',
    'storage/unauthorized': 'Storage access denied.',
    'storage/object-not-found': 'Media not found.',
    'resource-exhausted': 'Rate limit exceeded. Please wait.',
    'unavailable': 'Service temporarily unavailable.',
  };
  const e = new Error(msgs[code] || defaultMsg || 'Story operation failed');
  e.code = code;
  e.original = err;
  e.timestamp = new Date().toISOString();
  return e;
}

//  CLIENT‑SIDE RATE LIMITER (UX only – server enforces real limits)
class RateLimiter {
  constructor() { this.store = new Map(); }
  async checkLimit(userId, op) {
    const cfg = STORY_CONFIG.RATE_LIMIT[op];
    if (!cfg) return true;
    const key = `${userId}_${op}`;
    const now = Date.now();
    let rec = this.store.get(key);
    if (!rec || now > rec.resetTime) {
      rec = { count: 0, resetTime: now + cfg.windowMs };
      this.store.set(key, rec);
    }
    if (rec.count >= cfg.max) throw enhanceError({ code: 'resource-exhausted' }, `Rate limit exceeded for ${op}.`);
    rec.count++;
    return true;
  }
}

//  OFFLINE STORY QUEUE (IndexedDB + mutex)
class StoryUploadQueue {
  constructor() {
    this.db = null;
    this._memory = [];
    this._memorySeq = 0;
    this.dbReady = this._init();
    this.processingQueue = false;
  }
  _resolveSessionUid() {
    return (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null);
  }
  async _init() {
    if (typeof indexedDB === 'undefined') return null;
    return new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open('arvdoul_story_queue', 2);
      } catch {
        resolve(null);
        return;
      }
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('queue')) {
          db.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => { this.db = req.result; resolve(this.db); };
      // A blocked/private-mode IndexedDB must not disable queued publishing;
      // fall back to the in-memory queue for this session.
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }
  async _db() {
    return this.db || await this.dbReady;
  }
  async add(storyData, options = {}) {
    const db = await this._db();
    const ownerUid = options?.ownerUid || storyData?.authorId || storyData?.userId || this._resolveSessionUid();
    const idempotencyKey =
      options?.idempotencyKey ||
      storyData?.idempotencyKey ||
      (ownerUid ? createVibeIdempotencyKey(ownerUid) : `vibe_offline_${Date.now()}`);
    const existing = await this.getAll();
    const dup = existing.find((item) => item.ownerUid === ownerUid && item.idempotencyKey === idempotencyKey && item.status !== 'failed');
    if (dup) return dup.id;

    const entry = {
      storyData,
      options,
      ownerUid,
      idempotencyKey,
      status: 'queued',
      attempts: 0,
      timestamp: Date.now(),
    };
    if (!db) {
      const id = ++this._memorySeq;
      this._memory.push({ ...entry, id });
      return id;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction('queue', 'readwrite');
      const store = tx.objectStore('queue');
      const req = store.add(entry);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async getAll() {
    const db = await this._db();
    if (!db) return [...this._memory];
    return new Promise((resolve, reject) => {
      const tx = db.transaction('queue', 'readonly');
      const store = tx.objectStore('queue');
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async put(item) {
    const db = await this._db();
    if (!db) {
      const idx = this._memory.findIndex((entry) => entry.id === item.id);
      if (idx >= 0) this._memory[idx] = { ...item };
      else this._memory.push({ ...item, id: item.id || ++this._memorySeq });
      return item.id;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction('queue', 'readwrite');
      const store = tx.objectStore('queue');
      const req = store.put(item);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async purgeOwner(uid) {
    if (!uid) return 0;
    const items = await this.getAll();
    const owned = items.filter((item) => item.ownerUid === uid);
    await Promise.all(owned.map((item) => this.delete(item.id)));
    return owned.length;
  }
  async delete(id) {
    const db = await this._db();
    if (!db) {
      this._memory = this._memory.filter((item) => item.id !== id);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction('queue', 'readwrite');
      const store = tx.objectStore('queue');
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
  async clear() {
    const db = await this._db();
    if (!db) {
      this._memory = [];
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction('queue', 'readwrite');
      const store = tx.objectStore('queue');
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
  async getPendingCount(uid) {
    if (!uid) return 0;
    const items = await this.getAll();
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return items.filter((item) => item.ownerUid === uid && item.status !== 'failed' && (!item.timestamp || item.timestamp >= cutoff)).length;
  }
  async getFailedCount(uid) {
    if (!uid) return 0;
    const items = await this.getAll();
    return items.filter((item) => item.ownerUid === uid && item.status === 'failed').length;
  }
  async retryFailed(uid) {
    if (!uid) return 0;
    const items = await this.getAll();
    const failed = items.filter((item) => item.ownerUid === uid && item.status === 'failed');
    await Promise.all(failed.map((item) => this.put({ ...item, status: 'queued', attempts: 0 })));
    return failed.length;
  }
}

//  MAIN STORY SERVICE CLASS
class UltimateStoryService {
  constructor() {
    this.firestore = null; this.storage = null; this.auth = null;
    this.fs = null; this.st = null;
    this.initialized = false; this.initPromise = null;
    this.rateLimiter = new RateLimiter();
    this.uploadQueue = new StoryUploadQueue();

    this.feedCache = cacheManager.namespace('stories_feed', STORY_CONFIG.FEED.CACHE_TTL);
    this.storyCache = cacheManager.namespace('stories', STORY_CONFIG.CACHE_TTL || 5 * 60 * 1000);
    this.followedUsersCache = new Map(); this.archivedStoriesCache = new Map();
    this.highlightsCache = new Map();
    this.sponsoredStoriesCache = { stories: [], lastFetched: 0 };

    this.metrics = {
      storiesCreated: 0, storiesViewed: 0, storiesDeleted: 0,
      cacheHits: 0, cacheMisses: 0, sponsoredImpressions: 0,
    };

    this.feedListeners = new Map();
    this.activeUploads = new Map();
    this._inflightRequests = new Map();
    this._vibeRingCache = new Map();
    this._perUserVibeRingCache = new Map();
    this._pullCallableCooldownUntil = 0;

    // Cross‑tab invalidation (with cleanup)
    try {
      this.crossTabChannel = new BroadcastChannel('story_cache_invalidation');
      this.crossTabChannel.onmessage = (e) => {
        const { action, userId, storyId } = e.data;
        if (action === 'clearFeedCache' && userId) this._invalidateFeedCache(userId);
        else if (action === 'clearStoryCache' && storyId) this.storyCache.delete(storyId);
        else if (action === 'clearAll') this.clearCache();
      };
    } catch (e) {
      logger.debug('Cross-tab story-cache channel unavailable', { error: e?.message });
    }

    // Offline queue flush on reconnection (with mutex)
    this._onlineHandler = async () => {
      if (this._processingQueue) return;
      this._processingQueue = true;
      try {
        await this._processOfflineQueue();
      } finally {
        this._processingQueue = false;
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this._onlineHandler);
    }

    // ANALYTICS BUFFER (spec §57/58): raw interaction events are aggregated
    // in memory and flushed in BATCHES to sharded counters — never one
    // Firestore write per tap/completion. Metadata only.
    this._analyticsBuffer = { forwardTaps: new Map(), backTaps: new Map(), completions: new Map() };
    this._analyticsFlushTimer = null;
    this._analyticsFlushHandler = null;
    this._startAnalyticsFlushTimer();
  }

  _startAnalyticsFlushTimer() {
    if (typeof window === 'undefined' || this._analyticsFlushTimer) return;
    this._analyticsFlushTimer = unrefTimer(setInterval(() => {
      this.flushAnalyticsBuffer().catch((e) => {
        logger.debug('Story analytics flush failed', { error: e?.message });
      });
    }, 30000));
    this._analyticsFlushHandler = () => {
      this.flushAnalyticsBuffer().catch((e) => {
        logger.debug('Story analytics flush on unload failed', { error: e?.message });
      });
    };
    window.addEventListener('beforeunload', this._analyticsFlushHandler);
  }

  async flushAnalyticsBuffer() {
    const buf = this._analyticsBuffer;
    this._analyticsBuffer = { forwardTaps: new Map(), backTaps: new Map(), completions: new Map() };
    try {
      const jobs = [];
      for (const [storyId, count] of buf.forwardTaps) jobs.push(this._incrementAnalyticsShard(storyId, 'forwardTaps', count));
      for (const [storyId, count] of buf.backTaps) jobs.push(this._incrementAnalyticsShard(storyId, 'backTaps', count));
      for (const [storyId, count] of buf.completions) jobs.push(this._incrementAnalyticsShard(storyId, 'completions', count));
      await Promise.allSettled(jobs);
    } catch (e) {
      logger.warn('Story analytics flush failed', { error: e?.message });
    }
  }

  async _incrementAnalyticsShard(storyId, field, amount) {
    try {
      if (!storyId || String(storyId).startsWith('camp_')) return;
      await this.ensureInitialized();
      if (!this.auth?.currentUser?.uid) return;
      const shardId = Math.floor(Math.random() * STORY_CONFIG.SHARDED_COUNTERS.VIEW_SHARDS);
      const shardRef = this.fs.doc(this.firestore, 'stories', storyId, 'analytics_shards', `shard_${shardId}`);
      try {
        await this.fs.updateDoc(shardRef, { [field]: increment(amount), updatedAt: serverTimestamp() });
      } catch (err) {
        if (err.code === 'not-found') {
          await this.fs.setDoc(shardRef, { [field]: amount, updatedAt: serverTimestamp() });
        } else throw err;
      }
    } catch (err) {
      // Rules may deny (expired/removed stories) — drop silently, never spam.
      logger.debug('[Vibes] analytics flush skipped', { error: err?.message });
    }
  }

  async ensureInitialized() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      logger.warn('// Initializing...');
      const firestore = await getFirestoreInstance();
      const auth = await getAuthInstance();
      this.firestore = firestore; this.storage = storageService; this.auth = auth;
      this.fs = {
        collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
        query, where, orderBy, limit, startAfter, serverTimestamp,
        increment, writeBatch, runTransaction, Timestamp, onSnapshot, addDoc,
        documentId,
      };
      this.st = null;
      this.initialized = true;
      if (!this._queueAuthHooked) {
        this._queueAuthHooked = true;
        // Service-local listener for queue replay. `_processingQueue` makes the
        // auth-state and canonical-session-event paths idempotent, so a single
        // sign-in cannot start two drains.
        this.auth?.onAuthStateChanged?.((u) => {
          if (u?.uid) this._onlineHandler();
        });
        if (typeof window !== 'undefined') {
          window.addEventListener('arvdoul:auth_changed', this._onlineHandler);
        }
      }
      this._onlineHandler(); // flush queue
    })();
    return this.initPromise;
  }

  async _ensureInitialized() {
    return this.ensureInitialized();
  }

  async initialize() {
    return this.ensureInitialized();
  }

  //  PUBLIC API (existing methods, all fixed)

  async createStory(storyData, options = {}) {
    const emitState = (state, extra = {}) => {
      try { options.onStateChange?.(state, extra); } catch (e) { logger.debug('[Vibes] onStateChange error', { error: e?.message }); }
    };

    await this.ensureInitialized();
    const isNavigatorOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isNavigatorOffline) {
      if (options._fromOfflineQueue) {
        throw enhanceError({ code: 'unavailable' }, 'Device is still offline');
      }
      const queuedOwner =
        this.auth?.currentUser?.uid ||
        (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null);
      if (!queuedOwner) {
        throw enhanceError({ code: 'unauthenticated' }, 'Authentication required');
      }
      await this.uploadQueue.add(storyData, { ...options, ownerUid: queuedOwner });
      this._emitQueueChanged(queuedOwner);
      return { success: true, queued: true };
    }
    const currentUser = this.auth?.currentUser || (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser : null) || null;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Authentication required');
    await this.rateLimiter.checkLimit(currentUser.uid, 'CREATE_STORY');

    emitState(VIBE_UPLOAD_STATES.PREPARING, { progress: 10 });
    const mod = this._moderateContent(storyData);
    if (!mod.passed) {
      emitState(VIBE_UPLOAD_STATES.FAILED, { reason: mod.reason });
      throw new Error(`Content violates guidelines: ${mod.reason}`);
    }

    const valid = this._validateStory(storyData);
    if (!valid.valid) {
      emitState(VIBE_UPLOAD_STATES.FAILED, { reason: valid.errors.join(', ') });
      throw new Error(`Invalid story: ${valid.errors.join(', ')}`);
    }

    const storiesRef = this.fs.collection(this.firestore, 'stories');
    const storyId = storyData.storyId || this.fs.doc(storiesRef).id;
    const visibility = storyData.visibility || STORY_CONFIG.VISIBILITY.PUBLIC;
    const selectedUserIds = Array.isArray(storyData.selectedUserIds)
      ? [...new Set(storyData.selectedUserIds.map((id) => String(id || '').trim()).filter((id) => id && id !== currentUser.uid))].slice(0, VIBE_LIMITS.MAX_SELECTED_USERS)
      : [];
    const idempotencyKey = options.idempotencyKey || storyData.idempotencyKey || createVibeIdempotencyKey(currentUser.uid);

    let mediaInfo = storyData.uploadedMedia || null;
    const hasUploadStep = Boolean(!mediaInfo && storyData.mediaFile && ['image', 'video', 'audio'].includes(storyData.type));
    if (hasUploadStep) {
      emitState(VIBE_UPLOAD_STATES.UPLOADING, { progress: 15 });
      let file = storyData.mediaFile;
      let alreadyCompressed = Boolean(storyData._alreadyBaked);
      if (storyData.type === 'image' && STORY_CONFIG.IMAGE_COMPRESSION.ENABLED && !storyData._alreadyBaked) {
        const compressed = await this._safeCompressImage(file);
        if (compressed !== file) {
          file = compressed;
          alreadyCompressed = true;
        }
      }
      const handleWeightedProgress = (rawPct, snapshot) => {
        const clamped = Math.max(0, Math.min(100, Number(rawPct) || 0));
        const weighted = 15 + Math.round((clamped / 100) * 65);
        options.onProgress?.(weighted, snapshot);
      };
      mediaInfo = await this._uploadStoryMedia(file, currentUser.uid, storyData.type, handleWeightedProgress, {
        storyId,
        visibility,
        uploadId: idempotencyKey,
        abortSignal: options.abortSignal,
        onUploadHandle: options.onUploadHandle,
        compressImages: !alreadyCompressed,
      });
      if (storyData.media?.duration) {
        mediaInfo.duration = storyData.media.duration;
      }
    }

    // Check cancellation after upload before publishing doc
    if (options.abortSignal?.aborted) {
      await this.deleteAbandonedMedia(mediaInfo?.path);
      emitState(VIBE_UPLOAD_STATES.CANCELLED);
      const cancelErr = enhanceError({ code: 'cancelled' }, 'Upload cancelled');
      throw cancelErr;
    }

    emitState(VIBE_UPLOAD_STATES.PROCESSING, { progress: mediaInfo ? 82 : 45 });

    const sanitizedOverlays = sanitizeTextOverlays(storyData.textOverlays || []);
    const sanitizedDrawing = sanitizeDrawingPaths(storyData.drawingPaths || []);
    const computedDuration = Number(storyData.duration) > 0
      ? Math.min(Number(storyData.duration), STORY_CONFIG.MAX_DURATION_SECONDS)
      : calculateVibeDuration({ ...storyData, media: mediaInfo || storyData.media });

    // Read user Vibes settings & policy defaults
    let shouldAutoArchive = STORY_CONFIG.ARCHIVE.ENABLED;
    let userVibeSettings = { ...VIBE_DEFAULT_SETTINGS };
    try {
      // Settings are loaded once per sign-in and mirrored to a warm cache.
      // Publishing must not wait on a settings round trip (it previously
      // stalled for up to 400ms after the media upload had already finished).
      const userSettings = settingsService.getCachedSettings(currentUser.uid);
      if (userSettings?.vibes) {
        userVibeSettings = { ...VIBE_DEFAULT_SETTINGS, ...userSettings.vibes };
      }
      if (userSettings?.vibes?.autoArchive === false) {
        shouldAutoArchive = false;
      }
    } catch (e) {
      logger.debug('[StoryService] settings read skipped; using default vibe settings', { error: e?.message });
    }

    const validPolicyScopes = new Set(Object.values(VIBE_POLICY_SCOPES));
    const pickPolicy = (val, fallback) => (validPolicyScopes.has(val) ? val : fallback);
    const whoCanReact = pickPolicy(storyData.whoCanReact, pickPolicy(userVibeSettings.whoCanReact, VIBE_POLICY_SCOPES.EVERYONE));
    const whoCanReply = pickPolicy(storyData.whoCanReply, pickPolicy(userVibeSettings.whoCanReply, VIBE_POLICY_SCOPES.EVERYONE));
    const whoCanShare = pickPolicy(storyData.whoCanShare, pickPolicy(userVibeSettings.whoCanShare, VIBE_POLICY_SCOPES.EVERYONE));
    const whoCanSendGifts = pickPolicy(storyData.whoCanSendGifts, pickPolicy(userVibeSettings.whoCanSendGifts, VIBE_POLICY_SCOPES.EVERYONE));
    const allowReactions = storyData.allowReactions !== false && whoCanReact !== VIBE_POLICY_SCOPES.NOBODY;
    const allowComments = storyData.allowComments !== false && whoCanReply !== VIBE_POLICY_SCOPES.NOBODY;
    const allowGifts = storyData.allowGifts !== false && whoCanSendGifts !== VIBE_POLICY_SCOPES.NOBODY;

    emitState(VIBE_UPLOAD_STATES.PUBLISHING, { progress: mediaInfo ? 90 : 75 });

    // Interactive stickers / poll / quiz / emoji_slider / countdown support
    let stickers = null;
    if (Array.isArray(storyData.stickers)) {
      stickers = storyData.stickers.map(s => ({
        type: s.type,
        data: s.data,
        position: s.position,
      }));
    }

    let pollSticker = null;
    if (storyData.poll?.question && Array.isArray(storyData.poll.options) && storyData.poll.options.length >= 2) {
      const pollOptions = storyData.poll.options.filter(o => typeof o === 'string' && o.trim()).map(o => o.trim());
      if (pollOptions.length >= 2) {
        pollSticker = {
          pollId: this.fs.doc(this.fs.collection(this.firestore, 'stories', storyId, 'polls')).id,
          question: storyData.poll.question.trim(),
          options: pollOptions,
          votes: pollOptions.map(() => 0),
          userVotes: [],
          userChoices: {},
        };
        stickers = [...(stickers || []).filter((s) => s.type !== 'poll'), { type: 'poll', data: { pollId: pollSticker.pollId, question: pollSticker.question, options: pollOptions }, position: { x: 0.5, y: 0.7 } }];
      }
    }

    let quizSticker = null;
    if (storyData.quiz?.question && Array.isArray(storyData.quiz.options) && storyData.quiz.options.length >= 2) {
      const quizOptions = storyData.quiz.options.filter(o => typeof o === 'string' && o.trim()).map(o => o.trim()).slice(0, 4);
      if (quizOptions.length >= 2) {
        const correctOption = Math.max(0, Math.min(quizOptions.length - 1, Math.trunc(Number(storyData.quiz.correctOption) || 0)));
        quizSticker = {
          quizId: this.fs.doc(this.fs.collection(this.firestore, 'stories', storyId, 'quizzes')).id,
          question: storyData.quiz.question.trim(),
          options: quizOptions,
          correctOption,
          answers: {},
          userAnswers: {},
          coinReward: 0,
        };
        stickers = [...(stickers || []).filter((s) => s.type !== 'quiz'), { type: 'quiz', data: { quizId: quizSticker.quizId, question: quizSticker.question, options: quizOptions }, position: { x: 0.5, y: 0.65 } }];
      }
    }

    let emojiSliderSticker = null;
    if (storyData.emojiSlider?.prompt && String(storyData.emojiSlider.prompt).trim()) {
      emojiSliderSticker = {
        sliderId: this.fs.doc(this.fs.collection(this.firestore, 'stories', storyId, 'emoji_sliders')).id,
        prompt: String(storyData.emojiSlider.prompt).trim(),
        emoji: typeof storyData.emojiSlider.emoji === 'string' && storyData.emojiSlider.emoji.trim() ? storyData.emojiSlider.emoji.trim().slice(0, 8) : '🔥',
        sum: 0,
        count: 0,
        average: 0,
        userVotes: [],
      };
      stickers = [...(stickers || []).filter((s) => s.type !== 'emoji_slider' && s.type !== 'slider'), { type: 'emoji_slider', data: { sliderId: emojiSliderSticker.sliderId, prompt: emojiSliderSticker.prompt, emoji: emojiSliderSticker.emoji }, position: { x: 0.5, y: 0.58 } }];
    }

    let countdownSticker = null;
    const rawCountdown = storyData.countdown || (Number(storyData.storyTimer) > 0 ? { seconds: Number(storyData.storyTimer), title: storyData.countdownTitle || 'Countdown' } : null);
    if (rawCountdown && Number(rawCountdown.seconds) > 0) {
      const secs = Math.max(1, Math.min(86400, Math.round(Number(rawCountdown.seconds))));
      const endsAt = Number.isFinite(Number(rawCountdown.endsAt)) ? Number(rawCountdown.endsAt) : Date.now() + secs * 1000;
      const countdownId = this.fs.doc(this.fs.collection(this.firestore, 'stories', storyId, 'countdowns')).id;
      countdownSticker = {
        countdownId,
        title: typeof rawCountdown.title === 'string' && rawCountdown.title.trim() ? rawCountdown.title.trim().slice(0, 80) : 'Countdown',
        seconds: secs,
        endsAt,
      };
      const existingNonCountdown = (stickers || []).filter((s) => s.type !== 'countdown');
      stickers = [...existingNonCountdown, { type: 'countdown', data: { countdownId, title: countdownSticker.title, seconds: secs, endsAt }, position: { x: 0.5, y: 0.35 } }];
    }

    let collaborators = [];
    if (STORY_CONFIG.COLLABORATION.ENABLED && storyData.collaborators?.length) {
      collaborators = storyData.collaborators;
    }

    const overlayHashtagText = Array.isArray(storyData.textOverlays)
      ? storyData.textOverlays.map((o) => o?.text || '').join(' ')
      : '';
    const eventText = [storyData.eventData?.title, storyData.eventData?.description]
      .filter(Boolean)
      .join(' ');
    const combinedEntityText = `${storyData.content || ''} ${overlayHashtagText} ${eventText}`.trim();
    const hashtags = extractHashtags(
      combinedEntityText,
      Array.isArray(storyData.hashtags) ? storyData.hashtags : []
    ).map((t) => `#${t}`);
    const extractedMentions = extractMentions(
      combinedEntityText,
      Array.isArray(storyData.mentions) ? storyData.mentions : []
    );
    let resolvedMentionUsers = [];
    if (extractedMentions.length > 0 && !(storyData.handlesResolved && Array.isArray(storyData.taggedUsers))) {
      resolvedMentionUsers = await resolveHandlesToUsers(extractedMentions, {
        excludeUid: currentUser.uid,
      }).catch((err) => {
        logger.warn('Story mention handle resolution failed', { error: err?.message });
        return [];
      });
    }
    const resolvedTaggedUsers = mergeTaggedUsers(
      resolvedMentionUsers,
      Array.isArray(storyData.taggedUsers) ? storyData.taggedUsers : [],
      [],
      currentUser.uid
    );
    const expiresAt = new Date(Date.now() + STORY_CONFIG.EXPIRY_HOURS * 3600000);
    const now = this.fs.serverTimestamp();

    const story = {
      id: storyId,
      userId: currentUser.uid,
      status: 'published',
      processingState: 'done',
      type: storyData.type,
      content: storyData.content || '',
      hashtags,
      mentions: extractedMentions,
      media: mediaInfo,
      mediaEdits: storyData.mediaEdits || null,
      textOverlays: sanitizedOverlays,
      drawingPaths: sanitizedDrawing,
      textStyle: storyData.textStyle || null,
      duration: computedDuration,
      visibility,
      selectedUserIds,
      allowReactions,
      allowComments,
      allowGifts,
      whoCanReact,
      whoCanReply,
      whoCanShare,
      whoCanSendGifts,
      music: storyData.music || null,
      location: storyData.location || null,
      taggedUsers: resolvedTaggedUsers,
      backgroundColor: storyData.backgroundColor || '#000000',
      textColor: storyData.textColor || '#FFFFFF',
      font: storyData.font || 'display',
      isSponsored: storyData.isSponsored || false,
      moderationStatus: 'pending',
      stickers,
      collaborators,
      linkUrl: storyData.linkUrl || storyData.ctaUrl || null,
      ctaText: storyData.ctaText || storyData.eventData?.ctaText || null,
      ctaUrl: storyData.ctaUrl || storyData.eventData?.ctaUrl || storyData.linkUrl || null,
      eventData: storyData.eventData || null,
      templateId: storyData.templateId || null,
      stats: {
        views: 0, uniqueViewers: 0, completions: 0, replays: 0,
        comments: 0, shares: 0, replies: 0, gifts: 0, giftCoins: 0,
        totalReactions: 0,
        reactions: {},
      },
      createdAt: now,
      updatedAt: now,
      expiresAt: this.fs.Timestamp.fromDate(expiresAt),
      isDeleted: false,
    };

    let serverPublished = false;
    let stickersMaterialized = false;
    let fallbackReasonError = null;
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const serverRes = await callFunction(FUNCTIONS.PUBLISH_VIBE, {
        storyId,
        idempotencyKey,
        type: story.type,
        content: story.content,
        media: story.media,
        mediaEdits: story.mediaEdits,
        textOverlays: story.textOverlays,
        drawingPaths: story.drawingPaths,
        textStyle: story.textStyle,
        duration: story.duration,
        visibility: story.visibility,
        selectedUserIds: story.selectedUserIds,
        allowReactions: story.allowReactions,
        allowComments: story.allowComments,
        allowGifts: story.allowGifts,
        whoCanReact: story.whoCanReact,
        whoCanReply: story.whoCanReply,
        whoCanShare: story.whoCanShare,
        whoCanSendGifts: story.whoCanSendGifts,
        music: story.music,
        location: story.location,
        hashtags: story.hashtags,
        mentions: story.mentions,
        taggedUsers: story.taggedUsers,
        backgroundColor: story.backgroundColor,
        textColor: story.textColor,
        font: story.font,
        stickers: story.stickers,
        pollData: pollSticker,
        quizData: quizSticker,
        emojiSliderData: emojiSliderSticker,
        countdownData: countdownSticker,
        collaborators: story.collaborators,
        linkUrl: story.linkUrl,
        ctaText: story.ctaText,
        ctaUrl: story.ctaUrl,
        eventData: story.eventData,
        templateId: story.templateId,
      });
      if (serverRes?.success && serverRes.storyId) {
        serverPublished = true;
        stickersMaterialized = Boolean(serverRes.stickersMaterialized);
        story.id = serverRes.storyId;
        if (serverRes.expiresAtMs) {
          story.expiresAt = this.fs.Timestamp.fromMillis(serverRes.expiresAtMs);
        }
      }
    } catch (callableErr) {
      const code = String(callableErr?.code || '').toLowerCase();
      const message = String(callableErr?.message || '').toLowerCase();
      const isCallableAuthOrOriginMismatch =
        code.includes('unauthenticated') ||
        code.includes('permission-denied') ||
        message.includes('cors');
      if (isCallableAuthOrOriginMismatch && typeof currentUser?.getIdToken === 'function') {
        await currentUser.getIdToken(true).catch(() => null);
      }
      const canFallbackToDirect =
        !code.includes('invalid-argument') &&
        (isCallableAuthOrOriginMismatch ||
          code.includes('not-found') ||
          code.includes('unimplemented') ||
          code.includes('unavailable') ||
          code.includes('internal') ||
          code.includes('deadline-exceeded') ||
          code.includes('network') ||
          message.includes('failed to fetch') ||
          message.includes('networkerror') ||
          message.includes('load failed'));
      if (!canFallbackToDirect) {
        await this.deleteAbandonedMedia(mediaInfo?.path);
        emitState(VIBE_UPLOAD_STATES.FAILED, { error: callableErr?.message });
        throw callableErr;
      }
      fallbackReasonError = callableErr;
      logger.warn('[StoryService] publishVibe unavailable; attempting direct Firestore publish', {
        code,
        error: callableErr?.message,
      });
    }

    if (!serverPublished) {
      const currentlyOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (currentlyOnline) {
        try {
          const directRes = await this._publishStoryDirectFallback(story, {
            pollSticker,
            quizSticker,
            emojiSliderSticker,
            countdownSticker,
            shouldAutoArchive,
          });
          if (directRes?.success) {
            serverPublished = true;
            stickersMaterialized = true;
          }
        } catch (directErr) {
          const dCode = String(directErr?.code || '').toLowerCase();
          const dMsg = String(directErr?.message || '').toLowerCase();
          const isNetErr =
            (typeof navigator !== 'undefined' && navigator.onLine === false) ||
            dCode.includes('unavailable') ||
            dCode.includes('network') ||
            dCode.includes('deadline-exceeded') ||
            dMsg.includes('offline') ||
            dMsg.includes('failed to fetch') ||
            dMsg.includes('network');
          if (isNetErr && !options._fromOfflineQueue) {
            await this.uploadQueue.add(
              { ...storyData, mediaFile: null, uploadedMedia: mediaInfo },
              {
                ...options,
                ownerUid: currentUser.uid,
                idempotencyKey,
                abortSignal: undefined,
                onProgress: undefined,
                onStateChange: undefined,
                onUploadHandle: undefined,
              }
            );
            this._emitQueueChanged(currentUser.uid);
            emitState(VIBE_UPLOAD_STATES.IDLE, { queued: true });
            return { success: true, queued: true, storyId, mediaUploaded: Boolean(mediaInfo) };
          }
          await this.deleteAbandonedMedia(mediaInfo?.path);
          emitState(VIBE_UPLOAD_STATES.FAILED, { error: directErr?.message || fallbackReasonError?.message });
          throw directErr;
        }
      } else if (!options._fromOfflineQueue) {
        await this.uploadQueue.add(
          { ...storyData, mediaFile: null, uploadedMedia: mediaInfo },
          {
            ...options,
            ownerUid: currentUser.uid,
            idempotencyKey,
            abortSignal: undefined,
            onProgress: undefined,
            onStateChange: undefined,
            onUploadHandle: undefined,
          }
        );
        this._emitQueueChanged(currentUser.uid);
        emitState(VIBE_UPLOAD_STATES.IDLE, { queued: true });
        return { success: true, queued: true, storyId, mediaUploaded: Boolean(mediaInfo) };
      }
    }

    if (!serverPublished) {
      await this.deleteAbandonedMedia(mediaInfo?.path);
      const unavailable = new Error('Vibe publishing is temporarily unavailable. Please retry.');
      unavailable.code = 'publishing-unavailable';
      emitState(VIBE_UPLOAD_STATES.FAILED, { error: unavailable.message });
      throw unavailable;
    }

    if (!stickersMaterialized) {
      const subdocWrites = [];
      if (pollSticker) {
        const { pollId, ...pollData } = pollSticker;
        subdocWrites.push(this.fs.setDoc(this.fs.doc(this.firestore, 'stories', story.id, 'polls', pollId), pollData));
      }
      if (emojiSliderSticker) {
        const { sliderId, ...sliderData } = emojiSliderSticker;
        subdocWrites.push(this.fs.setDoc(this.fs.doc(this.firestore, 'stories', story.id, 'emoji_sliders', sliderId), sliderData));
      }
      if (countdownSticker) {
        const { countdownId, ...countdownData } = countdownSticker;
        subdocWrites.push(this.fs.setDoc(this.fs.doc(this.firestore, 'stories', story.id, 'countdowns', countdownId), countdownData));
      }
      if (subdocWrites.length > 0) {
        await Promise.all(subdocWrites);
      }
    }

    // AI caption is a secondary enhancement: never hold the publish on a
    // second model round trip. The story is already authoritative; the caption
    // is written afterwards and the cache/event are patched when it arrives.
    if (STORY_CONFIG.AI_CAPTION.ENABLED && story.type === 'image' && !story.content && mediaInfo?.url && storyData.enableAiCaption === true) {
      (async () => {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        const data = await callFunction(FUNCTIONS.GENERATE_CAPTION_FOR_IMAGE, { imageUrl: mediaInfo.url });
        const caption = typeof data?.caption === 'string' ? data.caption.trim() : '';
        if (!caption) return;
        await this.fs.updateDoc(this.fs.doc(this.firestore, 'stories', story.id), {
          content: caption,
          updatedAt: this.fs.serverTimestamp(),
        });
        const cached = this.storyCache.get(story.id);
        if (cached?.data) cached.data.content = caption;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
            detail: { action: 'updated', storyId: story.id, userId: currentUser.uid },
          }));
        }
      })().catch((err) => logger.warn('AI caption background update failed', { storyId: story.id, error: err?.message }));
    }

    const clientNow = new Date();
    this.storyCache.set(story.id, {
      data: {
        ...story,
        createdAt: clientNow,
        updatedAt: clientNow,
        expiresAt,
      },
      timestamp: Date.now(),
    });
    this._invalidateFeedCache(currentUser.uid);
    removeWarmStories(currentUser.uid);
    this._notifyCrossTab('clearFeedCache', currentUser.uid);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
        detail: { action: 'created', storyId: story.id, userId: currentUser.uid },
      }));
    }

    if (shouldAutoArchive) {
      // The authoritative publish batch writes `archived_stories` when the
      // creator opted in. The client only invalidates its archive cache.
      this.archivedStoriesCache.delete(currentUser.uid);
    }

    if (story.taggedUsers?.length) this._notifyTaggedUsers(story.id, currentUser.uid, story.taggedUsers);
    this.metrics.storiesCreated++;
    auditLogger.log('story.created', { userId: currentUser.uid, meta: { storyId: story.id, type: storyData.type || null } });
    try {
      const { levelSystemService } = await import('./levelSystemService.js');
      levelSystemService
        .awardExperience({ userId: currentUser.uid, action: 'story_created', source: story.id })
        .catch((err) => logger.warn('Story XP award failed', { storyId: story.id, error: err?.message }));
    } catch (e) {
      logger.warn('Story XP award failed', { storyId: story.id, error: e?.message });
    }

    emitState(VIBE_UPLOAD_STATES.PUBLISHED, { storyId: story.id, progress: 100 });
    return { success: true, storyId: story.id, story };
  }

  _emitQueueChanged(uid) {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('arvdoul:vibes_queue_changed', {
      detail: { userId: uid || null },
    }));
  }

  async _publishStoryDirectFallback(
    story,
    { pollSticker, quizSticker, emojiSliderSticker, countdownSticker, shouldAutoArchive = false } = {}
  ) {
    if (!story?.id || !story?.userId) return { success: false };
    if (quizSticker) {
      const quizErr = new Error('Quiz publishing requires the server. Please retry.');
      quizErr.code = 'publishing-unavailable';
      throw quizErr;
    }
    const storyRef = this.fs.doc(this.firestore, 'stories', story.id);
    const storyPayload = {
      ...story,
      status: 'published',
      processingState: 'done',
      moderationStatus: 'pending',
      isDeleted: false,
      rankingScore: 0,
      viralScore: 0,
      score: 0,
      publishedAt: story.createdAt,
      allowReplies: story.whoCanReply !== VIBE_POLICY_SCOPES.NOBODY,
      stats: {
        views: 0,
        uniqueViewers: 0,
        completions: 0,
        replays: 0,
        comments: 0,
        shares: 0,
        replies: 0,
        gifts: 0,
        giftCoins: 0,
        totalReactions: 0,
        reactionBreakdown: {},
        reactions: {},
      },
    };

    const writeSubdocs = async (batchOrNull) => {
      const ops = [];
      if (pollSticker) {
        const { pollId, ...pollData } = pollSticker;
        const ref = this.fs.doc(this.firestore, 'stories', story.id, 'polls', pollId);
        if (batchOrNull) batchOrNull.set(ref, pollData);
        else ops.push(this.fs.setDoc(ref, pollData));
      }
      if (emojiSliderSticker) {
        const { sliderId, ...sliderData } = emojiSliderSticker;
        const ref = this.fs.doc(this.firestore, 'stories', story.id, 'emoji_sliders', sliderId);
        if (batchOrNull) batchOrNull.set(ref, sliderData);
        else ops.push(this.fs.setDoc(ref, sliderData));
      }
      if (countdownSticker) {
        const { countdownId, ...countdownData } = countdownSticker;
        const ref = this.fs.doc(this.firestore, 'stories', story.id, 'countdowns', countdownId);
        if (batchOrNull) batchOrNull.set(ref, countdownData);
        else ops.push(this.fs.setDoc(ref, countdownData));
      }
      if (shouldAutoArchive) {
        const archiveRef = this.fs.doc(this.firestore, 'archived_stories', story.id);
        const archivePayload = {
          ...storyPayload,
          originalStoryId: story.id,
          archivedAt: story.createdAt,
          userId: story.userId,
        };
        if (batchOrNull) batchOrNull.set(archiveRef, archivePayload);
        else ops.push(this.fs.setDoc(archiveRef, archivePayload));
      }
      if (ops.length > 0) await Promise.all(ops);
    };

    const commitDirectPublish = async () => {
      if (typeof this.fs.writeBatch === 'function') {
        const batch = this.fs.writeBatch(this.firestore);
        batch.set(storyRef, storyPayload);
        await writeSubdocs(batch);
        await batch.commit();
      } else {
        await this.fs.setDoc(storyRef, storyPayload);
        await writeSubdocs(null);
      }
    };

    try {
      await commitDirectPublish();
    } catch (err) {
      const code = String(err?.code || '').toLowerCase();
      const sessionUser = this.auth?.currentUser || (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser : null);
      if ((code.includes('permission-denied') || code.includes('unauthenticated')) && typeof sessionUser?.getIdToken === 'function') {
        await sessionUser.getIdToken(true).catch(() => null);
        await commitDirectPublish();
      } else {
        throw err;
      }
    }

    return { success: true, storyId: story.id, stickersMaterialized: true, directPublished: true };
  }

  /**
   * The live session uid. `this.auth` can lag behind AuthContext on first
   * paint; the window bridge is set by the auth provider before screens render,
   * so a stale service reference must not turn every Vibe read into "no auth".
   */
  _getSessionUid() {
    return (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid : null)
      || this.auth?.currentUser?.uid
      || null;
  }

  /**
   * Authors whose stories must not surface for the viewer: blocked,
   * blocked-by and muted. Delegates to the graph spine's shared hidden-author
   * reader (bounded, ids only, fails open on error).
   */
  async _getHiddenAuthors(userId) {
    if (!userId) return new Set();
    // Do not degrade to "nobody is hidden": a safety read failure withholds
    // the Vibe strip until the graph is available again.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(userId);
  }

  async getStoriesFeed(userId, options = {}) {
    return trackLoadSpan(
      {
        category: 'vibes',
        label: 'Load Vibes strip',
        detail: options?.lastDocId || options?.publicCursor ? 'next page' : 'feed',
      },
      async (span) => {
        await this.ensureInitialized();
        const {
          limit: feedLimit = STORY_CONFIG.FEED.LIMIT,
          lastDocId = null,
          publicCursor = null,
          cacheFirst = true,
        } = options;
        const authUid = this._getSessionUid();
        const effectiveUid = userId || authUid || null;
        if (!effectiveUid || (authUid && effectiveUid !== authUid)) {
          return {
            success: true,
            groups: [],
            hasMore: false,
            lastDocId: null,
            count: 0,
          };
        }

        const isFirstPage = !lastDocId && !publicCursor;
        // Six surfaces mount the Vibes strip together (badges, inbox, chat,
        // stories, profile, feed). They pass 12/24/30-item limits, so a
        // limit-keyed request cache produced a separate first-page fan-out for
        // each one. Fetch one canonical first page and share it: the extra
        // Vibes are already bounded and the surfaces slice what they render.
        const fetchLimit = isFirstPage ? Math.max(feedLimit, 30) : feedLimit;
        const cacheKey = `feed_${effectiveUid}_${fetchLimit}_${lastDocId || 'none'}_${publicCursor?.id || 'none'}`;
        const canonicalFirstKey = isFirstPage ? `feed_${effectiveUid}_first` : null;
        // Coalesce before the cache branch: a forced refresh (cacheFirst:false)
        // must still join a request already in flight instead of duplicating it.
        const inflight = this._inflightRequests.get(cacheKey) || (canonicalFirstKey ? this._inflightRequests.get(canonicalFirstKey) : null);
        if (inflight) {
          span?.setOutcome?.('coalesced');
          return inflight;
        }
        if (cacheFirst) {
          const now = Date.now();
          const cached = this.feedCache.get(cacheKey);
          if (cached && now - cached.timestamp < STORY_CONFIG.FEED.CACHE_TTL) {
            this.metrics.cacheHits++;
            span?.setOutcome?.('hit');
            return { ...cached.data, cached: true };
          }
          if (canonicalFirstKey) {
            const canonicalCached = this.feedCache.get(canonicalFirstKey);
            if (
              canonicalCached &&
              now - canonicalCached.timestamp < STORY_CONFIG.FEED.CACHE_TTL &&
              ((canonicalCached.limit || 0) >= fetchLimit || !canonicalCached.data?.hasMore)
            ) {
              this.metrics.cacheHits++;
              span?.setOutcome?.('hit');
              return { ...canonicalCached.data, cached: true };
            }
          }
        }
        this.metrics.cacheMisses++;

    const runFeedFetch = async () => {
      const feedRef = this.fs.collection(this.firestore, 'users', effectiveUid, 'feeds');
      const loadFeedPage = async () => {
        if (!lastDocId && !isFirstPage) return { docs: [] };
        if (hasSparkIndexHint('story_fanout_order')) {
          if (lastDocId) return { docs: [] };
          try {
            const simpleQ = this.fs.query(feedRef, this.fs.limit(fetchLimit + 20));
            const snap = await this.fs.getDocs(simpleQ);
            return { docs: sortDocsByTimestampDesc(snap?.docs || []) };
          } catch {
            return { docs: [] };
          }
        }
        try {
          let q = this.fs.query(feedRef,
            this.fs.orderBy('createdAt', 'desc'),
            this.fs.limit(fetchLimit + 20));
          if (lastDocId) {
            const lastDocSnapshot = await this.fs
              .getDoc(this.fs.doc(this.firestore, 'users', effectiveUid, 'feeds', lastDocId))
              .catch(() => null);
            if (lastDocSnapshot?.exists?.()) {
              q = this.fs.query(q, this.fs.startAfter(lastDocSnapshot));
            }
          }
          return await this.fs.getDocs(q);
        } catch (feedErr) {
          if (isMissingIndexError(feedErr)) {
            markSparkIndexMissing('story_fanout_order');
            if (!lastDocId) {
              try {
                const simpleQ = this.fs.query(feedRef, this.fs.limit(fetchLimit + 20));
                const snap = await this.fs.getDocs(simpleQ);
                return { docs: sortDocsByTimestampDesc(snap?.docs || []) };
              } catch {
                return { docs: [] };
              }
            }
          }
          logger.warn('[StoryService] feeds fanout page unavailable; falling back to pull leg', {
            error: feedErr?.message,
          });
          return { docs: [] };
        }
      };

      const publicPagePromise = (isFirstPage || publicCursor)
        ? this._fetchPublicVibesPage(effectiveUid, fetchLimit, { cursor: publicCursor })
        : Promise.resolve({ stories: [], nextCursor: null, hasMore: false });

      const peerVibesPromise = isFirstPage
        ? this._fetchPeerAudienceVibesFallback(effectiveUid, {
            pageSize: fetchLimit,
            scanLimit: STORY_CONFIG.FEED.PEER_AUDIENCE_FIRST_PAINT_LIMIT,
          }).catch(() => [])
        : Promise.resolve([]);
      let peerLegTimedOut = false;
      const peerVibesForPage = isFirstPage
        ? new Promise((resolve) => {
            const timer = setTimeout(() => {
              peerLegTimedOut = true;
              logger.warn('[Story] peer audience Vibes exceeded the first-page budget; continuing in background', {
                budgetMs: STORY_CONFIG.FEED.OPTIONAL_LEG_WAIT_MS,
              });
              resolve([]);
            }, STORY_CONFIG.FEED.OPTIONAL_LEG_WAIT_MS);
            void peerVibesPromise.then((list) => {
              clearTimeout(timer);
              resolve(list);
            });
          })
        : Promise.resolve([]);
      if (isFirstPage) {
        peerVibesPromise.then((latePeerVibes) => {
          if (!peerLegTimedOut || !Array.isArray(latePeerVibes) || latePeerVibes.length === 0) return;
          this._invalidateViewerFeedPages(effectiveUid);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
              detail: { action: 'refreshed', userId: effectiveUid, source: 'peer-audience-late' },
            }));
          }
        }).catch((err) => logIgnored('src/services/storyService.js:peer-late-refresh')(err));
      }

      const hiddenAuthorsPromise = this._getHiddenAuthors(effectiveUid);
      const feedSnapPromise = loadFeedPage();
      const batchedStoriesPromise = Promise.all([hiddenAuthorsPromise, feedSnapPromise]).then(
        ([hiddenSet, fSnap]) => {
          const entries = fSnap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(e => !hiddenSet.has(e.ownerId));
          const ids = entries.map(e => e.storyId).filter(Boolean);
          return ids.length > 0 ? this._fetchStoriesBatch(ids, effectiveUid) : [];
        }
      );

      const [hiddenAuthors, feedSnap, batchedStories, ownStories, pulled, peerVibes, publicPage] = await Promise.all([
        hiddenAuthorsPromise,
        feedSnapPromise,
        batchedStoriesPromise,
        isFirstPage ? this.getUserStories(effectiveUid, { viewerId: effectiveUid, limit: 20 }).catch(() => []) : Promise.resolve([]),
        isFirstPage ? this._fetchPersonalizedVibes(effectiveUid, fetchLimit, { publicPage: publicPagePromise, peerPage: peerVibesForPage }) : Promise.resolve([]),
        peerVibesForPage,
        publicPagePromise,
      ]);

      const stories = [];
      const seenStoryIds = new Set();

      ownStories.forEach((s) => {
        if (s?.id && !s.isDeleted && s.moderationStatus !== 'rejected' && !this._isStoryExpired(s) && !seenStoryIds.has(s.id)) {
          seenStoryIds.add(s.id);
          stories.push(s);
        }
      });

      for (const s of batchedStories) {
        if (s?.id && !seenStoryIds.has(s.id)) {
          seenStoryIds.add(s.id);
          stories.push(s);
        }
      }

      for (const s of [...publicPage.stories, ...peerVibes, ...pulled]) {
        if (!s?.id || seenStoryIds.has(s.id) || hiddenAuthors.has(s.userId)) continue;
        if (s.isDeleted || s.status === 'expired' || s.status === 'removed' || s.moderationStatus === 'rejected' || s.moderationStatus === 'removed' || this._isStoryExpired(s)) continue;
        seenStoryIds.add(s.id);
        stories.push(s);
      }

      const seenStatusPromise = this._getSeenStatus(effectiveUid, stories.map((s) => s.id));
      const [, scored, seenStatus] = await Promise.all([
        this._hydrateStoriesMediaUrls(stories).catch(logIgnored('storyService:hydrate-feed-media')),
        this._applyFeedScoring(stories, effectiveUid),
        seenStatusPromise,
      ]);
      const withAds = await this._insertSponsoredStories(scored, effectiveUid);
      const grouped = this._groupStoriesByUser(withAds);
      const groupsWithSeen = grouped.map(g => ({
        userId: g.userId,
        stories: g.stories.map(s => ({ ...s, seen: seenStatus[s.id] || false })),
      }));

      const lastDocSnapshot = feedSnap.docs.length ? feedSnap.docs[feedSnap.docs.length - 1] : null;
      const result = {
        success: true,
        groups: groupsWithSeen,
        hasMore: feedSnap.docs.length === (fetchLimit + 20) || Boolean(publicPage.hasMore),
        lastDocId: lastDocSnapshot?.id || null,
        publicCursor: publicPage.nextCursor || null,
        count: withAds.length,
      };
      // Cache an empty first page briefly too. Previously only non-empty pages
      // were stored, so every mounted Vibes surface re-ran the full multi-leg
      // scan when a user had no Vibes. A short negative TTL preserves freshness
      // while stopping the request storm.
      const cachedAt = Date.now();
      const cacheTtl = withAds.length > 0
        ? STORY_CONFIG.FEED.CACHE_TTL
        : Math.min(15000, STORY_CONFIG.FEED.CACHE_TTL);
      this.feedCache.set(cacheKey, { data: result, timestamp: cachedAt, limit: fetchLimit }, cacheTtl);
      if (canonicalFirstKey) {
        const prevFirst = this.feedCache.get(canonicalFirstKey);
        if (!prevFirst || fetchLimit >= (prevFirst.limit || 0) || cachedAt - prevFirst.timestamp >= cacheTtl) {
          this.feedCache.set(canonicalFirstKey, { data: result, timestamp: cachedAt, limit: fetchLimit }, cacheTtl);
        }
      }
      if (isFirstPage) this._schedulePeerAudienceFullScan(effectiveUid, fetchLimit);
      return result;
    };

    const feedPromise = runFeedFetch().finally(() => {
      if (this._inflightRequests.get(cacheKey) === feedPromise) {
        this._inflightRequests.delete(cacheKey);
      }
      if (canonicalFirstKey && this._inflightRequests.get(canonicalFirstKey) === feedPromise) {
        this._inflightRequests.delete(canonicalFirstKey);
      }
    });
        if (cacheFirst) {
          this._inflightRequests.set(cacheKey, feedPromise);
          if (canonicalFirstKey && !this._inflightRequests.has(canonicalFirstKey)) {
            this._inflightRequests.set(canonicalFirstKey, feedPromise);
          }
        }
        return feedPromise;
      }
    );
  }

  /**
   * Pull-model leg for accounts the write-side fan-out skips. The callable
   * resolves followed/public visibility server-side; this only merges its page.
   */
  async _fetchPersonalizedVibes(userId, pageSize, { publicPage = null, peerPage = null } = {}) {
    if (!userId) return [];
    const cacheKey = `pull_${userId}_${pageSize}`;
    const cached = this.feedCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < STORY_CONFIG.FEED.CACHE_TTL) {
      return cached.data;
    }
    let callableFeed = [];
    if (Date.now() >= this._pullCallableCooldownUntil) {
      const callablePromise = (async () => {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        const res = await callFunction(FUNCTIONS.GET_PERSONALIZED_VIBES, { pageSize });
        return Array.isArray(res?.feed) ? res.feed : [];
      })().catch((err) => {
        const code = String(err?.code || '').toLowerCase();
        if (code.includes('unavailable') || code.includes('not-found') || code.includes('unimplemented') || code.includes('deadline')) {
          this._pullCallableCooldownUntil = Date.now() + 15 * 60 * 1000;
        }
        logger.warn('[Story] pull-model feed unavailable', { error: err?.message });
        return [];
      });
      let callableTimedOut = false;
      callableFeed = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          callableTimedOut = true;
          logger.warn('[Story] personalized Vibes exceeded the first-page budget; continuing in background', {
            budgetMs: STORY_CONFIG.FEED.OPTIONAL_LEG_WAIT_MS,
          });
          resolve([]);
        }, STORY_CONFIG.FEED.OPTIONAL_LEG_WAIT_MS);
        void callablePromise.then((feed) => {
          clearTimeout(timer);
          resolve(feed);
        });
      });
      callablePromise.then((lateCallableFeed) => {
        if (!callableTimedOut || lateCallableFeed.length === 0) return;
        this._invalidateViewerFeedPages(userId);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
            detail: { action: 'refreshed', userId, source: 'personalized-vibes-late' },
          }));
        }
      }).catch((err) => logIgnored('src/services/storyService.js:personalized-vibes-late-refresh')(err));
    }
    const [publicResult, peerFallback] = await Promise.all([
      publicPage ? Promise.resolve(publicPage) : this._fetchPublicVibesPage(userId, pageSize),
      peerPage ? Promise.resolve(peerPage) : this._fetchPeerAudienceVibesFallback(userId, { pageSize }),
    ]);
    const publicFallback = publicResult.stories;
    const byId = new Map();
    [...callableFeed, ...peerFallback, ...publicFallback].forEach((s) => {
      if (s?.id && !byId.has(s.id)) byId.set(s.id, s);
    });
    const combined = Array.from(byId.values());
    const ttl = combined.length > 0
      ? STORY_CONFIG.FEED.CACHE_TTL
      : Math.min(15000, STORY_CONFIG.FEED.CACHE_TTL);
    this.feedCache.set(cacheKey, { data: combined, timestamp: Date.now() }, ttl);
    return combined;
  }

  /**
   * Short-lived cached friend_pairs participant resolution so repeated Vibes ring
   * lookups across Home, Notifications, and Connections avoid rescanning edges.
   */
  async _getFriendPairDocs(viewerId) {
    if (!viewerId) return [];
    const cacheKey = `fpairs_${viewerId}`;
    const cached = this.feedCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 120000) {
      return cached.data;
    }
    const inflight = this._inflightRequests.get(cacheKey);
    if (inflight) return inflight;

    const req = this.fs.getDocs(
      this.fs.query(
        this.fs.collection(this.firestore, 'friend_pairs'),
        this.fs.where('participants', 'array-contains', viewerId),
        this.fs.limit(300)
      )
    )
      .then((snap) => {
        const list = (snap?.docs || []).map((d) => d.data()?.participants).filter(Array.isArray);
        this.feedCache.set(cacheKey, { data: list, timestamp: Date.now() });
        return list;
      })
      .catch(() => [])
      .finally(() => {
        if (this._inflightRequests.get(cacheKey) === req) {
          this._inflightRequests.delete(cacheKey);
        }
      });
    this._inflightRequests.set(cacheKey, req);
    return req;
  }

  /**
   * Bounded peer-audience Vibes query (connections / followers / selected) used so
   * mutual friends & followed creators' Vibes load reliably even when the feed
   * fan-out lags or a friendship formed after publish. Every query shape is
   * constrained to match `stories` list rules and composite indexes.
   */
  _schedulePeerAudienceFullScan(viewerId, pageSize = 24) {
    if (!viewerId || typeof window === 'undefined') return;
    if (!this._peerFullScanScheduled) this._peerFullScanScheduled = new Set();
    if (this._peerFullScanScheduled.has(viewerId)) return;
    this._peerFullScanScheduled.add(viewerId);
    const run = () => {
      this._fetchPeerAudienceVibesFallback(viewerId, { pageSize })
        .then((latePeerVibes) => {
          if (!Array.isArray(latePeerVibes) || latePeerVibes.length === 0) return;
          this._invalidateViewerFeedPages(viewerId);
          window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
            detail: { action: 'refreshed', userId: viewerId, source: 'peer-audience-full' },
          }));
        })
        .catch((err) => logIgnored('src/services/storyService.js:peer-full-refresh')(err))
        .finally(() => this._peerFullScanScheduled.delete(viewerId));
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 4000 });
    } else {
      setTimeout(run, 2000);
    }
  }

  async _fetchPeerAudienceVibesFallback(viewerId, { pageSize: _pageSize = 24, targetUserIds = null, hiddenAuthors = null, scanLimit = null } = {}) {
    const sessionUid = this._getSessionUid();
    if (!viewerId || (sessionUid && sessionUid !== viewerId)) {
      return [];
    }
    const isTargeted = Array.isArray(targetUserIds) && targetUserIds.length > 0;
    let cacheKey = null;
    if (!isTargeted) {
      cacheKey = scanLimit ? `peer_${viewerId}_partial_${scanLimit}` : `peer_${viewerId}`;
    }
    const cachedPeer = this._getCachedPeerAudience(cacheKey, viewerId, scanLimit);
    if (cachedPeer !== null) return cachedPeer;
    if (cacheKey) {
      const inflight = this._inflightRequests.get(cacheKey);
      if (inflight) return inflight;
    }

    const executePeerFallback = async () => {
      try {

      const { getSocialGraphService } = await import('./socialGraphService.js');
      const sg = getSocialGraphService();
      // The write-side fan-out is the primary Vibe delivery path, but it is a
      // Cloud Function and does not exist on a Spark deployment. This pull leg
      // must therefore resolve the whole viewer graph itself. Reading only the
      // 60 most recent follows hid every friend beyond that window; use the
      // bounded edge lists (300) and intersect them for mutual follows.
      const [hiddenSet, friendPairParticipants, followingRes, followersRes, targetedEdges] = await Promise.all([
        hiddenAuthors instanceof Set
          ? Promise.resolve(hiddenAuthors)
          : this._getHiddenAuthors(viewerId),
        this._getFriendPairDocs(viewerId),
        isTargeted
          ? Promise.resolve({ ids: [] })
          : sg.listEdges(viewerId, 'following', { limit: 300 }).catch(() => ({ ids: [] })),
        isTargeted
          ? Promise.resolve({ ids: [] })
          : sg.listEdges(viewerId, 'followers', { limit: 300 }).catch(() => ({ ids: [] })),
        isTargeted
          ? sg.getEdgeSet(viewerId, targetUserIds, { include: ['follow'] }).catch(() => new Map())
          : Promise.resolve(new Map()),
      ]);

      const hidden = hiddenSet instanceof Set ? hiddenSet : new Set(hiddenSet || []);
      const targetFilter = isTargeted ? new Set(targetUserIds.filter((id) => id && id !== viewerId && !hidden.has(id))) : null;

      const friendPairIds = new Set();
      (friendPairParticipants || []).forEach((parts) => {
        if (!Array.isArray(parts)) return;
        parts.forEach((peerId) => {
          if (!peerId || peerId === viewerId || hidden.has(peerId)) return;
          if (!targetFilter || targetFilter.has(peerId)) {
            friendPairIds.add(peerId);
          }
        });
      });

      const followingIds = new Set(
        (Array.isArray(followingRes?.ids) ? followingRes.ids : [])
          .filter((id) => id && id !== viewerId && !hidden.has(id))
      );
      const followerIds = new Set(
        (Array.isArray(followersRes?.ids) ? followersRes.ids : [])
          .filter((id) => id && id !== viewerId && !hidden.has(id))
      );
      if (isTargeted) {
        targetedEdges.forEach((edge, peerId) => {
          if (!peerId || hidden.has(peerId)) return;
          if (edge?.isFollowing) followingIds.add(peerId);
          if (edge?.isFollower) followerIds.add(peerId);
        });
      }

      const basePeerPool = [
        ...new Set([
          ...friendPairIds,
          ...followingIds,
          ...(targetFilter ? [...targetFilter] : []),
        ]),
      ].slice(0, 300);

      const confirmedPairConnections = [];
      const legacyMutualConnections = [];
      const followerEligibleIds = [];
      for (const peerId of basePeerPool) {
        if (targetFilter && !targetFilter.has(peerId)) continue;
        const isPair = friendPairIds.has(peerId);
        const isFollowing = followingIds.has(peerId);
        const isMutualFollow = isFollowing && followerIds.has(peerId);
        if (isPair) {
          confirmedPairConnections.push(peerId);
        } else if (isMutualFollow) {
          legacyMutualConnections.push(peerId);
        }
        if (isFollowing) {
          followerEligibleIds.push(peerId);
        }
      }

      const storiesCol = this.fs.collection(this.firestore, 'stories');
      // Issue bounded per-peer equality queries (`userId == peerId`) instead of
      // `userId in [...]`: Firestore Security Rules can statically prove
      // `followEdgeExists(uid(), peerId)` and `friend_pairs` checks only when
      // `userId` is bound to a single literal id per query.
      const runAudienceChunks = async (ids, visibilityValue, perPeerLimit) => {
        if (!ids.length) return [];
        // Cover the whole bounded peer pool (300). The old 25/30 cap hid
        // every mutual friend past it (N-beyond-window).
        const cappedIds = ids.slice(0, isTargeted ? 30 : (scanLimit || STORY_CONFIG.FEED.PEER_AUDIENCE_PAGE_LIMIT));
        const rows = [];
        const CONCURRENCY = STORY_CONFIG.FEED.PEER_AUDIENCE_CONCURRENCY;
        const skipOrdered = hasSparkIndexHint('story_peer_order');
        for (let i = 0; i < cappedIds.length; i += CONCURRENCY) {
          const slice = cappedIds.slice(i, i + CONCURRENCY);
          const snaps = await Promise.all(
            slice.map(async (peerId) => {
              const fallbackQ = this.fs.query(
                storiesCol,
                this.fs.where('userId', '==', peerId),
                this.fs.where('visibility', '==', visibilityValue),
                this.fs.where('isDeleted', '==', false),
                this.fs.limit(perPeerLimit)
              );
              if (skipOrdered || hasSparkIndexHint('story_peer_order')) {
                return this.fs.getDocs(fallbackQ).catch(() => ({ docs: [] }));
              }
              const orderedQ = this.fs.query(
                storiesCol,
                this.fs.where('userId', '==', peerId),
                this.fs.where('visibility', '==', visibilityValue),
                this.fs.where('isDeleted', '==', false),
                this.fs.orderBy('createdAt', 'desc'),
                this.fs.limit(perPeerLimit)
              );
              try {
                return await this.fs.getDocs(orderedQ);
              } catch (err) {
                if (isMissingIndexError(err)) {
                  markSparkIndexMissing('story_peer_order');
                  return this.fs.getDocs(fallbackQ).catch(() => ({ docs: [] }));
                }
                return this.fs.getDocs(fallbackQ).catch(() => ({ docs: [] }));
              }
            })
          );
          snaps.forEach((s) => {
            (s?.docs || []).forEach((d) => rows.push({ id: d.id, ...d.data() }));
          });
        }
        return rows;
      };

      const fetchSelected = async () => {
        const selectedFallbackQ = this.fs.query(
          storiesCol,
          this.fs.where('selectedUserIds', 'array-contains', viewerId),
          this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.SELECTED),
          this.fs.where('isDeleted', '==', false),
          this.fs.limit(20)
        );
        if (hasSparkIndexHint('story_selected_order')) {
          return this.fs.getDocs(selectedFallbackQ).catch(() => ({ docs: [] }));
        }
        const selectedOrderedQ = this.fs.query(
          storiesCol,
          this.fs.where('selectedUserIds', 'array-contains', viewerId),
          this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.SELECTED),
          this.fs.where('isDeleted', '==', false),
          this.fs.orderBy('createdAt', 'desc'),
          this.fs.limit(20)
        );
        try {
          return await this.fs.getDocs(selectedOrderedQ);
        } catch (err) {
          if (isMissingIndexError(err)) {
            markSparkIndexMissing('story_selected_order');
          }
          return this.fs.getDocs(selectedFallbackQ).catch(() => ({ docs: [] }));
        }
      };

      const [pairConnStories, legacyConnStories, followerStories, selectedSnap] = await Promise.all([
        runAudienceChunks(confirmedPairConnections, STORY_CONFIG.VISIBILITY.CONNECTIONS, 8),
        runAudienceChunks(legacyMutualConnections, STORY_CONFIG.VISIBILITY.CONNECTIONS, 3),
        runAudienceChunks(followerEligibleIds, STORY_CONFIG.VISIBILITY.FOLLOWERS, 8),
        fetchSelected(),
      ]);

      const selectedStories = (selectedSnap?.docs || []).map((d) => ({ id: d.id, ...d.data() }));
      const byId = new Map();
      for (const story of [...pairConnStories, ...legacyConnStories, ...followerStories, ...selectedStories]) {
        if (!story?.id || story.userId === viewerId) continue;
        if (targetFilter && !targetFilter.has(story.userId)) continue;
        if (hidden.has(story.userId)) continue;
        if (story.isDeleted || story.status === 'expired' || story.status === 'removed') continue;
        if (story.moderationStatus === 'rejected' || story.moderationStatus === 'removed') continue;
        if (this._isStoryExpired(story)) continue;
        if (!byId.has(story.id)) byId.set(story.id, story);
      }

      const list = Array.from(byId.values());
      if (cacheKey) {
        const ttl = list.length > 0
          ? STORY_CONFIG.FEED.CACHE_TTL
          : Math.min(15000, STORY_CONFIG.FEED.CACHE_TTL);
        this.feedCache.set(cacheKey, { data: list, timestamp: Date.now() }, ttl);
      }
      return list;
    } catch (err) {
      logger.warn('[Story] peer audience Vibes fallback unavailable', { error: err?.message });
      return [];
    }
    };

    if (!cacheKey) {
      return executePeerFallback();
    }
    const peerPromise = executePeerFallback().finally(() => {
      if (this._inflightRequests.get(cacheKey) === peerPromise) {
        this._inflightRequests.delete(cacheKey);
      }
    });
    this._inflightRequests.set(cacheKey, peerPromise);
    return peerPromise;
  }

  /**
   * Bounded public-Vibes read used when the personalized callable is not
   * deployed or returns an empty page. Without it a new account (no follow
   * fan-out) saw an empty Vibe strip even though public stories existed.
   * The list rule admits `visibility == 'public' && isDeleted == false`; the
   * remaining lifecycle fields are filtered here.
   */
  async _fetchPublicVibesPage(userId, pageSize, { cursor = null } = {}) {
    const empty = { stories: [], nextCursor: null, hasMore: false };
    try {
      if (!userId) return empty;
      const cacheKey = cursor ? null : `public_${userId}_discovery`;
      if (cacheKey) {
        const cached = this.feedCache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < STORY_CONFIG.FEED.CACHE_TTL) {
          const cachedStories = cached.data?.stories || [];
          if (cachedStories.length >= pageSize) {
            const stories = cachedStories.slice(0, pageSize);
            const moreWithin = cachedStories.length > pageSize;
            return {
              stories,
              nextCursor: moreWithin
                ? { id: stories[stories.length - 1].id }
                : cached.data.nextCursor,
              hasMore: moreWithin || Boolean(cached.data.hasMore),
              cached: true,
            };
          }
        }
      }
      const hiddenPromise = import('./socialGraphService.js')
        .then(({ getSocialGraphService }) => getSocialGraphService().getHiddenAuthorIds(userId));
      // Every discovery surface shares one warm page. Page size only slices the
      // cached page and derives its own cursor, so the Home strip, Vibe ring and
      // chat header do not each start a cold public scan.
      const maxRows = cursor ? Math.min(60, Math.max(pageSize, 20)) : Math.min(60, Math.max(pageSize, 30));
      const storiesCol = this.fs.collection(this.firestore, 'stories');
      // A plain `{ id, ...story }` cursor is not a DocumentSnapshot;
      // `startAfter(object)` treats the object as the first orderBy value and
      // breaks (or silently empties) every public "Load more". Resolve the
      // cursor document by id, then page from the real snapshot.
      const cursorId = typeof cursor === 'string' ? cursor : cursor?.id;
      let cursorSnap = null;
      if (cursorId) {
        cursorSnap = await this.fs
          .getDoc(this.fs.doc(storiesCol, cursorId))
          .catch(() => null);
        if (!cursorSnap?.exists?.()) {
          return { ...empty, cursorExpired: true };
        }
      }
      // Keep the public read to the two fields the list rule proves and one
      // order. A range on `expiresAt` needs its own index and makes the first
      // orderBy mandatory, so a missing index or a legacy Vibe without
      // `expiresAt` silently emptied discovery. Expiry is filtered below.
      const fetchPublicSnap = async () => {
        const publicUnorderedFallbackQ = this.fs.query(
          storiesCol,
          this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
          this.fs.where('isDeleted', '==', false),
          this.fs.limit(Math.max(maxRows + 1, 40))
        );
        if (hasSparkIndexHint('story_public_order')) {
          if (cursor) return null;
          const fb = await this.fs.getDocs(publicUnorderedFallbackQ).catch(() => null);
          return fb ? { docs: sortDocsByTimestampDesc(fb.docs) } : null;
        }
        const publicOrderedQ = this.fs.query(
          storiesCol,
          this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
          this.fs.where('isDeleted', '==', false),
          this.fs.orderBy('createdAt', 'desc'),
          ...(cursorSnap ? [this.fs.startAfter(cursorSnap)] : []),
          this.fs.limit(maxRows + 1)
        );
        try {
          const orderedSnap = await this.fs.getDocs(publicOrderedQ);
          if (orderedSnap && orderedSnap.docs.length > 0) return orderedSnap;
          if (cursor) return null;
          const fb = await this.fs.getDocs(publicUnorderedFallbackQ).catch(() => null);
          return fb ? { docs: sortDocsByTimestampDesc(fb.docs) } : null;
        } catch (err) {
          if (isMissingIndexError(err)) {
            markSparkIndexMissing('story_public_order');
          }
          if (cursor) return null;
          const fb = await this.fs.getDocs(publicUnorderedFallbackQ).catch(() => null);
          return fb ? { docs: sortDocsByTimestampDesc(fb.docs) } : null;
        }
      };
      const [snap, hiddenAuthors] = await Promise.all([
        fetchPublicSnap(),
        hiddenPromise,
      ]);
      const hidden = hiddenAuthors instanceof Set ? hiddenAuthors : new Set(hiddenAuthors || []);
      const docs = (snap?.docs || []).slice(0, maxRows);
      const results = docs
        .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
        .filter((story) => {
          if (!story || story.userId === userId) return false;
          if (hidden.has(story.userId)) return false;
          if (story.status === 'expired' || story.status === 'removed') return false;
          if (story.moderationStatus === 'rejected' || story.moderationStatus === 'removed') return false;
          return !this._isStoryExpired(story);
        });

      // A legacy public Vibe from a now-private account is not public. The
      // direct-read gate enforces this, but discovery must too or a stranger
      // sees the Vibe in the public rail.
      const authorIds = [...new Set(results.map((s) => s.userId).filter(Boolean))];
      let visibleResults = results;
      if (authorIds.length > 0) {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const graph = getSocialGraphService();
        const [profiles, edges] = await Promise.all([
          graph.hydrateProfiles(authorIds).catch(() => []),
          graph.getEdgeSet(userId, authorIds).catch(() => new Map()),
        ]);
        const profileById = new Map(
          (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
        );
        visibleResults = results.filter((story) => {
          const profile = profileById.get(story.userId);
          // Fail closed when the author profile could not be resolved: a
          // missing profile is not proof that the author is public.
          if (!profile) return false;
          if (profile.isPrivate !== true) return true;
          const edge = edges?.get?.(story.userId);
          return Boolean(edge?.isFollowing);
        });
      }

      const fullPage = {
        stories: visibleResults,
        nextCursor: (snap?.docs?.length || 0) > maxRows ? docs[docs.length - 1] : null,
        hasMore: (snap?.docs?.length || 0) > maxRows,
      };
      if (cacheKey) {
        const ttl = fullPage.stories.length > 0
          ? STORY_CONFIG.FEED.CACHE_TTL
          : Math.min(15000, STORY_CONFIG.FEED.CACHE_TTL);
        this.feedCache.set(cacheKey, { data: fullPage, timestamp: Date.now() }, ttl);
      }
      const stories = visibleResults.slice(0, pageSize);
      const moreWithin = visibleResults.length > pageSize;
      return {
        stories,
        nextCursor: moreWithin ? { id: stories[stories.length - 1].id } : fullPage.nextCursor,
        hasMore: moreWithin || fullPage.hasMore,
      };
    } catch (err) {
      logger.warn('[Story] public Vibe fallback unavailable', { error: err?.message });
      return empty;
    }
  }

  async _fetchPublicVibesFallback(userId, pageSize) {
    const page = await this._fetchPublicVibesPage(userId, pageSize);
    return page.stories;
  }

  async _fetchStoriesBatch(storyIds, userId) {
    if (!Array.isArray(storyIds) || storyIds.length === 0) return [];
    const uniqueIds = [...new Set(storyIds.filter(Boolean))];
    const resultsMap = new Map();
    const uncachedIds = [];
    const now = Date.now();

    for (const sid of uniqueIds) {
      const cached = this.storyCache.get(sid);
      if (cached && now - cached.timestamp < 30000) {
        this.metrics.cacheHits++;
        resultsMap.set(sid, cached.data);
      } else {
        uncachedIds.push(sid);
      }
    }

    const chunkSize = Math.min(30, STORY_CONFIG.BATCH_SIZE.STORY_FETCH || 30);
    for (let i = 0; i < uncachedIds.length; i += chunkSize) {
      const chunk = uncachedIds.slice(i, i + chunkSize);
      try {
        // The list rule admits public stories (plus the viewer's own), so the
        // batched read must constrain visibility; anything else is fetched by
        // point read below, which the `get` rule authorises per document.
        const snap = await this.fs.getDocs(
          this.fs.query(
            this.fs.collection(this.firestore, 'stories'),
            this.fs.where(this.fs.documentId(), 'in', chunk),
            this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
            // The `list` rule reads `isDeleted`, and a list query that omits a
            // field the rule reads is denied as a whole. Without this every
            // batch threw, the catch swallowed it, and each chunk degraded to
            // up to 30 point reads (each re-evaluating the privacy predicates).
            this.fs.where('isDeleted', '==', false),
            this.fs.limit(chunk.length)
          )
        );
        snap.docs.forEach((docSnap) => {
          const data = { id: docSnap.id, ...docSnap.data() };
          resultsMap.set(docSnap.id, data);
          if (data.visibility === STORY_CONFIG.VISIBILITY.PUBLIC) {
            this.storyCache.set(docSnap.id, { data, timestamp: Date.now() });
          }
        });
      } catch (error) {
        logIgnored('storyService._fetchStoriesBatch list')(error);
      }
      const missing = chunk.filter((sid) => !resultsMap.has(sid));
      if (missing.length) {
        const singleResults = await Promise.allSettled(
          missing.map((sid) => this.getStory(sid, userId))
        );
        singleResults.forEach((res) => {
          if (res.status === 'fulfilled' && res.value?.success && res.value.story) {
            resultsMap.set(res.value.story.id, res.value.story);
          }
        });
      }
    }

    const candidates = uniqueIds.map((sid) => resultsMap.get(sid)).filter(Boolean);
    const otherOwnerIds = [...new Set(
      candidates.map((s) => s.userId).filter((uid) => uid && uid !== userId)
    )];

    let edgeMap = null;
    let authorProfiles = new Map();
    if (otherOwnerIds.length > 0 && userId) {
      try {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const graph = getSocialGraphService();
        const [edges, profiles] = await Promise.all([
          graph.getEdgeSet(userId, otherOwnerIds),
          graph.hydrateProfiles(otherOwnerIds),
        ]);
        edgeMap = edges;
        authorProfiles = new Map(
          (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
        );
      } catch (edgeErr) {
        // Fail closed per story: without the edge map `_canViewStory` performs
        // its own authoritative check, so a batch failure is slower but not a
        // privacy leak.
        logger.warn('[StoryService] edge batch unavailable; falling back to per-story checks', {
          error: edgeErr?.message,
        });
        edgeMap = null;
        authorProfiles = new Map();
      }
    }

    const visibleStories = [];
    for (const story of candidates) {
      if (story.isDeleted || story.moderationStatus === 'rejected') continue;
      const prefetchedEdge = edgeMap ? edgeMap.get(story.userId) : undefined;
      const ownerProfile = authorProfiles.get(story.userId);
      // Legacy public Vibe from a now-private author: only a follower may see it.
      if (
        story.visibility === STORY_CONFIG.VISIBILITY.PUBLIC
        && ownerProfile?.isPrivate === true
        && !prefetchedEdge?.isFollowing
      ) continue;
      if (await this._canViewStory(story, userId, prefetchedEdge)) {
        visibleStories.push(story);
      }
    }
    return visibleStories;
  }

  subscribeToFeed(userId, callback) {
    const sessionUid = this._getSessionUid();
    if (!userId || !sessionUid || userId !== sessionUid) {
      return () => {};
    }
    if (this.feedListeners.has(userId)) this.feedListeners.get(userId)();
    const feedRef = this.fs.collection(this.firestore, 'users', userId, 'feeds');
    const q = this.fs.query(feedRef,
      this.fs.orderBy('createdAt', 'desc'),
      this.fs.limit(50));
    let active = true;
    let snapshotSeq = 0;
    const rawUnsub = this.fs.onSnapshot(q, async (snapshot) => {
      const seq = ++snapshotSeq;
      const hiddenAuthors = await this._getHiddenAuthors(userId);
      if (!active || seq !== snapshotSeq) return;
      const feedEntries = snapshot.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(e => !hiddenAuthors.has(e.ownerId));
      const storyIds = feedEntries.map(e => e.storyId).filter(s => s);
      const [feedStories, ownStories, peerVibes] = await Promise.all([
        this._fetchStoriesBatch(storyIds, userId),
        this.getUserStories(userId, { viewerId: userId, limit: 20 }).catch(() => []),
        this._fetchPeerAudienceVibesFallback(userId, { pageSize: 24, hiddenAuthors }).catch(() => []),
      ]);
      const mergedById = new Map();
      (ownStories || []).forEach((s) => { if (s?.id) mergedById.set(s.id, s); });
      (feedStories || []).forEach((s) => { if (s?.id && !mergedById.has(s.id)) mergedById.set(s.id, s); });
      (peerVibes || []).forEach((s) => { if (s?.id && !mergedById.has(s.id)) mergedById.set(s.id, s); });
      const stories = Array.from(mergedById.values());
      if (!active || seq !== snapshotSeq) return;
      await this._hydrateStoriesMediaUrls(stories).catch(logIgnored('storyService:hydrate-sub-media'));
      const scored = await this._applyFeedScoring(stories, userId);
      if (!active || seq !== snapshotSeq) return;
      const grouped = this._groupStoriesByUser(scored);
      const seenStatus = await this._getSeenStatus(userId, scored.map(s => s.id));
      if (!active || seq !== snapshotSeq) return;
      callback({
        success: true,
        groups: grouped.map(g => ({
          userId: g.userId,
          stories: g.stories.map(s => ({ ...s, seen: seenStatus[s.id] || false })),
        })),
      });
    }, (error) => { if (active) callback({ success: false, error: error.message }); });
    const unsubscribe = () => {
      active = false;
      rawUnsub();
    };
    this.feedListeners.set(userId, unsubscribe);
    return unsubscribe;
  }

  getCachedFeedSnapshot(userId, options = {}) {
    if (!userId) return null;
    const { limit: feedLimit = STORY_CONFIG.FEED.LIMIT, lastDocId = null } = options;
    const cacheKey = `feed_${userId}_${feedLimit}_${lastDocId || 'none'}_none`;
    const cached = this.feedCache.get(cacheKey);
    return cached?.data ? { ...cached.data, cached: true } : null;
  }

  async getStory(storyId, viewerId = null, options = {}) {
    await this.ensureInitialized();
    const currentUserId = viewerId || this._getSessionUid();
    if (!currentUserId) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    const cached = this.storyCache.get(storyId);
    if (cached && Date.now() - cached.timestamp < 30000) {
      if (
        await this._canViewStory(cached.data, currentUserId)
        && !(await this._isPrivateAuthorPublicStory(cached.data, currentUserId))
      ) {
        this.metrics.cacheHits++;
        return { success: true, story: cached.data, cached: true };
      }
      this.storyCache.delete(storyId);
    }

    const storyDoc = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId));
    if (!storyDoc.exists()) return { success: false, error: 'Story not found' };
    const story = { id: storyDoc.id, ...storyDoc.data() };

    if (!(await this._canViewStory(story, currentUserId))) {
      return { success: false, error: 'Access denied' };
    }
    if (await this._isPrivateAuthorPublicStory(story, currentUserId)) {
      return { success: false, error: 'Access denied' };
    }
    await this._hydrateStoriesMediaUrls([story]).catch(logIgnored('storyService:hydrate-single-media'));

    // Only record views when explicitly requested (viewer mount), NEVER during
    // passive feed / directory hydration reads.
    if (options.recordView === true && story.userId !== currentUserId && STORY_CONFIG.VIEW_TRACKING.ENABLED) {
      await this._recordStoryViewSharded(storyId, currentUserId);
    }

    if (story.visibility === STORY_CONFIG.VISIBILITY.PUBLIC) {
      this.storyCache.set(storyId, { data: story, timestamp: Date.now() });
    }
    return { success: true, story };
  }

  async recordVibeEngagement(storyId, eventType = 'view') {
    await this.ensureInitialized();
    const uid = this.auth.currentUser?.uid;
    if (!uid || !storyId || String(storyId).startsWith('camp_')) return { success: false };
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const res = await callFunction(FUNCTIONS.RECORD_VIBE_ENGAGEMENT, {
        vibeId: storyId,
        eventType,
      });
      return { success: true, ...(res || {}) };
    } catch (err) {
      logger.warn('[StoryService] recordVibeEngagement failed', { storyId, eventType, error: err?.message });
      return { success: false, error: err?.message };
    }
  }

  async reportStoryView(storyId, viewerId = null) {
    await this.ensureInitialized();
    const sessionUid = this._getSessionUid();
    const uid = viewerId || sessionUid;
    if (!uid || !storyId || String(storyId).startsWith('camp_')) return { success: false };
    if (sessionUid && uid !== sessionUid) return { success: false };
    try {
      await this._markStorySeen(uid, storyId);
    } catch (seenErr) {
      // The seen marker is UX state; a failure here must not prevent the
      // authoritative view/insight record from being written.
      logger.warn('[StoryService] seen marker write failed; recording view anyway', {
        storyId,
        error: seenErr?.message,
      });
    }
    try {
      const res = await this.recordVibeEngagement(storyId, 'view');
      if (res?.success) return res;
      const errCode = String(res?.error || '').toLowerCase();
      if (errCode.includes('permission-denied') || errCode.includes('no longer available') || errCode.includes('not-found')) {
        return { success: false, unavailable: true };
      }
      const storyDoc = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId)).catch(() => null);
      if (storyDoc?.exists?.() && storyDoc.data().userId !== uid && STORY_CONFIG.VIEW_TRACKING.ENABLED) {
        await this._recordStoryViewSharded(storyId, uid);
      }
      return { success: true };
    } catch (err) {
      logger.warn('[StoryService] reportStoryView failed', { storyId, error: err?.message });
      return { success: false, error: err?.message };
    }
  }

  async getStoryViewers(storyId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    // Prefer the authoritative server getVibeInsights callable, which aggregates
    // stories/{id}/views, filters hidden/blocked accounts, and returns reactions & gifts.
    try {
      const insightsRes = await this.getStoryInsights(storyId);
      if (insightsRes?.success && Array.isArray(insightsRes.viewers)) {
        const viewers = insightsRes.viewers.map((v) => ({
          userId: v.userId,
          viewedAt: v.viewedAtMs ? new Date(v.viewedAtMs) : null,
          completed: Boolean(v.completed),
          profile: {
            id: v.userId,
            uid: v.userId,
            displayName: v.displayName || null,
            username: v.username || null,
            photoURL: v.photoURL || null,
          },
        }));
        return {
          success: true,
          viewers,
          insights: insightsRes.insights,
          reactors: insightsRes.reactors || [],
          gifts: insightsRes.gifts || [],
          replies: insightsRes.replies || [],
          showReactionDetails: insightsRes.showReactionDetails !== false,
          hasMore: false,
        };
      }
    } catch (insightsErr) {
      const code = String(insightsErr?.code || '');
      if (code.includes('permission-denied') || code.includes('not-found')) {
        throw insightsErr;
      }
      logger.debug('[StoryService] getStoryInsights fallback to legacy viewers collection', {
        storyId,
        error: insightsErr?.message,
      });
    }

    const storyResult = await this.getStory(storyId, currentUser.uid);
    if (!storyResult.success) throw new Error('Story not found');
    if (storyResult.story.userId !== currentUser.uid) throw enhanceError({ code: 'permission-denied' }, 'Only owner can view viewers');

    if (!STORY_CONFIG.VIEW_TRACKING.STORE_VIEWERS) return { success: true, viewers: [], hasMore: false };

    const limitCount = options.limit || STORY_CONFIG.VIEW_TRACKING.VIEWER_LIST_LIMIT;
    const viewersRef = this.fs.collection(this.firestore, 'stories', storyId, 'viewers');
    let q = this.fs.query(viewersRef,
      this.fs.orderBy('viewedAt', 'desc'),
      this.fs.limit(limitCount));
    if (options.startAfter) q = this.fs.query(q, this.fs.startAfter(options.startAfter));
    const snap = await this.fs.getDocs(q);
    const rawViewerList = snap.docs.map(d => ({
      userId: d.id,
      viewedAt: d.data().viewedAt?.toDate?.() || d.data().viewedAt,
    }));

    let hiddenSet = new Set();
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const hidden = await getSocialGraphService().getHiddenAuthorIds(currentUser.uid);
      if (hidden instanceof Set) hiddenSet = hidden;
    } catch (e) {
      logger.warn('Story viewer hidden-author filter skipped', { storyId, error: e?.message });
    }
    const viewerList = rawViewerList.filter((v) => v.userId && !hiddenSet.has(v.userId));

    let enriched = viewerList;
    if (viewerList.length > 0) {
      try {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const userIds = [...new Set(viewerList.map((v) => v.userId).filter(Boolean))];
        const profiles = await getSocialGraphService().hydrateProfiles(userIds, { viewerId: currentUser.uid });
        const profileMap = new Map(profiles.map((p) => [p.id, p]));
        enriched = viewerList.map((v) => ({ ...v, profile: profileMap.get(v.userId) || null }));
      } catch (e) {
        logger.warn('Story viewer profile hydration failed', { storyId, error: e?.message });
      }
    }

    return {
      success: true,
      viewers: enriched,
      hasMore: rawViewerList.length === limitCount,
    };
  }

  async reactToStory(storyId, reactionType) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    await this.rateLimiter.checkLimit(currentUser.uid, 'REACT');

    const normalized = reactionType == null || reactionType === 'remove'
      ? null
      : normalizeVibeReactionKey(reactionType);
    if (reactionType != null && reactionType !== 'remove' && !normalized) {
      throw new Error('Invalid reaction');
    }

    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const actionResult = await callFunction(FUNCTIONS.REACT_TO_VIBE, {
      vibeId: storyId,
      reaction: normalized,
    });

    this.storyCache.delete(storyId);
    auditLogger.log('story.reacted', {
      userId: currentUser.uid,
      meta: { storyId, reactionType: normalized, action: actionResult?.action || 'updated' },
    });
    return { success: true, ...(actionResult || {}) };
  }

  async commentOnStory(storyId, content, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    await this.rateLimiter.checkLimit(currentUser.uid, 'COMMENT');

    const storyResult = await this.getStory(storyId, currentUser.uid);
    if (!storyResult.success) throw new Error('Story not found');
    if (!storyResult.story.allowComments) throw new Error('Comments disabled');

    const { getCommentService } = await import('./commentService.js');
    const result = await getCommentService().createComment(storyId, currentUser.uid, content, {
      ...options,
      targetType: 'story',
    });
    await this._incrementAnalyticsShard(storyId, 'comments', 1);
    return result;
  }

  async replyToStory(storyId, message, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const cleanText = String(message || '').trim();
    if (!cleanText) throw new Error('Reply text cannot be empty');

    const { callFunction, FUNCTIONS, isCallableUnavailableError } = await import('./callableService.js');
    let res = null;
    try {
      res = await callFunction(FUNCTIONS.REPLY_TO_VIBE, {
        vibeId: storyId,
        text: cleanText,
        idempotencyKey: options.idempotencyKey || createVibeIdempotencyKey(currentUser.uid),
      });
    } catch (callableErr) {
      if (!isCallableUnavailableError(callableErr)) {
        throw callableErr;
      }
      logger.warn('[StoryService] replyToVibe unavailable; attempting direct chat reply fallback', {
        storyId,
        code: callableErr?.code || null,
        error: callableErr?.message,
      });
      res = await this._replyToStoryDirectFallback(storyId, cleanText, currentUser, options);
    }

    this.storyCache.delete(storyId);
    auditLogger.log('story.replied', {
      userId: currentUser.uid,
      meta: { storyId, conversationId: res?.conversationId || null, requested: Boolean(res?.requested) },
    });
    return { success: true, ...(res || {}) };
  }

  async _replyToStoryDirectFallback(storyId, cleanText, currentUser, options = {}) {
    const storySnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId));
    if (!storySnap.exists()) {
      throw enhanceError({ code: 'not-found' }, 'This Vibe is no longer available.');
    }
    const story = { id: storySnap.id, ...storySnap.data() };
    if (story.isDeleted || story.status === 'removed' || story.moderationStatus === 'rejected') {
      throw new Error('This Vibe is no longer available.');
    }
    const creatorId = story.userId;
    if (!creatorId) throw new Error('This Vibe is no longer available.');
    if (creatorId === currentUser.uid) {
      throw new Error('You cannot reply to your own Vibe.');
    }
    if (story.allowReplies === false || story.allowComments === false || story.whoCanReply === 'nobody' || story.whoCanReply === 'private') {
      throw new Error('Replies are restricted on this Vibe.');
    }

    // Check mutual block & reply audience scope before sending anything.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const rel = await getSocialGraphService().getRelationship(currentUser.uid, creatorId).catch(() => null);
    if (rel?.isBlocked || rel?.isBlockedBy) {
      throw new Error('Replies are unavailable for this account.');
    }
    const replyPolicy = String(story.whoCanReply || 'everyone').toLowerCase();
    if (replyPolicy === 'followers' && !rel?.isFollowing) {
      throw new Error('Only followers can reply to this Vibe.');
    }
    if (replyPolicy === 'connections' && !(rel?.isFollowing && rel?.isFollowedBy)) {
      throw new Error('Only connections can reply to this Vibe.');
    }

    const { getMessagesService } = await import('./messagesService.js');
    const msgSvc = getMessagesService();
    const convOutcome = await msgSvc.startDirectConversation(creatorId, currentUser.uid);
    if (convOutcome?.status === 'blocked' || convOutcome?.status === 'disabled') {
      throw new Error('Replies are unavailable for this account.');
    }
    if (convOutcome?.status === 'request' || !convOutcome?.conversationId) {
      return {
        success: true,
        requested: true,
        vibeId: storyId,
        conversationId: null,
        message: 'Message request sent.',
      };
    }

    const conversationId = convOutcome.conversationId;
    const previewUrl =
      story.media?.coverUrl ||
      (story.type === 'image' ? story.media?.url : null) ||
      story.media?.thumbnailUrl ||
      null;
    const previewText = String(story.content || '').replace(/<[^>]*>/g, '').trim().slice(0, 120);
    const expiresAtMs = story.expiresAt?.toMillis?.() || null;

    let sendRes;
    try {
      sendRes = await msgSvc.sendMessage(
        conversationId,
        {
          type: 'text',
          content: cleanText.slice(0, 500),
          attachment: {
            type: 'vibe',
            vibeId: storyId,
            storyId,
            creatorId,
            mediaType: story.type || 'image',
            previewUrl,
            caption: previewText,
            backgroundColor: story.backgroundColor || null,
            expiresAtMs,
          },
          metadata: {
            type: 'vibe_reply',
            storyId,
            vibeId: storyId,
            creatorId,
            previewText,
          },
        },
        { idempotencyKey: options.idempotencyKey },
      );
    } catch (sendErr) {
      if (sendErr?.code === 'messaging/request-sent') {
        return {
          success: true,
          requested: true,
          vibeId: storyId,
          conversationId: null,
          message: 'Message request sent.',
        };
      }
      throw sendErr;
    }

    const messageId = sendRes?.messageId || sendRes?.message?.id || createVibeIdempotencyKey(currentUser.uid);
    // Best-effort reply log for creator insights (permitted by story_replies create rule).
    await this.fs.setDoc(this.fs.doc(this.firestore, 'story_replies', messageId), {
      id: messageId,
      storyId,
      vibeId: storyId,
      userId: currentUser.uid,
      authorId: currentUser.uid,
      toUserId: creatorId,
      conversationId,
      text: cleanText.slice(0, 500),
      createdAt: serverTimestamp(),
    }).catch((err) => {
      logger.debug('[StoryService] story_replies log write skipped', { storyId, error: err?.message });
    });

    await this._incrementAnalyticsShard(storyId, 'replies', 1);

    return {
      success: true,
      vibeId: storyId,
      messageId,
      conversationId,
      fallback: true,
    };
  }

  async deleteStory(storyId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    let serverDeleted = false;
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const res = await callFunction(FUNCTIONS.DELETE_VIBE, { storyId });
      if (res?.success) serverDeleted = true;
    } catch (callableErr) {
      const code = String(callableErr?.code || '');
      if (code.includes('permission-denied') || code.includes('not-found')) {
        throw callableErr;
      }
      logger.debug('[StoryService] deleteVibe callable fallback to client owner delete', { storyId, error: callableErr?.message });
    }

    if (!serverDeleted) {
      const storyRef = this.fs.doc(this.firestore, 'stories', storyId);
      const snap = await this.fs.getDoc(storyRef);
      if (!snap.exists()) throw new Error('Story not found');
      if (snap.data().userId !== currentUser.uid) throw enhanceError({ code: 'permission-denied' }, 'You can only delete your own stories');

      const archiveSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'archived_stories', storyId)).catch(() => null);
      const keepArchivedMedia = Boolean(archiveSnap && archiveSnap.exists());

      if (!keepArchivedMedia && snap.data().media?.path) {
        try {
          await storageService.deleteFile(snap.data().media.path);
        } catch (e) {
          logger.warn('Story media object delete failed; orphan may remain', { storyId, path: snap.data().media.path, error: e?.message });
        }
      }

      await this.fs.updateDoc(storyRef, { isDeleted: true, status: 'removed', updatedAt: serverTimestamp() });
    }

    this.storyCache.delete(storyId);
    this._invalidateFeedCache(currentUser.uid);
    removeWarmStories(currentUser.uid);
    this._notifyCrossTab('clearFeedCache', currentUser.uid);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
        detail: { action: 'deleted', storyId, userId: currentUser.uid },
      }));
    }
    this.metrics.storiesDeleted++;
    auditLogger.log('story.deleted', { userId: currentUser.uid, meta: { storyId } });
    return { success: true };
  }

  async deleteArchivedStory(storyId, userId = null) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    const targetUserId = userId || currentUser?.uid;
    if (!currentUser || currentUser.uid !== targetUserId) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only delete your own archived Vibes');
    }

    const archiveRef = this.fs.doc(this.firestore, 'archived_stories', storyId);
    const snap = await this.fs.getDoc(archiveRef);
    if (!snap.exists()) return { success: true, alreadyDeleted: true };
    const archivedData = snap.data();
    if (archivedData.userId !== currentUser.uid) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only delete your own archived Vibes');
    }

    await this.fs.deleteDoc(archiveRef);

    // Clean Storage media only if active story no longer needs it
    if (archivedData.media?.path) {
      const activeSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId)).catch(() => null);
      const activeNeedsMedia = Boolean(activeSnap && activeSnap.exists() && !activeSnap.data()?.isDeleted && !this._isStoryExpired(activeSnap.data()));
      if (!activeNeedsMedia) {
        try {
          await storageService.deleteFile(archivedData.media.path);
        } catch (e) {
          logger.warn('Archived Vibe media delete failed', { storyId, path: archivedData.media.path, error: e?.message });
        }
      }
    }

    this.archivedStoriesCache.delete(targetUserId);
    return { success: true };
  }

  async getCloseCircle(userId = null) {
    await this.ensureInitialized();
    const uid = userId || this.auth.currentUser?.uid;
    if (!uid) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const snap = await this.fs.getDocs(
      this.fs.query(
        this.fs.collection(this.firestore, 'users', uid, 'close_circle'),
        this.fs.limit(200)
      )
    );
    const memberIds = snap.docs.map((d) => d.id).filter(Boolean);
    if (memberIds.length === 0) return { success: true, memberIds: [], members: [] };
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const members = await getSocialGraphService().hydrateProfiles(memberIds, { viewerId: uid });
      return { success: true, memberIds, members };
    } catch (err) {
      logger.warn('[StoryService] Close Circle hydration failed', { error: err?.message });
      return { success: true, memberIds, members: memberIds.map((id) => ({ id, uid: id })) };
    }
  }

  async addToCloseCircle(ownerId, memberId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || currentUser.uid !== ownerId) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only manage your own Close Circle');
    }
    if (!memberId || memberId === ownerId) {
      throw new Error('Invalid Close Circle member');
    }
    await this.fs.setDoc(
      this.fs.doc(this.firestore, 'users', ownerId, 'close_circle', memberId),
      { memberId, addedAt: serverTimestamp() },
      { merge: true }
    );
    return { success: true };
  }

  async removeFromCloseCircle(ownerId, memberId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || currentUser.uid !== ownerId) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only manage your own Close Circle');
    }
    await this.fs.deleteDoc(this.fs.doc(this.firestore, 'users', ownerId, 'close_circle', memberId));
    return { success: true };
  }

  async isInCloseCircle(ownerId, memberId) {
    if (!ownerId || !memberId) return false;
    await this.ensureInitialized();
    const currentUid = this.auth?.currentUser?.uid;
    if (!currentUid || (currentUid !== ownerId && currentUid !== memberId)) {
      return false;
    }
    try {
      const snap = await this.fs.getDoc(
        this.fs.doc(this.firestore, 'users', ownerId, 'close_circle', memberId)
      );
      return snap.exists();
    } catch {
      return false;
    }
  }

  async setCloseCircle(ownerId, memberIds = []) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || currentUser.uid !== ownerId) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only manage your own Close Circle');
    }
    const existing = await this.getCloseCircle(ownerId);
    const existingSet = new Set(existing.memberIds || []);
    const targetSet = new Set((memberIds || []).filter((id) => id && id !== ownerId).slice(0, 200));

    const batch = this.fs.writeBatch(this.firestore);
    for (const id of existingSet) {
      if (!targetSet.has(id)) {
        batch.delete(this.fs.doc(this.firestore, 'users', ownerId, 'close_circle', id));
      }
    }
    for (const id of targetSet) {
      if (!existingSet.has(id)) {
        batch.set(this.fs.doc(this.firestore, 'users', ownerId, 'close_circle', id), {
          memberId: id,
          addedAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
    return { success: true, memberIds: [...targetSet] };
  }

  async cancelUpload(uploadId) {
    const active = this.activeUploads.get(uploadId);
    if (!active) return false;
    active.cancelled = true;
    try {
      active.task?.cancel?.();
    } catch (e) {
      logger.debug('[StoryService] cancelUpload task error', { error: e?.message });
    }
    if (active.path) {
      await this.deleteAbandonedMedia(active.path);
    }
    this.activeUploads.delete(uploadId);
    return true;
  }

  async deleteAbandonedMedia(storagePath) {
    if (!storagePath) return false;
    try {
      await storageService.deleteFile(storagePath);
      return true;
    } catch (err) {
      logger.debug('[StoryService] deleteAbandonedMedia skipped', { storagePath, error: err?.message });
      return false;
    }
  }

  async shareVibe(vibeId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const {
      mode = 'link',
      recipientIds = [],
      conversationIds = [],
      caption = '',
    } = options || {};

    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.SHARE_VIBE, {
      vibeId,
      mode,
      recipientIds,
      conversationIds,
      caption,
    });
    this._invalidateStoryCache(vibeId);
    return {
      success: true,
      shareUrl: buildVibeDeepLink(vibeId),
      ...(res || {}),
    };
  }

  async trackShare(storyId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) return { success: false };
    return this.shareVibe(storyId, { mode: options.mode || 'link', ...options });
  }

  async trackStoryAnalytics(storyId, eventType) {
    if (!STORY_CONFIG.ANALYTICS.ENABLED || !storyId || String(storyId).startsWith('camp_')) return;
    // Buffered + batched (spec §57/58) — no per-tap story-doc writes.
    if (eventType === 'forward') {
      this._analyticsBuffer.forwardTaps.set(storyId, (this._analyticsBuffer.forwardTaps.get(storyId) || 0) + 1);
    } else if (eventType === 'back') {
      this._analyticsBuffer.backTaps.set(storyId, (this._analyticsBuffer.backTaps.get(storyId) || 0) + 1);
    }
  }

  async reportStoryCompletion(storyId) {
    if (!STORY_CONFIG.ANALYTICS.TRACK_COMPLETION_RATE || !storyId || String(storyId).startsWith('camp_')) return;
    this._analyticsBuffer.completions.set(storyId, (this._analyticsBuffer.completions.get(storyId) || 0) + 1);
    this.recordVibeEngagement(storyId, 'completion').catch((err) => {
      logger.warn('[StoryService] completion engagement failed', { storyId, error: err?.message });
    });
  }

  async voteOnPoll(storyId, pollId, optionIndex) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const idx = Number(optionIndex);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error('Invalid poll option');
    }
    const pollRef = this.fs.doc(this.firestore, 'stories', storyId, 'polls', pollId);
    await this.fs.runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(pollRef);
      if (!snap.exists()) throw new Error('Poll not found');
      const poll = snap.data() || {};
      const hasVotedInList = Array.isArray(poll.userVotes) && poll.userVotes.includes(currentUser.uid);
      const hasVotedInChoices = Boolean(
        poll.userChoices && Object.prototype.hasOwnProperty.call(poll.userChoices, currentUser.uid)
      );
      if (hasVotedInList || hasVotedInChoices) throw new Error('Already voted');
      const existingVotes = Array.isArray(poll.votes) ? poll.votes : [];
      const optionCount = Array.isArray(poll.options) ? poll.options.length : 0;
      const targetLength = Math.max(existingVotes.length, optionCount, idx + 1);
      const newVotes = Array.from({ length: targetLength }, (_, i) => Number(existingVotes[i]) || 0);
      newVotes[idx] += 1;
      const nextUserVotes = Array.from(
        new Set([...(Array.isArray(poll.userVotes) ? poll.userVotes : []), currentUser.uid])
      );
      transaction.update(pollRef, {
        votes: newVotes,
        userVotes: nextUserVotes,
        // Record *which* option so the viewer can show the result rather than
        // just "you voted".
        [`userChoices.${currentUser.uid}`]: idx,
        updatedAt: serverTimestamp(),
      });
    });
    return { success: true };
  }

  async getPoll(storyId, pollId, viewerId = null) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const viewer = viewerId || currentUser.uid;
    try {
      const snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId, 'polls', pollId));
      if (!snap.exists()) return { success: true, poll: null, voted: null };
      const poll = snap.data();
      return {
        success: true,
        poll: { id: pollId, question: poll.question, options: poll.options || [], votes: poll.votes || [] },
        voted: poll.userChoices?.[viewer] ?? null,
      };
    } catch (err) {
      if (this._isDeniedError(err)) {
        throw enhanceError(err, 'You do not have access to this poll');
      }
      if (this._isNotFoundError(err)) {
        return { success: true, poll: null, voted: null, unavailable: true };
      }
      throw err;
    }
  }

  async getQuiz(storyId, quizId, viewerId = null) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    if (viewerId && viewerId !== currentUser.uid) {
      throw enhanceError({ code: 'permission-denied' }, 'Quiz answers are viewer-scoped');
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.GET_QUIZ, { storyId, quizId });
    const quiz = res?.quiz
      ? {
        id: res.quiz.id || quizId,
        question: res.quiz.question || '',
        options: Array.isArray(res.quiz.options) ? res.quiz.options : [],
        answers: res.quiz.answers || {},
        correctOption: res.quiz.correctOption ?? null,
      }
      : null;
    const answered = res?.quiz?.answered != null
      ? { option: Number(res.quiz.answered), isCorrect: res.quiz.isCorrect === true }
      : null;
    return { success: true, quiz, answered };
  }

  async answerQuiz(storyId, quizId, optionIndex) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.ANSWER_QUIZ, { storyId, quizId, optionIndex });
    return {
      success: true,
      reward: 0,
      isCorrect: res?.isCorrect === true,
      correctOption: Number(res?.correctOption ?? 0),
      answers: res?.answers || {},
    };
  }

  async updateCountdown(storyId, countdownId) {
    await this.ensureInitialized();
    const countdownRef = this.fs.doc(this.firestore, 'stories', storyId, 'countdowns', countdownId);
    await this.fs.updateDoc(countdownRef, { triggeredAt: serverTimestamp() });
    return { success: true };
  }

  async getEmojiSlider(storyId, sliderId, viewerId = null) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const viewer = viewerId || currentUser.uid;
    try {
      const snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId, 'emoji_sliders', sliderId));
      if (!snap.exists()) return { success: true, slider: null, voted: false };
      const slider = snap.data();
      return {
        success: true,
        slider: {
          id: sliderId,
          prompt: slider.prompt || '',
          emoji: slider.emoji || '🔥',
          sum: Number(slider.sum) || 0,
          count: Number(slider.count) || 0,
          average: Number(slider.average) || 0,
        },
        voted: Boolean(slider.userVotes?.includes(viewer)),
      };
    } catch (err) {
      if (this._isDeniedError(err)) {
        throw enhanceError(err, 'You do not have access to this emoji slider');
      }
      if (this._isNotFoundError(err)) {
        return { success: true, slider: null, voted: false, unavailable: true };
      }
      throw err;
    }
  }

  async recordEmojiSlider(storyId, sliderId, value) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const numericVal = Math.max(0, Math.min(100, Number(value) || 0));
    const sliderRef = this.fs.doc(this.firestore, 'stories', storyId, 'emoji_sliders', sliderId);
    let resultStats = { sum: 0, count: 0, average: 0 };
    await this.fs.runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(sliderRef);
      if (!snap.exists()) throw new Error('Slider not found');
      const slider = snap.data();
      if (slider.userVotes?.includes(currentUser.uid)) throw new Error('Already voted');
      const newSum = (slider.sum || 0) + numericVal;
      const newCount = (slider.count || 0) + 1;
      const newAvg = newSum / newCount;
      transaction.update(sliderRef, {
        sum: newSum,
        count: newCount,
        average: newAvg,
        userVotes: [...(slider.userVotes || []), currentUser.uid],
        updatedAt: serverTimestamp(),
      });
      resultStats = { sum: newSum, count: newCount, average: newAvg };
    });
    return { success: true, ...resultStats };
  }

  async addCollaborator(storyId, collaboratorId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const storyRef = this.fs.doc(this.firestore, 'stories', storyId);
    await this.fs.updateDoc(storyRef, {
      collaborators: this.fs.arrayUnion(collaboratorId),
      updatedAt: serverTimestamp(),
    });
    // Notify collaborator
    const notificationsMod = await import('./notificationsService.js');
    const notifications = notificationsMod.default || notificationsMod;
    await notifications.sendNotification({
      type: 'story_collaboration',
      recipientId: collaboratorId,
      senderId: currentUser.uid,
      title: 'Story collaboration invite',
      message: `${currentUser.displayName || `user ${String(currentUser.uid).slice(0, 6)}`} invited you to collaborate on a story`,
      metadata: { storyId },
    });
    return { success: true };
  }

  async removeCollaborator(storyId, collaboratorId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const storyRef = this.fs.doc(this.firestore, 'stories', storyId);
    await this.fs.updateDoc(storyRef, {
      collaborators: this.fs.arrayRemove(collaboratorId),
      updatedAt: serverTimestamp(),
    });
    return { success: true };
  }

  async getArchivedStories(userId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || currentUser.uid !== userId) throw enhanceError({ code: 'permission-denied' }, 'You can only view your own archive');

    const cacheKey = userId;
    const cached = this.archivedStoriesCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < STORY_CONFIG.CACHE.ARCHIVED_STORIES_TTL) {
      return { success: true, stories: cached.data, cached: true };
    }

    const maxItems = options.limit || 50;
    let stories = [];
    try {
      const q = this.fs.query(
        this.fs.collection(this.firestore, 'archived_stories'),
        this.fs.where('userId', '==', userId),
        this.fs.orderBy('archivedAt', 'desc'),
        this.fs.limit(maxItems)
      );
      const snap = await this.fs.getDocs(q);
      stories = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch {
      const fallbackQ = this.fs.query(
        this.fs.collection(this.firestore, 'archived_stories'),
        this.fs.where('userId', '==', userId),
        this.fs.limit(maxItems)
      );
      const snap = await this.fs.getDocs(fallbackQ);
      const toMs = (v) => (v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0)) || 0;
      stories = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => toMs(b.archivedAt || b.createdAt) - toMs(a.archivedAt || a.createdAt));
    }
    await this._hydrateStoriesMediaUrls(stories).catch(logIgnored('storyService:hydrate-archived-media'));
    this.archivedStoriesCache.set(cacheKey, { data: stories, timestamp: Date.now() });
    return { success: true, stories };
  }

  async createHighlight(userId, name, storyIds = [], options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || currentUser.uid !== userId) throw enhanceError({ code: 'permission-denied' }, 'You can only create your own highlights');

    const highlightsRef = this.fs.collection(this.firestore, 'highlights');
    const highlightId = this.fs.doc(highlightsRef).id;
    const now = serverTimestamp();

    await this.fs.setDoc(this.fs.doc(this.firestore, 'highlights', highlightId), {
      id: highlightId,
      userId,
      name,
      title: name,
      emoji: options.emoji || null,
      coverUrl: options.coverUrl || null,
      createdAt: now,
      updatedAt: now,
      storyCount: 0,
    });
    if (storyIds.length) {
      for (const sid of storyIds) await this.addToHighlight(highlightId, sid);
    }
    this.highlightsCache.delete(userId);
    return { success: true, highlightId };
  }

  async addToHighlight(highlightId, storyId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    const highlightRef = this.fs.doc(this.firestore, 'highlights', highlightId);
    const highlightSnap = await this.fs.getDoc(highlightRef);
    if (!highlightSnap.exists()) throw new Error('Highlight not found');
    const highlight = highlightSnap.data();
    if (highlight.userId !== currentUser.uid) throw enhanceError({ code: 'permission-denied' }, 'You can only add to your own highlights');

    let story = null;
    const storyResult = await this.getStory(storyId, currentUser.uid);
    if (storyResult.success) story = storyResult.story;
    else {
      const archiveSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'archived_stories', storyId));
      if (archiveSnap.exists()) story = archiveSnap.data();
      else throw new Error('Story not found or inaccessible');
    }

    const highlightStoriesRef = this.fs.collection(this.firestore, 'highlights', highlightId, 'highlightStories');
    const existingQuery = this.fs.query(highlightStoriesRef, this.fs.where('storyId', '==', storyId), this.fs.limit(1));
    const existingSnap = await this.fs.getDocs(existingQuery);
    if (!existingSnap.empty) return { success: true, alreadyAdded: true };

    await this.fs.setDoc(this.fs.doc(highlightStoriesRef, storyId), {
      storyId,
      originalStoryId: storyId,
      userId: story.userId,
      type: story.type,
      content: story.content || '',
      media: story.media || null,
      mediaEdits: story.mediaEdits || null,
      textOverlays: story.textOverlays || null,
      drawingPaths: story.drawingPaths || null,
      textStyle: story.textStyle || null,
      stickers: story.stickers || null,
      music: story.music || null,
      location: story.location || null,
      linkUrl: story.linkUrl || story.ctaUrl || null,
      ctaText: story.ctaText || null,
      ctaUrl: story.ctaUrl || null,
      duration: story.duration || null,
      backgroundColor: story.backgroundColor || '#000000',
      textColor: story.textColor || '#FFFFFF',
      font: story.font || 'display',
      createdAt: story.createdAt || serverTimestamp(),
      addedAt: serverTimestamp(),
    });
    await this.fs.updateDoc(highlightRef, {
      storyCount: increment(1),
      updatedAt: serverTimestamp(),
    });
    this.highlightsCache.delete(highlight.userId);
    return { success: true };
  }

  async removeFromHighlight(highlightId, storyId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    const highlightRef = this.fs.doc(this.firestore, 'highlights', highlightId);
    const highlightSnap = await this.fs.getDoc(highlightRef);
    if (!highlightSnap.exists()) throw new Error('Highlight not found');
    const highlight = highlightSnap.data();
    if (highlight.userId !== currentUser.uid) throw enhanceError({ code: 'permission-denied' }, 'You can only remove from your own highlights');

    const storyRef = this.fs.doc(this.firestore, 'highlights', highlightId, 'highlightStories', storyId);
    // Removing a story that was never in the highlight used to decrement anyway,
    // so `storyCount` drifted below the number of children the carousel shows.
    const storySnap = await this.fs.getDoc(storyRef);
    if (!storySnap.exists()) return { success: true, alreadyRemoved: true };
    await this.fs.deleteDoc(storyRef);
    await this.fs.updateDoc(highlightRef, {
      storyCount: increment(-1),
      updatedAt: serverTimestamp(),
    });
    this.highlightsCache.delete(highlight.userId);
    return { success: true };
  }

  async updateHighlight(userId, highlightId, updates = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || (currentUser.uid !== userId && currentUser.id !== userId)) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only edit your own highlights');
    }

    const highlightRef = this.fs.doc(this.firestore, 'highlights', highlightId);
    const highlightSnap = await this.fs.getDoc(highlightRef);
    if (!highlightSnap.exists()) throw new Error('Highlight not found');
    const data = highlightSnap.data();
    if (data.userId !== currentUser.uid && data.userId !== currentUser.id) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only edit your own highlights');
    }

    const cleanedUpdates = {
      ...updates,
      updatedAt: serverTimestamp(),
    };
    if (updates.title) cleanedUpdates.name = updates.title;
    if (updates.name) cleanedUpdates.title = updates.name;

    await this.fs.updateDoc(highlightRef, cleanedUpdates);
    this.highlightsCache.delete(userId);
    return { success: true };
  }

  async deleteHighlight(userId, highlightId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || (currentUser.uid !== userId && currentUser.id !== userId)) {
      throw enhanceError({ code: 'permission-denied' }, 'You can only delete your own highlights');
    }

    const highlightRef = this.fs.doc(this.firestore, 'highlights', highlightId);
    const highlightSnap = await this.fs.getDoc(highlightRef);
    if (highlightSnap.exists()) {
      const data = highlightSnap.data();
      if (data.userId !== currentUser.uid && data.userId !== currentUser.id) {
        throw enhanceError({ code: 'permission-denied' }, 'You can only delete your own highlights');
      }
    }

    await this.fs.deleteDoc(highlightRef);
    this.highlightsCache.delete(userId);
    return { success: true };
  }

  async reorderHighlights(orderedIds = []) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');
    const cleanIds = [...new Set((orderedIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
    if (!cleanIds.length) return { success: true, orderedIds: [] };

    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.REORDER_HIGHLIGHTS, { orderedIds: cleanIds });
    this.highlightsCache.delete(currentUser.uid);
    return { success: true, ...(res || {}) };
  }

  async getHighlights(userId, options = {}) {
    await this.ensureInitialized();

    const cacheKey = userId;
    if (!options.bypassCache) {
      const cached = this.highlightsCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < STORY_CONFIG.CACHE.HIGHLIGHTS_TTL) {
        return { success: true, highlights: cached.data, cached: true };
      }
    }

    const sortHighlights = (list) => {
      return [...list].sort((a, b) => {
        const orderA = Number.isFinite(Number(a?.sortOrder)) ? Number(a.sortOrder) : Number.MAX_SAFE_INTEGER;
        const orderB = Number.isFinite(Number(b?.sortOrder)) ? Number(b.sortOrder) : Number.MAX_SAFE_INTEGER;
        if (orderA !== orderB) return orderA - orderB;
        const tA = a?.createdAt?.toMillis?.() || new Date(a?.createdAt || 0).getTime() || 0;
        const tB = b?.createdAt?.toMillis?.() || new Date(b?.createdAt || 0).getTime() || 0;
        return tB - tA;
      });
    };

    try {
      let snap;
      if (hasSparkIndexHint('story_highlights_order')) {
        const fallbackQ = this.fs.query(
          this.fs.collection(this.firestore, 'highlights'),
          this.fs.where('userId', '==', userId),
          this.fs.limit(options.limit || 50)
        );
        snap = await this.fs.getDocs(fallbackQ);
      } else {
        try {
          const q = this.fs.query(
            this.fs.collection(this.firestore, 'highlights'),
            this.fs.where('userId', '==', userId),
            this.fs.orderBy('createdAt', 'desc'),
            this.fs.limit(options.limit || 50)
          );
          snap = await this.fs.getDocs(q);
        } catch (err) {
          if (isMissingIndexError(err)) markSparkIndexMissing('story_highlights_order');
          const fallbackQ = this.fs.query(
            this.fs.collection(this.firestore, 'highlights'),
            this.fs.where('userId', '==', userId),
            this.fs.limit(options.limit || 50)
          );
          snap = await this.fs.getDocs(fallbackQ);
        }
      }
      const highlights = sortHighlights(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      this.highlightsCache.set(cacheKey, { data: highlights, timestamp: Date.now() });
      return { success: true, highlights };
    } catch (innerErr) {
      logger.warn('[StoryService] getHighlights query note', innerErr);
      return { success: false, highlights: [], error: innerErr?.message || 'highlights-failed' };
    }
  }

  async getUserStories(userId, options = {}) {
    await this.ensureInitialized();
    try {
      const viewerUid = options.viewerId || this._getSessionUid() || null;
      const limitCount = Math.min(50, Math.max(1, Number(options.limit) || 30));
      if (viewerUid && viewerUid !== userId) {
        const hiddenPromise = import('./socialGraphService.js')
          .then(({ getSocialGraphService }) => getSocialGraphService().getHiddenAuthorIds(viewerUid));
        const feedQ = this.fs.query(
          this.fs.collection(this.firestore, 'users', viewerUid, 'feeds'),
          this.fs.where('ownerId', '==', userId),
          this.fs.limit(limitCount)
        );
        const publicFallbackQ = this.fs.query(
          this.fs.collection(this.firestore, 'stories'),
          this.fs.where('userId', '==', userId),
          this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
          this.fs.where('isDeleted', '==', false),
          this.fs.limit(limitCount)
        );
        const fetchPublicUserStories = async () => {
          if (hasSparkIndexHint('story_user_public_order')) {
            return this.fs.getDocs(publicFallbackQ);
          }
          const publicQ = this.fs.query(
            this.fs.collection(this.firestore, 'stories'),
            this.fs.where('userId', '==', userId),
            this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
            this.fs.where('isDeleted', '==', false),
            this.fs.orderBy('createdAt', 'desc'),
            this.fs.limit(limitCount)
          );
          try {
            return await this.fs.getDocs(publicQ);
          } catch (err) {
            if (isMissingIndexError(err)) markSparkIndexMissing('story_user_public_order');
            return this.fs.getDocs(publicFallbackQ);
          }
        };

        const [feedRes, publicRes, hiddenSet] = await Promise.allSettled([
          this.fs.getDocs(feedQ),
          fetchPublicUserStories(),
          hiddenPromise,
        ]);
        // Fail closed: a safety-graph read failure withholds the profile's
        // Vibes rather than rendering a blocked/muted author's stories.
        if (hiddenSet.status !== 'fulfilled' || !(hiddenSet.value instanceof Set)) return [];
        const hidden = hiddenSet.value;
        if (hidden.has(userId)) return [];

        const byId = new Map();
        if (publicRes.status === 'fulfilled' && publicRes.value) {
          publicRes.value.docs.forEach((d) => {
            byId.set(d.id, { id: d.id, ...d.data() });
          });
        }
        if (feedRes.status === 'fulfilled' && feedRes.value) {
          const feedStoryIds = feedRes.value.docs
            .map((d) => d.data()?.storyId || d.id)
            .filter((sid) => sid && !byId.has(sid));
          if (feedStoryIds.length > 0) {
            const fetched = await this._fetchStoriesBatch(feedStoryIds, viewerUid).catch(() => []);
            fetched.forEach((s) => {
              if (s?.id && !byId.has(s.id)) byId.set(s.id, s);
            });
          }
        }
        // Direct authorized audience fallback (followers / connections / close_circle / selected)
        // plus pull-model callable so friends' Vibes load reliably even if fan-out lagged
        // or the connection happened after publish.
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const pairDocId = viewerUid < userId ? `${viewerUid}_${userId}` : `${userId}_${viewerUid}`;
        const [relEdge, pairSnap, closeCircleSnap, ownerSnap] = await Promise.all([
          getSocialGraphService().getRelationship(viewerUid, userId).catch(() => null),
          this.fs.getDoc(this.fs.doc(this.firestore, 'friend_pairs', pairDocId)).catch(() => null),
          this.fs.getDoc(this.fs.doc(this.firestore, 'users', userId, 'close_circle', viewerUid)).catch(() => null),
          this.fs.getDoc(this.fs.doc(this.firestore, 'users', userId)).catch(() => null),
        ]);
        const hasFriendPair = Boolean(pairSnap?.exists?.());
        const isMutual = hasFriendPair || Boolean(relEdge?.isMutualFriend || (relEdge?.isFollowing && relEdge?.isFollower));
        const isFollowing = Boolean(relEdge?.isFollowing);
        const isInCircle = Boolean(closeCircleSnap?.exists?.());
        // A private account's public Vibe is follower-only, including legacy
        // rows created before the privacy flip.
        if (ownerSnap?.exists?.() && ownerSnap.data()?.isPrivate === true && !isFollowing) {
          return [];
        }

        const directTargetQueries = [
          this.fs.getDocs(
            this.fs.query(
              this.fs.collection(this.firestore, 'stories'),
              this.fs.where('selectedUserIds', 'array-contains', viewerUid),
              this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.SELECTED),
              this.fs.where('isDeleted', '==', false),
              this.fs.limit(20)
            )
          ).catch(() => ({ docs: [] })),
        ];
        if (isFollowing) {
          const folCap = Math.min(8, limitCount);
          const folFallbackQ = this.fs.query(
            this.fs.collection(this.firestore, 'stories'),
            this.fs.where('userId', '==', userId),
            this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.FOLLOWERS),
            this.fs.where('isDeleted', '==', false),
            this.fs.limit(folCap)
          );
          directTargetQueries.push(
            (async () => {
              if (hasSparkIndexHint('story_user_followers_order')) {
                return this.fs.getDocs(folFallbackQ).catch(() => ({ docs: [] }));
              }
              try {
                return await this.fs.getDocs(
                  this.fs.query(
                    this.fs.collection(this.firestore, 'stories'),
                    this.fs.where('userId', '==', userId),
                    this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.FOLLOWERS),
                    this.fs.where('isDeleted', '==', false),
                    this.fs.orderBy('createdAt', 'desc'),
                    this.fs.limit(folCap)
                  )
                );
              } catch (err) {
                if (isMissingIndexError(err)) markSparkIndexMissing('story_user_followers_order');
                return this.fs.getDocs(folFallbackQ).catch(() => ({ docs: [] }));
              }
            })()
          );
        }
        if (isMutual) {
          const connCap = hasFriendPair ? Math.min(8, limitCount) : Math.min(3, limitCount);
          const connFallbackQ = this.fs.query(
            this.fs.collection(this.firestore, 'stories'),
            this.fs.where('userId', '==', userId),
            this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.CONNECTIONS),
            this.fs.where('isDeleted', '==', false),
            this.fs.limit(connCap)
          );
          directTargetQueries.push(
            (async () => {
              if (hasSparkIndexHint('story_user_conn_order')) {
                return this.fs.getDocs(connFallbackQ).catch(() => ({ docs: [] }));
              }
              try {
                return await this.fs.getDocs(
                  this.fs.query(
                    this.fs.collection(this.firestore, 'stories'),
                    this.fs.where('userId', '==', userId),
                    this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.CONNECTIONS),
                    this.fs.where('isDeleted', '==', false),
                    this.fs.orderBy('createdAt', 'desc'),
                    this.fs.limit(connCap)
                  )
                );
              } catch (err) {
                if (isMissingIndexError(err)) markSparkIndexMissing('story_user_conn_order');
                return this.fs.getDocs(connFallbackQ).catch(() => ({ docs: [] }));
              }
            })()
          );
        }
        if (isInCircle) {
          const circleCap = Math.min(8, limitCount);
          const circleFallbackQ = this.fs.query(
            this.fs.collection(this.firestore, 'stories'),
            this.fs.where('userId', '==', userId),
            this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.CLOSE_CIRCLE),
            this.fs.where('isDeleted', '==', false),
            this.fs.limit(circleCap)
          );
          directTargetQueries.push(
            (async () => {
              if (hasSparkIndexHint('story_user_circle_order')) {
                return this.fs.getDocs(circleFallbackQ).catch(() => ({ docs: [] }));
              }
              try {
                return await this.fs.getDocs(
                  this.fs.query(
                    this.fs.collection(this.firestore, 'stories'),
                    this.fs.where('userId', '==', userId),
                    this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.CLOSE_CIRCLE),
                    this.fs.where('isDeleted', '==', false),
                    this.fs.orderBy('createdAt', 'desc'),
                    this.fs.limit(circleCap)
                  )
                );
              } catch (err) {
                if (isMissingIndexError(err)) markSparkIndexMissing('story_user_circle_order');
                return this.fs.getDocs(circleFallbackQ).catch(() => ({ docs: [] }));
              }
            })()
          );
        }

        const directSnaps = await Promise.all(directTargetQueries);
        directSnaps.forEach((snap) => {
          (snap?.docs || []).forEach((d) => {
            const data = { id: d.id, ...d.data() };
            if (data.userId === userId && !byId.has(data.id)) {
              byId.set(data.id, data);
            }
          });
        });

        if (byId.size === 0 || !(feedRes.status === 'fulfilled' && feedRes.value && !feedRes.value.empty)) {
          try {
            const { callFunction, FUNCTIONS } = await import('./callableService.js');
            const pullRes = await callFunction(FUNCTIONS.GET_PERSONALIZED_VIBES, {
              targetUserId: userId,
              pageSize: limitCount,
            });
            const pulled = Array.isArray(pullRes?.feed) ? pullRes.feed : [];
            pulled.forEach((s) => {
              if (s?.id && s.userId === userId && !byId.has(s.id)) {
                byId.set(s.id, s);
              }
            });
          } catch (pullErr) {
            logger.debug('[StoryService] target user pull fallback unavailable', { error: pullErr?.message });
          }
        }
        const sorted = Array.from(byId.values())
          .filter((s) => (
            s &&
            s.isDeleted !== true &&
            s.status !== 'expired' &&
            s.status !== 'removed' &&
            s.moderationStatus !== 'rejected' &&
            s.moderationStatus !== 'removed' &&
            !this._isStoryExpired(s)
          ))
          .sort((a, b) => {
            const ta = a.createdAt?.toMillis?.() ?? new Date(a.createdAt || 0).getTime();
            const tb = b.createdAt?.toMillis?.() ?? new Date(b.createdAt || 0).getTime();
            return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
          })
          .slice(0, limitCount);
        await this._hydrateStoriesMediaUrls(sorted).catch(logIgnored('storyService:hydrate-user-media'));
        const seenMap = sorted.length > 0 && viewerUid
          ? await this._getSeenStatus(viewerUid, sorted.map((s) => s.id)).catch(() => ({}))
          : {};
        return sorted.map((s) => ({ ...s, seen: Boolean(seenMap[s.id]) }));
      }

      const fetchLimit = Math.max(limitCount, 20);
      let snap;
      const ownFallbackQ = this.fs.query(
        this.fs.collection(this.firestore, 'stories'),
        this.fs.where('userId', '==', userId),
        this.fs.where('isDeleted', '==', false),
        this.fs.limit(Math.max(fetchLimit, 50))
      );
      if (hasSparkIndexHint('story_own_order')) {
        snap = await this.fs.getDocs(ownFallbackQ);
      } else {
        try {
          const orderedQ = this.fs.query(
            this.fs.collection(this.firestore, 'stories'),
            this.fs.where('userId', '==', userId),
            this.fs.where('isDeleted', '==', false),
            this.fs.orderBy('createdAt', 'desc'),
            this.fs.limit(fetchLimit)
          );
          snap = await this.fs.getDocs(orderedQ);
        } catch (err) {
          if (isMissingIndexError(err)) markSparkIndexMissing('story_own_order');
          snap = await this.fs.getDocs(ownFallbackQ);
        }
      }
      const ownSorted = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(s => (
          s &&
          s.status !== 'expired' &&
          s.status !== 'removed' &&
          s.moderationStatus !== 'rejected' &&
          s.moderationStatus !== 'removed' &&
          !this._isStoryExpired(s)
        ))
        .sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() ?? new Date(a.createdAt || 0).getTime();
          const tb = b.createdAt?.toMillis?.() ?? new Date(b.createdAt || 0).getTime();
          return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
        })
        .slice(0, limitCount);
      await this._hydrateStoriesMediaUrls(ownSorted).catch(logIgnored('storyService:hydrate-own-media'));
      const ownViewerUid = viewerUid || userId;
      const ownSeenMap = ownSorted.length > 0 && ownViewerUid
        ? await this._getSeenStatus(ownViewerUid, ownSorted.map((s) => s.id)).catch(() => ({}))
        : {};
      return ownSorted.map((s) => ({ ...s, seen: Boolean(ownSeenMap[s.id]) }));
    } catch (err) {
      logger.warn('[StoryService] getUserStories error', err);
      // A failed profile-Vibes read is not "this user has no Vibes".
      throw err;
    }
  }

  /**
   * Batched Stories Ring lookup for avatar rows (Connections, Notifications, etc.).
   * Checks cached feed groups plus targeted feed docs for the requested ids
   * without N+1 per-user reads. Returns Map<userId, { hasStory, hasUnseen, count, latestStoryId }>.
   */
  async getUserVibeRingStates(userIds, viewerId = null) {
    await this.ensureInitialized();
    const uid = viewerId || this._getSessionUid() || null;
    const requested = [...new Set((Array.isArray(userIds) ? userIds : []).filter(Boolean))];
    const ringMap = new Map();
    if (requested.length === 0 || !uid) return ringMap;

    const now = Date.now();
    const uncachedIds = [];
    for (const id of requested) {
      const perCached = this._perUserVibeRingCache.get(`${uid}:${id}`);
      if (perCached && now - perCached.ts < 20000) {
        if (perCached.entry?.hasStory) {
          ringMap.set(id, { ...perCached.entry });
        }
      } else {
        uncachedIds.push(id);
      }
    }
    if (uncachedIds.length === 0) {
      return ringMap;
    }

    const uncachedSet = new Set(uncachedIds);
    const ringCacheKey = `${uid}:${[...uncachedIds].sort().join(',')}`;
    const cachedRing = this._vibeRingCache.get(ringCacheKey);
    if (cachedRing && Date.now() - cachedRing.ts < 20000) {
      cachedRing.map.forEach((v, k) => {
        if (v?.hasStory) ringMap.set(k, { ...v });
      });
      return ringMap;
    }
    const inflightRing = this._inflightRequests.get(`ring_${ringCacheKey}`);
    if (inflightRing) {
      return inflightRing.then((m) => {
        const merged = new Map(ringMap);
        m.forEach((v, k) => merged.set(k, { ...v }));
        return merged;
      });
    }

    const resolveRings = async () => {
    const resolvedMap = new Map();
    try {
      const feedData = await this.getStoriesFeed(uid, { cacheFirst: true, limit: 30 }).catch(() => null);
      const groups = Array.isArray(feedData?.groups) ? feedData.groups : [];
      for (const g of groups) {
        if (!g?.userId || !uncachedSet.has(g.userId)) continue;
        const active = (Array.isArray(g.stories) ? g.stories : []).filter(
          (s) => s && !s.isDeleted && s.status !== 'expired' && s.status !== 'removed' && s.moderationStatus !== 'rejected' && !this._isStoryExpired(s)
        );
        if (active.length === 0) continue;
        resolvedMap.set(g.userId, {
          hasStory: true,
          hasUnseen: active.some((s) => s.seen !== true && s.viewed !== true),
          count: active.length,
          latestStoryId: active[0]?.id || null,
        });
      }

      // Check any remaining requested peers via BOTH viewer's feed fan-out entries
      // and active public Vibes so peer rings light up across Profiles, Search, and Connections.
      const remaining = uncachedIds.filter((id) => id !== uid && !resolvedMap.has(id)).slice(0, 120);
      let safetyResolved = remaining.length === 0;
      if (remaining.length > 0) {
        const feedCol = this.fs.collection(this.firestore, 'users', uid, 'feeds');
        const storiesCol = this.fs.collection(this.firestore, 'stories');
        const extraStoryIds = [];
        const publicFallbackStories = [];
        for (let i = 0; i < remaining.length; i += 30) {
          const chunk = remaining.slice(i, i + 30);
          const [feedChunkRes, publicChunkRes] = await Promise.allSettled([
            this.fs.getDocs(
              this.fs.query(feedCol, this.fs.where('ownerId', 'in', chunk), this.fs.limit(chunk.length * 3))
            ),
            this.fs.getDocs(
              this.fs.query(
                storiesCol,
                this.fs.where('userId', 'in', chunk),
                this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
                this.fs.where('isDeleted', '==', false),
                this.fs.limit(chunk.length * 2)
              )
            ),
          ]);
          if (feedChunkRes.status === 'fulfilled' && feedChunkRes.value) {
            feedChunkRes.value.docs.forEach((d) => {
              const sid = d.data()?.storyId || d.id;
              if (sid) extraStoryIds.push(sid);
            });
          }
          if (publicChunkRes.status === 'fulfilled' && publicChunkRes.value) {
            publicChunkRes.value.docs.forEach((d) => {
              const data = { id: d.id, ...d.data() };
              if (
                data.userId &&
                data.status !== 'expired' &&
                data.status !== 'removed' &&
                data.moderationStatus !== 'rejected' &&
                data.moderationStatus !== 'removed' &&
                !this._isStoryExpired(data)
              ) {
                publicFallbackStories.push(data);
              }
            });
          }
        }
        const [batchVisible, peerRingStories, hiddenAuthors] = await Promise.all([
          extraStoryIds.length > 0
            ? this._fetchStoriesBatch(extraStoryIds, uid).catch(() => [])
            : Promise.resolve([]),
          this._fetchPeerAudienceVibesFallback(uid, { targetUserIds: remaining }).catch(() => []),
          this._getHiddenAuthors(uid).catch(() => null),
        ]);
        // The public ring probe must not advertise a private author's legacy
        // public Vibe to a non-follower.
        let visiblePublicFallbackStories = publicFallbackStories;
        const publicAuthorIds = [...new Set(publicFallbackStories.map((s) => s.userId).filter(Boolean))];
        if (publicAuthorIds.length > 0) {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          const graph = getSocialGraphService();
          const [profiles, edges] = await Promise.all([
            graph.hydrateProfiles(publicAuthorIds).catch(() => []),
            graph.getEdgeSet(uid, publicAuthorIds).catch(() => new Map()),
          ]);
          const profileById = new Map(
            (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
          );
          visiblePublicFallbackStories = publicFallbackStories.filter((story) => {
            const profile = profileById.get(story.userId);
            if (!profile) return false;
            if (profile.isPrivate !== true) return true;
            return Boolean(edges?.get?.(story.userId)?.isFollowing);
          });
        }
        const combinedById = new Map();
        batchVisible.forEach((s) => {
          if (s?.id && uncachedSet.has(s.userId) && !this._isStoryExpired(s)) {
            combinedById.set(s.id, s);
          }
        });
        const hiddenSet = hiddenAuthors instanceof Set ? hiddenAuthors : null;
        safetyResolved = Boolean(hiddenSet);
        peerRingStories.forEach((s) => {
          if (s?.id && hiddenSet && !combinedById.has(s.id) && uncachedSet.has(s.userId) && !hiddenSet.has(s.userId)) {
            combinedById.set(s.id, s);
          }
        });
        visiblePublicFallbackStories.forEach((s) => {
          if (s?.id && hiddenSet && !combinedById.has(s.id) && uncachedSet.has(s.userId) && !hiddenSet.has(s.userId)) {
            combinedById.set(s.id, s);
          }
        });
        const activeVisible = Array.from(combinedById.values());
        if (activeVisible.length > 0) {
          const seenMap = await this._getSeenStatus(uid, activeVisible.map((s) => s.id)).catch(() => ({}));
          const groupedExtra = new Map();
          for (const s of activeVisible) {
            if (!groupedExtra.has(s.userId)) groupedExtra.set(s.userId, []);
            groupedExtra.get(s.userId).push({ ...s, seen: Boolean(seenMap[s.id]) });
          }
          for (const [ownerId, list] of groupedExtra.entries()) {
            resolvedMap.set(ownerId, {
              hasStory: true,
              hasUnseen: list.some((s) => s.seen !== true),
              count: list.length,
              latestStoryId: list[0]?.id || null,
            });
          }
        }
      }
      const cacheTs = Date.now();
      this._vibeRingCache.set(ringCacheKey, { map: new Map(resolvedMap), ts: cacheTs });
      while (this._vibeRingCache.size > 40) {
        this._vibeRingCache.delete(this._vibeRingCache.keys().next().value);
      }
      if (safetyResolved) {
        for (const id of uncachedIds) {
          const entry = resolvedMap.get(id) || { hasStory: false, hasUnseen: false, count: 0, latestStoryId: null };
          this._perUserVibeRingCache.set(`${uid}:${id}`, { entry, ts: cacheTs });
        }
        while (this._perUserVibeRingCache.size > 300) {
          this._perUserVibeRingCache.delete(this._perUserVibeRingCache.keys().next().value);
        }
      }
    } catch (err) {
      logger.warn('[StoryService] getUserVibeRingStates error', { error: err?.message });
    }
    return resolvedMap;
    };

    const ringPromise = resolveRings().finally(() => {
      if (this._inflightRequests.get(`ring_${ringCacheKey}`) === ringPromise) {
        this._inflightRequests.delete(`ring_${ringCacheKey}`);
      }
    });
    this._inflightRequests.set(`ring_${ringCacheKey}`, ringPromise);
    return ringPromise.then((m) => {
      const merged = new Map(ringMap);
      m.forEach((v, k) => merged.set(k, { ...v }));
      return merged;
    });
  }

  _isStoryExpired(story, now = Date.now()) {
    if (!story?.expiresAt) return false;
    const ms = story.expiresAt?.toDate
      ? story.expiresAt.toDate().getTime()
      : new Date(story.expiresAt).getTime();
    return Number.isFinite(ms) && ms <= now;
  }

  async getHighlightStories(highlightId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    const highlightRef = this.fs.doc(this.firestore, 'highlights', highlightId);
    const highlightSnap = await this.fs.getDoc(highlightRef);
    if (!highlightSnap.exists()) throw new Error('Highlight not found');
    const highlightData = highlightSnap.data();
    const ownerId = highlightData.userId;
    const isOwner = ownerId === currentUser.uid;

    let edge = null;
    if (!isOwner && ownerId) {
      try {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        edge = await getSocialGraphService().getRelationship(currentUser.uid, ownerId);
        if (edge?.isBlocking || edge?.isBlockedBy) {
          return { success: false, error: 'Unavailable', stories: [] };
        }
        const ownerSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'users', ownerId));
        if (ownerSnap.exists() && ownerSnap.data()?.isPrivate && !edge?.isFollowing) {
          return { success: false, error: 'Private account', stories: [] };
        }
      } catch (err) {
        logger.warn('[StoryService] Highlight relationship check failed; failing closed', { highlightId, error: err?.message });
        return { success: false, error: 'Access check failed', stories: [] };
      }
    }

    const q = this.fs.query(
      this.fs.collection(this.firestore, 'highlights', highlightId, 'highlightStories'),
      this.fs.orderBy('addedAt', 'desc'),
      this.fs.limit(options.limit || 50)
    );
    const snap = await this.fs.getDocs(q);
    const rawItems = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Filter deleted/rejected or visibility-restricted Vibes for non-owners
    const visibleStories = [];
    for (const item of rawItems) {
      if (item.isDeleted || item.moderationStatus === 'rejected') continue;
      if (!isOwner) {
        const sid = item.originalStoryId || item.storyId || item.id;
        try {
          const sourceSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', sid));
          if (sourceSnap.exists()) {
            const src = sourceSnap.data();
            if (src.isDeleted || src.status === 'removed' || src.moderationStatus === 'rejected') continue;
            const vis = src.visibility || item.visibility || STORY_CONFIG.VISIBILITY.PUBLIC;
            if (vis === STORY_CONFIG.VISIBILITY.PRIVATE) continue;
            if (vis === STORY_CONFIG.VISIBILITY.SELECTED && !(Array.isArray(src.selectedUserIds) && src.selectedUserIds.includes(currentUser.uid))) continue;
            if (vis === STORY_CONFIG.VISIBILITY.CLOSE_CIRCLE) {
              const ccSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'users', ownerId, 'close_circle', currentUser.uid)).catch(() => null);
              if (!ccSnap?.exists?.()) continue;
            }
            if (vis === STORY_CONFIG.VISIBILITY.FOLLOWERS && !edge?.isFollowing) continue;
            if (vis === STORY_CONFIG.VISIBILITY.CONNECTIONS && !(edge?.isMutualFriend || (edge?.isFollowing && edge?.isFollower))) continue;
          }
        } catch (err) {
          logger.debug('[StoryService] Highlight item check failed', { sid, error: err?.message });
          continue;
        }
      }
      visibleStories.push(item);
    }

    return { success: true, stories: visibleStories };
  }

  async getStoryInsights(storyId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw enhanceError({ code: 'unauthenticated' }, 'Auth required');

    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const res = await callFunction(FUNCTIONS.GET_VIBE_INSIGHTS, { vibeId: storyId });
      const rawStats = res?.stats || res?.insights || null;
      if (res?.success && rawStats) {
        return {
          success: true,
          insights: {
            ...rawStats,
            reactions: rawStats.reactionBreakdown || rawStats.reactions || {},
            comments: unknownNumber(rawStats.comments),
            backTaps: unknownNumber(rawStats.backTaps),
          },
          viewers: Array.isArray(res.viewers) ? res.viewers : [],
          reactors: Array.isArray(res.reactors) ? res.reactors : [],
          gifts: Array.isArray(res.gifts) ? res.gifts : [],
          replies: Array.isArray(res.replies) ? res.replies : [],
          showReactionDetails: res.showReactionDetails !== false,
        };
      }
    } catch (err) {
      const code = String(err?.code || '');
      if (code.includes('permission-denied') || code.includes('not-found')) {
        throw err;
      }
      logger.warn('[StoryService] getVibeInsights callable fallback to read-only stats', { storyId, error: err?.message });
    }

    let story = null;
    const storyResult = await this.getStory(storyId, currentUser.uid).catch(() => null);
    if (storyResult?.success && storyResult.story?.userId === currentUser.uid) {
      story = storyResult.story;
    } else {
      const archiveSnap = await this.fs
        .getDoc(this.fs.doc(this.firestore, 'archived_stories', storyId))
        .catch(() => null);
      if (archiveSnap?.exists?.() && archiveSnap.data()?.userId === currentUser.uid) {
        story = { id: archiveSnap.id, ...archiveSnap.data() };
      }
    }
    if (!story) throw new Error('Not allowed');
    const [realViews, reactionCounts] = await Promise.all([
      this._getShardedViewCount(storyId),
      this._getShardedReactionCounts(storyId)
    ]);
    return {
      success: true,
      insights: {
        views: realViews,
        reactions: reactionCounts,
        comments: unknownNumber(story.stats?.comments),
        shares: unknownNumber(story.stats?.shares),
        replies: unknownNumber(story.stats?.replies),
        completionRate: unknownNumber(story.stats?.completionRate),
        forwardTaps: unknownNumber(story.stats?.forwardTaps),
        backTaps: unknownNumber(story.stats?.backTaps),
        createdAt: story.createdAt,
        expiresAt: story.expiresAt,
        type: story.type,
      }
    };
  }

  async reportStory(storyId, reason, details = '') {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.REPORT_STORY, {
      targetId: storyId,
      storyId,
      reason,
      details,
    });
    return { success: true, ...(res || {}) };
  }

  async reportVibeReply(replyId, reason, details = '') {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.REPORT_VIBE_REPLY, {
      targetId: replyId,
      replyId,
      reason,
      details,
    });
    return { success: true, ...(res || {}) };
  }

  async getStoryByIdForDeepLink(storyId, viewerId = null) {
    await this.ensureInitialized();
    const currentUserId = viewerId || this._getSessionUid();
    if (!currentUserId) return { success: false, story: null, unavailableReason: 'unauthenticated' };
    try {
      const snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId));
      if (!snap.exists()) return { success: false, story: null, unavailableReason: 'not_found' };
      const story = { id: snap.id, ...snap.data() };
      if (story.isDeleted || story.status === 'removed' || story.moderationStatus === 'rejected') {
        return { success: false, story: null, unavailableReason: 'deleted' };
      }
      if (this._isStoryExpired(story)) {
        return { success: false, story: null, unavailableReason: 'expired' };
      }
      const allowed = await this._canViewStory(story, currentUserId);
      if (!allowed || await this._isPrivateAuthorPublicStory(story, currentUserId)) {
        return { success: false, story: null, unavailableReason: 'restricted' };
      }
      return { success: true, story, unavailableReason: null };
    } catch (err) {
      const msg = String(err?.code || err?.message || '').toLowerCase();
      if (msg.includes('permission') || msg.includes('denied')) {
        return { success: false, story: null, unavailableReason: 'restricted' };
      }
      return { success: false, story: null, unavailableReason: 'not_found' };
    }
  }

  subscribeToInsights(storyId, callback) {
    const storyRef = this.fs.doc(this.firestore, 'stories', storyId);
    return this.fs.onSnapshot(storyRef, async (snap) => {
      if (!snap.exists()) return callback(null);
      const story = snap.data();
      const [views, reactions] = await Promise.all([
        this._getShardedViewCount(storyId),
        this._getShardedReactionCounts(storyId)
      ]);
      callback({
        views,
        reactions,
        comments: unknownNumber(story.stats?.comments),
        shares: unknownNumber(story.stats?.shares),
        replies: unknownNumber(story.stats?.replies),
        completionRate: unknownNumber(story.stats?.completionRate),
        forwardTaps: unknownNumber(story.stats?.forwardTaps),
        backTaps: unknownNumber(story.stats?.backTaps),
      });
    }, (err) => logger.warn('[storyService] subscription error', err));
  }

  async searchStories({ query, location, music, hashtag, limit = 20 } = {}) {
    await this.ensureInitialized();
    const storiesRef = this.fs.collection(this.firestore, 'stories');
    const conditions = [
      this.fs.where('isDeleted', '==', false),
      this.fs.where('visibility', '==', 'public'),
    ];
    if (hashtag) {
      const cleanTag = String(hashtag).trim().replace(/^#/, '').toLowerCase();
      if (cleanTag) conditions.push(this.fs.where('hashtags', 'array-contains', `#${cleanTag}`));
    }
    if (location) conditions.push(this.fs.where('location', '==', location));
    if (music) conditions.push(this.fs.where('music.id', '==', music));

    const hiddenAuthors = await this._getHiddenAuthors(this.auth?.currentUser?.uid);
    let docs = [];
    if (query) {
      // Firestore only supports one range per query; search on content prefix
      const q = this.fs.query(storiesRef, ...conditions, this.fs.where('content', '>=', query), this.fs.where('content', '<=', query + '\uf8ff'), this.fs.limit(limit));
      const snap = await this.fs.getDocs(q);
      docs = snap.docs;
    } else {
      const snap = await this.fs.getDocs(
        this.fs.query(storiesRef, ...conditions, this.fs.orderBy('createdAt', 'desc'), this.fs.limit(limit))
      );
      docs = snap.docs;
    }

    let stories = docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => (
        !hiddenAuthors.has(s.userId || s.ownerId) &&
        s.moderationStatus !== 'rejected' &&
        s.moderationStatus !== 'removed' &&
        !this._isStoryExpired(s)
      ));
    // A legacy public Vibe from a now-private account is follower-only.
    const authorIds = [...new Set(stories.map((s) => s.userId || s.ownerId).filter(Boolean))];
    const viewerId = this.auth?.currentUser?.uid || null;
    if (viewerId && authorIds.length > 0) {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const graph = getSocialGraphService();
      const [profiles, edges] = await Promise.all([
        graph.hydrateProfiles(authorIds).catch(() => []),
        graph.getEdgeSet(viewerId, authorIds).catch(() => new Map()),
      ]);
      const profileById = new Map(
        (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
      );
      stories = stories.filter((story) => {
        const authorId = story.userId || story.ownerId;
        if (!authorId || authorId === viewerId) return true;
        const profile = profileById.get(authorId);
        if (!profile || profile.isPrivate !== true) return true;
        return Boolean(edges?.get?.(authorId)?.isFollowing);
      });
    }
    return { success: true, stories };
  }


  //  PRIVATE HELPERS (all fixed)

  /**
 * feed scoring (spec §37/38/39/91):
   *  - recency (decay by age)
   *  - engagement QUALITY (reactions/comments/shares/replies, capped)
   *  - affinity = viewer follows the creator (was configured but never computed)
   *  - freshness = time remaining until expiry (gentle — never dominates)
   *  - diversity = per-creator cap so one creator cannot flood discovery
   * Deterministic (no randomness) so the feed is stable across devices.
   */
  async _applyFeedScoring(stories, userId) {
    const now = Date.now();
    const followMap = new Map();

    // Batch-check follow relationships via socialGraphService (no N+1 getDoc loop)
    const creatorIds = [...new Set(stories.map((s) => s.userId).filter(Boolean))];
    const missingIds = [];
    for (const cid of creatorIds) {
      if (cid === userId) { followMap.set(cid, true); continue; }
      if (this.followedUsersCache.has(cid)) {
        followMap.set(cid, this.followedUsersCache.get(cid));
      } else {
        missingIds.push(cid);
      }
    }
    if (missingIds.length > 0 && userId) {
      try {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const edgeMap = await getSocialGraphService().getEdgeSet(userId, missingIds, { include: ['follow'] });
        for (const cid of missingIds) {
          const follows = Boolean(edgeMap.get(cid)?.isFollowing);
          this.followedUsersCache.set(cid, follows);
          followMap.set(cid, follows);
        }
      } catch {
        for (const cid of missingIds) followMap.set(cid, false);
      }
    }

    const EXPIRY_MS = STORY_CONFIG.EXPIRY_HOURS * 3600000;
    const toMs = (val) => {
      if (!val) return 0;
      if (typeof val?.toDate === 'function') return val.toDate().getTime();
      if (typeof val === 'object' && typeof val.seconds === 'number') return val.seconds * 1000;
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      const ms = new Date(val).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    const scored = stories.map((s) => {
      const createdAtMs = toMs(s.createdAt) || Number(s.createdAtMs || 0);
      const ageHours = createdAtMs ? (now - createdAtMs) / 3600000 : 24;
      const recency = Math.exp(-ageHours / 2);

      const stats = s.stats || {};
      const totalEngagement = Object.values(stats.reactions || {}).reduce((a, b) => a + b, 0) +
        (stats.comments || 0) * 2 + (stats.shares || 0) * 3 + (stats.replies || 0) * 2;
      const engagement = Math.min(totalEngagement, 100) / 100;

      // Affinity: following the creator is the strongest relationship signal.
      const affinity = followMap.get(s.userId) ? 1 : 0.1;

      // Freshness: remaining time fraction (spec §39) — gentle 0.8–1.2 band.
      let remainingFactor = 1;
      const expMs = toMs(s.expiresAt) || Number(s.expiresAtMs || 0);
      if (expMs > 0) {
        const remainingMs = expMs - now;
        if (remainingMs > 0) {
          const fraction = Math.min(1, remainingMs / EXPIRY_MS);
          remainingFactor = 0.8 + 0.4 * fraction;
        } else {
          remainingFactor = 0; // expired — will be filtered by rules anyway
        }
      }

      const w = STORY_CONFIG.FEED.SCORE_WEIGHTS;
      const score = (recency * w.recency + engagement * w.engagement + affinity * w.affinity) * remainingFactor;
      return { ...s, _score: score };
    });

    scored.sort((a, b) => b._score - a._score);

    // DIVERSITY (spec §38): cap stories per creator in discovery so one
    // creator cannot flood the feed; their other Vibes live in their own
    // sequence inside the dedicated viewer.
    const perCreatorCap = STORY_CONFIG.FEED.MAX_STORIES_PER_CREATOR || 4;
    const seen = new Map();
    const diverse = scored.filter((s) => {
      const c = (seen.get(s.userId) || 0) + 1;
      if (c > perCreatorCap) return false;
      seen.set(s.userId, c);
      return true;
    });

    return diverse;
  }

  async _recordStoryViewSharded(storyId, viewerId) {
    const shardId = Math.floor(Math.random() * STORY_CONFIG.SHARDED_COUNTERS.VIEW_SHARDS);
    const shardRef = this.fs.doc(this.firestore, 'stories', storyId, 'view_shards', `shard_${shardId}`);
    const viewerDocRef = this.fs.doc(this.firestore, 'stories', storyId, 'viewers', viewerId);

    // Idempotency comes from the viewer doc, so the counter write needs no
    // read-modify-write: a transaction on one of ten shard docs made every
    // concurrent open contend, abort and retry on the hottest document in the
    // system. `increment` is a blind write, and create() fails if the viewer
    // doc already exists (the existing guard).
    const claim = await this.fs.runTransaction(this.firestore, async (tx) => {
      const existingView = await tx.get(viewerDocRef);
      if (existingView.exists()) return false;
      tx.set(viewerDocRef, { userId: viewerId, viewedAt: this.fs.serverTimestamp() });
      return true;
    });
    if (claim !== false) {
      // `setDoc(..., {merge:true})` with `increment` works on an absent shard
      // (treated as 0) and on an existing one, in one blind write.
      await this.fs.setDoc(shardRef, { count: this.fs.increment(1), updatedAt: this.fs.serverTimestamp() }, { merge: true });
    }
    await this._markStorySeen(viewerId, storyId);
    this.metrics.storiesViewed++;
  }

  async _getShardedViewCount(storyId) {
    const shardsSnap = await this.fs.getDocs(
      this.fs.query(
        this.fs.collection(this.firestore, 'stories', storyId, 'view_shards'),
        this.fs.limit(STORY_CONFIG.SHARDED_COUNTERS.VIEW_SHARDS)
      )
    );
    let total = 0;
    shardsSnap.docs.forEach(d => total += d.data().count || 0);
    return total;
  }

  /**
   * Reaction totals per type, read from the document the `reactToVibe` callable
   * actually writes (`stories/{id}.stats.reactionBreakdown`). This used to sum a
   * `reaction_shards` subcollection that had no writer at all, so every insight
   * reported 0 reactions for Vibes that had hundreds.
   */
  _getReactionCountsFromStats(stats) {
    const counts = {};
    STORY_CONFIG.REACTION_TYPES.forEach((r) => { counts[r] = 0; });
    const raw = stats?.reactionBreakdown || stats?.reactions || {};
    Object.entries(raw).forEach(([key, value]) => {
      const normalized = normalizeVibeReactionKey(key) || key;
      counts[normalized] = (counts[normalized] || 0) + Math.max(0, Number(value) || 0);
    });
    return counts;
  }

  async _getShardedReactionCounts(storyId) {
    const snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'stories', storyId));
    return this._getReactionCountsFromStats(snap.exists() ? snap.data().stats : null);
  }

  async _getSeenStatus(userId, storyIds) {
    if (!storyIds.length) return {};
    const seen = {};
    const chunks = [];
    for (let i = 0; i < storyIds.length; i += STORY_CONFIG.BATCH_SIZE.SEEN_STORIES) {
      chunks.push(storyIds.slice(i, i + STORY_CONFIG.BATCH_SIZE.SEEN_STORIES));
    }
    await Promise.all(
      chunks.map(async (chunk) => {
        try {
          const snap = await this.fs.getDocs(
            this.fs.query(
              this.fs.collection(this.firestore, 'users', userId, 'storySeen'),
              this.fs.where('storyId', 'in', chunk),
              this.fs.limit(STORY_CONFIG.BATCH_SIZE.SEEN_STORIES)
            )
          );
          snap.docs.forEach(d => { seen[d.data().storyId] = true; });
        } catch (err) {
          // Seen state is presentation only. A denied/failed chunk must not take
          // down the whole Vibe feed; those stories stay unseen until the next
          // refresh, which is safer than an empty strip.
          logger.warn('[StoryService] seen-status chunk unavailable', {
            chunkSize: chunk.length,
            error: err?.message,
          });
        }
      })
    );
    return seen;
  }

  async _markStorySeen(userId, storyId) {
    await this.fs.setDoc(
      this.fs.doc(this.firestore, 'users', userId, 'storySeen', storyId),
      { storyId, viewedAt: serverTimestamp() },
      { merge: true }
    );
    // The cached feed embeds `seen`; without invalidation the ring stays
    // unread after the viewer returns to the strip.
    this._invalidateFeedCache(userId);
    removeWarmStories(userId);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arvdoul:vibes_viewed', {
        detail: { userId, storyId },
      }));
    }
  }

  _groupStoriesByUser(stories) {
    const groups = new Map();
    for (const story of stories) {
      if (!groups.has(story.userId)) groups.set(story.userId, { userId: story.userId, stories: [] });
      groups.get(story.userId).stories.push(story);
    }
    const toMs = (s) => {
      if (!s) return 0;
      const c = s.createdAt;
      if (typeof c?.toDate === 'function') return c.toDate().getTime();
      if (c && typeof c.seconds === 'number') return c.seconds * 1000;
      if (typeof s.createdAtMs === 'number') return s.createdAtMs;
      const ms = new Date(c || 0).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    return Array.from(groups.values()).sort((a, b) => toMs(b.stories[0]) - toMs(a.stories[0]));
  }

  preloadStories(stories) {
    if (typeof document === 'undefined' || !Array.isArray(stories) || stories.length === 0) return;
    if (!this._preloadedMediaUrls) this._preloadedMediaUrls = new Set();
    const toPreload = stories.slice(0, STORY_CONFIG.FEED.PRELOAD_COUNT);
    toPreload.forEach(story => {
      const url = story?.media?.url;
      if (!url || this._preloadedMediaUrls.has(url)) return;
      if (this._preloadedMediaUrls.size >= 24) return;
      const existing = document.head.querySelector(`link[rel="preload"][href="${CSS.escape ? CSS.escape(url) : url.replace(/"/g, '\\"')}"]`);
      if (existing) {
        this._preloadedMediaUrls.add(url);
        return;
      }
      this._preloadedMediaUrls.add(url);
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = story.type === 'image' ? 'image' : 'video';
      link.href = url;
      document.head.appendChild(link);
    });
  }

  async _fetchSponsoredStoryPool() {
    const now = Date.now();
    if (this.sponsoredStoriesCache.stories.length && now - this.sponsoredStoriesCache.lastFetched < STORY_CONFIG.CACHE.SPONSORED_STORIES_REFRESH_MS) {
      return this.sponsoredStoriesCache.stories;
    }
    const merged = [];
    const seenIds = new Set();

    try {
      const { advertisingService } = await import('./advertisingService.js');
      let campRes = await advertisingService.getEligibleFeedAds('stories', 4).catch(() => null);
      let campaigns = Array.isArray(campRes?.ads) ? campRes.ads : [];
      if (campaigns.length === 0) {
        campRes = await advertisingService.getEligibleFeedAds('home', 3).catch(() => null);
        campaigns = Array.isArray(campRes?.ads) ? campRes.ads : [];
      }
      campaigns.forEach((camp) => {
        if (!camp) return;
        const cid = camp.campaignId || camp.id;
        if (!cid) return;
        const id = `camp_${cid}`;
        if (seenIds.has(id)) return;
        seenIds.add(id);
        const mediaUrl = camp.mediaUrl || camp.media?.url || camp.imageUrl || camp.thumbnailUrl || '';
        const ctaUrl = camp.clickUrl || camp.destinationUrl || camp.link || camp.url || (camp.sourcePostId ? `/post/${camp.sourcePostId}` : '');
        const brandName = camp.brandName || camp.advertiserName || camp.title || 'Sponsored Partner';
        merged.push({
          id,
          campaignId: cid,
          advertiserId: camp.advertiserId || camp.userId || null,
          userId: camp.advertiserId || camp.userId || `sponsor_${cid}`,
          authorName: brandName,
          authorPhoto: camp.brandAvatar || camp.advertiserAvatar || camp.logoUrl || '',
          isSponsored: true,
          isAd: true,
          visibility: STORY_CONFIG.VISIBILITY.PUBLIC,
          type: camp.mediaType === 'video' ? 'video' : mediaUrl ? 'image' : 'text',
          content: camp.headline || camp.body || camp.title || brandName,
          media: mediaUrl ? { url: mediaUrl, type: camp.mediaType === 'video' ? 'video' : 'image' } : null,
          ctaText: camp.ctaText || camp.ctaLabel || 'Learn More',
          ctaUrl,
          backgroundColor: 'var(--arv-surface-inset)',
          textColor: '#FFFFFF',
          duration: 6,
          targeting: camp.targeting || null,
          allowReactions: false,
          allowComments: false,
          allowReplies: false,
          allowGifts: false,
          whoCanReact: 'nobody',
          whoCanReply: 'nobody',
          whoCanShare: 'everyone',
          whoCanSendGifts: 'nobody',
          createdAt: camp.createdAt || new Date(),
          expiresAt: new Date(now + 24 * 60 * 60 * 1000),
        });
      });
    } catch (err) {
      logger.warn('[Story] advertiser campaign pool unavailable; falling back to sponsored stories', { error: err?.message });
    }

    try {
      const snap = await this.fs.getDocs(
        this.fs.query(
          this.fs.collection(this.firestore, 'stories'),
          this.fs.where('visibility', '==', STORY_CONFIG.VISIBILITY.PUBLIC),
          this.fs.where('isDeleted', '==', false),
          this.fs.where('isSponsored', '==', true),
          this.fs.where('moderationStatus', '==', 'approved'),
          this.fs.limit(STORY_CONFIG.CACHE.SPONSORED_STORIES_POOL_SIZE)
        )
      );
      snap.docs
        .map(d => ({ id: d.id, ...d.data(), isAd: true, isSponsored: true }))
        .filter((s) => !this._isStoryExpired(s))
        .forEach((s) => {
          if (!seenIds.has(s.id)) {
            seenIds.add(s.id);
            merged.push(s);
          }
        });
    } catch (err) {
      logger.warn('[Story] sponsored story pool unavailable; continuing organic feed', { error: err?.message });
    }

    this.sponsoredStoriesCache = { stories: merged, lastFetched: now };
    return merged;
  }

  async _insertSponsoredStories(stories, userId) {
    let sponsoredPool = [];
    try {
      sponsoredPool = await this._fetchSponsoredStoryPool();
    } catch (err) {
      logger.warn('[Story] sponsored insertion skipped', { error: err?.message });
      return stories;
    }
    if (sponsoredPool.length === 0) return stories;

    let hiddenAdIds = new Set();
    try {
      if (typeof localStorage !== 'undefined') {
        hiddenAdIds = new Set(JSON.parse(localStorage.getItem(`arvdoul_hidden_ads_${userId || 'anon'}`) || '[]'));
      }
    } catch {
      hiddenAdIds = new Set();
    }

    let targetingProfile = {};
    try {
      const userService = await import('./userService.js');
      targetingProfile = await userService.getUserProfile(userId).catch(() => ({}));
    } catch (e) {
      // Targeting profile unavailable — ads fall back to untargeted.
      logger.warn('Story ad targeting profile unavailable', { userId, error: e?.message });
    }

    const targetedAds = sponsoredPool.filter(ad => {
      if (hiddenAdIds.has(ad.id) || (ad.campaignId && hiddenAdIds.has(ad.campaignId))) return false;
      if (!ad.targeting) return true;
      for (const field of STORY_CONFIG.ADS.TARGETING_FIELDS) {
        if (ad.targeting[field] && targetingProfile[field] !== ad.targeting[field]) return false;
      }
      return true;
    });
    if (targetedAds.length === 0) return stories;

    // Preserve natural cadence without spamming; impressions fire when actually
    // opened in the viewer (StoriesScreen) rather than during passive feed load.
    const result = [];
    const interval = Math.max(2, Number(STORY_CONFIG.FEED.AD_INTERVAL) || 4);
    let storyIdx = 0;
    let adIdx = 0;
    let inserted = false;
    for (const story of stories) {
      result.push(story);
      storyIdx++;
      if (storyIdx % interval === 0 && adIdx < targetedAds.length) {
        const ad = targetedAds[adIdx % targetedAds.length];
        result.push({ ...ad, isAd: true, isSponsored: true });
        adIdx++;
        inserted = true;
      }
    }
    if (!inserted && stories.length >= 2) {
      result.push({ ...targetedAds[0], isAd: true, isSponsored: true });
    }
    return result;
  }

  _moderateContent(data) {
    if (!data.content) return { passed: true };
    const lower = data.content.toLowerCase();
    for (const word of STORY_CONFIG.MODERATION.PROFANITY_LIST) {
      if (lower.includes(word)) return { passed: false, reason: 'profanity' };
    }
    const hashtags = (data.content.match(/#\w+/g) || []).map(t => t.toLowerCase());
    for (const tag of hashtags) {
      if (STORY_CONFIG.MODERATION.BLOCKED_HASHTAGS.includes(tag)) return { passed: false, reason: 'blocked hashtag' };
    }
    return { passed: true };
  }

  async _hydrateStoriesMediaUrls(stories = []) {
    if (!Array.isArray(stories) || stories.length === 0) return stories;
    const targets = [];
    for (const story of stories) {
      if (!story || typeof story !== 'object') continue;
      const primaryUrl = story.media?.url || story.mediaUrl || '';
      const primaryPath = story.media?.path || (primaryUrl ? extractSupabaseStoragePath(primaryUrl) : null);
      if (
        primaryPath &&
        (!primaryUrl || String(primaryUrl).startsWith('supabase://') || isSignedUrlExpiringSoon(primaryUrl))
      ) {
        targets.push({ story, field: 'media', candidate: primaryPath });
      }
      const thumbUrl = story.media?.thumbnailUrl || story.thumbnailUrl || '';
      const thumbPath = thumbUrl ? extractSupabaseStoragePath(thumbUrl) : null;
      if (
        thumbPath &&
        (String(thumbUrl).startsWith('supabase://') || isSignedUrlExpiringSoon(thumbUrl))
      ) {
        targets.push({ story, field: 'thumb', candidate: thumbPath });
      }
    }
    if (targets.length === 0) return stories;

    const resolved = await resolveMediaUrls(targets.map((t) => t.candidate), { expiresIn: 1800 }).catch(() => []);
    targets.forEach((target, idx) => {
      const freshUrl = resolved[idx];
      if (!freshUrl) return;
      if (target.field === 'media') {
        target.story.media = { ...(target.story.media || {}), url: freshUrl };
        if (target.story.mediaUrl !== undefined) target.story.mediaUrl = freshUrl;
      } else {
        if (target.story.media && target.story.media.thumbnailUrl !== undefined) {
          target.story.media = { ...target.story.media, thumbnailUrl: freshUrl };
        }
        target.story.thumbnailUrl = freshUrl;
      }
    });
    return stories;
  }

  async _uploadStoryMedia(file, userId, type, onProgress, uploadOptions = {}) {
    const maxSize = type === 'image' ? STORY_CONFIG.MAX_IMAGE_SIZE_MB * 1024 * 1024
                  : type === 'video' ? STORY_CONFIG.MAX_VIDEO_SIZE_MB * 1024 * 1024
                  : STORY_CONFIG.MAX_AUDIO_SIZE_MB * 1024 * 1024;
    if (file.size > maxSize) throw new Error(`File too large.`);
    const { inferVibeMediaKindAndMime } = await import('../config/vibeContracts.js');
    const inferred = inferVibeMediaKindAndMime(file, type === 'audio' ? 'audio' : type === 'video' ? 'video' : 'image');
    const resolvedContentType = inferred.mime || (
      type === 'audio' ? 'audio/webm' : type === 'video' ? 'video/mp4' : 'image/jpeg'
    );
    const ext = (file.name && file.name.includes('.') ? file.name.split('.').pop() : null) ||
      (resolvedContentType.split('/')[1]?.split(';')[0] || 'bin');
    const stampName = `${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
    const vis = uploadOptions.visibility || STORY_CONFIG.VISIBILITY.PUBLIC;
    const storyId = uploadOptions.storyId;
    if (!storyId) throw new Error('A story id is required before uploading story media.');
    const path = vis === STORY_CONFIG.VISIBILITY.PRIVATE
      ? `stories/${userId}/private/${storyId}/${stampName}`
      : `stories/${userId}/audience/${storyId}/${stampName}`;

    const uploadId = uploadOptions.uploadId || stampName;
    const controller = new AbortController();
    const handle = {
      task: { cancel: () => controller.abort() },
      path,
      cancelled: false,
      cancel: () => this.cancelUpload(uploadId),
    };
    this.activeUploads.set(uploadId, handle);
    try { uploadOptions.onUploadHandle?.(handle); } catch (e) { logger.debug('[Vibes] onUploadHandle failed', { error: e?.message }); }

    const abortHandler = () => { this.cancelUpload(uploadId); };
    if (uploadOptions.abortSignal) {
      if (uploadOptions.abortSignal.aborted) {
        await this.cancelUpload(uploadId);
        throw enhanceError({ code: 'cancelled' }, 'Upload cancelled');
      }
      uploadOptions.abortSignal.addEventListener('abort', abortHandler, { once: true });
    }

    try {
      const uploaded = await storageService.uploadFileWithProgress(file, path, {
        userId,
        maxSize,
        visibility: vis,
        compressImages: uploadOptions.compressImages,
        contentType: resolvedContentType,
        metadata: { userId, storyType: type, visibility: vis },
        signal: controller.signal,
        onProgress: (p) => {
          const pct = typeof p === 'number' ? p : Math.round(p?.progress ?? p?.percent ?? 0);
          onProgress?.(Math.min(100, Math.max(0, pct)), p);
        },
      });
      if (handle.cancelled) {
        await this.deleteAbandonedMedia(path);
        throw enhanceError({ code: 'cancelled' }, 'Upload cancelled');
      }
      return {
        url: uploaded.downloadURL,
        path: uploaded.path || path,
        size: file.size,
        type: resolvedContentType,
        name: file.name,
      };
    } catch (error) {
      if (handle.cancelled || error?.code === 'storage/canceled' || error?.name === 'AbortError') {
        throw enhanceError(error, 'Upload cancelled');
      }
      throw enhanceError(error, error?.message || 'Upload failed');
    } finally {
      this.activeUploads.delete(uploadId);
      uploadOptions.abortSignal?.removeEventListener?.('abort', abortHandler);
    }
  }

  async _safeCompressImage(file) {
    const cleanType = String(file?.type || '').toLowerCase().split(';')[0].trim();
    if (!cleanType.startsWith('image/') || cleanType === 'image/gif' || cleanType === 'image/svg+xml') {
      return file;
    }
    try {
      const compressed = await this._compressImage(file);
      if (compressed.size >= file.size && file.size <= STORY_CONFIG.MAX_IMAGE_SIZE_MB * 1024 * 1024) {
        return file;
      }
      return compressed;
    } catch {
      return file;
    }
  }

  async _compressImage(file) {
    const { replaceFileExtension, getFileExtensionForMime } = await import('../utils/imageUploadUtils.js');
    return new Promise((resolve, reject) => {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      let settled = false;
      const cleanupUrl = () => {
        try { URL.revokeObjectURL(objectUrl); } catch (error) { logIgnored('src/services/storyService.js:4306')(error); /* noop */ }
      };
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanupUrl();
          reject(new Error('Image compression timed out'));
        }
      }, 8000);
      img.onload = () => {
        if (settled) return;
        clearTimeout(timer);
        cleanupUrl();
        if (!img.naturalWidth || !img.naturalHeight) {
          settled = true;
          reject(new Error('Image has zero dimensions'));
          return;
        }
        const canvas = document.createElement('canvas');
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        const { MAX_WIDTH, MAX_HEIGHT, QUALITY } = STORY_CONFIG.IMAGE_COMPRESSION;
        if (width > MAX_WIDTH || height > MAX_HEIGHT) {
          const ratio = Math.min(MAX_WIDTH / width, MAX_HEIGHT / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          settled = true;
          reject(new Error('Canvas context unavailable'));
          return;
        }
        const sourceType = String(file.type || 'image/jpeg').toLowerCase().split(';')[0].trim();
        const outMime = sourceType === 'image/webp' ? 'image/webp' : 'image/jpeg';
        if (outMime === 'image/jpeg') {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            if (settled) return;
            settled = true;
            if (!blob) return reject(new Error('Compression produced empty blob'));
            const actualMime = blob.type || outMime;
            const ext = getFileExtensionForMime(actualMime, 'jpg');
            const outName = replaceFileExtension(file.name || 'story.jpg', ext);
            resolve(new File([blob], outName, { type: actualMime, lastModified: Date.now() }));
          },
          outMime,
          QUALITY
        );
      };
      img.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupUrl();
        reject(new Error('Failed to load image for compression'));
      };
      img.src = objectUrl;
    });
  }

  async _processOfflineQueue() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (this.uploadQueue.processingQueue) return;
    const sessionUid =
      this.auth?.currentUser?.uid ||
      (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null);
    if (!sessionUid) return;

    const items = await this.uploadQueue.getAll();
    const owned = items.filter((item) => item.ownerUid === sessionUid && item.status !== 'failed');
    if (!owned.length) return;

    this.uploadQueue.processingQueue = true;
    const CONCURRENCY = 2;
    let drainedCount = 0;
    try {
      for (let i = 0; i < owned.length; i += CONCURRENCY) {
        const batch = owned.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (item) => {
          const liveUid =
            this.auth?.currentUser?.uid ||
            (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null);
          if (!liveUid || item.ownerUid !== liveUid) return;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          try {
            const res = await this.createStory(item.storyData, {
              ...(item.options || {}),
              _fromOfflineQueue: true,
              idempotencyKey: item.idempotencyKey || item.options?.idempotencyKey,
            });
            if (res?.queued) {
              throw Object.assign(new Error('Publish still queued'), { code: 'unavailable' });
            }
            await this.uploadQueue.delete(item.id);
            drainedCount++;
          } catch (err) {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
            const attempts = (item.attempts || 0) + 1;
            const code = String(err?.code || '').toLowerCase();
            const isPerm = code.includes('permission-denied') || code.includes('invalid-argument') || code.includes('unauthenticated');
            if (isPerm || attempts >= 5 || Date.now() - (item.timestamp || 0) > 7 * 24 * 60 * 60 * 1000) {
              await this.uploadQueue.put({
                ...item,
                attempts,
                status: 'failed',
                lastError: err?.code || err?.message || 'failed',
              }).catch(logIgnored('src/services/storyService.js:2802'));
            } else {
              await this.uploadQueue.put({ ...item, attempts }).catch(logIgnored('src/services/storyService.js:2804'));
            }
            logger.error('[Story] Failed to upload queued story', err);
          }
        }));
      }
      if (drainedCount > 0) {
        this._invalidateFeedCache(sessionUid);
        removeWarmStories(sessionUid);
        this._emitQueueChanged(sessionUid);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arvdoul:vibes_updated', {
            detail: { action: 'queue_drained', userId: sessionUid, count: drainedCount },
          }));
        }
      }
    } finally {
      this.uploadQueue.processingQueue = false;
    }
  }

  async getQueueStatus(userId = null) {
    const uid = userId || this.auth?.currentUser?.uid || null;
    if (!uid) return { pending: 0, failed: 0 };
    const [pending, failed] = await Promise.all([
      this.uploadQueue.getPendingCount(uid).catch(() => 0),
      this.uploadQueue.getFailedCount(uid).catch(() => 0),
    ]);
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    const sessionUid =
      this.auth?.currentUser?.uid ||
      (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null);
    if (
      pending > 0 &&
      isOnline &&
      sessionUid === uid &&
      !this._processingQueue &&
      !this.uploadQueue.processingQueue
    ) {
      const now = Date.now();
      if (!this._lastAutoQueueDrainAt || now - this._lastAutoQueueDrainAt > 5000) {
        this._lastAutoQueueDrainAt = now;
        Promise.resolve().then(() => this._onlineHandler()).catch(logIgnored('src/services/storyService.js:auto-queue-drain'));
      }
    }
    return { pending, failed };
  }

  async retryPendingUploads(userId = null) {
    const uid = userId || this.auth?.currentUser?.uid || null;
    if (!uid) return 0;
    const retried = await this.uploadQueue.retryFailed(uid).catch(() => 0);
    await this._processOfflineQueue();
    this._emitQueueChanged(uid);
    return retried;
  }

  async _notifyTaggedUsers(storyId, ownerId, taggedUserIds) {
    if (!Array.isArray(taggedUserIds) || !taggedUserIds.length) return;
    try {
      const resolvedIds = new Set();
      for (const rawEntry of taggedUserIds) {
        const entry = typeof rawEntry === 'object' ? (rawEntry?.uid || rawEntry?.id || rawEntry?.userId) : rawEntry;
        if (!entry || typeof entry !== 'string') continue;
        const trimmed = entry.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('@')) {
          const userMatch = await resolveHandleToUser(trimmed, { excludeUid: ownerId, firestore: this.firestore }).catch(() => null);
          if (userMatch?.uid) resolvedIds.add(userMatch.uid);
        } else if (trimmed !== ownerId) {
          resolvedIds.add(trimmed);
        }
      }
      if (resolvedIds.size === 0) return;

      const notificationsMod = await import('./notificationsService.js');
      const notificationsService = notificationsMod.default || notificationsMod;
      const userMod = await import('./userService.js');
      const userService = userMod.default || userMod.getUserService?.() || userMod;
      const ownerProfile = await userService.getUserProfile(ownerId).catch(() => null);
      const ownerName = resolveActorName([ownerProfile?.displayName, ownerProfile?.username], ownerId);
      for (const userId of resolvedIds) {
        await notificationsService.sendNotification({
          type: notificationsService.TYPES?.MENTION || 'mention',
          recipientId: userId,
          senderId: ownerId,
          senderName: ownerName,
          title: 'You were tagged in a Vibe',
          message: `${ownerName} tagged you in their Vibe`,
          actionUrl: buildVibeDeepLink(storyId),
          metadata: { storyId, vibeId: storyId, authorId: ownerId, authorName: ownerName },
          priority: 'high',
        }).catch((e) => logger.warn('Story tag notification failed', { storyId, error: e?.message }));
      }
    } catch (err) {
      logger.warn('Story tag notification failed', { storyId, error: err?.message });
    }
  }

  _validateStory(data) {
    const errors = [];
    if (!STORY_CONFIG.ALLOWED_MEDIA_TYPES.includes(data.type)) errors.push(`Invalid type: ${data.type}`);
    if (data.type === 'text' && (!data.content || !data.content.trim())) errors.push('Text story must have content');
    if (['image','video','audio'].includes(data.type) && !data.mediaFile && !data.uploadedMedia?.url) errors.push(`Media file required for ${data.type}`);
    if (data.visibility && !Object.values(STORY_CONFIG.VISIBILITY).includes(data.visibility)) errors.push(`Invalid visibility: ${data.visibility}`);
    return { valid: errors.length === 0, errors };
  }

  _getCachedPeerAudience(cacheKey, viewerId, scanLimit) {
    if (!cacheKey) return null;
    // Once the background full scan has completed, prefer it over the
    // 20-per-category first-paint window so distant friends stay visible on
    // the next load instead of falling back to the partial cache forever.
    if (scanLimit) {
      const fullCached = this.feedCache.get(`peer_${viewerId}`);
      if (fullCached && Date.now() - fullCached.timestamp < STORY_CONFIG.FEED.CACHE_TTL) {
        return fullCached.data;
      }
    }
    const cached = this.feedCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < STORY_CONFIG.FEED.CACHE_TTL) {
      return cached.data;
    }
    return null;
  }

  _invalidateViewerFeedPages(userId) {
    if (!userId) return;
    for (const key of this.feedCache.keys()) {
      if (key.startsWith(`feed_${userId}`) || key.startsWith(`pull_${userId}`)) {
        this.feedCache.delete(key);
      }
    }
  }

  _invalidateFeedCache(userId) {
    for (const key of this.feedCache.keys()) {
      if (key.startsWith(`feed_${userId}`)
        || key.startsWith(`pull_${userId}`)
        || key.startsWith(`peer_${userId}`)
        || key.startsWith(`public_${userId}`)
        || key.startsWith(`fpairs_${userId}`)) {
        this.feedCache.delete(key);
      }
    }
    for (const key of this._vibeRingCache.keys()) {
      if (key.startsWith(`${userId}:`)) {
        this._vibeRingCache.delete(key);
      }
    }
    for (const key of this._perUserVibeRingCache.keys()) {
      if (key.startsWith(`${userId}:`)) {
        this._perUserVibeRingCache.delete(key);
      }
    }
    cacheManager.invalidateUser(userId);
  }

  _invalidateStoryCache(storyId) {
    this.storyCache.delete(storyId);
  }

  _notifyCrossTab(action, userId, storyId = null) {
    if (this.crossTabChannel) this.crossTabChannel.postMessage({ action, userId, storyId });
  }

  _isDeniedError(err) {
    return String(err?.code || '').toLowerCase().includes('permission-denied');
  }

  _isNotFoundError(err) {
    return String(err?.code || '').toLowerCase().includes('not-found');
  }

  /** A legacy public Vibe from a now-private author is visible only to a follower. */
  async _isPrivateAuthorPublicStory(story, viewerId) {
    if (!story || !viewerId || story.userId === viewerId) return false;
    if (story.visibility !== STORY_CONFIG.VISIBILITY.PUBLIC) return false;
    try {
      const ownerSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'users', story.userId));
      if (!ownerSnap?.exists?.() || ownerSnap.data()?.isPrivate !== true) return false;
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edge = await getSocialGraphService().getRelationship(viewerId, story.userId);
      return !edge?.isFollowing;
    } catch {
      return true;
    }
  }

  async _canViewStory(story, viewerId, prefetchedEdge = undefined) {
    if (!story || story.isDeleted) return false;
    if (story.status === 'expired' || story.status === 'removed') return false;
    if (story.moderationStatus === 'rejected' || story.moderationStatus === 'removed') return false;
    // Expiry is server-enforced by rules; mirror it here so the UI never
    // presents expired content as active (spec §6).
    if (this._isStoryExpired(story)) return false;
    if (story.userId === viewerId) return true;
    // Blocked in either direction = no access (spec §28).
    let edge = prefetchedEdge ?? null;
    if (!edge) {
      try {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        edge = await getSocialGraphService().getRelationship(viewerId, story.userId);
      } catch {
        return false;
      }
    }
    if (edge.isBlocking || edge.isBlockedBy) return false;
    // A mute is a viewer preference that must hide the author's Vibes on every
    // read path, including a direct `getStory` by id.
    if (edge.isMuted) return false;
    if (story.visibility === STORY_CONFIG.VISIBILITY.PUBLIC) return true;
    if (story.visibility === STORY_CONFIG.VISIBILITY.FOLLOWERS) {
      return Boolean(edge?.isFollowing);
    }
    if (story.visibility === STORY_CONFIG.VISIBILITY.CONNECTIONS) {
      return Boolean(edge?.isMutualFriend || (edge?.isFollowing && edge?.isFollower));
    }
    if (story.visibility === STORY_CONFIG.VISIBILITY.CLOSE_CIRCLE) {
      try {
        const circleSnap = await this.fs.getDoc(
          this.fs.doc(this.firestore, 'users', story.userId, 'close_circle', viewerId)
        );
        return circleSnap.exists();
      } catch {
        return false;
      }
    }
    if (story.visibility === STORY_CONFIG.VISIBILITY.SELECTED) {
      return Array.isArray(story.selectedUserIds) && story.selectedUserIds.includes(viewerId);
    }
    if (story.visibility === STORY_CONFIG.VISIBILITY.PRIVATE) {
      return false; // only the creator (handled above)
    }
    return false;
  }

  clearCache() {
    this.feedCache.clear();
    this.storyCache.clear();
    this.followedUsersCache.clear();
    this.archivedStoriesCache.clear();
    this.highlightsCache.clear();
    this._vibeRingCache.clear();
    this._perUserVibeRingCache.clear();
    if (this.crossTabChannel) this.crossTabChannel.postMessage({ action: 'clearAll' });
  }

  getStats() {
    return {
      cache: {
        feed: this.feedCache.size,
        story: this.storyCache.size,
        hits: this.metrics.cacheHits,
        misses: this.metrics.cacheMisses,
        hitRate: this.metrics.cacheHits / (this.metrics.cacheHits + this.metrics.cacheMisses) || 0,
      },
      metrics: { ...this.metrics },
      initialized: this.initialized,
    };
  }

  destroy() {
    this.clearCache();
    if (this._analyticsFlushTimer) {
      clearInterval(this._analyticsFlushTimer);
      this._analyticsFlushTimer = null;
    }
    if (typeof window !== 'undefined' && this._analyticsFlushHandler) {
      window.removeEventListener('beforeunload', this._analyticsFlushHandler);
      this._analyticsFlushHandler = null;
    }
    for (const unsub of this.feedListeners.values()) unsub();
    this.feedListeners.clear();
    if (this.crossTabChannel) {
      this.crossTabChannel.onmessage = null;
      this.crossTabChannel.close();
      this.crossTabChannel = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this._onlineHandler);
    }
    this.initialized = false;
    this.initPromise = null;
  }
}

let instance = null;
export function getStoryService() {
  if (!instance) instance = new UltimateStoryService();
  return instance;
}

export async function purgeStoryQueueForOwner(uid) {
  if (!uid) return 0;
  try {
    return await getStoryService().uploadQueue.purgeOwner(uid);
  } catch (err) {
    logger.warn('Story offline queue purge failed', { error: err?.message });
    return 0;
  }
}

const storyService = {
  initialize: () => getStoryService().initialize(),
  ensureInitialized: () => getStoryService().ensureInitialized(),
  createStory: (...args) => getStoryService().createStory(...args),
  getCachedFeedSnapshot: (...args) => getStoryService().getCachedFeedSnapshot(...args),
  getStoriesFeed: (...args) => getStoryService().getStoriesFeed(...args),
  getStory: (...args) => getStoryService().getStory(...args),
  getStoryByIdForDeepLink: (...args) => getStoryService().getStoryByIdForDeepLink(...args),
  recordVibeEngagement: (...args) => getStoryService().recordVibeEngagement(...args),
  reportStoryView: (...args) => getStoryService().reportStoryView(...args),
  markStorySeen: (userId, storyId) => getStoryService()._markStorySeen(userId, storyId),
  getStoryViewers: (...args) => getStoryService().getStoryViewers(...args),
  reactToStory: (...args) => getStoryService().reactToStory(...args),
  commentOnStory: (...args) => getStoryService().commentOnStory(...args),
  replyToStory: (...args) => getStoryService().replyToStory(...args),
  shareVibe: (...args) => getStoryService().shareVibe(...args),
  deleteStory: (...args) => getStoryService().deleteStory(...args),
  reportStory: (...args) => getStoryService().reportStory(...args),
  reportVibeReply: (...args) => getStoryService().reportVibeReply(...args),
  trackShare: (...args) => getStoryService().trackShare(...args),
  trackStoryAnalytics: (...args) => getStoryService().trackStoryAnalytics(...args),
  reportStoryCompletion: (...args) => getStoryService().reportStoryCompletion(...args),
  voteOnPoll: (...args) => getStoryService().voteOnPoll(...args),
  getPoll: (...args) => getStoryService().getPoll(...args),
  getQuiz: (...args) => getStoryService().getQuiz(...args),
  answerQuiz: (...args) => getStoryService().answerQuiz(...args),
  updateCountdown: (...args) => getStoryService().updateCountdown(...args),
  getEmojiSlider: (...args) => getStoryService().getEmojiSlider(...args),
  recordEmojiSlider: (...args) => getStoryService().recordEmojiSlider(...args),
  addCollaborator: (...args) => getStoryService().addCollaborator(...args),
  removeCollaborator: (...args) => getStoryService().removeCollaborator(...args),
  subscribeToFeed: (...args) => getStoryService().subscribeToFeed(...args),
  subscribeToInsights: (...args) => getStoryService().subscribeToInsights(...args),
  preloadStories: (...args) => getStoryService().preloadStories(...args),
  getArchivedStories: (...args) => getStoryService().getArchivedStories(...args),
  deleteArchivedStory: (...args) => getStoryService().deleteArchivedStory(...args),
  getCloseCircle: (...args) => getStoryService().getCloseCircle(...args),
  addToCloseCircle: (...args) => getStoryService().addToCloseCircle(...args),
  removeFromCloseCircle: (...args) => getStoryService().removeFromCloseCircle(...args),
  setCloseCircle: (...args) => getStoryService().setCloseCircle(...args),
  cancelUpload: (...args) => getStoryService().cancelUpload(...args),
  deleteAbandonedMedia: (...args) => getStoryService().deleteAbandonedMedia(...args),
  getStoryInsights: (...args) => getStoryService().getStoryInsights(...args),
  createHighlight: (...args) => getStoryService().createHighlight(...args),
  updateHighlight: (...args) => getStoryService().updateHighlight(...args),
  deleteHighlight: (...args) => getStoryService().deleteHighlight(...args),
  reorderHighlights: (...args) => getStoryService().reorderHighlights(...args),
  addToHighlight: (...args) => getStoryService().addToHighlight(...args),
  removeFromHighlight: (...args) => getStoryService().removeFromHighlight(...args),
  getHighlights: (...args) => getStoryService().getHighlights(...args),
  getUserStories: (...args) => getStoryService().getUserStories(...args),
  getUserVibeRingStates: (...args) => getStoryService().getUserVibeRingStates(...args),
  getHighlightStories: (...args) => getStoryService().getHighlightStories(...args),
  searchStories: (...args) => getStoryService().searchStories(...args),
  clearCache: () => getStoryService().clearCache(),
  getStats: () => getStoryService().getStats(),
  getQueueStatus: (...args) => getStoryService().getQueueStatus(...args),
  retryPendingUploads: (...args) => getStoryService().retryPendingUploads(...args),
  destroy: () => getStoryService().destroy(),
  CONFIG: STORY_CONFIG,
  REACTION_TYPES: STORY_CONFIG.REACTION_TYPES,
  VIBE_REACTIONS,
  VISIBILITY: STORY_CONFIG.VISIBILITY,
};

export default storyService;