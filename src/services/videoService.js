import { logIgnored } from '../utils/logIgnored.js';
import { removeWarmSaved } from '../utils/localContentCache.js';
// src/services/videoService.js

import { getFirestoreInstance, getAuthInstance } from '../firebase/firebase.js';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where, orderBy, limit, startAfter, serverTimestamp, onSnapshot, documentId } from "firebase/firestore";
import { openDB } from 'idb';
import { cacheManager } from '../utils/CacheManager.js';
import { logger } from '../utils/Logger.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import { deriveHandle, resolveActorName } from './profileReadModel.js';
import { featureFlagService } from './featureFlagService.js';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { countersManager } from '../utils/CountersManager.js';
import { evaluateContentSafety, isSafeFeedItem } from '../utils/contentSafety.js';
import { isPostExpired } from '../utils/postLifecycle.js';
import { storageService } from './storageService.js';
import {
  resolveMediaUrl,
  resolveMediaUrls,
  extractSupabaseStoragePath,
  isSignedUrlExpiringSoon,
} from './supabaseMediaClient.js';
import { isCallableUnavailableError } from './callableService.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';
import videoConfig from '../shared/videoConfig.cjs';

const {
  MIN_DURATION_SEC,
  MAX_DURATION_SEC,
  MAX_FILE_SIZE_BYTES,
  ALLOWED_VIDEO_EXTENSIONS,
  SPARK_PROCESSING_STATES,
  normalizeSparkVisibility,
  validateSparkDuration,
  validateSparkFileSize,
  validateSparkMimeOrExtension,
  resolveCanonicalPostId,
} = videoConfig;

const VIDEO_CONFIG = {
  UPLOAD: {
    MAX_FILE_SIZE: {
      free: MAX_FILE_SIZE_BYTES,
      premium: MAX_FILE_SIZE_BYTES,
      creator: MAX_FILE_SIZE_BYTES,
    },
    SUPPORTED_FORMATS: [...ALLOWED_VIDEO_EXTENSIONS, 'flv', 'm4v', 'mpg', 'mpeg'],
    MIN_DURATION: MIN_DURATION_SEC,
    MAX_DURATION: MAX_DURATION_SEC,
    COUNTER_SHARDS: 10,
  },
  STORAGE_PATHS: {
    VIDEOS: 'videos/{userId}/{videoId}.mp4',
    WATERMARKED: 'watermarked/{userId}/{videoId}.mp4',
    THUMBNAILS: 'thumbnails/{videoId}/{timestamp}.jpg',
  },
  MONETIZATION: {
    AD_PLACEMENT: 'video_feed',
    AD_INTERVAL: 4,
    PREMIUM_MULTIPLIER: 3,
    COIN_REWARDS: { view: 1, complete: 3, like: 2, share: 3 },
    PAY_PER_VIEW: { DEFAULT_PRICE: 0.99, CREATOR_SHARE: 0.7 },
    TIPS: { MIN_AMOUNT: 0.99, MAX_AMOUNT: 500 },
  },
  PERFORMANCE: {
    CACHE_EXPIRY: 5 * 60 * 1000,
    CACHE_MAX_SIZE: 100,
    PAGE_LIMIT: 20,
    FEED_FETCH_MULTIPLIER: 2,
    SIGNED_URL_EXPIRY: 3600,
    DEDUPE_TTL_MS: 5000,
    OFFLINE_QUEUE_MAX: 1000,
    REALTIME_LISTENER_LIMIT_PER_USER: 5,
    MAX_CONCURRENT_LISTENERS_PER_VIDEO: 1000,
    VIEW_RATE_LIMIT_MAX: 120, // view events per user per minute (UX guard)
  },
  FEED: {
    NEW_VIDEO_BOOST_HOURS: 24,
    NEW_VIDEO_BOOST_FACTOR: 2.5,
  },
  STATUS: {
    UPLOADING: 'uploading',
    PROCESSING: 'processing',
    READY: 'ready',
    FAILED: 'failed',
    DELETED: 'deleted',
  },
  VISIBILITY: {
    PUBLIC: 'public',
    PRIVATE: 'private',
    UNLISTED: 'unlisted',
    FOLLOWERS: 'followers',
  },
  VIDEO_TYPES: {
    REEL: 'reel',
    VIDEO: 'video',
  },
  REEL: {
    MAX_DURATION: 90,
    ASPECT_RATIO: '9:16',
  },
  TRANSCODING: {
    DEFAULT_QUALITY: '720p',
  },
  AUDIO_LIBRARY: {
    COLLECTION: 'audio_tracks',
    CACHE_EXPIRY: 30 * 60 * 1000,
  },
  EFFECTS: {
    AVAILABLE_FILTERS: ['none', 'vintage', 'b&w', 'warm', 'cool', 'cinematic'],
  },
  WATERMARK: {
    ENABLED: true,
    EXPORT_VISIBLE: {
      enabled: true,
      position: 'bottom-right',
      opacity: 0.8,
      scale: 0.1,
      animated: true,
    },
    FORENSIC_INVISIBLE: {
      enabled: true,
      embedUserId: true,
      embedVideoId: true,
      embedTimestamp: true,
      embedDeviceId: true,
    },
    PREMIUM_DISABLE_OPTION: true,
  },
  REAL_TIME: {
    ENABLED: true,
    LIKE_UPDATE_DEBOUNCE_MS: 500,
    MAX_CONCURRENT_LISTENERS_PER_VIDEO: 1000,
  },
  FRAUD: {
    MAX_LIKES_PER_VIDEO_PER_USER: 1,
    MAX_SHARES_PER_VIDEO_PER_USER: 3,
    MAX_VIEWS_PER_USER_PER_DAY: 5000,
  },
  MODERATION: {
    NSFW_DETECTION: true,
    COPYRIGHT_DETECTION: true,
    VIOLENCE_DETECTION: true,
    SPAM_DETECTION: true,
  },
};

class VideoError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'VideoError';
    this.code = `video/${code}`;
    this.details = details;
    this.timestamp = new Date().toISOString();
  }
}

function enhanceError(error, defaultMessage) {
  const code = error?.code || 'unknown';
  const msg = {
    'permission-denied': 'You do not have permission.',
    'unauthenticated': 'Please sign in.',
    'not-found': 'Resource not found.',
    'already-exists': 'Already exists.',
    'resource-exhausted': 'Rate limit exceeded.',
    'unavailable': 'Service unavailable.',
  }[code] || defaultMessage || 'Operation failed';
  return new VideoError(code, msg, { original: error });
}

const pendingRequests = new Map();
// Firestore `in`/`documentId() in` queries accept at most 30 values.
const IN_CHUNK = 30;
// Stale entries are pruned when the map is touched. A permanent `setInterval` used
// to do this once a minute for the whole session, which is a wake-up we do not need
// for a map that is only non-empty while requests are in flight.
const prunePendingRequests = () => {
  if (pendingRequests.size <= 32) return;
  const now = Date.now();
  for (const [key, entry] of pendingRequests.entries()) {
    if (now - entry.timestamp > VIDEO_CONFIG.PERFORMANCE.DEDUPE_TTL_MS) pendingRequests.delete(key);
  }
};

function dedupeRequest(key, fn) {
  prunePendingRequests();
  if (pendingRequests.has(key)) {
    const entry = pendingRequests.get(key);
    if (Date.now() - entry.timestamp <= VIDEO_CONFIG.PERFORMANCE.DEDUPE_TTL_MS) {
      return entry.promise;
    }
    pendingRequests.delete(key);
  }
  const promise = fn().finally(() => {
    if (pendingRequests.get(key)?.promise === promise) pendingRequests.delete(key);
  });
  pendingRequests.set(key, { promise, timestamp: Date.now() });
  return promise;
}

class OfflineVideoQueue {
  constructor(serviceInstance = null) {
    this.service = serviceInstance;
    this.dbPromise = openDB('arvdoul_video_offline', 2, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('queue')) {
          db.createObjectStore('queue', { autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('watermark_queue')) {
          db.createObjectStore('watermark_queue', { autoIncrement: true });
        }
      },
    });
    this.isSyncing = false;
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.sync());
    }
  }

  _ownerUid() {
    return (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid) || null;
  }

  async add(operation, params = {}) {
    const db = await this.dbPromise;
    const ownerUid = this._ownerUid();
    const idempotencyKey =
      params?.idempotencyKey || `${operation}:${ownerUid || 'anon'}:${params?.videoId || ''}`;
    const existing = await this.getAll();
    if (existing.some((item) => item.ownerUid === ownerUid && item.idempotencyKey === idempotencyKey)) {
      return;
    }
    // Stamp the owner: an unowned op replays under whoever is signed in when
    // the queue drains, so account A's offline like could be recorded as B's.
    await db.add('queue', {
      operation,
      params,
      ownerUid,
      idempotencyKey,
      timestamp: Date.now(),
    });
    this.sync();
  }

  /** Drop every queued op owned by `uid` (sign-out / account switch). */
  async purgeOwner(uid) {
    if (!uid) return 0;
    await this.dbPromise;
    const items = await this.getAll();
    let removed = 0;
    for (const item of items) {
      if (item.ownerUid === uid) {
        await this.delete(item.id);
        removed += 1;
      }
    }
    return removed;
  }

  async getAll() {
    const db = await this.dbPromise;
    const tx = db.transaction('queue', 'readonly');
    const store = tx.objectStore('queue');
    const keys = await store.getAllKeys();
    const values = await store.getAll();
    return values.map((value, idx) => ({ id: keys[idx], ...value }));
  }

  async delete(id) {
    const db = await this.dbPromise;
    await db.delete('queue', id);
  }

  async sync(serviceInstance = this.service) {
    if (!serviceInstance || this.isSyncing) return;
    this.isSyncing = true;
    try {
      const queue = await this.getAll();
      const liveUid = this._ownerUid();
      for (const item of queue) {
        // Never replay another account's or unauthenticated queued write.
        if (!liveUid || item.ownerUid !== liveUid) continue;
        try {
          if (item.operation === 'like') {
            await serviceInstance.likeVideo(item.params.videoId);
          } else if (item.operation === 'share') {
            await serviceInstance.shareVideo(item.params.videoId, item.params.platform);
          }
          await this.delete(item.id);
        } catch (err) {
          if (Date.now() - item.timestamp > 7 * 24 * 60 * 60 * 1000) await this.delete(item.id);
        }
      }
    } finally {
      this.isSyncing = false;
    }
  }
}

const VIDEO_CURSOR_PREFIX = 'vc:';

// The feed merges canonical `posts` with un-migrated legacy `videos`, so one
// document id is not enough to resume both queries. The token is opaque to the
// caller and carries the last served document per collection.
export function encodeVideoCursor(postId, videoId) {
  if (!postId && !videoId) return null;
  // Always emit the composite token. A bare id lost the fact that the other
  // source had already been consumed, so the next page restarted that query
  // from the top and served duplicates.
  return `${VIDEO_CURSOR_PREFIX}${JSON.stringify({ p: postId || null, v: videoId || null })}`;
}

export function decodeVideoCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor.startsWith(VIDEO_CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(cursor.slice(VIDEO_CURSOR_PREFIX.length));
    return { postId: parsed?.p || null, videoId: parsed?.v || null };
  } catch (err) {
    logIgnored('src/services/videoService.js:decodeVideoCursor')(err);
    return null;
  }
}

class UltimateVideoService {
  constructor() {
    this.firestore = null;
    this.storage = null;
    this.auth = null;
    this.initialized = false;
    this.initPromise = null;
    // Centralized CacheManager namespace (video-scoped TTL).
    this.cache = cacheManager.namespace('videos', VIDEO_CONFIG.PERFORMANCE.CACHE_EXPIRY);
    // Preserve the video-centric invalidation API used across the service.
    this.cache.invalidateVideo = (videoId) => {
      this.cache.invalidatePattern(`video_${videoId}_*`);
      this.cache.invalidatePattern(`*${videoId}*`);
    };
    // A direct Spark read caches the viewer's access decision. A block/mute/
    // restrict must drop that viewer's entries immediately, not after the TTL.
    this.cache.invalidateViewerCache = (viewerId) => {
      if (!viewerId) return;
      this.cache.invalidatePattern(`video_*_${viewerId}_*`);
      this.cache.invalidatePattern(`video_*_${viewerId}`);
    };
    this.offlineQueue = new OfflineVideoQueue(this);
    this.realtimeUnsubscribes = new Map();
    this.realtimeTimerHandles = new Map();
    this.videoListenerCounts = new Map();
    this.userListenerCounts = new Map();
    this.activeAbortControllers = new Map();
    this.feedbackCache = new Map();

    this.fns = {
      createMuxUpload: null,
      getMuxPlaybackUrl: null,
      likeVideo: null,
      shareVideo: null,
      toggleVideoSave: null,
      recordVideoView: null,
      payPerView: null,
      sendTip: null,
      setVideoChapters: null,
      deleteVideo: null,
      createDuet: null,
      createStitch: null,
      reportVideo: null,
      getVideoRecommendations: null,
      processVideoEvent: null,
      watermarkVideo: null,
      moderateVideo: null,
    };
  }

  async ensureInitialized() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this.firestore = await getFirestoreInstance();
        this.storage = storageService;
        this.auth = await getAuthInstance();

        // All callables go through the canonical callableService. `cf` re-wraps
        // the data-returning helper in the `{ data }` envelope the call sites
        // below already destructure.
        const { makeCallable, FUNCTIONS } = await import('./callableService.js');
        const cf = makeCallable;
        this.fns.createMuxUpload = cf(FUNCTIONS.CREATE_MUX_UPLOAD);
        this.fns.getMuxPlaybackUrl = cf(FUNCTIONS.GET_MUX_PLAYBACK_URL);
        this.fns.likeVideo = cf(FUNCTIONS.LIKE_VIDEO);
        this.fns.shareVideo = cf(FUNCTIONS.SHARE_VIDEO);
        this.fns.toggleVideoSave = cf(FUNCTIONS.TOGGLE_VIDEO_SAVE);
        this.fns.recordVideoView = cf(FUNCTIONS.RECORD_VIDEO_VIEW);
        this.fns.payPerView = cf(FUNCTIONS.PAY_PER_VIEW);
        this.fns.sendTip = cf(FUNCTIONS.SEND_TIP);
        this.fns.setVideoChapters = cf(FUNCTIONS.SET_VIDEO_CHAPTERS);
        this.fns.deleteVideo = cf(FUNCTIONS.DELETE_VIDEO);
        this.fns.createDuet = cf(FUNCTIONS.CREATE_DUET);
        this.fns.createStitch = cf(FUNCTIONS.CREATE_STITCH);
        this.fns.reportVideo = cf(FUNCTIONS.REPORT_VIDEO);
        this.fns.getVideoRecommendations = cf(FUNCTIONS.GET_VIDEO_RECOMMENDATIONS);
        this.fns.processVideoEvent = cf(FUNCTIONS.PROCESS_VIDEO_EVENT);
        this.fns.watermarkVideo = cf(FUNCTIONS.WATERMARK_VIDEO);
        this.fns.moderateVideo = cf(FUNCTIONS.MODERATE_VIDEO);

        this.initialized = true;
      } catch (err) {
        logger.error('[Video] ❌ Init failed', err);
        this.initPromise = null;
        throw enhanceError(err, 'Failed to initialize video service');
      }
    })();
    return this.initPromise;
  }

  async _ensureInitialized() {
    return this.ensureInitialized();
  }

  async initialize() {
    return this.ensureInitialized();
  }

  async uploadVideo(file, metadata = {}, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new VideoError('unauthenticated', 'Authentication required');

    const sizeCheck = validateSparkFileSize(file?.size);
    if (!sizeCheck.valid) throw new VideoError('invalid-video', sizeCheck.reason);
    const typeCheck = validateSparkMimeOrExtension(file?.type, file?.name);
    if (!typeCheck.valid) throw new VideoError('invalid-video', typeCheck.reason);
    if (metadata.duration !== undefined && metadata.duration !== null) {
      const durCheck = validateSparkDuration(metadata.duration);
      if (!durCheck.valid) throw new VideoError('invalid-video', durCheck.reason);
    }

    const safety = evaluateContentSafety({
      title: metadata.title || '',
      description: metadata.description || metadata.content || '',
      tags: metadata.tags || [],
      hashtags: metadata.hashtags || [],
      mediaNames: file?.name ? [file.name] : [],
      extraFields: [metadata.safetyAccessibility?.contentWarning || ''],
    });
    if (!safety.allowed) {
      throw new VideoError('content-policy', safety.reason);
    }

    const subType = metadata.subType || (metadata.type === 'reel' || metadata.isReel ? 'reel' : 'spark');
    const videoType = subType === 'reel' ? VIDEO_CONFIG.VIDEO_TYPES.REEL : VIDEO_CONFIG.VIDEO_TYPES.VIDEO;
    if (videoType === VIDEO_CONFIG.VIDEO_TYPES.REEL) {
      if (metadata.duration && metadata.duration > VIDEO_CONFIG.REEL.MAX_DURATION) {
        throw new VideoError('invalid-video', `Reel duration cannot exceed ${VIDEO_CONFIG.REEL.MAX_DURATION}s`);
      }
    }

    const validation = await this._validateVideoFile(file, metadata, currentUser.uid, videoType);
    if (!validation.valid) throw new VideoError('invalid-video', validation.errors.join(', '));

    const normalizedVisibility = normalizeSparkVisibility(metadata.visibility || VIDEO_CONFIG.VISIBILITY.PUBLIC);

    const uploadThumbnail = async (postId) => {
      let previewThumbUrl = typeof metadata.thumbnailUrl === 'string' && metadata.thumbnailUrl.startsWith('http')
        ? metadata.thumbnailUrl
        : null;
      if (!previewThumbUrl && metadata.thumbnailFile) {
        try {
          const thumbPath = `thumbnails/${currentUser.uid}/${postId}_${Date.now()}.jpg`;
          const thumbUpload = await storageService.uploadFile(metadata.thumbnailFile, thumbPath, {
            userId: currentUser.uid,
            visibility: normalizedVisibility,
            contentType: metadata.thumbnailFile.type || 'image/jpeg',
          });
          previewThumbUrl = thumbUpload?.downloadURL || null;
        } catch (thumbErr) {
          logger.warn('[Video] Preview thumbnail upload skipped:', thumbErr?.message);
        }
      }
      return previewThumbUrl;
    };

    try {
      // Server creates BOTH canonical `posts/{postId}` and media telemetry `videos/{postId}` atomically.
      const { data: uploadData } = await this.fns.createMuxUpload({
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type,
        duration: metadata.duration ?? null,
        visibility: normalizedVisibility,
        isReel: subType === 'reel',
        subType,
        title: metadata.title || '',
        description: metadata.description || metadata.content || '',
        tags: Array.isArray(metadata.tags) ? metadata.tags : [],
        allowDownload: metadata.allowDownload ?? true,
        duetEnabled: metadata.duetEnabled ?? true,
        stitchEnabled: metadata.stitchEnabled ?? true,
        monetization: metadata.monetization || null,
        communityId: metadata.communityId || null,
        chapters: Array.isArray(metadata.chapters) ? metadata.chapters : [],
        music: metadata.music || null,
        effects: metadata.effects || null,
        identityMeta: metadata.identityMeta || null,
        distributionSettings: metadata.distributionSettings || null,
        engagementControls: metadata.engagementControls || null,
        commercialDisclosure: metadata.commercialDisclosure || null,
        partnership: metadata.partnership || null,
        creatorPrograms: metadata.creatorPrograms || null,
        safetyAccessibility: metadata.safetyAccessibility || null,
        lifecycleSettings: metadata.lifecycleSettings || null,
        enableComments: metadata.enableComments ?? true,
        enableGifts: metadata.enableGifts ?? true,
        expiresAt: metadata.expiresAt || null,
      });
      const { uploadUrl, assetId, playbackId } = uploadData;
      const postId = uploadData.postId || assetId;
      const mediaAssetId = uploadData.mediaAssetId || assetId || postId;

      // Upload raw media directly to Mux Direct Upload URL (no duplicate Firebase Storage copy).
      await this._chunkedUpload(uploadUrl, file, options.onProgress);

      const previewThumbUrl = await uploadThumbnail(postId);

      const extraNonProtectedPatch = {};
      if (previewThumbUrl) extraNonProtectedPatch.thumbnailUrl = previewThumbUrl;
      if (metadata.aspectRatio) extraNonProtectedPatch.aspectRatio = metadata.aspectRatio;
      if (Array.isArray(metadata.hashtags) && metadata.hashtags.length > 0) extraNonProtectedPatch.hashtags = metadata.hashtags;
      if (Array.isArray(metadata.mentions) && metadata.mentions.length > 0) extraNonProtectedPatch.mentions = metadata.mentions.slice(0, 20);
      if (Array.isArray(metadata.taggedUsers) && metadata.taggedUsers.length > 0) extraNonProtectedPatch.taggedUsers = metadata.taggedUsers.slice(0, 20);
      if (metadata.location) extraNonProtectedPatch.location = metadata.location;
      if (Object.keys(extraNonProtectedPatch).length > 0) {
        extraNonProtectedPatch.updatedAt = serverTimestamp();
        await updateDoc(doc(this.firestore, 'posts', postId), extraNonProtectedPatch).catch((err) => {
          logger.warn('[Video] Post metadata patch skipped:', err?.message);
        });
      }

      // Best-effort post-upload pipeline hooks (never overwrite protected Mux/state fields from client).
      const videoId = postId;
      this.fns.processVideoEvent({ eventType: 'video.created', videoId }).catch((err) =>
        logger.warn('[Video] processVideoEvent note:', err?.message)
      );
      this.fns.moderateVideo({ videoId }).catch((err) =>
        logger.warn('[Video] moderateVideo note:', err?.message)
      );
      if (VIDEO_CONFIG.WATERMARK.ENABLED && !metadata.watermarkDisabled) {
        this.fns.watermarkVideo({ videoId }).catch((err) =>
          logger.warn('[Video] watermarkVideo note:', err?.message)
        );
      }

      this.cache.invalidateVideo(postId);
      auditLogger.log('content.video_upload', {
        userId: currentUser.uid,
        meta: { videoId: postId, postId, title: metadata.title || 'Untitled', subType, fileSize: file.size, visibility: normalizedVisibility },
      });
      return {
        success: true,
        videoId: postId,
        postId,
        mediaAssetId,
        playbackId: playbackId || null,
        thumbnailUrl: previewThumbUrl,
        processingState: uploadData.processingState || SPARK_PROCESSING_STATES.UPLOAD_RESERVED,
      };
    } catch (muxErr) {
      if (!this._shouldUseSparkMediaFallback(muxErr)) {
        throw muxErr;
      }

      logger.warn('[Video] Mux callable unavailable on Spark plan; using Supabase direct Spark upload', {
        code: muxErr?.code || null,
        error: muxErr?.message,
      });

      return this._uploadSparkToSupabase({
        currentUser,
        file,
        metadata,
        subType,
        normalizedVisibility,
        uploadThumbnail,
        options,
      });
    }
  }

  async _uploadSparkToSupabase({
    currentUser,
    file,
    metadata,
    subType,
    normalizedVisibility,
    uploadThumbnail,
    options = {},
  }) {
    const postRef = doc(collection(this.firestore, 'posts'));
    const postId = postRef.id;
    const extMatch = String(file.name || '').match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : (String(file.type || '').split('/')[1]?.split(';')[0] || 'mp4');
    const videoStoragePath = `videos/${currentUser.uid}/${postId}_${Date.now()}.${ext}`;

    const uploadedVideo = await storageService.uploadFileWithProgress(file, videoStoragePath, {
      userId: currentUser.uid,
      visibility: normalizedVisibility,
      contentType: file.type || 'video/mp4',
      maxSize: MAX_FILE_SIZE_BYTES,
      signal: options.signal,
      onProgress: (p) => {
        const pct = typeof p === 'number' ? p : Math.round(p?.progress ?? p?.percent ?? 0);
        options.onProgress?.(Math.min(1, Math.max(0, pct / 100)));
      },
    });

    const previewThumbUrl = await uploadThumbnail(postId);

    // Read users/{uid}.isPrivate so authorIsPrivate matches firestore.rules allow create check exactly.
    let userData = {};
    try {
      const userSnap = await getDoc(doc(this.firestore, 'users', currentUser.uid));
      if (userSnap.exists()) userData = userSnap.data() || {};
    } catch {
      userData = {};
    }

    const authorIsPrivate = userData.isPrivate === true;
    const authorName = resolveActorName([userData.displayName, currentUser.displayName], currentUser.uid);
    const authorPhoto = getSafeAvatarUrl(userData.photoURL || currentUser.photoURL, authorName, currentUser.uid);
    const safeContent = String(metadata.description || metadata.content || metadata.title || '').slice(0, 2200);
    const safeTitle = String(metadata.title || '').slice(0, 200);

    const sparkDoc = {
      id: postId,
      authorId: currentUser.uid,
      authorName,
      authorPhoto,
      authorUsername: deriveHandle(userData.username) || null,
      authorIsPrivate,
      type: 'video',
      subType,
      isReel: subType === 'reel',
      title: safeTitle,
      description: safeContent,
      content: safeContent,
      visibility: normalizedVisibility,
      status: 'published',
      isDeleted: false,
      storageProvider: 'supabase',
      storagePath: uploadedVideo.path || videoStoragePath,
      videoUrl: uploadedVideo.downloadURL,
      mediaUrl: uploadedVideo.downloadURL,
      thumbnailUrl: previewThumbUrl || null,
      media: [{
        type: 'video',
        url: uploadedVideo.downloadURL,
        storagePath: uploadedVideo.path || videoStoragePath,
        thumbnail: previewThumbUrl || '',
        thumbnailUrl: previewThumbUrl || '',
        storageProvider: 'supabase',
        duration: metadata.duration ?? null,
      }],
      tags: Array.isArray(metadata.tags) ? metadata.tags.slice(0, 20) : [],
      hashtags: Array.isArray(metadata.hashtags) ? metadata.hashtags.slice(0, 20) : [],
      mentions: Array.isArray(metadata.mentions) ? metadata.mentions.slice(0, 20) : [],
      taggedUsers: Array.isArray(metadata.taggedUsers) ? metadata.taggedUsers.slice(0, 20) : [],
      allowDownload: metadata.allowDownload ?? true,
      duetEnabled: metadata.duetEnabled ?? true,
      stitchEnabled: metadata.stitchEnabled ?? true,
      enableComments: metadata.enableComments ?? true,
      enableGifts: metadata.enableGifts ?? true,
      chapters: Array.isArray(metadata.chapters) ? metadata.chapters : [],
      music: metadata.music || null,
      effects: metadata.effects || null,
      aspectRatio: metadata.aspectRatio || null,
      location: metadata.location || null,
      communityId: metadata.communityId || null,
      processingState: SPARK_PROCESSING_STATES.READY || 'READY',
      rankingScore: 0,
      viralScore: 0,
      stats: {
        likes: 0,
        comments: 0,
        shares: 0,
        saves: 0,
        views: 0,
        gifts: 0,
        giftValue: 0,
        reactions: {},
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(postRef, sparkDoc);

    this.cache.invalidateVideo(postId);
    auditLogger.log('content.video_upload', {
      userId: currentUser.uid,
      meta: { videoId: postId, postId, title: safeTitle || 'Untitled', subType, fileSize: file.size, visibility: normalizedVisibility, provider: 'supabase' },
    });

    return {
      success: true,
      videoId: postId,
      postId,
      mediaAssetId: postId,
      playbackId: null,
      videoUrl: uploadedVideo.downloadURL,
      thumbnailUrl: previewThumbUrl,
      processingState: SPARK_PROCESSING_STATES.READY || 'READY',
    };
  }

  _shouldUseSparkMediaFallback(err) {
    if (!err) return false;
    if (isCallableUnavailableError(err)) return true;
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    return (
      code.includes('failed-precondition') ||
      code.includes('unimplemented') ||
      msg.includes('mux') ||
      msg.includes('cors') ||
      msg.includes('not configured')
    );
  }

  async _chunkedUpload(uploadUrl, file, onProgress) {
    const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB chunks
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunk = file.slice(start, end);
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end-1}/${file.size}`,
      };
      let retries = 3;
      while (retries > 0) {
        try {
          const response = await fetch(uploadUrl, {
            method: 'PUT',
            body: chunk,
            headers,
          });
          if (!response.ok) throw new Error(`Upload chunk failed: ${response.statusText}`);
          break;
        } catch (err) {
          retries--;
          if (retries === 0) throw err;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
      onProgress?.((chunkIndex + 1) / totalChunks);
    }
  }

  async getMuxPlaybackUrl({ playbackId = null, videoId = null, postId = null, watermarked = false } = {}) {
    await this.ensureInitialized();
    const targetId = postId || videoId;
    if (!targetId) throw new VideoError('invalid-argument', 'postId or videoId is required');
    try {
      const { data } = await this.fns.getMuxPlaybackUrl({
        playbackId,
        videoId: targetId,
        postId: postId || targetId,
        watermarked,
      });
      return data;
    } catch (err) {
      if (!this._shouldUseSparkMediaFallback(err)) {
        throw err;
      }
      const rawDoc = await this._resolvePostOrVideoDoc(targetId);
      const formatted = this._formatVideoItem(rawDoc);
      const candidate = formatted?.signedUrl || formatted?.videoUrl || formatted?.storagePath;
      if (!candidate || /stream\.mux\.com\//i.test(candidate)) {
        throw err;
      }
      const resolvedUrl = (String(candidate).startsWith('supabase://') || isSignedUrlExpiringSoon(candidate) || !String(candidate).startsWith('http'))
        ? await resolveMediaUrl(candidate, { expiresIn: 1800 })
        : candidate;
      const thumbCandidate = formatted?.thumbnailUrl || null;
      const resolvedThumb = thumbCandidate && (String(thumbCandidate).startsWith('supabase://') || isSignedUrlExpiringSoon(thumbCandidate))
        ? await resolveMediaUrl(thumbCandidate, { expiresIn: 1800 }).catch(() => thumbCandidate)
        : thumbCandidate;
      return {
        url: resolvedUrl,
        thumbnailUrl: resolvedThumb,
        playbackPolicy: 'direct',
        storageProvider: 'supabase',
      };
    }
  }

  async deleteVideo(videoId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new VideoError('unauthenticated', 'Authentication required');
    if (!videoId) throw new VideoError('invalid-argument', 'videoId is required');
    const res = await this.fns.deleteVideo({ videoId, postId: videoId });
    this.cache.invalidateVideo(videoId);
    try {
      const { getFeedService } = await import('./feedService.js');
      getFeedService().clearUserCache(currentUser.uid);
    } catch (error) { logIgnored('src/services/videoService.js:810')(error);
      // Cache clear is best-effort
    }
    auditLogger.log('content.video_delete', {
      userId: currentUser.uid,
      meta: { videoId },
    });
    return res.data;
  }

  async _resolvePostOrVideoDoc(targetId) {
    if (!targetId) return null;
    try {
      const postSnap = await getDoc(doc(this.firestore, 'posts', targetId));
      if (postSnap.exists()) {
        return {
          id: postSnap.id,
          canonicalPostId: postSnap.id,
          _sourceCollection: 'posts',
          ...postSnap.data(),
        };
      }
    } catch (error) { logIgnored('src/services/videoService.js:832')(error);
      // Fall through to migration map / legacy video doc
    }

    try {
      const mapSnap = await getDoc(doc(this.firestore, 'video_migration_map', targetId));
      if (mapSnap.exists() && mapSnap.data()?.canonicalPostId) {
        const canonicalId = mapSnap.data().canonicalPostId;
        const mappedPostSnap = await getDoc(doc(this.firestore, 'posts', canonicalId));
        if (mappedPostSnap.exists()) {
          return {
            id: mappedPostSnap.id,
            canonicalPostId: mappedPostSnap.id,
            legacyVideoId: targetId,
            _sourceCollection: 'posts',
            ...mappedPostSnap.data(),
          };
        }
      }
    } catch (error) { logIgnored('src/services/videoService.js:851')(error);
      // Fall through to legacy video doc
    }

    try {
      const videoSnap = await getDoc(doc(this.firestore, 'videos', targetId));
      if (!videoSnap.exists()) return null;
      const vData = videoSnap.data() || {};
      const linkedPostId = vData.canonicalPostId || vData.postId || null;
      if (linkedPostId) {
        const linkedPostSnap = await getDoc(doc(this.firestore, 'posts', linkedPostId)).catch(() => null);
        if (linkedPostSnap?.exists()) {
          return {
            id: linkedPostSnap.id,
            canonicalPostId: linkedPostSnap.id,
            mediaAssetId: videoSnap.id,
            _sourceCollection: 'posts',
            ...linkedPostSnap.data(),
          };
        }
      }
      return {
        id: videoSnap.id,
        canonicalPostId: linkedPostId || null,
        _sourceCollection: 'videos',
        ...vData,
      };
    } catch {
      return null;
    }
  }

  _formatVideoItem(item) {
    if (!item) return null;
    const mediaList = Array.isArray(item.media) ? item.media : [];
    const videoMedia = mediaList.find(m => m.type === 'video' || m.muxPlaybackId || m.url?.includes('.m3u8') || m.url?.includes('.mp4') || m.url?.includes('video')) || mediaList[0];
    const muxPlaybackId = item.muxPlaybackId || videoMedia?.muxPlaybackId || null;
    const playbackPolicy = item.playbackPolicy || videoMedia?.playbackPolicy || (muxPlaybackId ? 'signed' : null);
    const rawUrl = item.signedUrl || item.videoUrl || item.url || videoMedia?.url || item.video?.file || item.video?.url || '';
    const videoUrl = rawUrl || (muxPlaybackId ? `https://stream.mux.com/${muxPlaybackId}.m3u8` : '');
    const thumbnailUrl = item.thumbnailUrl || item.thumbnail || item.poster || videoMedia?.thumbnailUrl || videoMedia?.preview || videoMedia?.thumbnail || (muxPlaybackId ? `https://image.mux.com/${muxPlaybackId}/thumbnail.jpg` : '');
    const canonicalId = resolveCanonicalPostId(item, item.id);
    const ownerId = item.authorId || item.userId || item.creator?.id || null;

    return {
      ...item,
      id: canonicalId || item.id,
      canonicalPostId: item.canonicalPostId || (item._sourceCollection === 'posts' ? item.id : null),
      userId: ownerId,
      authorId: ownerId,
      muxPlaybackId,
      playbackPolicy,
      videoUrl,
      thumbnailUrl,
      storyboardUrl: item.storyboardUrl || (muxPlaybackId ? `https://image.mux.com/${muxPlaybackId}/storyboard.vtt` : null),
      subType: item.subType || (item.type === 'reel' ? 'reel' : 'spark'),
      title: item.title || item.content?.slice(0, 50) || '',
      description: item.description || item.content || '',
      creator: item.creator || {
        name: resolveActorName([item.authorName], ownerId),
        username: deriveHandle(item.authorUsername) || '',
        avatar: getSafeAvatarUrl(item.authorPhoto, resolveActorName([item.authorName], ownerId), ownerId),
        id: ownerId,
        isVerified: Boolean(item.authorVerified || item.verified),
      },
      likes: item.stats?.likes ?? item.likes ?? null,
      comments: item.stats?.comments ?? item.comments ?? null,
      shares: item.stats?.shares ?? item.shares ?? null,
      saves: item.stats?.saves ?? item.saves ?? null,
      views: item.stats?.views ?? item.views ?? null,
      gifts: item.stats?.gifts ?? item.gifts ?? null,
      giftValue: item.stats?.giftValue ?? item.giftValue ?? null,
      totalWatchTime: item.stats?.totalWatchTime ?? item.totalWatchTime ?? null,
      viewerCount: item.viewerCount ?? null,
    };
  }

  /**
   * Viewer-scoped visibility gate shared by the full read and the paywall
   * metadata read. A paid Spark's title/thumbnail/price are still private when
   * the Spark itself is private, followers-only, friends-only or authored by a
   * private account the viewer does not follow.
   */
  async _checkSparkViewerGate(video, ownerId, viewerId) {
    if (!video || video.isDeleted) return { allowed: false, reason: 'deleted' };
    if (isPostExpired(video)) return { allowed: false, reason: 'expired' };
    const isOwner = Boolean(viewerId && ownerId === viewerId);
    const normalizedVis = normalizeSparkVisibility(video.visibility || 'public');
    if (normalizedVis === 'private' && !isOwner) return { allowed: false, reason: 'private' };
    if (normalizedVis === 'followers' && !isOwner) {
      const isFollowing = await this._checkFollowStatus(viewerId, ownerId);
      if (!isFollowing) return { allowed: false, reason: 'followers' };
    }
    if (normalizedVis === 'friends' && !isOwner) {
      const [outFollow, inFollow] = await Promise.all([
        this._checkFollowStatus(viewerId, ownerId),
        this._checkFollowStatus(ownerId, viewerId),
      ]);
      if (!outFollow || !inFollow) return { allowed: false, reason: 'friends' };
    }
    if (normalizedVis === 'public' && video.authorIsPrivate !== false && !isOwner) {
      const isFollowing = await this._checkFollowStatus(viewerId, ownerId);
      if (!isFollowing) return { allowed: false, reason: 'followers' };
    }
    return { allowed: true, reason: null };
  }

  async getVideo(videoId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    // The cached value carries a signed playback URL and, for a private/PPV
    // Spark, the result of an access decision. It must never be replayed to a
    // different account on a shared device, so the viewer is part of the key.
    const cacheKey = `video_${videoId}_${currentUser?.uid || 'anonymous'}_${options.quality || ''}`;
    if (options.cacheFirst !== false) {
      const cached = this.cache.get(cacheKey);
      if (cached && !isPostExpired(cached)) return { success: true, video: cached, cached: true };
      if (cached) this.cache.delete(cacheKey);
    }

    const rawVideo = await this._resolvePostOrVideoDoc(videoId);
    if (!rawVideo) return { success: false, error: 'Video not found' };
    const video = this._formatVideoItem(rawVideo);
    const ownerId = video.authorId || video.userId;
    const isOwner = Boolean(currentUser?.uid && ownerId === currentUser.uid);

    // A direct Spark link is still a content surface: a blocked/blocked-by or
    // muted author must not be readable by id.
    if (!isOwner && currentUser?.uid && ownerId) {
      let hidden;
      try {
        hidden = await this._getHiddenAuthors(currentUser.uid);
      } catch {
        return { success: false, error: 'Video not found' };
      }
      if (hidden?.has?.(ownerId)) return { success: false, error: 'Video not found' };
    }

    const visibilityGate = await this._checkSparkViewerGate(video, ownerId, currentUser?.uid);
    if (!visibilityGate.allowed) {
      return {
        success: false,
        error: (visibilityGate.reason === 'deleted' || visibilityGate.reason === 'expired')
          ? 'Video not found'
          : 'Access denied',
      };
    }

    const isPublished = video._sourceCollection === 'posts'
      ? (video.status === 'published' || video.status === 'live')
      : (video.status === VIDEO_CONFIG.STATUS.READY || video.status === 'live');
    if (!isPublished && !isOwner) {
      return { success: false, error: 'Video is still processing' };
    }

    if (video._sourceCollection === 'posts') {
      await countersManager.applyAll({
        items: [video],
        collection: 'posts',
        fields: ['likes', 'comments', 'shares', 'saves', 'views', 'gifts', 'giftValue'],
        scope: 'stats',
      }).catch(logIgnored('src/services/videoService.js:753'));
      video.likes = video.stats?.likes ?? video.likes ?? null;
      video.comments = video.stats?.comments ?? video.comments ?? null;
      video.shares = video.stats?.shares ?? video.shares ?? null;
      video.saves = video.stats?.saves ?? video.saves ?? null;
      video.views = video.stats?.views ?? video.views ?? null;
      video.gifts = video.stats?.gifts ?? video.gifts ?? null;
    }

    if (
      featureFlagService.isEnabled('monetization.pay_per_view') &&
      (video.monetization?.type === 'pay_per_view' || video.monetization?.type === 'ppv') &&
      !isOwner
    ) {
      const hasAccess = await this._checkPayPerViewAccess(video.id, currentUser?.uid, video.canonicalPostId);
      if (!hasAccess) throw new VideoError('access-denied', 'Payment required.');
    }

    let signedUrl = null;
    if (video.muxPlaybackId && currentUser?.uid) {
      try {
        const { data: urlData } = await this.fns.getMuxPlaybackUrl({
          playbackId: video.muxPlaybackId,
          videoId: video.id,
          postId: video.canonicalPostId || video.id,
          quality: options.quality || VIDEO_CONFIG.TRANSCODING.DEFAULT_QUALITY,
        });
        signedUrl = urlData?.url || null;
        if (urlData?.thumbnailUrl) video.thumbnailUrl = urlData.thumbnailUrl;
        if (urlData?.storyboardUrl) video.storyboardUrl = urlData.storyboardUrl;
      } catch (err) {
        logger.warn('[Video] Playback URL signing note:', err?.message);
      }
    }

    if (video.muxPlaybackId && currentUser?.uid && video.playbackPolicy === 'signed' && !signedUrl) {
      // A signed playback cannot use the raw mux URL. Caching this result
      // poisoned the entry for the rest of the session, so a transient signing
      // failure made the Spark permanently unplayable until reload.
      return { success: false, error: 'Playback URL unavailable', retryable: true };
    }

    video.signedUrl = signedUrl;
    await this._hydrateVideoMediaUrls([video]).catch(logIgnored('videoService:hydrate-single-media'));
    video.availableQualities = ['auto', '1080p', '720p', '480p'];
    this.cache.set(cacheKey, video);

    if (options.subscribeToStats && currentUser && VIDEO_CONFIG.REAL_TIME.ENABLED) {
      const userCount = this.userListenerCounts.get(currentUser.uid) || 0;
      if (userCount < VIDEO_CONFIG.PERFORMANCE.REALTIME_LISTENER_LIMIT_PER_USER) {
        const videoCount = this.videoListenerCounts.get(video.id) || 0;
        if (videoCount < VIDEO_CONFIG.REAL_TIME.MAX_CONCURRENT_LISTENERS_PER_VIDEO) {
          this._subscribeToVideoStats(video.id, currentUser.uid, options.onStatsUpdate, video._sourceCollection);
        }
      }
    }
    return { success: true, video };
  }

  _subscribeToVideoStats(videoId, userId, callback, collectionName = 'posts') {
    const colName = collectionName === 'videos' ? 'videos' : 'posts';
    const videoRef = doc(this.firestore, colName, videoId);
    let cancelled = false;
    const rawUnsubscribe = onSnapshot(videoRef, async (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() || {};
      const overlaid = { ...data, stats: { ...(data.stats || {}) } };
      try {
        await countersManager.apply({
          data: overlaid,
          docPath: `${colName}/${videoId}`,
          fields: ['likes', 'views', 'comments'],
          scope: 'stats',
        });
      } catch (err) {
        logger.debug('[videoService] stats shard overlay failed', { videoId, error: err?.message });
      }
      if (cancelled) return;
      const s = overlaid.stats || {};
      callback({ likes: s.likes, views: s.views, comments: s.comments });
    }, (err) => logger.warn('[videoService] subscription error', err));
    const unsubscribe = () => {
      cancelled = true;
      rawUnsubscribe();
    };
    const key = `stats_${videoId}_${userId}`;
    const release = () => {
      const timer = this.realtimeTimerHandles.get(key);
      if (timer) {
        clearTimeout(timer);
        this.realtimeTimerHandles.delete(key);
      }
      const active = this.realtimeUnsubscribes.get(key);
      if (active) {
        active();
        this.realtimeUnsubscribes.delete(key);
        this.videoListenerCounts.set(videoId, Math.max(0, (this.videoListenerCounts.get(videoId) || 0) - 1));
        this.userListenerCounts.set(userId, Math.max(0, (this.userListenerCounts.get(userId) || 0) - 1));
      }
    };
    // Re-opening the same Spark must not leave the previous listener counted
    // (that drift eventually disables realtime stats for the whole session).
    if (this.realtimeUnsubscribes.has(key)) release();
    this.realtimeUnsubscribes.set(key, unsubscribe);
    this.videoListenerCounts.set(videoId, (this.videoListenerCounts.get(videoId) || 0) + 1);
    this.userListenerCounts.set(userId, (this.userListenerCounts.get(userId) || 0) + 1);
    const timer = setTimeout(() => {
      if (this.realtimeUnsubscribes.get(key) === unsubscribe) release();
    }, 5 * 60 * 1000);
    this.realtimeTimerHandles.set(key, timer);
  }

  async getVideosByUser(userId, options = {}) {
    await this.ensureInitialized();
    const isOwnerView = Boolean(options.viewerId && options.viewerId === userId);
    const isApprovedFollower = Boolean(options.isApprovedFollower);
    const pageLimit = options.limit || VIDEO_CONFIG.PERFORMANCE.PAGE_LIMIT;

    // Primary read: canonical `posts` where type == 'video'
    const postsRef = collection(this.firestore, 'posts');
    const postConstraints = [
      where('authorId', '==', userId),
      where('type', '==', 'video'),
      where('isDeleted', '==', false),
    ];
    if (!isOwnerView) {
      postConstraints.push(where('status', '==', 'published'));
      if (!isApprovedFollower) {
        postConstraints.push(where('authorIsPrivate', '==', false));
        postConstraints.push(where('visibility', '==', 'public'));
      }
    }
    const postHintKey = isOwnerView ? 'video_user_posts_owner' : 'video_user_posts_public';
    const legacyHintKey = isOwnerView ? 'video_user_legacy_owner' : 'video_user_legacy_public';

    const fetchUserPosts = async () => {
      if (!options.startAfterDoc && hasSparkIndexHint(postHintKey)) {
        const snap = await getDocs(query(postsRef, ...postConstraints, limit(Math.max(pageLimit * 2, 30)))).catch(() => ({ docs: [] }));
        return { docs: sortDocsByTimestampDesc(snap.docs, 'createdAt').slice(0, pageLimit), unordered: true };
      }
      try {
        const orderedConstraints = [...postConstraints, orderBy('createdAt', 'desc')];
        if (options.startAfterDoc) orderedConstraints.push(startAfter(options.startAfterDoc));
        const snap = await getDocs(query(postsRef, ...orderedConstraints, limit(pageLimit)));
        return { docs: snap.docs, unordered: false };
      } catch (err) {
        if (isMissingIndexError(err)) {
          markSparkIndexMissing(postHintKey);
          if (options.startAfterDoc) return { docs: [], unordered: true };
          const snap = await getDocs(query(postsRef, ...postConstraints, limit(Math.max(pageLimit * 2, 30)))).catch(() => ({ docs: [] }));
          return { docs: sortDocsByTimestampDesc(snap.docs, 'createdAt').slice(0, pageLimit), unordered: true };
        }
        return { docs: [], unordered: false };
      }
    };

    const videosRef = collection(this.firestore, 'videos');
    const legacyFilters = isOwnerView
      ? [where('userId', '==', userId), where('isDeleted', '==', false)]
      : [
          where('userId', '==', userId),
          where('isDeleted', '==', false),
          where('status', '==', VIDEO_CONFIG.STATUS.READY),
          where('visibility', '==', VIDEO_CONFIG.VISIBILITY.PUBLIC),
        ];

    const fetchUserLegacy = async () => {
      if (hasSparkIndexHint(legacyHintKey)) {
        const snap = await getDocs(query(videosRef, ...legacyFilters, limit(Math.max(pageLimit * 2, 30)))).catch(() => ({ docs: [] }));
        return { docs: sortDocsByTimestampDesc(snap.docs, 'createdAt').slice(0, pageLimit) };
      }
      try {
        const snap = await getDocs(query(videosRef, ...legacyFilters, orderBy('createdAt', 'desc'), limit(pageLimit)));
        return { docs: snap.docs };
      } catch (err) {
        if (isMissingIndexError(err)) {
          markSparkIndexMissing(legacyHintKey);
          const snap = await getDocs(query(videosRef, ...legacyFilters, limit(Math.max(pageLimit * 2, 30)))).catch(() => ({ docs: [] }));
          return { docs: sortDocsByTimestampDesc(snap.docs, 'createdAt').slice(0, pageLimit) };
        }
        return { docs: [] };
      }
    };

    const [postSnap, legacySnap] = await Promise.all([
      fetchUserPosts(),
      fetchUserLegacy(),
    ]);

    const seenIds = new Set();
    const merged = [];

    postSnap.docs.forEach((d) => {
      const formatted = this._formatVideoItem({ id: d.id, _sourceCollection: 'posts', ...d.data() });
      if (formatted && !seenIds.has(formatted.id)) {
        seenIds.add(formatted.id);
        merged.push(formatted);
      }
    });

    legacySnap.docs.forEach((d) => {
      const data = d.data() || {};
      const canonicalId = data.canonicalPostId || data.postId || d.id;
      if (seenIds.has(canonicalId) || seenIds.has(d.id)) return;
      seenIds.add(canonicalId);
      const formatted = this._formatVideoItem({ id: d.id, _sourceCollection: 'videos', ...data });
      if (formatted) merged.push(formatted);
    });

    const canonicalItems = merged.filter((item) => item._sourceCollection === 'posts');
    if (canonicalItems.length > 0) {
      await countersManager.applyAll({
        items: canonicalItems,
        collection: 'posts',
        fields: ['likes', 'comments', 'shares', 'saves', 'views', 'gifts', 'giftValue'],
        scope: 'stats',
        maxSyncItems: 8,
        skipDeferred: true,
      }).catch(logIgnored('src/services/videoService.js:922'));
      canonicalItems.forEach((item) => {
        item.likes = item.stats?.likes ?? item.likes ?? null;
        item.comments = item.stats?.comments ?? item.comments ?? null;
        item.shares = item.stats?.shares ?? item.shares ?? null;
        item.saves = item.stats?.saves ?? item.saves ?? null;
        item.views = item.stats?.views ?? item.views ?? null;
        item.gifts = item.stats?.gifts ?? item.gifts ?? null;
      });
    }

    await this._hydrateVideoMediaUrls(merged).catch(logIgnored('videoService:hydrate-user-media'));

    return {
      success: true,
      videos: merged.filter((video) => !isPostExpired(video)).slice(0, pageLimit),
      nextCursor: postSnap.docs.length ? postSnap.docs[postSnap.docs.length - 1] : null,
    };
  }

  async setVideoChapters(videoId, userId, chapters = []) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser || currentUser.uid !== userId) {
      throw new VideoError('permission-denied', 'Not authorized');
    }
    const target = await this._resolvePostOrVideoDoc(videoId);
    if (!target) throw new VideoError('not-found', 'Video not found');
    const ownerId = target.authorId || target.userId;
    if (ownerId !== userId) throw new VideoError('permission-denied', 'Only owner can set chapters');

    try {
      const res = await this.fns.setVideoChapters({
        videoId: target.id,
        postId: target.canonicalPostId || target.id,
        chapters,
      });
      this.cache.invalidateVideo(videoId);
      this.cache.invalidateVideo(target.id);
      return res.data || { success: true, chapters };
    } catch {
      const targetRef = doc(this.firestore, target._sourceCollection === 'videos' ? 'videos' : 'posts', target.id);
      await updateDoc(targetRef, { chapters, updatedAt: serverTimestamp() });
      this.cache.invalidateVideo(videoId);
      return { success: true, chapters };
    }
  }

  /**
   * Authors whose videos must not appear in the viewer's Sparks feed: blocked,
   * blocked-by and muted. Delegates to the graph spine's shared hidden-author
   * reader (bounded; a read failure propagates so the feed is withheld rather
   * than showing blocked/muted creators).
   */
  async _getHiddenAuthors(userId) {
    if (!userId || userId === 'anonymous_user') return new Set();
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(userId);
  }

  async _getRecommendationFeedback(userId) {
    if (!userId || userId === 'anonymous_user') {
      return { postIds: new Set(), signals: new Set() };
    }
    const cached = this.feedbackCache.get(userId);
    if (cached && Date.now() - cached.ts < 5 * 60 * 1000) return cached.value;
    const empty = { postIds: new Set(), signals: new Set() };
    try {
      const { collection, query, where, getDocs, limit } = await import('firebase/firestore');
      const snap = await getDocs(query(
        collection(this.firestore, 'user_feedback'),
        where('userId', '==', userId),
        limit(200),
      ));
      const postIds = new Set();
      const signals = new Set();
      snap.forEach((doc) => {
        const data = doc.data() || {};
        if (data.type !== 'demote' && data.reason !== 'not_interested' && data.reason !== 'hide') return;
        if (typeof data.postId === 'string' && data.postId) postIds.add(data.postId);
        for (const field of ['topics', 'tags', 'hashtags']) {
          if (!Array.isArray(data[field])) continue;
          for (const raw of data[field].slice(0, 20)) {
            const value = String(raw || '').trim().replace(/^#/, '').toLowerCase();
            if (value) signals.add(`${field === 'topics' ? 'topic' : 'tag'}_${value}`);
          }
        }
        if (typeof data.authorId === 'string' && data.authorId) signals.add(`creator_${data.authorId}`);
      });
      const value = { postIds, signals };
      if (!this.feedbackCache.has(userId) && this.feedbackCache.size >= 50) {
        this.feedbackCache.delete(this.feedbackCache.keys().next().value);
      }
      this.feedbackCache.set(userId, { value, ts: Date.now() });
      return value;
    } catch (error) {
      logger.debug('[Video] Recommendation feedback unavailable', { userId, error: error?.message });
      return empty;
    }
  }

  _diversifySparks(ranked, limit) {
    if (!Array.isArray(ranked) || ranked.length === 0) return [];
    const selected = [];
    const overflow = [];
    const creatorCounts = new Map();
    let lastCreator = null;
    for (const item of ranked) {
      const creator = item?.authorId || item?.creatorId || item?.creator?.id || item?.userId || item?.id;
      const count = creatorCounts.get(creator) || 0;
      if (creator === lastCreator || count >= 2) {
        overflow.push(item);
        continue;
      }
      selected.push(item);
      creatorCounts.set(creator, count + 1);
      lastCreator = creator;
      if (selected.length >= limit) break;
    }
    if (selected.length < limit) {
      const chosen = new Set(selected.map((item) => item.id));
      for (const item of overflow) {
        if (chosen.has(item.id)) continue;
        selected.push(item);
        if (selected.length >= limit) break;
      }
    }
    return selected.slice(0, limit);
  }

  _isSuppressedByFeedback(item, feedback) {
    if (!item || !feedback) return false;
    if (feedback.postIds?.has?.(item.id) || feedback.postIds?.has?.(item.canonicalPostId)) return true;
    const authorId = item.authorId || item.userId || item.creatorId || item.creator?.id;
    return Boolean(authorId && feedback.signals?.has?.(`creator_${authorId}`));
  }

  async recordRecommendationFeedback(videoId, reason = 'not_interested') {
    await this.ensureInitialized();
    const userId = this.auth?.currentUser?.uid;
    if (!userId) throw new Error('Authentication required');
    const { getFeedService } = await import('./feedService.js');
    await getFeedService().demotePost(userId, videoId, reason);
    this.feedbackCache.delete(userId);
    return { success: true };
  }

  async getVideoFeed(userId, options = {}) {
    let activeController = null;
    const feedUserKey = userId || 'anonymous_user';
    try {
    return trackLoadSpan(
      {
        category: 'sparks',
        label: `Load Sparks: ${options.feedType || 'sparks'}`,
        detail: options.cursor || options.lastDocSnapshot ? 'next page' : 'initial page',
        signal: options.signal,
      },
      async () => {
        await this.ensureInitialized();
        const { feedType = 'sparks', limit: pageLimit = 20, type = null, signal, cursor } = options;
        let { lastDocSnapshot } = options;
        let videoCursorSnapshot = null;
        const safeUserId = userId || 'anonymous_user';
        if (this.activeAbortControllers.has(safeUserId)) {
          this.activeAbortControllers.get(safeUserId).abort();
        }
        const controller = new AbortController();
        activeController = controller;
        this.activeAbortControllers.set(safeUserId, controller);
        if (signal) {
          signal.addEventListener('abort', () => controller.abort(), { once: true });
          if (signal.aborted) controller.abort();
        }
        const assertActive = () => {
          if (controller.signal.aborted) {
            const aborted = new Error('Sparks feed aborted');
            aborted.name = 'AbortError';
            throw aborted;
          }
        };

        const decodedCursor = (!lastDocSnapshot && cursor) ? decodeVideoCursor(cursor) : null;
        const hiddenAuthorsPromise = this._getHiddenAuthors(safeUserId);
        const feedbackPromise = this._getRecommendationFeedback(safeUserId);

        if (decodedCursor) {
          try {
            const [postCursorSnap, videoCursorSnap] = await Promise.all([
              decodedCursor.postId ? getDoc(doc(this.firestore, 'posts', decodedCursor.postId)) : Promise.resolve(null),
              decodedCursor.videoId ? getDoc(doc(this.firestore, 'videos', decodedCursor.videoId)) : Promise.resolve(null),
            ]);
            if (postCursorSnap?.exists?.()) lastDocSnapshot = postCursorSnap;
            if (videoCursorSnap?.exists?.()) videoCursorSnapshot = videoCursorSnap;
          } catch (err) {
            logger.warn('[Video] Could not resolve composite feed cursor:', err?.message);
          }
        } else if (!lastDocSnapshot && cursor) {
          try {
            const postCursorSnap = await getDoc(doc(this.firestore, 'posts', String(cursor)));
            if (postCursorSnap.exists()) {
              lastDocSnapshot = postCursorSnap;
            } else {
              const videoCursorSnap = await getDoc(doc(this.firestore, 'videos', String(cursor)));
              if (videoCursorSnap.exists()) videoCursorSnapshot = videoCursorSnap;
            }
          } catch (err) {
            logger.warn('[Video] Could not resolve feed cursor:', err?.message);
          }
        }

        assertActive();

        if ((feedType === 'following' || feedType === 'friends') && safeUserId !== 'anonymous_user') {
          try {
            const { getSocialGraphService } = await import('./socialGraphService.js');
            const graph = getSocialGraphService();
            const [followResult, followerResult, hiddenAuthors, feedback] = await Promise.all([
              graph.listEdges(safeUserId, 'following', { limit: 300 }),
              feedType === 'friends'
                ? graph.listEdges(safeUserId, 'followers', { limit: 300 })
                : Promise.resolve(null),
              hiddenAuthorsPromise,
              feedbackPromise,
            ]);
        let targetAuthorIds = Array.isArray(followResult?.ids) ? followResult.ids : [];

        if (feedType === 'friends' && targetAuthorIds.length > 0) {
          const followerSet = new Set(Array.isArray(followerResult?.ids) ? followerResult.ids : []);
          targetAuthorIds = targetAuthorIds.filter((id) => followerSet.has(id));
        }

        assertActive();
        targetAuthorIds = targetAuthorIds.filter((id) => id && !hiddenAuthors.has(id));

        if (targetAuthorIds.length === 0) {
          return { success: true, feed: [], hasMore: false, nextCursor: null };
        }

        const postsRef = collection(this.firestore, 'posts');
        const chunks = [];
        for (let i = 0; i < targetAuthorIds.length; i += IN_CHUNK) {
          chunks.push(targetAuthorIds.slice(i, i + IN_CHUNK));
        }

        const cursorCreatedAt = lastDocSnapshot?.data?.()?.createdAt || null;
        const relHintKey = 'video_rel_order';
        let usedUnorderedRel = false;
        let chunkFailures = 0;

        const queryRelChunk = async (chunk, ordered) => {
          const constraints = [
            where('authorId', 'in', chunk),
            where('status', '==', 'published'),
            where('isDeleted', '==', false),
            where('visibility', 'in', ['public', 'followers']),
            where('type', '==', 'video'),
          ];
          if (ordered) {
            constraints.push(orderBy('createdAt', 'desc'));
            if (cursorCreatedAt) constraints.push(startAfter(cursorCreatedAt));
          }
          constraints.push(limit(ordered ? pageLimit : Math.max(pageLimit * 2, 30)));
          return getDocs(query(postsRef, ...constraints));
        };

        let snaps;
        if (hasSparkIndexHint(relHintKey)) {
          if (cursorCreatedAt) {
            return { success: true, feed: [], hasMore: false, nextCursor: null };
          }
          usedUnorderedRel = true;
          snaps = await Promise.all(
            chunks.map((chunk) =>
              queryRelChunk(chunk, false).catch((chunkErr) => {
                chunkFailures += 1;
                logger.warn('[Video] Relationship feed author chunk failed', { feedType, chunkSize: chunk.length, error: chunkErr?.message });
                return { docs: [] };
              })
            )
          );
        } else {
          let sawMissingIndex = false;
          snaps = await Promise.all(
            chunks.map(async (chunk) => {
              try {
                return await queryRelChunk(chunk, true);
              } catch (chunkErr) {
                if (isMissingIndexError(chunkErr)) {
                  sawMissingIndex = true;
                  markSparkIndexMissing(relHintKey);
                  if (cursorCreatedAt) return { docs: [] };
                  try {
                    usedUnorderedRel = true;
                    return await queryRelChunk(chunk, false);
                  } catch (innerErr) {
                    chunkFailures += 1;
                    logger.warn('[Video] Relationship feed fallback chunk failed', { feedType, error: innerErr?.message });
                    return { docs: [] };
                  }
                }
                chunkFailures += 1;
                logger.warn('[Video] Relationship feed author chunk failed', {
                  feedType,
                  chunkSize: chunk.length,
                  error: chunkErr?.message,
                });
                return { docs: [] };
              }
            })
          );
          if (sawMissingIndex && cursorCreatedAt) {
            return { success: true, feed: [], hasMore: false, nextCursor: null };
          }
        }
        if (chunkFailures === chunks.length) {
          throw new Error('All relationship-feed author chunks failed');
        }

        const combined = [];
        const seen = new Set();
        snaps.forEach((s) => {
          s.docs.forEach((d) => {
            if (!seen.has(d.id)) {
              const item = { id: d.id, _sourceCollection: 'posts', ...d.data() };
              if (this._isSuppressedByFeedback(item, feedback)) return;
              seen.add(d.id);
              combined.push(this._formatVideoItem(item));
            }
          });
        });

        combined.sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() || new Date(a.createdAt || 0).getTime();
          const tb = b.createdAt?.toMillis?.() || new Date(b.createdAt || 0).getTime();
          return tb - ta;
        });

        const pageItems = combined
          .filter((v) => v && !isPostExpired(v))
          .slice(0, pageLimit)
          .filter((v) => v.videoUrl || v.muxPlaybackId);
        if (pageItems.length > 0) {
          await countersManager.applyAll({
            items: pageItems,
            collection: 'posts',
            fields: ['likes', 'comments', 'shares', 'saves', 'views', 'gifts', 'giftValue'],
            scope: 'stats',
            maxSyncItems: 6,
            syncTimeoutMs: 1800,
            skipDeferred: true,
          }).catch(logIgnored('src/services/videoService.js:1086'));
          pageItems.forEach((item) => {
            item.likes = item.stats?.likes ?? item.likes ?? null;
            item.comments = item.stats?.comments ?? item.comments ?? null;
            item.shares = item.stats?.shares ?? item.shares ?? null;
            item.saves = item.stats?.saves ?? item.saves ?? null;
            item.views = item.stats?.views ?? item.views ?? null;
            item.gifts = item.stats?.gifts ?? item.gifts ?? null;
          });
        }
        const [, hydrated] = await Promise.all([
          this._hydrateVideoMediaUrls(pageItems).catch(logIgnored('videoService:hydrate-rel-feed-media')),
          this._hydrateViewerVideoState(pageItems, safeUserId),
        ]);
        const nextCursor = !usedUnorderedRel && hydrated.length ? hydrated[hydrated.length - 1].id : null;
        const hasMoreChunks = !usedUnorderedRel && (combined.length > pageLimit || snaps.some((s) => s.docs.length >= pageLimit));
        return { success: true, feed: hydrated, hasMore: hasMoreChunks && Boolean(nextCursor), nextCursor };
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) throw err;
        logger.warn('[Video] Relationship feed failed', { feedType, error: err?.message });
        // A Following/Friends tab must never silently become the public Sparks
        // feed; that shows strangers under a relationship-only label.
        return {
          success: false,
          feed: [],
          hasMore: false,
          nextCursor: null,
          error: err?.message || 'relationship-feed-failed',
        };
      }
    }

    try {
      const postsRef = collection(this.firestore, 'posts');
      const fetchCap = pageLimit * VIDEO_CONFIG.PERFORMANCE.FEED_FETCH_MULTIPLIER;
      const sparksHintKey = 'video_sparks_order';
      const legacyHintKey = 'video_legacy_order';
      const publicFilters = [
        where('authorIsPrivate', '==', false),
        where('status', '==', 'published'),
        where('visibility', '==', 'public'),
        where('isDeleted', '==', false),
        where('type', '==', 'video'),
      ];

      let postDocs = [];
      let usedUnorderedPosts = false;
      const runUnorderedPosts = async () => {
        usedUnorderedPosts = true;
        if (lastDocSnapshot && lastDocSnapshot.ref?.parent?.id === 'posts') {
          return [];
        }
        // A failed read is not an empty page; let the outer catch return an
        // honest error instead of rendering "no Sparks".
        const snap = await getDocs(query(postsRef, ...publicFilters, limit(fetchCap)));
        return sortDocsByTimestampDesc(snap.docs, 'createdAt');
      };

      if (hasSparkIndexHint(sparksHintKey)) {
        postDocs = await runUnorderedPosts();
      } else {
        try {
          let postQ = query(
            postsRef,
            ...publicFilters,
            orderBy('createdAt', 'desc'),
            limit(fetchCap)
          );
          if (lastDocSnapshot && lastDocSnapshot.ref?.parent?.id === 'posts') {
            postQ = query(postQ, startAfter(lastDocSnapshot));
          }
          const postSnap = await getDocs(query(postQ, limit(fetchCap)));
          postDocs = postSnap.docs;
        } catch (primaryErr) {
          if (isMissingIndexError(primaryErr)) {
            markSparkIndexMissing(sparksHintKey);
            postDocs = await runUnorderedPosts();
          } else {
            logger.warn('[Video] Primary feed query failed; retrying unordered public query', {
              feedType,
              error: primaryErr?.message,
            });
            postDocs = await runUnorderedPosts();
          }
        }
      }

      assertActive();
      const rawItems = [];
      const seenCanonicalIds = new Set();

      postDocs.forEach((d) => {
        const data = d.data() || {};
        if (type && data.subType !== type && data.type !== type) return;
        seenCanonicalIds.add(d.id);
        rawItems.push({ id: d.id, _sourceCollection: 'posts', ...data });
      });

      // Merge any un-migrated legacy `videos` if needed to fill the page
      let legacyDocs = [];
      let usedUnorderedLegacy = false;
      if (rawItems.length < pageLimit) {
        const videosRef = collection(this.firestore, 'videos');
        const legacyBaseFilters = [
          where('isDeleted', '==', false),
          where('status', '==', VIDEO_CONFIG.STATUS.READY),
          where('visibility', '==', VIDEO_CONFIG.VISIBILITY.PUBLIC),
        ];
        if (type) legacyBaseFilters.push(where('type', '==', type));

        const hasLegacyCursor = Boolean(
          (lastDocSnapshot && lastDocSnapshot.ref?.parent?.id === 'videos') || videoCursorSnapshot
        );
        const runUnorderedLegacy = async () => {
          usedUnorderedLegacy = true;
          if (hasLegacyCursor) return [];
          const snap = await getDocs(query(videosRef, ...legacyBaseFilters, limit(fetchCap)));
          return sortDocsByTimestampDesc(snap.docs, 'createdAt');
        };

        if (hasSparkIndexHint(legacyHintKey)) {
          legacyDocs = await runUnorderedLegacy();
        } else {
          let legacyQ = query(
            videosRef,
            ...legacyBaseFilters,
            orderBy('createdAt', 'desc'),
            limit(fetchCap)
          );
          if (lastDocSnapshot && lastDocSnapshot.ref?.parent?.id === 'videos') {
            legacyQ = query(legacyQ, startAfter(lastDocSnapshot));
          } else if (videoCursorSnapshot) {
            legacyQ = query(legacyQ, startAfter(videoCursorSnapshot));
          }
          try {
            const legacySnap = await getDocs(query(legacyQ, limit(fetchCap)));
            legacyDocs = legacySnap.docs;
          } catch (legacyErr) {
            if (isMissingIndexError(legacyErr)) {
              markSparkIndexMissing(legacyHintKey);
              legacyDocs = await runUnorderedLegacy();
            } else {
              logger.warn('[Video] Legacy video feed query failed; serving canonical posts only', {
                feedType,
                error: legacyErr?.message,
              });
              legacyDocs = [];
            }
          }
        }
        legacyDocs.forEach((d) => {
          const data = d.data() || {};
          const linkedCanonical = data.canonicalPostId || data.postId || d.id;
          if (seenCanonicalIds.has(linkedCanonical) || seenCanonicalIds.has(d.id)) return;
          seenCanonicalIds.add(linkedCanonical);
          rawItems.push({ id: d.id, _sourceCollection: 'videos', ...data });
        });
      }

      const [hiddenAuthors, feedback] = await Promise.all([hiddenAuthorsPromise, feedbackPromise]);
      assertActive();
      const visibleItems = rawItems
        .filter((v) => !hiddenAuthors.has(v.authorId || v.userId || v.creatorId))
        .filter((v) => !this._isSuppressedByFeedback(v, feedback))
        .filter((v) => isSafeFeedItem(v) && !isPostExpired(v));

      assertActive();
      const formattedList = visibleItems
        .map((item) => this._formatVideoItem(item))
        .filter((v) => v && (v.videoUrl || v.muxPlaybackId) && isSafeFeedItem(v) && !isPostExpired(v));

      const needsPersonalizedRanking =
        (feedType === 'sparks' || feedType === 'for_you' || feedType === 'trending')
        && safeUserId !== 'anonymous_user'
        && formattedList.length > 1;

      const interestPromise = needsPersonalizedRanking
        ? import('./feedService.js')
          .then(({ getFeedService }) => getFeedService().getUserInterestVector(safeUserId))
          .catch((vectorErr) => {
            logger.debug('[Video] Interest vector unavailable; ranking without affinity', { error: vectorErr?.message });
            return {};
          })
        : Promise.resolve({});

      // Overlay canonical sharded engagement counters BEFORE personalized ranking
      // so engagement quality and viral velocity rank on real stats.
      const canonicalItems = formattedList.filter((item) => item._sourceCollection === 'posts');
      if (canonicalItems.length > 0) {
        await countersManager.applyAll({
          items: canonicalItems,
          collection: 'posts',
          fields: ['likes', 'comments', 'shares', 'saves', 'views', 'gifts', 'giftValue'],
          scope: 'stats',
          maxSyncItems: 6,
          syncTimeoutMs: 1800,
          skipDeferred: true,
        }).catch(logIgnored('src/services/videoService.js:1210'));
        canonicalItems.forEach((item) => {
          item.likes = item.stats?.likes ?? item.likes ?? null;
          item.comments = item.stats?.comments ?? item.comments ?? null;
          item.shares = item.stats?.shares ?? item.shares ?? null;
          item.saves = item.stats?.saves ?? item.saves ?? null;
          item.views = item.stats?.views ?? item.views ?? null;
          item.gifts = item.stats?.gifts ?? item.gifts ?? null;
        });
      }

      // Personalized re-ranking for Sparks / For-You using cached user interest vector,
      // multi-signal quality (saves/shares > comments > likes > views), freshness decay,
      // and consecutive-creator spacing — keeping cursor anchor on chronological/fetch order.
      let rankedList = formattedList;
      if (needsPersonalizedRanking) {
        try {
          const interestVector = await interestPromise;
          const scored = formattedList.map((item) => {
            const likes = Number(item.stats?.likes ?? item.likes ?? 0);
            const comments = Number(item.stats?.comments ?? item.comments ?? 0);
            const shares = Number(item.stats?.shares ?? item.shares ?? 0);
            const saves = Number(item.stats?.saves ?? item.saves ?? 0);
            const views = Number(item.stats?.views ?? item.views ?? 0);
            const weightedEngagement = (saves * 3.0) + (shares * 2.5) + (comments * 2.0) + (likes * 1.0) + Math.log1p(views) * 0.4;
            const createdMs = item.createdAt?.toMillis?.() || new Date(item.createdAt || Date.now()).getTime();
            const ageHours = Math.max(0, (Date.now() - createdMs) / 3600000);
            const freshness = Math.exp(-ageHours / 36);
            const tags = [
              ...(Array.isArray(item.hashtags) ? item.hashtags.map((t) => String(t).replace(/^#/, '').toLowerCase()) : []),
              ...(Array.isArray(item.topics) ? item.topics.map((t) => String(t).toLowerCase()) : []),
              item.creator?.id ? `creator:${item.creator.id}` : null,
            ].filter(Boolean);
            let affinity = 0;
            for (const tag of tags) {
              affinity += Number(interestVector?.[tag] || 0);
            }
            const disliked = tags.some((tag) => (
              feedback.signals?.has?.(`tag_${tag}`)
              || feedback.signals?.has?.(`topic_${tag}`)
            ));
            // `createSpark` writes a real `rankingScore: 0` for a new spark, so
            // `|| 0.5` fabricated a mid score for every unscored video — it beat
            // the whole freshness term and inverted the For-You order.
            const baseScore = (Number(item.rankingScore ?? 0) * 0.35) +
              (Math.log1p(weightedEngagement) * 0.25) +
              (freshness * 0.20) +
              (Math.min(2.5, Math.max(-1.0, affinity)) * 0.35);
            return { item, score: disliked ? baseScore * 0.22 : baseScore };
          });
          scored.sort((a, b) => b.score - a.score);
          rankedList = scored.map((s) => s.item);
        } catch (rankErr) {
          logger.warn('[Video] Personalized ranking failed; serving chronological order', {
            feedType,
            error: rankErr?.message,
          });
          rankedList = formattedList;
        }
      }

      const pageItems = this._diversifySparks(rankedList, pageLimit);
      const [, hydrated] = await Promise.all([
        this._hydrateVideoMediaUrls(pageItems).catch(logIgnored('videoService:hydrate-feed-media')),
        this._hydrateViewerVideoState(pageItems, safeUserId),
      ]);
      // The cursor must anchor on the last document actually SERVED in fetch
      // order. Ranking reorders `pageItems`, so slicing `postDocs` by count
      // pointed at documents that were fetched but never shown and skipped the
      // unserved half of the page. A merged feed needs one cursor per source.
      const servedIds = new Set(pageItems.map((item) => item.id));
      const servedPostDocs = postDocs.filter((d) => servedIds.has(d.id));
      const servedVideoDocs = legacyDocs.filter((d) => servedIds.has(d.id));
      const lastServedPostDoc = servedPostDocs[servedPostDocs.length - 1]
        || (pageItems.length === 0 && postDocs.length > 0 ? postDocs[postDocs.length - 1] : null);
      const lastServedVideoDoc = servedVideoDocs[servedVideoDocs.length - 1]
        || (pageItems.length === 0 && legacyDocs.length > 0 ? legacyDocs[legacyDocs.length - 1] : null);
      // The token always carries both anchors. A source with no served doc
      // keeps its previous anchor (null on page 1), so unserved-but-fetched
      // rows are retried instead of skipped — unless the whole page was filtered
      // out, in which case we advance past the scanned batch so scrolling never stalls.
      const nextCursor = (!usedUnorderedPosts || !usedUnorderedLegacy)
        ? encodeVideoCursor(
            usedUnorderedPosts ? null : lastServedPostDoc?.id,
            usedUnorderedLegacy ? null : lastServedVideoDoc?.id
          )
        : null;
      return {
        success: true,
        feed: hydrated,
        hasMore: (!usedUnorderedPosts && postDocs.length >= fetchCap) || (!usedUnorderedLegacy && legacyDocs.length >= fetchCap) || (rankedList.length > pageLimit && Boolean(nextCursor)),
        nextCursor,
      };
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) throw err;
      logger.warn('[Video] Feed query failed:', err?.message);
      return { success: false, feed: [], hasMore: false, nextCursor: null, error: err?.message || 'video-feed-failed' };
    }
      }
    );
    } finally {
      if (activeController && this.activeAbortControllers.get(feedUserKey) === activeController) {
        this.activeAbortControllers.delete(feedUserKey);
      }
    }
  }

  async likeVideo(videoId) {
    await this.ensureInitialized();
    if (!navigator.onLine) {
      await this.offlineQueue.add('like', { videoId });
      return { success: true, offlineQueued: true };
    }
    return dedupeRequest(`like_${videoId}`, async () => {
      const res = await this.fns.likeVideo({ videoId, postId: videoId });
      this.cache.invalidateVideo(videoId);
      if (res?.data?.action === 'liked') {
        import('./productAnalyticsService.js')
          .then(({ recordProductEvent }) => recordProductEvent('creator_interaction', { targetId: res.data.postId || videoId }))
          .catch((err) => logger.debug('Product video-like event skipped', { videoId, error: err?.message }));
      }
      return res.data;
    });
  }

  async shareVideo(videoId, platform = 'arvdoul') {
    await this.ensureInitialized();
    if (!navigator.onLine) {
      await this.offlineQueue.add('share', { videoId, platform });
      return { success: true, offlineQueued: true };
    }
    try {
      const res = await this.fns.shareVideo({ videoId, postId: videoId, platform });
      this.cache.invalidateVideo(videoId);
      return res.data;
    } catch (e) {
      logger.warn('Video share counter not recorded', { videoId, platform, error: e?.message });
      return { success: false, counted: false };
    }
  }

  async recordVideoView(videoId, watchData) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) return { success: false, reason: 'unauthenticated' };

    const rl = rateLimiter.checkAndHit(`video:view:${currentUser.uid}`, {
      max: VIDEO_CONFIG.PERFORMANCE.VIEW_RATE_LIMIT_MAX || 120,
      windowMs: 60000,
    });
    if (!rl.allowed) return { success: false, reason: 'rate_limited' };

    const today = new Date().toISOString().split('T')[0];
    const viewKey = `video:viewed:${currentUser.uid}:${videoId}:${today}`;
    if (rateLimiter.isAllowed(viewKey, { max: 1, windowMs: 24 * 60 * 60 * 1000 }).count >= 1) {
      return { success: false, reason: 'already_viewed_today' };
    }
    rateLimiter.checkAndHit(viewKey, { max: 1, windowMs: 24 * 60 * 60 * 1000 });

    const res = await this.fns.recordVideoView({ videoId, postId: videoId, ...watchData });
    this.cache.invalidateVideo(videoId);
    return res.data;
  }

  /**
   * Public metadata for a paid Spark the viewer has not unlocked. `getVideo`
   * refuses the document at that point, so the paywall needs its own bounded
   * read to show a real price instead of a bare "Payment required" error.
   */
  async getVideoPaywallInfo(videoId) {
    await this.ensureInitialized();
    const currentUser = this.auth?.currentUser || null;
    const raw = await this._resolvePostOrVideoDoc(videoId);
    if (!raw) return null;
    const video = this._formatVideoItem(raw);
    const ownerId = video.authorId || video.userId || null;
    const isOwner = Boolean(currentUser?.uid && ownerId === currentUser.uid);
    if (!isOwner && currentUser?.uid && ownerId) {
      let hidden;
      try {
        hidden = await this._getHiddenAuthors(currentUser.uid);
      } catch {
        return null;
      }
      if (hidden?.has?.(ownerId)) return null;
    }
    const gate = await this._checkSparkViewerGate(video, ownerId, currentUser?.uid);
    if (!gate.allowed) return null;
    const isPublished = video._sourceCollection === 'posts'
      ? (video.status === 'published' || video.status === 'live')
      : (video.status === VIDEO_CONFIG.STATUS.READY || video.status === 'live');
    if (!isPublished && !isOwner) return null;
    const price = Number(video.monetization?.price || 0);
    const hasAccess = isOwner || (currentUser?.uid
      ? await this._checkPayPerViewAccess(video.id, currentUser.uid, video.canonicalPostId)
      : false);
    return {
      id: video.id,
      title: video.title || video.caption || null,
      ownerId,
      price,
      hasAccess,
      thumbnailUrl: video.thumbnailUrl || video.thumbnails?.[0] || null,
      monetizationType: video.monetization?.type || null,
    };
  }

  async purchaseVideoAccess(videoId, expectedPrice = null) {
    await this.ensureInitialized();
    return dedupeRequest(`ppv_${videoId}_${expectedPrice ?? 'none'}`, async () => {
      const res = (await this.fns.payPerView({
        videoId,
        postId: videoId,
        ...(Number.isInteger(Number(expectedPrice)) ? { expectedPrice: Number(expectedPrice) } : {}),
      })).data;
      this.cache.invalidateVideo(videoId);
      if (res?.postId && res.postId !== videoId) {
        this.cache.invalidateVideo(res.postId);
      }
      // The unlock debits the viewer's coins; the wallet's 15s balance cache
      // must not keep rendering the pre-purchase total.
      try {
        const { getMonetizationService } = await import('./monetizationService.js');
        getMonetizationService()?.invalidateBalanceCache?.();
      } catch (error) { logIgnored('src/services/videoService.js:purchase-balance-cache')(error); }
      return res;
    });
  }

  async sendTip(videoId, amount, message) {
    await this.ensureInitialized();
    if (amount < VIDEO_CONFIG.MONETIZATION.TIPS.MIN_AMOUNT || amount > VIDEO_CONFIG.MONETIZATION.TIPS.MAX_AMOUNT) {
      throw new VideoError('invalid-tip', `Tip amount must be between ${VIDEO_CONFIG.MONETIZATION.TIPS.MIN_AMOUNT} and ${VIDEO_CONFIG.MONETIZATION.TIPS.MAX_AMOUNT}`);
    }
    const res = await this.fns.sendTip({ videoId, postId: videoId, amount, message, idempotencyKey: newIdempotencyKey() });
    if (res.data?.success !== false) {
      const { getMonetizationService } = await import('./monetizationService.js');
      getMonetizationService().invalidateBalanceCache();
    }
    return res.data;
  }

  async getWatermarkedDownloadUrl(videoId) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new VideoError('unauthenticated', 'Login required');
    const video = await this.getVideo(videoId);
    if (!video.success) throw new VideoError('not-found', 'Video not found');
    const ownerId = video.video.authorId || video.video.userId;
    const isOwner = ownerId === currentUser.uid;
    const allowDownload =
      video.video.allowDownload !== false &&
      video.video.distributionSettings?.allowDownloads !== false;
    if (!isOwner && !allowDownload) {
      throw new VideoError('permission-denied', 'Creator disabled downloads for this video.');
    }

    const directCandidates = [video.video.downloadUrl, video.video.originalVideoUrl, video.video.signedUrl, video.video.videoUrl];
    const directMp4 = directCandidates.find(
      (u) => typeof u === 'string' && /^https?:\/\//i.test(u) && !/\.m3u8(\?|#|$)/i.test(u)
    );
    if (directMp4) {
      return { success: true, url: directMp4, watermarked: false };
    }

    const { data } = await this.fns.getMuxPlaybackUrl({
      playbackId: video.video.muxPlaybackId,
      videoId: video.video.id,
      postId: video.video.canonicalPostId || video.video.id,
      watermarked: true,
      download: true,
    });
    if (!data?.url || /\.m3u8(\?|#|$)/i.test(data.url)) {
      throw new VideoError('unavailable', 'Downloadable MP4 source is not ready yet.');
    }
    return { success: true, url: data.url, watermarked: Boolean(data.watermarked) };
  }

  async getAudioLibrary(options = {}) {
    await this.ensureInitialized();
    const maxTracks = Number(options.limit) || 50;
    const cacheKey = `audio_library_${maxTracks}`;
    if (options.cacheFirst !== false) {
      const cached = this.cache.get(cacheKey);
      if (cached) return cached;
    }
    const tracksRef = collection(this.firestore, VIDEO_CONFIG.AUDIO_LIBRARY.COLLECTION);
    let tracks = [];
    if (hasSparkIndexHint('video_audio_order')) {
      const snap = await getDocs(query(tracksRef, limit(maxTracks))).catch(() => ({ docs: [] }));
      tracks = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    } else {
      try {
        const snap = await getDocs(query(tracksRef, orderBy('popularity', 'desc'), limit(maxTracks)));
        tracks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      } catch (err) {
        if (isMissingIndexError(err)) markSparkIndexMissing('video_audio_order');
        const snap = await getDocs(query(tracksRef, limit(maxTracks))).catch(() => ({ docs: [] }));
        tracks = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
      }
    }
    const result = { success: true, tracks };
    this.cache.set(cacheKey, result);
    return result;
  }

  async applyEffect(videoId, effect) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new VideoError('unauthenticated', 'Login required');
    if (!VIDEO_CONFIG.EFFECTS.AVAILABLE_FILTERS.includes(effect)) {
      throw new VideoError('invalid-effect', `Effect "${effect}" not supported`);
    }
    const target = await this._resolvePostOrVideoDoc(videoId);
    if (!target) throw new VideoError('not-found', 'Video not found');
    const ownerId = target.authorId || target.userId;
    if (ownerId !== currentUser.uid) throw new VideoError('permission-denied', 'Only owner can apply effects');
    const targetRef = doc(this.firestore, target._sourceCollection === 'videos' ? 'videos' : 'posts', target.id);
    await updateDoc(targetRef, { 'effects.filter': effect, updatedAt: serverTimestamp() });
    this.cache.invalidateVideo(videoId);
    return { success: true, effect };
  }

  async createDuet(originalVideoId, file, metadata = {}) {
    await this.ensureInitialized();
    const safeFile = typeof file === 'string' ? file : undefined;
    const res = await this.fns.createDuet({ originalVideoId, file: safeFile, metadata });
    return res.data;
  }

  async createStitch(originalVideoId, file, metadata = {}) {
    await this.ensureInitialized();
    const safeFile = typeof file === 'string' ? file : undefined;
    const res = await this.fns.createStitch({ originalVideoId, file: safeFile, metadata });
    return res.data;
  }

  async reportVideo(videoId, reason) {
    await this.ensureInitialized();
    const res = await this.fns.reportVideo({ videoId, postId: videoId, reason });
    return res.data;
  }

  // Real server-side persistence: users/{uid}/saved_videos/{videoId} (owner-
  // only per rules). The snapshot is the source of truth for the Watch Later
  // list; the public saves counter is server-owned and is never touched here.
  async saveVideo(videoId, userId) {
    await this.ensureInitialized();
    if (!userId) throw new Error('userId is required to save a video');
    const resolved = await this._resolvePostOrVideoDoc(videoId);
    const data = resolved || {};
    // The server writes `saved_videos/{primaryId}`, where primaryId is the
    // canonical post id. Writing the client snapshot under the caller-supplied
    // legacy video id produced a second, snapshotless row ("Saved video" with
    // no thumbnail) and made remove-from-saved a no-op. Ask the server first
    // and store the snapshot on the same document id it uses.
    const serverResult = await this.fns.toggleVideoSave({ videoId, save: true });
    const canonicalId = serverResult?.data?.postId || data.canonicalPostId || data.id || videoId;
    const savedRef = doc(this.firestore, 'users', userId, 'saved_videos', canonicalId);
    const savedSnap = await getDoc(savedRef);
    const alreadySaved = Boolean(savedSnap.exists() && savedSnap.data()?.snapshot);
    if (!alreadySaved) {
      await setDoc(savedRef, {
        videoId: canonicalId,
        postId: canonicalId,
        savedAt: serverTimestamp(),
        snapshot: {
          id: canonicalId,
          videoId,
          canonicalPostId: canonicalId,
          muxPlaybackId: data.muxPlaybackId || null,
          title: data.title || data.content?.slice(0, 50) || '',
          videoUrl: data.videoUrl || data.url || (Array.isArray(data.media) ? data.media.find(m => m.type === 'video')?.url : '') || '',
          thumbnail: data.thumbnail || data.thumbnailUrl || (Array.isArray(data.media) ? data.media.find(m => m.preview || m.thumbnailUrl)?.thumbnailUrl || data.media.find(m => m.preview)?.preview : '') || '',
          creator: data.creator || {
            name: resolveActorName([data.authorName], data.authorId || data.userId),
            username: deriveHandle(data.authorUsername) || '',
            avatar: getSafeAvatarUrl(data.authorPhoto, resolveActorName([data.authorName], data.authorId || data.userId), data.authorId || data.userId),
            id: data.authorId || data.userId,
          },
          authorId: data.authorId || data.userId || null,
          duration: data.duration || 0,
          createdAt: data.createdAt || null,
        },
      }, { merge: true });
    }
    // Clean up the duplicate row older clients wrote under the raw video id.
    if (canonicalId !== videoId) {
      await deleteDoc(doc(this.firestore, 'users', userId, 'saved_videos', videoId)).catch(logIgnored('src/services/videoService.js:1562'));
    }
    this.cache.invalidateVideo(videoId);
    this.cache.invalidateVideo(canonicalId);
    removeWarmSaved(userId);
    const serverSaidNoop = serverResult?.data?.action === 'noop';
    if (!alreadySaved && !serverSaidNoop) {
      import('./productAnalyticsService.js')
        .then(({ recordProductEvent }) => recordProductEvent('content_saved', { targetId: canonicalId }))
        .catch((err) => logger.debug('Product video-save event skipped', { canonicalId, error: err?.message }));
    }
    return {
      success: true,
      saved: true,
      action: serverSaidNoop ? 'noop' : 'saved',
      alreadySaved: serverSaidNoop || alreadySaved,
    };
  }

  async unsaveVideo(videoId, userId) {
    await this.ensureInitialized();
    if (!userId) throw new Error('userId is required to unsave a video');
    const resolved = await this._resolvePostOrVideoDoc(videoId).catch(() => null);
    const canonicalId = resolved?.canonicalPostId || resolved?.id || videoId;
    // The authoritative server path deletes `saved_videos/{primaryId}` and
    // decrements the counter. Doing only a client delete under the legacy id
    // left the server row (and the counter) intact, so the item returned on
    // the next load.
    const serverResult = await this.fns.toggleVideoSave({ videoId, save: false });
    await deleteDoc(doc(this.firestore, 'users', userId, 'saved_videos', canonicalId)).catch(logIgnored('src/services/videoService.js:1579'));
    if (canonicalId !== videoId) {
      await deleteDoc(doc(this.firestore, 'users', userId, 'saved_videos', videoId)).catch(logIgnored('src/services/videoService.js:1581'));
    }
    this.cache.invalidateVideo(videoId);
    this.cache.invalidateVideo(canonicalId);
    removeWarmSaved(userId);
    const already = serverResult?.data?.action === 'noop';
    return {
      success: true,
      saved: false,
      action: already ? 'noop' : 'unsaved',
      alreadyUnsaved: already,
    };
  }

  /**
   * Viewer-specific like/save state for one Spark/Video across canonical
   * `posts/{id}/likes/{uid}` + `videos/{id}/likes/{uid}` and `users/{uid}/saved_videos`.
   */
  async getViewerVideoState(videoId, userId) {
    if (!videoId || !userId) return { liked: false, saved: false };
    await this.ensureInitialized();
    const resolved = await this._resolvePostOrVideoDoc(videoId).catch(() => null);
    const canonicalId = resolved?.canonicalPostId || resolved?.id || videoId;
    const lookupIds = canonicalId === videoId ? [videoId] : [videoId, canonicalId];
    const extraLookupIds = lookupIds.filter((id) => id !== videoId);
    const [postLikeSnap, videoLikeSnap, ...savedAndExtraSnaps] = await Promise.all([
      getDoc(doc(this.firestore, 'posts', videoId, 'likes', userId)).catch(() => null),
      getDoc(doc(this.firestore, 'videos', videoId, 'likes', userId)).catch(() => null),
      ...lookupIds.map((id) => getDoc(doc(this.firestore, 'users', userId, 'saved_videos', id)).catch(() => null)),
      ...extraLookupIds.flatMap((id) => [
        getDoc(doc(this.firestore, 'posts', id, 'likes', userId)).catch(() => null),
        getDoc(doc(this.firestore, 'videos', id, 'likes', userId)).catch(() => null),
      ]),
    ]);
    const savedSnaps = savedAndExtraSnaps.slice(0, lookupIds.length);
    const extraLikeSnaps = savedAndExtraSnaps.slice(lookupIds.length);
    return {
      liked: Boolean(postLikeSnap?.exists?.())
        || Boolean(videoLikeSnap?.exists?.())
        || extraLikeSnaps.some((snap) => Boolean(snap?.exists?.())),
      saved: savedSnaps.some((snap) => Boolean(snap?.exists?.())),
    };
  }

  async _hydrateViewerVideoState(videos, userId) {
    if (!userId || userId === 'anonymous_user' || !Array.isArray(videos) || videos.length === 0) return videos;
    const ids = videos.map((v) => v?.id).filter(Boolean);
    if (ids.length === 0) return videos;

    const lookupIdsAll = Array.from(new Set(videos.flatMap((v) => [v?.id, v?.canonicalPostId, v?.postId]).filter(Boolean)));
    const chunks = [];
    for (let i = 0; i < lookupIdsAll.length; i += IN_CHUNK) {
      chunks.push(lookupIdsAll.slice(i, i + IN_CHUNK));
    }

    const savedIds = new Set();
    const likedIds = new Set();
    let likedPostsQuerySucceeded = false;

    const savedCol = collection(this.firestore, 'users', userId, 'saved_videos');
    const likedCol = collection(this.firestore, 'users', userId, 'liked_posts');

    await Promise.all([
      Promise.all(
        chunks.map((chunk) =>
          getDocs(query(savedCol, where(documentId(), 'in', chunk), limit(chunk.length)))
            .then((snap) => snap.forEach((d) => savedIds.add(d.id)))
        )
      ).catch(() => {
        // Denied/absent read leaves saved state unresolved.
      }),
      Promise.all(
        chunks.map((chunk) =>
          getDocs(query(likedCol, where(documentId(), 'in', chunk), limit(chunk.length)))
            .then((snap) => snap.forEach((d) => likedIds.add(d.id)))
        )
      )
        .then(() => {
          likedPostsQuerySucceeded = true;
        })
        .catch(() => {
          likedPostsQuerySucceeded = false;
        }),
    ]);

    // Canonical `posts` likes always write `users/{uid}/liked_posts/{primaryId}`
    // atomically. Only probe per-item subcollections when `liked_posts` failed
    // or the item originates from legacy `videos`.
    const missingVideos = videos.filter((v) => {
      if (!v?.id) return false;
      const itemKeys = [v.id, v.canonicalPostId, v.postId].filter(Boolean);
      if (itemKeys.some((id) => likedIds.has(id))) return false;
      return !likedPostsQuerySucceeded || v._sourceCollection === 'videos';
    });

    if (missingVideos.length > 0) {
      await Promise.all(missingVideos.map(async (v) => {
        const lookupIds = Array.from(new Set([v.id, v.canonicalPostId, v.postId].filter(Boolean)));
        try {
          const snaps = await Promise.all(lookupIds.flatMap((id) => [
            getDoc(doc(this.firestore, 'posts', id, 'likes', userId)).catch(() => null),
            ...(v._sourceCollection === 'videos' || !likedPostsQuerySucceeded
              ? [getDoc(doc(this.firestore, 'videos', id, 'likes', userId)).catch(() => null)]
              : []),
          ]));
          if (snaps.some((snap) => snap?.exists?.())) lookupIds.forEach((id) => likedIds.add(id));
        } catch (error) { logIgnored('src/services/videoService.js:2002')(error);
          // Denied/absent resolves to not liked.
        }
      }));
    }

    return videos.map((v) => (v?.id
      ? {
          ...v,
          isLiked: [v.id, v.canonicalPostId, v.postId].filter(Boolean).some((id) => likedIds.has(id)),
          isSaved: savedIds.has(v.id) || savedIds.has(v.canonicalPostId) || savedIds.has(v.postId),
        }
      : v));
  }

  async getSavedVideos(userId, { limit: max = 50, startAfter: cursorId = null } = {}) {
    await this.ensureInitialized();
    try {
      const colRef = collection(this.firestore, 'users', userId, 'saved_videos');
      let q = query(colRef, orderBy('savedAt', 'desc'), limit(max + 1));
      if (cursorId) {
        const cursorSnap = await getDoc(doc(colRef, cursorId));
        if (!cursorSnap.exists()) return { items: [], hasMore: false, nextCursor: null };
        q = query(q, startAfter(cursorSnap));
      }
      const snap = await getDocs(q);
      const docs = snap.docs.slice(0, max);
      const hasMore = snap.docs.length > max;
      const nextCursor = hasMore ? docs[docs.length - 1].id : null;
      const rows = docs.map((d) => {
        const data = d.data() || {};
        return {
          id: d.id,
          videoId: data.videoId || d.id,
          canonicalPostId: data.postId || data.videoId || d.id,
          savedAt: data.savedAt?.toDate?.()?.toISOString() || data.savedAt || null,
          ...(data.snapshot || {}),
        };
      });

      // A saved row is a snapshot, not a grant of access. Re-resolve the live
      // post/video so a Spark made private, followers-only, deleted, unpublished
      // or moderated after it was saved disappears from Watch Later. Point reads
      // (not a `documentId in` list) keep one private row from denying the whole
      // page under the rules.
      const hidden = await this._getHiddenAuthors(userId);
      const revalidateRow = async (row) => {
        const canonical = row.canonicalPostId || row.id;
        const postSnap = await getDoc(doc(this.firestore, 'posts', canonical)).catch(() => null);
        let source = postSnap?.exists?.()
          ? { ...(postSnap.data() || {}), _sourceCollection: 'posts' }
          : null;
        if (!source) {
          const videoSnap = await getDoc(doc(this.firestore, 'videos', canonical)).catch(() => null);
          if (videoSnap?.exists?.()) {
            source = { ...(videoSnap.data() || {}), _sourceCollection: 'videos' };
          }
        }
        if (!source || source.isDeleted === true) return null;
        const ownerId = source.authorId || source.userId || row.authorId || row.creator?.id || null;
        if (!ownerId) return null;
        if (userId && ownerId !== userId && hidden.has(ownerId)) return null;
        const gate = await this._checkSparkViewerGate(source, ownerId, userId);
        if (!gate.allowed) return null;
        const published = source._sourceCollection === 'posts'
          ? (source.status === 'published' || source.status === 'live')
          : (source.status === VIDEO_CONFIG.STATUS.READY || source.status === 'live');
        if (!published && ownerId !== userId) return null;

        const media = Array.isArray(source.media) ? source.media : [];
        const videoMedia = media.find((m) => m.type === 'video') || media[0] || {};
        const creatorName = resolveActorName([source.authorName], source.authorId || source.userId);
        return {
          ...row,
          ...source,
          id: row.id,
          videoId: row.videoId,
          canonicalPostId: row.canonicalPostId,
          savedAt: row.savedAt,
          title: source.title || source.content?.slice(0, 60) || row.title || '',
          videoUrl: source.videoUrl || source.url || videoMedia.url || row.videoUrl || '',
          thumbnail: source.thumbnail || source.thumbnailUrl || videoMedia.thumbnailUrl || videoMedia.preview || row.thumbnail || '',
          creator: {
            name: creatorName,
            username: deriveHandle(source.authorUsername) || '',
            avatar: getSafeAvatarUrl(source.authorPhoto, creatorName, ownerId),
            id: ownerId,
          },
          authorId: ownerId,
        };
      };
      const visibleRows = (await Promise.all(rows.map(revalidateRow))).filter(Boolean);
      return { items: visibleRows, hasMore, nextCursor };
    } catch (err) {
      throw new Error(`Failed to load saved videos: ${err.message}`);
    }
  }

  async getWatchNext(videoId) {
    await this.ensureInitialized();
    const res = await this.fns.getVideoRecommendations({ videoId });
    const recommendations = Array.isArray(res.data.recommendations) ? res.data.recommendations : [];
    const viewerId = this.auth?.currentUser?.uid || null;
    if (!viewerId) return recommendations.filter((video) => !isPostExpired(video));
    // Fail closed: a hidden-author read failure must not make a blocked or
    // muted creator reappear through the watch-next rail. The screen already
    // renders an error state when this rejects.
    const hidden = await this._getHiddenAuthors(viewerId);
    return recommendations.filter((video) => {
      const authorId = video.authorId || video.userId || video.creatorId;
      if (isPostExpired(video)) return false;
      return !authorId || authorId === viewerId || !hidden.has(authorId);
    });
  }

  async _validateVideoFile(file, metadata, userId, videoType) {
    const errors = [];
    const userRef = doc(this.firestore, 'users', userId);
    const userSnap = await getDoc(userRef);
    const tier = userSnap.exists() ? (userSnap.data().subscription?.tier || 'free') : 'free';
    const maxSize = VIDEO_CONFIG.UPLOAD.MAX_FILE_SIZE[tier] || VIDEO_CONFIG.UPLOAD.MAX_FILE_SIZE.free;
    if (file.size > maxSize) errors.push(`File too large (max ${(maxSize / (1024 * 1024)).toFixed(0)}MB for ${tier} tier)`);
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const mime = file.type || '';
    const isSupported = VIDEO_CONFIG.UPLOAD.SUPPORTED_FORMATS.includes(ext) || VIDEO_CONFIG.UPLOAD.SUPPORTED_FORMATS.some(f => mime.includes(f));
    if (!isSupported) errors.push(`Unsupported format: ${ext || mime}`);
    const duration = metadata.duration;
    if (!duration || duration < VIDEO_CONFIG.UPLOAD.MIN_DURATION) errors.push(`Video too short (min ${VIDEO_CONFIG.UPLOAD.MIN_DURATION}s)`);
    if (videoType === VIDEO_CONFIG.VIDEO_TYPES.REEL && duration > VIDEO_CONFIG.REEL.MAX_DURATION) errors.push(`Sparks cannot exceed ${VIDEO_CONFIG.REEL.MAX_DURATION}s`);
    else if (duration > VIDEO_CONFIG.UPLOAD.MAX_DURATION) errors.push(`Video too long (max ${VIDEO_CONFIG.UPLOAD.MAX_DURATION}s)`);
    return { valid: errors.length === 0, errors };
  }

  async _checkFollowStatus(followerId, followingId) {
    if (!followerId || !followingId) return false;
    // Resolve through the graph spine: a legacy edge at an arbitrary document id
    // is still a real follow, and the deterministic point read cannot see it.
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edge = await getSocialGraphService().getRelationship(followerId, followingId);
      return Boolean(edge?.isFollowing);
    } catch (err) {
      logger.warn('[Video] follow status lookup failed; denying gated Spark', {
        followerId, followingId, error: err?.message,
      });
      return false;
    }
  }

  async _checkPayPerViewAccess(videoId, userId, canonicalPostId = null) {
    if (!userId) return false;
    // The server records a purchase under the canonical post id when one
    // exists, but legacy Sparks are still addressed by their media id. Accept
    // either key so a paid viewer is not locked out of an older Spark. Use one
    // actor-equality query: a point read of the absent key would be denied by
    // `resource.data.userId == uid()` and reject the whole check.
    const ids = [...new Set([canonicalPostId, videoId].filter(Boolean))]
      .map((id) => `${userId}_${id}`);
    if (ids.length === 0) return false;
    const snap = await getDocs(query(
      collection(this.firestore, 'video_purchases'),
      where('userId', '==', userId),
      where(documentId(), 'in', ids),
      limit(ids.length),
    ));
    return !snap.empty;
  }

  async _hydrateVideoMediaUrls(videos = []) {
    if (!Array.isArray(videos) || videos.length === 0) return videos;
    const targets = [];
    for (const v of videos) {
      if (!v || typeof v !== 'object') continue;
      const vidUrl = v.signedUrl || v.videoUrl || v.mediaUrl || '';
      const vidPath = (vidUrl ? extractSupabaseStoragePath(vidUrl) : null) || v.storagePath || null;
      if (vidPath && (!vidUrl || String(vidUrl).startsWith('supabase://') || isSignedUrlExpiringSoon(vidUrl))) {
        targets.push({ video: v, field: 'video', candidate: vidPath });
      }
      const thumbUrl = v.thumbnailUrl || '';
      const thumbPath = thumbUrl ? extractSupabaseStoragePath(thumbUrl) : null;
      if (thumbPath && (String(thumbUrl).startsWith('supabase://') || isSignedUrlExpiringSoon(thumbUrl))) {
        targets.push({ video: v, field: 'thumb', candidate: thumbPath });
      }
    }
    if (targets.length === 0) return videos;
    const resolved = await resolveMediaUrls(targets.map((t) => t.candidate), { expiresIn: 1800 }).catch(() => []);
    targets.forEach((t, idx) => {
      const fresh = resolved[idx];
      if (!fresh) return;
      if (t.field === 'video') {
        t.video.videoUrl = fresh;
        t.video.mediaUrl = fresh;
        if (t.video.signedUrl !== undefined) t.video.signedUrl = fresh;
      } else {
        t.video.thumbnailUrl = fresh;
      }
    });
    return videos;
  }

  getStats() {
    return {
      cacheSize: this.cache.size,
      initialized: this.initialized,
      activeListeners: this.realtimeUnsubscribes.size,
      videoListenerCounts: this.videoListenerCounts.size,
    };
  }
  clearCache() { this.cache.clear(); logger.warn('// Cache cleared'); }
  destroy() {
    for (const timer of this.realtimeTimerHandles.values()) clearTimeout(timer);
    this.realtimeTimerHandles.clear();
    for (const unsub of this.realtimeUnsubscribes.values()) unsub();
    this.realtimeUnsubscribes.clear();
    this.videoListenerCounts.clear();
    this.userListenerCounts.clear();
    this.clearCache();
    this.initialized = false;
    this.initPromise = null;
    logger.warn('// Service destroyed');
  }
}

let instance = null;
export function getVideoService() {
  if (!instance) instance = new UltimateVideoService();
  return instance;
}

const videoService = {
  initialize: () => getVideoService().initialize(),
  ensureInitialized: () => getVideoService().ensureInitialized(),
  uploadVideo: (f, m, o) => getVideoService().uploadVideo(f, m, o),
  getMuxPlaybackUrl: (opts) => getVideoService().getMuxPlaybackUrl(opts),
  deleteVideo: (vid) => getVideoService().deleteVideo(vid),
  getVideo: (id, o) => getVideoService().getVideo(id, o),
  getVideosByUser: (uid, o) => getVideoService().getVideosByUser(uid, o),
  getVideoFeed: (uid, o) => getVideoService().getVideoFeed(uid, o),
  recordRecommendationFeedback: (vid, reason) => getVideoService().recordRecommendationFeedback(vid, reason),
  likeVideo: (vid) => getVideoService().likeVideo(vid),
  recordVideoView: (vid, wd) => getVideoService().recordVideoView(vid, wd),
  shareVideo: (vid, p) => getVideoService().shareVideo(vid, p),
  purchaseVideoAccess: (vid, price) => getVideoService().purchaseVideoAccess(vid, price),
  getVideoPaywallInfo: (vid) => getVideoService().getVideoPaywallInfo(vid),
  sendTip: (vid, amt, msg) => getVideoService().sendTip(vid, amt, msg),
  setVideoChapters: (vid, uid, ch) => getVideoService().setVideoChapters(vid, uid, ch),
  getAudioLibrary: (o) => getVideoService().getAudioLibrary(o),
  applyEffect: (vid, e) => getVideoService().applyEffect(vid, e),
  createDuet: (orig, file, meta) => getVideoService().createDuet(orig, file, meta),
  createStitch: (orig, file, meta) => getVideoService().createStitch(orig, file, meta),
  reportVideo: (vid, reason) => getVideoService().reportVideo(vid, reason),
  saveVideo: (vid, uid) => getVideoService().saveVideo(vid, uid),
  unsaveVideo: (vid, uid) => getVideoService().unsaveVideo(vid, uid),
  getViewerVideoState: (vid, uid) => getVideoService().getViewerVideoState(vid, uid),
  getSavedVideos: (uid, opts) => getVideoService().getSavedVideos(uid, opts),
  getWatchNext: (vid) => getVideoService().getWatchNext(vid),
  getWatermarkedDownloadUrl: (vid) => getVideoService().getWatermarkedDownloadUrl(vid),
  getService: getVideoService,
  purgeVideoQueueForOwner: (uid) => getVideoService().offlineQueue.purgeOwner(uid),
  getStats: () => getVideoService().getStats(),
  clearCache: () => getVideoService().clearCache(),
  destroy: () => getVideoService().destroy(),
};

export default videoService;