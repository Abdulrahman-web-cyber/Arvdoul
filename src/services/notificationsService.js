// src/services/notificationsService.js

import { getFirestoreInstance, getAuthInstance, getMessagingInstance } from '../firebase/firebase.js';
import { cacheManager } from '../utils/CacheManager.js';
import { logger } from '../utils/Logger.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { openDB } from 'idb';
import QuickLRU from 'quick-lru';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
import { playUiSound } from '../hooks/useSound.js';
import { syncPushDeviceToSupabase } from './supabaseEdgeClient.js';
import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';

// SAFE BROWSER GLOBALS
const hasWindow = typeof window !== 'undefined';
const hasNotification = hasWindow && 'Notification' in window;
const hasServiceWorker = hasWindow && 'serviceWorker' in navigator;
const isOnline = () => (hasWindow ? navigator.onLine : true);

function safeLocalStorageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeLocalStorageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (e) {
    logger.warn('Push-token localStorage write failed', { key, error: e?.message });
  }
}
function safeLocalStorageRemove(key) {
  try { localStorage.removeItem(key); } catch (e) {
    logger.warn('Push-token localStorage remove failed', { key, error: e?.message });
  }
}

//  OFFLINE QUEUE (IndexedDB with idb library, cursor iteration)
const NOTIFICATIONS_OFFLINE_DB = 'arvdoul_notifications_offline';

/**
 * Drop every queued notification op owned by `uid` from the device-local
 * queue. Module-level so it can run on sign-out even when the notifications
 * service was never initialized this session (in which case its instance queue
 * is null but the IndexedDB store may still hold a previous session's ops).
 */
export async function purgeNotificationQueueForOwner(uid) {
  if (!uid || typeof indexedDB === 'undefined') return 0;
  try {
    const db = await openDB(NOTIFICATIONS_OFFLINE_DB, 1, {
      upgrade(upgradeDb) {
        if (!upgradeDb.objectStoreNames.contains('queue')) {
          upgradeDb.createObjectStore('queue', { autoIncrement: true });
        }
      },
    });
    const all = await db.getAll('queue');
    const keys = await db.getAllKeys('queue');
    let removed = 0;
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].ownerUid === uid) {
        await db.delete('queue', keys[i]);
        removed += 1;
      }
    }
    return removed;
  } catch (e) {
    logger.warn('notification offline queue purge failed', { error: e?.message });
    return 0;
  }
}

class OfflineNotificationQueue {
  constructor(service) {
    this.service = service;
    this.dbPromise = openDB(NOTIFICATIONS_OFFLINE_DB, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('queue')) {
          db.createObjectStore('queue', { autoIncrement: true });
        }
      },
    });
    this.isProcessing = false;
    this.onlineHandler = () => this.processAll();
    if (hasWindow) {
      window.addEventListener('online', this.onlineHandler);
    }
  }

  async add(operation, params) {
    // Resolve and persist the owner so a later drain can prove which account
    // queued the op. Without this a notification queued by account A drained
    // under account B on the same device — sending/marking-read as the wrong
    // user. The owner comes from the live session; `params` never carries it.
    const ownerUid = this.service?.authMethods?.getCurrentUser?.()?.uid || null;
    const db = await this.dbPromise;
    const tx = db.transaction('queue', 'readwrite');
    const store = tx.objectStore('queue');
    await store.add({ operation, params, ownerUid, timestamp: Date.now() });
    await tx.done;
    this.processAll();
  }

  /** Drop every queued op owned by `uid` (account switch / sign-out). */
  async purgeOwner(uid) {
    if (!uid) return 0;
    await this.dbPromise;
    const all = await this.getAll();
    const owned = all.filter((item) => item.ownerUid === uid);
    for (const item of owned) await this.delete(item.id);
    return owned.length;
  }

  async getAll() {
    const db = await this.dbPromise;
    const tx = db.transaction('queue', 'readonly');
    const store = tx.objectStore('queue');
    const items = [];
    let cursor = await store.openCursor();
    while (cursor) {
      items.push({ id: cursor.key, ...cursor.value });
      cursor = await cursor.continue();
    }
    return items;
  }

  async delete(id) {
    const db = await this.dbPromise;
    const tx = db.transaction('queue', 'readwrite');
    await tx.objectStore('queue').delete(id);
    await tx.done;
  }

  async processAll() {
    if (!this.service || !this.service.initialized || this.isProcessing) return;
    this.isProcessing = true;
    // Only replay ops owned by the live session. A queued notification belongs
    // to the account that created it; replaying it under a different signed-in
    // account would send/mark-read as the wrong user. Ops with no recorded
    // owner (queued before this field existed) are skipped rather than guessed.
    const sessionUid = this.service?.authMethods?.getCurrentUser?.()?.uid || null;
    const queue = await this.getAll();
    for (const item of queue) {
      if (!sessionUid || item.ownerUid !== sessionUid) continue;
      try {
        if (item.operation === 'sendNotification') {
          const payload = item.params?.notificationData ? item.params : { notificationData: item.params, options: {} };
          await this.service._sendNotificationViaCF(payload);
        } else if (item.operation === 'markAsRead') {
          try {
            await this.service._markReadViaCF(item.params);
          } catch (markErr) {
            if (this.service._isCallableUnavailableError?.(markErr) && item.params?.notificationId && item.params?.userId) {
              await this.service._fallbackMarkNotificationAsRead(item.params.notificationId, item.params.userId);
            } else {
              throw markErr;
            }
          }
        }
        await this.delete(item.id);
      } catch (err) {
        const code = String(err?.code || '').toLowerCase();
        const permanent =
          code.includes('permission-denied') ||
          code.includes('invalid-argument') ||
          code.includes('unauthenticated') ||
          code.includes('failed-precondition') ||
          code.includes('not-found') ||
          code.includes('unimplemented');
        if (permanent || Date.now() - item.timestamp > 7 * 24 * 60 * 60 * 1000) {
          await this.delete(item.id);
        }
      }
    }
    this.isProcessing = false;
  }

  destroy() {
    if (hasWindow) {
      window.removeEventListener('online', this.onlineHandler);
    }
  }
}

//  CONFIGURATION (expanded)
const NOTIFICATIONS_CONFIG = {
  TYPES: {
    LIKE: 'like',
    COMMENT: 'comment',
    REPLY: 'reply',
    MENTION: 'mention',
    SHARE: 'share',
    REPOST: 'repost',
    QUOTE: 'quote',
    FOLLOW: 'follow',
    FOLLOW_REQUEST: 'follow_request',
    FOLLOW_ACCEPTED: 'follow_accepted',
    FRIEND_REQUEST: 'friend_request',
    FRIEND_ACCEPTED: 'friend_accepted',
    MESSAGE: 'message',
    GROUP_MESSAGE: 'group_message',
    MESSAGE_REQUEST: 'message_request',
    VOICE_CALL: 'voice_call',
    VIDEO_CALL: 'video_call',
    POST_APPROVED: 'post_approved',
    POST_DENIED: 'post_denied',
    VIDEO_UPLOADED: 'video_uploaded',
    LIVE_STARTED: 'live_started',
    TRENDING: 'trending',
    COINS_EARNED: 'coins_earned',
    GIFT_RECEIVED: 'gift_received',
    PAYMENT_RECEIVED: 'payment_received',
    WITHDRAWAL_APPROVED: 'withdrawal_approved',
    SUBSCRIPTION_RENEWAL: 'subscription_renewal',
    ACHIEVEMENT_UNLOCKED: 'achievement_unlocked',
    LEVEL_UP: 'level_up',
    BADGE_EARNED: 'badge_earned',
    MILESTONE_REACHED: 'milestone_reached',
    SYSTEM_ALERT: 'system_alert',
    MAINTENANCE: 'maintenance',
    POLICY_UPDATE: 'policy_update',
    SECURITY_ALERT: 'security_alert',
    VERIFICATION: 'verification',
    PROMOTIONAL: 'promotional',
    NEW_FEATURE: 'new_feature',
    EVENT_INVITE: 'event_invite',
    POLL_ENDING: 'poll_ending',
    REMINDER: 'reminder',
    ROYALTY_PROMOTION: 'royalty_promotion',
    ROYALTY_DEMOTION: 'royalty_demotion',
    POPULARITY_PROMOTION: 'popularity_promotion',
    COIN_REWARD: 'coin_reward',
    DAILY_STREAK: 'daily_streak',
    CREATOR_PAYOUT: 'creator_payout',
    AD_REVENUE: 'ad_revenue',
    LIVE_GIFT: 'live_gift',
    POST_MONETIZED: 'post_monetized',
    VIBE_REACTION: 'vibe_reaction',
    VIBE_REPLY: 'vibe_reply',
    VIBE_SHARE: 'vibe_share',
    VIBE_MILESTONE: 'vibe_milestone',
    COMMUNITY_ANNOUNCEMENT: 'community_announcement',
    COMMUNITY_ACTIVITY: 'community_activity',
    INCOMING_CALL: 'incoming_call',
    MISSED_CALL: 'missed_call',
    CREATOR_REQUEST: 'creator_request',
    ROYAL_ANNOUNCEMENT: 'royal_announcement',
    CHANNEL_MENTION: 'channel_mention',
  },
  PERFORMANCE: {
    CACHE_EXPIRY: 300000,
    PAGE_LIMIT: 50,
    BATCH_SIZE: 1000,
    MAX_CACHE_ENTRIES: 200,
    MAX_LATENCY_ENTRIES: 100,
    MAX_SUBSCRIPTIONS: 50,
    RETRY_STRATEGY: { MAX_ATTEMPTS: 3, BACKOFF_FACTOR: 2, INITIAL_DELAY: 1000 },
    NOTIFICATION_SHARDS: 10,
  },
  TOKEN: {
    MAX_TOKENS_PER_USER: 10,
    OLD_TOKEN_CLEANUP_DAYS: 30,
    REFRESH_INTERVAL_MS: 24 * 60 * 60 * 1000,
  },
};

//  LRU CACHE with TTL
class LRUCacheWithTTL {
  constructor(maxSize, ttlMs) {
    this.cache = new QuickLRU({ maxSize });
    this.ttl = ttlMs;
  }
  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > this.ttl) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }
  set(key, value) {
    this.cache.set(key, { value, timestamp: Date.now() });
  }
  delete(key) { this.cache.delete(key); }
  clear() { this.cache.clear(); }
  get size() { return this.cache.size; }
}

//  UTILITIES
function enhanceError(error, defaultMessage) {
  const code = error?.code || 'unknown';
  const message = {
    'permission-denied': 'You do not have permission.',
    'unauthenticated': 'Please sign in.',
    'not-found': 'Notification not found.',
    'already-exists': 'Already exists.',
    'resource-exhausted': 'Rate limit exceeded.',
    'unavailable': 'Service unavailable.',
  }[code] || defaultMessage || 'Notification operation failed';
  const err = new Error(message);
  err.code = code;
  err.original = error;
  err.timestamp = new Date().toISOString();
  return err;
}

function deepMerge(target, source) {
  for (const key in source) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      target[key] = deepMerge(target[key] || {}, source[key]);
    } else {
      target[key] = source[key];
    }
  }
  return target;
}

//  MAIN SERVICE CLASS
class UltimateNotificationsService {
  constructor() {
    this.firestore = null;
    this.auth = null;
    this.messaging = null;
    this.fs = null;
    this.initialized = false;
    this.initPromise = null;

    // Cloud Functions references
    this.cfSendNotification = null;
    this.cfMarkRead = null;
    this.cfMarkAllRead = null;
    this.cfDeleteNotification = null;
    this.cfGetNotifications = null;
    this.cfGetNotificationStats = null;
    this.cfCreateBulkJob = null;

    // Caches
    this.notificationsCache = new LRUCacheWithTTL(NOTIFICATIONS_CONFIG.PERFORMANCE.MAX_CACHE_ENTRIES, NOTIFICATIONS_CONFIG.PERFORMANCE.CACHE_EXPIRY);
    this.userPreferencesCache = new LRUCacheWithTTL(200, 5 * 60 * 1000);
    // Notification docs carry the sender (`senderId`); a notification from a
    // party the viewer has since blocked (either direction) or muted must not
    // render. N231 stopped *new* writes; this hides already-delivered rows.
    this.hiddenSendersCache = new LRUCacheWithTTL(200, 60 * 1000);
    this.realtimeSubscriptions = new Map();
    this._sharedNotifChannels = new Map();
    this._unreadAdjustment = new Map();
    this._unreadTotalCache = new Map();
    this._inflightUnreadTotal = new Map();
    this._statsCache = new Map();
    this._inflightStats = new Map();
    this.tokenRefreshInterval = null;
    this._pushRegistrationPromise = null;
    this.offlineQueue = null; // set after init
    this.dedupeCache = new Map();
    this.dedupeCleanupInterval = null;
    this.onlineHandlerBound = null;
    this.metrics = {
      notificationsSent: 0,
      notificationsDelivered: 0,
      notificationsOpened: 0,
      notificationsClicked: 0,
      deliveryLatency: [],
      cacheHits: 0,
      cacheMisses: 0,
      errors: 0,
      tokensRefreshed: 0,
    };

  }

  //  INITIALIZATION
  async ensureInitialized() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = trackLoadSpan(
      { category: 'notifications', label: 'Notifications init', detail: 'Firestore + callable setup' },
      async () => {
        try {
          const [firebase, authMod, callableMod, firestoreInstance, authInstance] = await Promise.all([
            import('firebase/firestore'),
            import('firebase/auth'),
            import('./callableService.js'),
            getFirestoreInstance(),
            getAuthInstance(),
          ]);

          this.firestore = firestoreInstance;
          this.auth = authInstance;
          this.messaging = null;
          this.messagingMethods = null;
          this.fs = {
            collection: firebase.collection,
            doc: firebase.doc,
            getDoc: firebase.getDoc,
            getDocs: firebase.getDocs,
            setDoc: firebase.setDoc,
            updateDoc: firebase.updateDoc,
            deleteDoc: firebase.deleteDoc,
            query: firebase.query,
            where: firebase.where,
            orderBy: firebase.orderBy,
            limit: firebase.limit,
            startAfter: firebase.startAfter,
            serverTimestamp: firebase.serverTimestamp,
            increment: firebase.increment,
            arrayUnion: firebase.arrayUnion,
            arrayRemove: firebase.arrayRemove,
            writeBatch: firebase.writeBatch,
            onSnapshot: firebase.onSnapshot,
            getCountFromServer: firebase.getCountFromServer,
            runTransaction: firebase.runTransaction,
            Timestamp: firebase.Timestamp
          };

          this.authMethods = {
            getCurrentUser: () => this.auth.currentUser,
            onAuthStateChanged: authMod.onAuthStateChanged
          };

          const { makeCallable, FUNCTIONS, isCallableUnavailableError } = callableMod;
          const cf = makeCallable;
          this._isCallableUnavailableError = isCallableUnavailableError;
          this.cfSendNotification = cf(FUNCTIONS.SEND_NOTIFICATION);
          this.cfMarkRead = cf(FUNCTIONS.MARK_NOTIFICATION_READ);
          this.cfMarkAllRead = cf(FUNCTIONS.MARK_ALL_NOTIFICATIONS_READ);
          this.cfDeleteNotification = cf(FUNCTIONS.DELETE_NOTIFICATION);
          this.cfGetNotifications = cf(FUNCTIONS.GET_USER_NOTIFICATIONS);
          this.cfGetNotificationStats = cf(FUNCTIONS.GET_NOTIFICATION_STATS);
          this.cfCreateBulkJob = cf(FUNCTIONS.CREATE_BULK_NOTIFICATION_JOB);

          this.offlineQueue = new OfflineNotificationQueue(this);

          const schedulePushSync = (uid) => {
            if (!uid || !hasWindow || !hasNotification || Notification.permission !== 'granted') return;
            const run = () => {
              if (!this.initialized) return;
              this.ensurePushRegistration(uid).catch((err) => {
                logger.debug('[Notifications] Push session sync skipped', { error: err?.message });
              });
            };
            if (typeof window.requestIdleCallback === 'function') {
              window.requestIdleCallback(run, { timeout: 1500 });
            } else {
              unrefTimer(setTimeout(run, 1000));
            }
          };

          const syncPushSession = (user) => {
            if (user && hasWindow) {
              schedulePushSync(user.uid);
            } else {
              if (this.tokenRefreshInterval) {
                clearInterval(this.tokenRefreshInterval);
                this.tokenRefreshInterval = null;
              }
              if (typeof this._pushMessageUnsub === 'function') {
                try { this._pushMessageUnsub(); } catch (unsubErr) { logger.warn('Push listener cleanup failed', { error: unsubErr?.message }); }
                this._pushMessageUnsub = null;
              }
              if (this._swPushMessageHandler && hasServiceWorker) {
                try { navigator.serviceWorker.removeEventListener?.('message', this._swPushMessageHandler); } catch (unsubErr) { logger.warn('SW push listener cleanup failed', { error: unsubErr?.message }); }
                this._swPushMessageHandler = null;
              }
            }
          };
          this.authMethods.onAuthStateChanged(this.auth, syncPushSession);

          this.dedupeCleanupInterval = unrefTimer(setInterval(() => {
            const now = Date.now();
            for (const [key, ts] of this.dedupeCache.entries()) {
              if (now - ts > 60000) this.dedupeCache.delete(key);
            }
          }, 60000));

          this.offlineQueue.processAll();
          this.initialized = true;
          const existingAuthUser = this.authMethods.getCurrentUser?.();
          if (existingAuthUser?.uid) {
            schedulePushSync(existingAuthUser.uid);
          }
        } catch (err) {
          logger.error('[Notifications] ❌ Init failed', err);
          this.initPromise = null;
          throw enhanceError(err, 'Failed to initialize notifications service');
        }
      }
    );

    return this.initPromise;
  }

  async _ensureMessagingMod() {
    if (this.messaging && this.messagingMethods) {
      return { messaging: this.messaging, messagingMethods: this.messagingMethods };
    }
    if (this._messagingInitPromise) return this._messagingInitPromise;

    this._messagingInitPromise = (async () => {
      try {
        const [messagingMod, messaging] = await Promise.all([
          import('firebase/messaging'),
          getMessagingInstance().catch((messagingError) => {
            logger.warn('[Notifications] Push messaging unavailable', messagingError?.message || messagingError);
            return null;
          }),
        ]);
        this.messagingMethods = {
          getToken: messagingMod.getToken,
          onMessage: messagingMod.onMessage,
          deleteToken: messagingMod.deleteToken,
          isSupported: messagingMod.isSupported,
        };
        this.messaging = messaging;
        return { messaging: this.messaging, messagingMethods: this.messagingMethods };
      } catch (err) {
        logIgnored('src/services/notificationsService.js:ensureMessagingMod')(err);
        return { messaging: null, messagingMethods: null };
      } finally {
        this._messagingInitPromise = null;
      }
    })();

    return this._messagingInitPromise;
  }

  async _ensureInitialized() {
    return this.ensureInitialized();
  }

  async initialize() {
    return this.ensureInitialized();
  }

  //  CORE NOTIFICATION METHODS (via Cloud Functions)
  async sendNotification(notificationData, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.authMethods.getCurrentUser();
    if (!currentUser) throw new Error('Must be logged in to send notifications');

    // DND check (client-side early exit for own notifications only;
    // user_settings is owner-only and the server CF enforces recipient DND authoritatively).
    if (notificationData?.recipientId && currentUser.uid === notificationData.recipientId) {
      try {
        const prefs = await this.getUserNotificationPreferences(notificationData.recipientId);
        if (prefs?.doNotDisturb?.enabled) {
          const isDNDActive = this._isDNDActive(prefs.doNotDisturb);
          if (isDNDActive && notificationData.priority !== 'high') {
            return { skipped: true, reason: 'DND active' };
          }
        }
      } catch (prefErr) {
        logger.debug('[Notifications] DND preference read skipped', { error: prefErr?.message });
      }
    }

    if (!isOnline()) {
      await this.offlineQueue.add('sendNotification', { notificationData, options });
      return { success: true, offlineQueued: true };
    }
    try {
      // UX guard against notification spam (server CF validates + rate-limits authoritatively).
      const rl = rateLimiter.checkAndHit(`notif:send:${currentUser.uid}`, { max: 120, windowMs: 60000 });
      if (!rl.allowed) {
        return { skipped: true, reason: 'rate_limited' };
      }

      const result = await this.cfSendNotification({ notificationData, options });
      this.metrics.notificationsSent++;
      auditLogger.log('notification.sent', {
        userId: currentUser.uid,
        meta: {
          type: notificationData.type || null,
          recipientIdHash: notificationData.recipientId ? String(notificationData.recipientId).split('').reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7).toString(36) : null,
          priority: notificationData.priority || 'normal',
        },
      });
      return result.data;
    } catch (err) {
      this.metrics.errors++;
      const code = String(err?.code || '').toLowerCase();
      const nonRetryable =
        code.includes('permission-denied') ||
        code.includes('invalid-argument') ||
        code.includes('unauthenticated') ||
        code.includes('failed-precondition') ||
        code.includes('not-found') ||
        code.includes('unimplemented');
      if (!nonRetryable) {
        await this.offlineQueue.add('sendNotification', { notificationData, options });
      }
      throw enhanceError(err, 'Failed to send notification');
    }
  }

  async getUserNotifications(userId, options = {}) {
    return trackLoadSpan(
      {
        category: 'notifications',
        label: 'Load notifications',
        detail: options.cursor ? 'next page' : 'inbox page',
      },
      async (span) => {
        await this.ensureInitialized();
        const cacheKey = `notifications_${userId}_${options.limit || 20}_${options.cursor || ''}`;
        const cached = this.notificationsCache.get(cacheKey);
        if (cached && options.cacheFirst !== false) {
          this.metrics.cacheHits++;
          span?.setOutcome?.('hit');
          return { ...cached, cached: true };
        }
        this.metrics.cacheMisses++;

        try {
          const [result, hidden] = await Promise.all([
            this.cfGetNotifications({ userId, options }),
            this._getHiddenSenders(userId),
          ]);
          const data = result.data;
          const filtered = { ...data, notifications: this._filterHiddenSenders(data.notifications || [], hidden) };
          this.notificationsCache.set(cacheKey, filtered);
          return filtered;
        } catch (err) {
          if (this._isCallableUnavailableError?.(err)) {
            try {
              const pageSize = Math.min(Math.max(1, Number(options.limit) || 20), 50);
              const notifsRef = this.fs.collection(this.firestore, 'users', userId, 'notifications');
              let cursorDoc = null;
              if (options.cursor) {
                cursorDoc = await this.fs.getDoc(this.fs.doc(notifsRef, options.cursor)).catch(() => null);
                if (!cursorDoc?.exists?.()) {
                  return { success: true, notifications: [], nextCursor: null, hasMore: false, cursorExpired: true };
                }
              }
              const hiddenPromise = this._getHiddenSenders(userId);
              let snap;
              try {
                snap = await this.fs.getDocs(this.fs.query(
                  notifsRef,
                  this.fs.orderBy('createdAt', 'desc'),
                  ...(cursorDoc ? [this.fs.startAfter(cursorDoc)] : []),
                  this.fs.limit(pageSize)
                ));
              } catch (orderErr) {
                logger.warn('[Notifications] ordered inbox fallback failed; reading unsorted page', {
                  error: orderErr?.message,
                });
                snap = await this.fs.getDocs(this.fs.query(
                  notifsRef,
                  ...(cursorDoc ? [this.fs.startAfter(cursorDoc)] : []),
                  this.fs.limit(pageSize)
                ));
              }
              const hidden = await hiddenPromise;
              const rawList = snap.docs
                .map((d) => ({ id: d.id, ...d.data() }))
                .sort((a, b) => {
                  const ta = a.createdAt?.toMillis?.() ?? new Date(a.createdAt || 0).getTime();
                  const tb = b.createdAt?.toMillis?.() ?? new Date(b.createdAt || 0).getTime();
                  return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
                });
              const filtered = {
                success: true,
                notifications: this._filterHiddenSenders(rawList, hidden),
                nextCursor: snap.docs[snap.docs.length - 1]?.id || null,
                hasMore: snap.docs.length === pageSize,
              };
              this.notificationsCache.set(cacheKey, filtered);
              return filtered;
            } catch (fallbackErr) {
              throw enhanceError(fallbackErr, 'Failed to fetch notifications');
            }
          }
          throw enhanceError(err, 'Failed to fetch notifications');
        }
      }
    );
  }

  async markNotificationAsRead(notificationId, userId) {
    await this.ensureInitialized();
    if (!isOnline()) {
      await this.offlineQueue.add('markAsRead', { notificationId, userId });
      // The row is read locally but the shard still counts it. Without this
      // local offset the badge stayed at the old total until the queue drained.
      const prev = this._readUnreadAdjustment(userId) || { zeroedAt: 0, delta: 0 };
      this._writeUnreadAdjustment(userId, { ...prev, delta: (prev.delta || 0) + 1 });
      this._invalidateUserCache(userId);
      this._notifyCountChanged();
      return { success: true, offlineQueued: true };
    }
    try {
      const result = await this.cfMarkRead({ notificationId, userId });
      // The server decremented one unread shard only for a row that was still
      // unread. `alreadyRead` (and a missing row) must not consume a local
      // offset or the badge under-counts a different notification.
      if (result?.data?.success && !result?.data?.alreadyRead) {
        this._consumeUnreadAdjustment(userId);
      }
      this._invalidateUserCache(userId);
      this._notifyCountChanged();
      return result.data;
    } catch (err) {
      if (this._isCallableUnavailableError?.(err)) {
        return this._fallbackMarkNotificationAsRead(notificationId, userId);
      }
      const code = String(err?.code || '').toLowerCase();
      const nonRetryable =
        code.includes('permission-denied') ||
        code.includes('invalid-argument') ||
        code.includes('unauthenticated') ||
        code.includes('failed-precondition') ||
        code.includes('not-found') ||
        code.includes('unimplemented');
      if (!nonRetryable) {
        await this.offlineQueue.add('markAsRead', { notificationId, userId });
      }
      throw enhanceError(err, 'Failed to mark read');
    }
  }

  async _fallbackMarkNotificationAsRead(notificationId, userId) {
    try {
      const notifRef = this.fs.doc(this.firestore, 'users', userId, 'notifications', notificationId);
      // `null` means the pre-read failed; never claim the row was unread and
      // subtract a badge the server may already have decremented.
      let wasUnread = null;
      try {
        const snap = await this.fs.getDoc(notifRef);
        wasUnread = snap.exists() && snap.data()?.read !== true;
      } catch (error) { logIgnored('src/services/notificationsService.js:681')(error);
        // Proceed with update when pre-read fails.
      }
      await this.fs.updateDoc(notifRef, { read: true, readAt: this.fs.serverTimestamp() });
      if (wasUnread === true) {
        const prev = this._readUnreadAdjustment(userId) || { zeroedAt: 0, delta: 0 };
        this._writeUnreadAdjustment(userId, { ...prev, delta: (prev.delta || 0) + 1 });
      }
      this._invalidateUserCache(userId);
      this._notifyCountChanged();
      return { success: true, fallback: true };
    } catch (fallbackErr) {
      throw enhanceError(fallbackErr, 'Failed to mark read');
    }
  }

  // Broadcast that the unread notification count changed so the bottom-nav
  // badge refreshes immediately instead of waiting for the next focus event.
  _notifyCountChanged() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:notification-read'));
    }
  }

  async _markReadViaCF(params) {
    return this.cfMarkRead(params);
  }

  async _sendNotificationViaCF(params) {
    return this.cfSendNotification(params);
  }

  async markAllAsRead(userId) {
    await this.ensureInitialized();
    try {
      const result = await this.cfMarkAllRead({ userId });
      this._writeUnreadAdjustment(userId, null);
      this._invalidateUserCache(userId);
      this._notifyCountChanged();
      return result.data;
    } catch (err) {
      if (this._isCallableUnavailableError?.(err)) {
        const notifsRef = this.fs.collection(this.firestore, 'users', userId, 'notifications');
        // Mark every unread row, not the first 100. The old single page left the
        // rest unread while the shard adjustment still subtracted the whole
        // counter, so "mark all read" showed a zero badge over real unread rows.
        let updated = 0;
        for (;;) {
          const unreadSnap = await this.fs.getDocs(
            this.fs.query(notifsRef, this.fs.where('read', '==', false), this.fs.limit(400))
          );
          if (unreadSnap.empty) break;
          const batch = this.fs.writeBatch(this.firestore);
          unreadSnap.docs.forEach((d) => {
            batch.update(d.ref, { read: true, readAt: this.fs.serverTimestamp() });
          });
          await batch.commit();
          updated += unreadSnap.size;
          if (unreadSnap.size < 400) break;
        }
        // The shards still count exactly the rows this fallback marked read.
        // Subtract that many (not the whole shard total, which would hide a
        // backlog beyond the batch ceiling and any arrival during the sweep).
        this._writeUnreadAdjustment(userId, {
          zeroedAt: Date.now(),
          baselineTotal: updated,
          delta: 0,
        });
        this._invalidateUserCache(userId);
        this._notifyCountChanged();
        return { success: true, fallback: true, updated };
      }
      throw enhanceError(err, 'Failed to mark all notifications as read');
    }
  }

  async deleteNotification(notificationId, userId) {
    await this.ensureInitialized();
    try {
      const result = await this.cfDeleteNotification({ notificationId, userId });
      this._invalidateUserCache(userId);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('arvdoul:notification-deleted', { detail: { id: notificationId } }));
      }
      this._notifyCountChanged();
      return result.data;
    } catch (err) {
      if (this._isCallableUnavailableError?.(err)) {
        const notifRef = this.fs.doc(this.firestore, 'users', userId, 'notifications', notificationId);
        let wasUnread = false;
        try {
          const snap = await this.fs.getDoc(notifRef);
          wasUnread = snap.exists() && snap.data()?.read !== true;
        } catch (readErr) {
          // Without the read we cannot know whether the shard counter must
          // move. Fail instead of deleting and leaving the badge stale.
          logger.warn('[Notifications] delete fallback pre-read failed', { error: readErr?.message });
          throw new Error('Could not confirm notification state before deletion');
        }
        await this.fs.deleteDoc(notifRef);
        if (wasUnread) {
          const prev = this._readUnreadAdjustment(userId) || { zeroedAt: 0, delta: 0 };
          this._writeUnreadAdjustment(userId, { ...prev, delta: (prev.delta || 0) + 1 });
        }
        this._invalidateUserCache(userId);
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('arvdoul:notification-deleted', { detail: { id: notificationId } }));
        }
        this._notifyCountChanged();
        return { success: true, fallback: true };
      }
      throw enhanceError(err, 'Failed to delete notification');
    }
  }

  _isStatsAuthError(err) {
    const code = String(err?.code || '').toLowerCase();
    return code.includes('unauthenticated') || code.includes('permission-denied');
  }

  async _readNotificationStatsFromShards(userId, options = {}) {
    // A failed shard read is not an unread total of 0.
    const unread = await this._getTotalUnreadCount(userId, options);
    return {
      success: true,
      // `openRate` is unknown without the totals; 0 would read as a real rate.
      stats: { total: null, read: null, unread, openRate: null },
      fromShards: true,
    };
  }

  async getNotificationStats(userId, options = {}) {
    return trackLoadSpan(
      { category: 'notifications', label: 'Notification stats', detail: 'unread & totals' },
      async (span) => {
        await this.ensureInitialized();
        if (!userId) {
          return { success: true, stats: { total: 0, read: 0, unread: 0, openRate: null } };
        }
        const force = Boolean(options?.force);
        const cached = !force ? this._statsCache.get(userId) : null;
        if (cached && Date.now() - cached.ts < 10000) {
          span?.setOutcome?.('hit');
          return cached.value;
        }
        const inflight = !force ? this._inflightStats.get(userId) : null;
        if (inflight) {
          span?.setOutcome?.('coalesced');
          return inflight;
        }

        const promise = (async () => {
          try {
            const result = await this.cfGetNotificationStats({ userId });
            let data = result.data;
            if (data?.stats && this._readUnreadAdjustment(userId)) {
              const unread = await this._getTotalUnreadCount(userId, { force });
              const total = Number(data.stats.total);
              data = {
                ...data,
                stats: {
                  ...data.stats,
                  unread,
                  read: Number.isFinite(total) ? Math.max(0, total - unread) : data.stats.read,
                  openRate: Number.isFinite(total) && total > 0 ? Math.max(0, total - unread) / total : data.stats.openRate,
                },
              };
            }
            this._statsCache.set(userId, { value: data, ts: Date.now() });
            return data;
          } catch (err) {
            if (this._isStatsAuthError(err)) throw err;
            const fallback = await this._readNotificationStatsFromShards(userId, { force });
            this._statsCache.set(userId, { value: fallback, ts: Date.now() });
            return fallback;
          } finally {
            this._inflightStats.delete(userId);
          }
        })();

        this._inflightStats.set(userId, promise);
        return promise;
      }
    );
  }

  async createBulkNotificationJob(jobData) {
    await this.ensureInitialized();
    const result = await this.cfCreateBulkJob(jobData);
    return result.data;
  }

  //  PUSH TOKEN MANAGEMENT (with service worker)
  async requestPushPermission(userId) {
    await this.ensureInitialized();
    if (!hasNotification) throw new Error('Notifications not supported on this browser');
    await this._ensureMessagingMod();
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return { success: false, permission };
    }

    const supported = this.messaging && this.messagingMethods
      ? await this.messagingMethods.isSupported().catch(() => false)
      : false;
    if (!supported) {
      return { success: true, permission: 'granted', token: null, tokenUnavailable: true };
    }

    // `public/sw.js` is the single app-shell worker and already carries the
    // `push`/`notificationclick` handlers. Registering a second worker at the
    // default scope (`firebase-messaging-sw.js`) replaces it, disabling the
    // update banner, precache and background sync. Bind FCM to the one worker.
    const token = await this._getFreshPushToken().catch(() => null);
    this._setupPushMessageListener();
    if (token) {
      await this._savePushToken(userId, token);
      this._startPeriodicTokenRefresh(userId);
      return { success: true, permission, token };
    }
    return {
      success: true,
      permission: 'granted',
      token: null,
      tokenUnavailable: true,
      reason: this._lastPushErrorReason || 'token-unavailable',
    };
  }

  /**
   * Register this device when the browser already granted notification
   * permission. A user who granted permission in a previous session had no
   * token until they opened Settings and toggled push again, so their phone
   * received nothing. This never prompts; the explicit Settings toggle remains
   * the only path that can request permission.
   */
  async ensurePushRegistration(userId) {
    if (!userId) return { success: false, reason: 'missing-user' };
    await this.ensureInitialized();
    if (!hasNotification) return { success: false, reason: 'unsupported' };
    if (Notification.permission !== 'granted') {
      return { success: false, permission: Notification.permission, reason: 'permission-not-granted' };
    }
    await this._ensureMessagingMod();
    if (!this.messaging || !this.messagingMethods) {
      return { success: false, reason: 'messaging-unavailable' };
    }
    const supported = await this.messagingMethods.isSupported().catch(() => false);
    if (!supported) return { success: false, reason: 'unsupported' };

    if (this._pushRegistrationPromise?.userId === userId) {
      return this._pushRegistrationPromise.promise;
    }
    const promise = (async () => {
      const token = await this._getFreshPushToken();
      if (!token) {
        return { success: false, reason: this._lastPushErrorReason || 'token-unavailable' };
      }
      await this._savePushToken(userId, token);
      this._setupPushMessageListener();
      this._startPeriodicTokenRefresh(userId);
      return { success: true, token };
    })();
    this._pushRegistrationPromise = { userId, promise };
    try {
      return await promise;
    } finally {
      if (this._pushRegistrationPromise?.promise === promise) {
        this._pushRegistrationPromise = null;
      }
    }
  }

  async _waitForServiceWorkerActive(registration, timeoutMs = 4000) {
    if (!registration) return null;
    if (registration.active && registration.active.state === 'activated') {
      return registration;
    }
    const pendingWorker = registration.active || registration.installing || registration.waiting;
    if (!pendingWorker) return registration;
    if (pendingWorker.state === 'activated') return registration;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { pendingWorker.removeEventListener('statechange', onStateChange); } catch (error) { logIgnored('src/services/notificationsService.js:972')(error); }
        resolve();
      };
      const onStateChange = () => {
        if (registration.active?.state === 'activated' || pendingWorker.state === 'activated' || pendingWorker.state === 'redundant') {
          done();
        }
      };
      const timer = setTimeout(done, timeoutMs);
      pendingWorker.addEventListener('statechange', onStateChange);
      if (registration.waiting && typeof registration.waiting.postMessage === 'function') {
        try { registration.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (error) { logIgnored('src/services/notificationsService.js:983')(error); }
      }
    });
    return registration;
  }

  async _resolveVapidKey() {
    const buildVapid = String(import.meta.env?.VITE_FIREBASE_VAPID_KEY || '').trim();
    if (buildVapid) return buildVapid;
    if (this._cachedRuntimeVapidKey) return this._cachedRuntimeVapidKey;
    if (this._vapidResolvePromise) return this._vapidResolvePromise;

    this._vapidResolvePromise = (async () => {
      if (!hasWindow || typeof fetch !== 'function') return '';
      const probeEndpoint = async (url) => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 2200) : null;
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            ...(controller ? { signal: controller.signal } : {}),
          });
          if (!res.ok) return '';
          const payload = await res.json().catch(() => null);
          const candidate = String(payload?.vapidPublicKey || payload?.webPushPublicKey || '').trim();
          return candidate.length >= 40 ? candidate : '';
        } catch {
          return '';
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      const localKey = await probeEndpoint('/api/health');
      if (localKey) {
        this._cachedRuntimeVapidKey = localKey;
        return localKey;
      }

      try {
        const { getSupabaseFunctionsBaseUrl } = await import('./supabaseEdgeClient.js');
        const baseUrl = getSupabaseFunctionsBaseUrl();
        if (baseUrl) {
          const edgeKey = await probeEndpoint(`${baseUrl}/notify-gateway/health`);
          if (edgeKey) {
            this._cachedRuntimeVapidKey = edgeKey;
            return edgeKey;
          }
        }
      } catch (err) {
        logIgnored('src/services/notificationsService.js:resolveVapidKey')(err);
      }
      return '';
    })();

    try {
      return await this._vapidResolvePromise;
    } finally {
      this._vapidResolvePromise = null;
    }
  }

  async _getFreshPushToken() {
    this._lastPushErrorReason = null;
    if (!this.messaging || !this.messagingMethods) {
      this._lastPushErrorReason = 'messaging-unavailable';
      return null;
    }
    if (!hasNotification || Notification.permission !== 'granted') {
      this._lastPushErrorReason = 'permission-not-granted';
      return null;
    }
    const vapidKey = await this._resolveVapidKey();
    if (!vapidKey) {
      this._lastPushErrorReason = 'vapid-key-missing';
      if (!this._warnedMissingVapid) {
        this._warnedMissingVapid = true;
        logger.warn('[Notifications] Web Push VAPID key (VITE_FIREBASE_VAPID_KEY) is not configured; background FCM token registration skipped');
      }
      return null;
    }
    try {
      let registration = null;
      if (hasServiceWorker) {
        registration = await navigator.serviceWorker.getRegistration?.('/').catch(() => null)
          || await navigator.serviceWorker.getRegistration?.().catch(() => null);
        if (!registration && typeof navigator.serviceWorker.register === 'function') {
          registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => null);
        }
        if (registration) {
          await this._waitForServiceWorkerActive(registration, adaptiveTimeoutMs(8000));
        }
        if ((!registration || !registration.active) && navigator.serviceWorker.ready) {
          registration = await raceWithTimeout(
            navigator.serviceWorker.ready.catch(() => registration),
            adaptiveTimeoutMs(4000),
            { fallback: registration },
          );
        }
        if (registration && !registration.active) {
          this._lastPushErrorReason = 'sw-activation-timeout';
          logger.warn('[Notifications] Service worker did not reach active state before push token request');
          return null;
        }
      }
      const tokenOptions = {
        vapidKey,
        ...(registration ? { serviceWorkerRegistration: registration } : {}),
      };
      const token = await raceWithTimeout(
        this.messagingMethods.getToken(this.messaging, tokenOptions),
        adaptiveTimeoutMs(8000),
        { fallback: null },
      );
      if (!token) {
        this._lastPushErrorReason = 'token-unavailable';
        return null;
      }
      return token;
    } catch (err) {
      if (
        err?.code === 'messaging/permission-blocked' ||
        err?.code === 'messaging/unsupported-browser'
      ) {
        this._lastPushErrorReason = err.code;
        logger.warn('[Notifications] Push token unavailable', { code: err.code });
      } else {
        this._lastPushErrorReason = err?.code || 'token-error';
        logger.error('[Notifications] Failed to get token', err);
      }
      return null;
    }
  }

  async _refreshPushToken(userId) {
    if (!this.messaging || !hasNotification || Notification.permission !== 'granted') return;
    const newToken = await this._getFreshPushToken();
    if (!newToken) return;
    const oldToken = await this._getCurrentDeviceToken(userId);
    if (oldToken !== newToken) {
      await this._savePushToken(userId, newToken);
      this.metrics.tokensRefreshed++;
    }
  }

  async _getCurrentDeviceToken(userId) {
    const deviceId = safeLocalStorageGet('device_id');
    if (!deviceId) return null;
    const tokenRef = this.fs.doc(this.firestore, 'push_tokens', userId, 'devices', deviceId);
    const snap = await this.fs.getDoc(tokenRef);
    return snap.exists() ? snap.data().token : null;
  }

  _startPeriodicTokenRefresh(userId) {
    if (this.tokenRefreshInterval) clearInterval(this.tokenRefreshInterval);
    this.tokenRefreshInterval = unrefTimer(setInterval(async () => {
      const currentUser = this.authMethods.getCurrentUser();
      if (currentUser?.uid === userId && hasNotification && Notification.permission === 'granted') {
        await this._refreshPushToken(userId);
      }
    }, NOTIFICATIONS_CONFIG.TOKEN.REFRESH_INTERVAL_MS));
  }

  async _savePushToken(userId, token) {
    await this.ensureInitialized();
    let deviceId = safeLocalStorageGet('device_id');
    if (!deviceId) {
      deviceId = `device_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      safeLocalStorageSet('device_id', deviceId);
    }
    await this._cleanupOldTokens(userId);
    const tokenRef = this.fs.doc(this.firestore, 'push_tokens', userId, 'devices', deviceId);
    await this.fs.setDoc(tokenRef, {
      token,
      platform: this._getPlatform(),
      userAgent: hasWindow ? navigator.userAgent : 'unknown',
      deviceName: safeLocalStorageGet('device_name') || 'Unknown Device',
      appVersion: import.meta.env.VITE_APP_VERSION || '1.0',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: navigator.language,
      createdAt: this.fs.serverTimestamp(),
      updatedAt: this.fs.serverTimestamp(),
      lastUsed: this.fs.serverTimestamp(),
    }, { merge: true });
    // Await Supabase `push_device_tokens` sync (best-effort wrapped so Firestore
    // remains independent if Edge is offline, while ensuring immediate callers
    // like `sendTestPush` right after registration see the active device row).
    try {
      await syncPushDeviceToSupabase({
        deviceId,
        token,
        platform: this._getPlatform(),
        action: 'register',
      });
    } catch (syncErr) {
      logIgnored('src/services/notificationsService.js:syncPushDeviceToSupabase')(syncErr);
    }
  }

  async _cleanupOldTokens(userId) {
    const tokensRef = this.fs.collection(this.firestore, 'push_tokens', userId, 'devices');
    const q = this.fs.query(tokensRef, this.fs.orderBy('updatedAt', 'desc'), this.fs.limit(20));
    const snapshot = await this.fs.getDocs(q);
    if (snapshot.size > NOTIFICATIONS_CONFIG.TOKEN.MAX_TOKENS_PER_USER) {
      const tokens = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      tokens.sort((a, b) => (b.updatedAt?.toDate?.() || 0) - (a.updatedAt?.toDate?.() || 0));
      const toDelete = tokens.slice(NOTIFICATIONS_CONFIG.TOKEN.MAX_TOKENS_PER_USER);
      const batch = this.fs.writeBatch(this.firestore);
      toDelete.forEach(t => {
        const docRef = this.fs.doc(this.firestore, 'push_tokens', userId, 'devices', t.id);
        batch.delete(docRef);
      });
      await batch.commit();
    }
  }

  async removePushToken(userId) {
    await this.ensureInitialized();
    const deviceId = safeLocalStorageGet('device_id');
    if (!deviceId) return { success: false, reason: 'No device ID' };
    await Promise.all([
      syncPushDeviceToSupabase({
        deviceId,
        action: 'unregister',
      }).catch(logIgnored('src/services/notificationsService.js:unregisterPushDeviceFromSupabase')),
      this.fs.deleteDoc(this.fs.doc(this.firestore, 'push_tokens', userId, 'devices', deviceId)).catch((err) => {
        logger.warn('Firestore push token delete failed', { userId, error: err?.message });
      }),
    ]);
    try {
      await this._ensureMessagingMod();
      if (this.messaging && this.messagingMethods?.deleteToken) {
        await this.messagingMethods.deleteToken(this.messaging);
      }
    } catch (err) {
      logger.warn('FCM token deletion failed', { userId, error: err?.message });
    }
    safeLocalStorageRemove('device_id');
    return { success: true };
  }

  _emitForegroundNotification(detail) {
    if (!hasWindow || typeof window.dispatchEvent !== 'function' || !detail) return;
    const dedupeId = detail.id ? `fg_${detail.id}` : `fg_${detail.type || 'alert'}_${detail.conversationId || detail.title || Date.now()}`;
    if (this.dedupeCache.has(dedupeId)) return;
    this.dedupeCache.set(dedupeId, Date.now());
    window.dispatchEvent(new CustomEvent('arvdoul:foreground-notification', { detail }));
  }

  _handleIncomingPushPayload(payload) {
    if (!payload) return;
    const title = payload?.notification?.title || payload?.data?.title || payload?.title;
    const body = payload?.notification?.body || payload?.data?.body || payload?.data?.message || payload?.body || '';
    const notifId = payload?.data?.notificationId || payload?.data?.pushId || Date.now().toString();
    const actionUrl = this._validateActionUrl(
      payload?.data?.clickAction ||
      payload?.data?.click_action ||
      payload?.data?.url ||
      payload?.fcmOptions?.link
    );
    const pushType = payload?.data?.type || payload?.pushType || payload?.type || 'general';
    const convId = payload?.data?.conversationId || payload?.conversationId || null;
    const isVisible = typeof document !== 'undefined' && document.visibilityState === 'visible';
    if (title || body || payload?.data?.notificationId) {
      if (title || body) {
        // The app itself is the alert when visible; an OS banner as well would
        // double-alert. Only show the system banner when no tab is visible.
        if (payload?._alreadyShownBySw !== true && !isVisible) {
          this._showNativeNotification({
            id: notifId,
            type: pushType,
            title: title || 'New notification',
            message: body,
            actionUrl,
            actions: this._safeParseActions(payload.data?.actions),
          });
        }
        // A hidden tab already received the worker's system banner; do not
        // also fire an in-app toast for the same push.
        if (isVisible || payload?._alreadyShownBySw !== true) {
          this._emitForegroundNotification({
            id: notifId,
            type: pushType,
            title: title || 'New notification',
            message: body,
            actionUrl,
            conversationId: convId,
          });
        }
      }
      const currentUid = this.authMethods?.getCurrentUser?.()?.uid;
      if (currentUid) {
        this._invalidateUserCache(currentUid);
      }
      // The inbox is not mounted on most screens, so its snapshot listener
      // cannot announce a new unread. Refresh the nav badge here too.
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('arvdoul:notification-incoming', {
          detail: { delta: 1, type: pushType, conversationId: convId },
        }));
        if (['message', 'group_message', 'message_request', 'missed_call'].includes(pushType)) {
          window.dispatchEvent(new CustomEvent('arvdoul:unread-messages-changed', {
            detail: { type: pushType, conversationId: convId, source: 'push' },
          }));
        }
      }
      if (isVisible) playUiSound('notification');
    }
  }

  _setupPushMessageListener() {
    if (hasServiceWorker && !this._swPushMessageHandler) {
      this._swPushMessageHandler = (event) => {
        if (event?.data?.type !== 'PUSH_RECEIVED') return;
        this._handleIncomingPushPayload({
          _alreadyShownBySw: true,
          title: event.data.title,
          body: event.data.body,
          pushType: event.data.pushType,
          conversationId: event.data.conversationId,
          data: event.data.data || {},
        });
      };
      navigator.serviceWorker.addEventListener?.('message', this._swPushMessageHandler);
    }
    if (!this.messaging || !this.messagingMethods?.onMessage) return;
    if (typeof this._pushMessageUnsub === 'function') return;
    this._pushMessageUnsub = this.messagingMethods.onMessage(this.messaging, (payload) => {
      this._handleIncomingPushPayload(payload);
    });
  }

  _safeParseActions(actionsStr) {
    if (!actionsStr) return null;
    try { return JSON.parse(actionsStr); } catch { return null; }
  }

  _validateActionUrl(url) {
    if (!url) return null;
    try {
      const parsed = new URL(url, hasWindow ? window.location.origin : 'https://arvdoul.com');
      const allowedOrigins = [
        hasWindow ? window.location.origin : 'https://arvdoul.com',
        'https://arvdoul.com',
        'https://app.arvdoul.com',
      ];
      if (allowedOrigins.includes(parsed.origin)) return parsed.href;
      return null;
    } catch { return null; }
  }

  _showNativeNotification(notification) {
    if (!hasNotification || Notification.permission !== 'granted') return;
    if (hasServiceWorker) {
      const controller = navigator.serviceWorker.controller;
      if (controller) {
        controller.postMessage({
          type: 'SHOW_NOTIFICATION',
          payload: notification,
        });
        return;
      }
      navigator.serviceWorker
        .getRegistration?.('/')
        .then((reg) => {
          if (reg?.active?.postMessage) {
            reg.active.postMessage({
              type: 'SHOW_NOTIFICATION',
              payload: notification,
            });
            return;
          }
          if (typeof reg?.showNotification === 'function') {
            return reg.showNotification(notification.title || 'Arvdoul', {
              body: notification.message || '',
              icon: '/icons/icon.png',
              badge: '/icons/icon.png',
              data: { url: notification.actionUrl, actions: notification.actions },
              tag: `arvdoul-${notification.id || Date.now()}`,
            });
          }
          return null;
        })
        .catch(() => null);
      return;
    }
    try {
      const n = new Notification(notification.title, {
        body: notification.message,
        icon: '/icons/icon.png',
        data: { url: notification.actionUrl, actions: notification.actions },
      });
      n.onclick = (e) => {
        e.preventDefault();
        window.focus();
        if (notification.actionUrl) {
          window.dispatchEvent(new CustomEvent('arvdoul:navigate', { detail: { url: notification.actionUrl } }));
        }
        n.close();
      };
      setTimeout(() => n.close(), 10000);
    } catch (err) {
      logger.debug('[Notifications] Foreground Notification constructor unavailable', { error: err?.message });
    }
  }

  async sendTestPush(userId = null) {
    await this.ensureInitialized();
    const uid = userId || this.authMethods?.getCurrentUser?.()?.uid || null;
    if (!uid) {
      return { success: false, reason: 'unauthenticated' };
    }
    const canShowLocal = hasNotification && Notification.permission === 'granted';
    let registration = null;
    if (canShowLocal) {
      registration = await this.ensurePushRegistration(uid).catch((e) => logIgnored('src/services/notificationsService.js:ensurePushRegistration')(e) || null);
    }
    try {
      const { invokeSupabaseEdgeRpc } = await import('./supabaseEdgeClient.js');
      const edgeRes = await invokeSupabaseEdgeRpc('sendTestPush', {});
      const activeCount = Number(edgeRes?.activeDeviceCount || (registration?.token ? 1 : 0));
      const dispatchedViaFcm = Boolean(edgeRes?.pushDispatchedNow);
      if (canShowLocal && !dispatchedViaFcm) {
        this._showNativeNotification({
          id: `test_${Date.now()}`,
          type: 'system_alert',
          title: 'Arvdoul Push Test',
          message: activeCount > 0
            ? 'Test push queued. Check your browser push settings if OS alert did not arrive.'
            : 'In-app test triggered. Finish background token setup to receive alerts when closed.',
          actionUrl: '/notifications',
        });
      }
      playUiSound('notification');
      return {
        success: Boolean(edgeRes?.delivered ?? true),
        via: 'edge',
        activeDeviceCount: activeCount,
        pushQueued: Boolean(edgeRes?.pushQueued),
        pushDispatchedNow: dispatchedViaFcm,
        pushQueueReason: edgeRes?.pushQueueReason || null,
        fcmConfigured: edgeRes?.fcmConfigured !== false,
        registrationReason: registration?.reason || this._lastPushErrorReason || null,
      };
    } catch (err) {
      if (canShowLocal) {
        this._showNativeNotification({
          id: `local_test_${Date.now()}`,
          type: 'system_alert',
          title: 'Arvdoul Alert Test',
          message: 'Local browser alerts are working on this device.',
          actionUrl: '/notifications',
        });
        playUiSound('notification');
        return {
          success: true,
          via: 'local',
          activeDeviceCount: registration?.token ? 1 : 0,
          registrationReason: registration?.reason || this._lastPushErrorReason || err?.message || null,
        };
      }
      throw enhanceError(err, 'Push test failed');
    }
  }

  //  PREFERENCES (deep merge)
  async getUserNotificationPreferences(userId) {
    const cached = this.userPreferencesCache.get(userId);
    if (cached) return cached;
    const authUid = this.authMethods?.getCurrentUser?.()?.uid || null;
    let prefs = null;
    if (userId && authUid === userId) {
      try {
        const prefsRef = this.fs.doc(this.firestore, 'user_settings', userId);
        const snap = await this.fs.getDoc(prefsRef);
        prefs = snap.exists() ? snap.data().notificationPreferences : null;
      } catch (err) {
        if (!String(err?.code || '').includes('permission-denied')) throw err;
      }
    }
    if (!prefs) {
      prefs = {
        push: true,
        inApp: true,
        types: Object.values(NOTIFICATIONS_CONFIG.TYPES).reduce((acc, t) => ({ ...acc, [t]: true }), {}),
        doNotDisturb: { enabled: false, start: 22, end: 8, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        digestEnabled: true,
        digestIntervalHours: 6,
      };
    }
    this.userPreferencesCache.set(userId, prefs);
    return prefs;
  }

  async updateUserNotificationPreferences(userId, updates) {
    await this.ensureInitialized();
    const current = await this.getUserNotificationPreferences(userId);
    const merged = deepMerge(current, updates);
    const prefsRef = this.fs.doc(this.firestore, 'user_settings', userId);
    // Upsert: a first-ever preference change must create `user_settings/{uid}`
    // (the server reads it on every dispatch), not fail with not-found.
    await this.fs.setDoc(prefsRef, { notificationPreferences: merged }, { merge: true });
    this.userPreferencesCache.delete(userId);
    cacheManager.invalidateUser(userId);
    auditLogger.log('notification.preferences_updated', { userId, meta: { keys: Object.keys(updates) } });
    return { success: true };
  }

  async muteNotifications(userId, durationMinutes = 60) {
    const muteUntil = new Date(Date.now() + durationMinutes * 60 * 1000);
    await this.updateUserNotificationPreferences(userId, { doNotDisturb: { enabled: true, until: muteUntil.toISOString() } });
    return { success: true };
  }

  async unmuteNotifications(userId) {
    await this.updateUserNotificationPreferences(userId, { doNotDisturb: { enabled: false, until: null } });
    return { success: true };
  }

  _isDNDActive(dnd) {
    if (!dnd.enabled) return false;
    const now = new Date();
    if (dnd.until) {
      const until = new Date(dnd.until);
      if (now < until) return true;
    }
    const timezone = dnd.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    // `hourCycle: 'h23'` is the portable 0-23 form; `hour12: false` renders
    // midnight as "24" on some ICU builds, which silently disabled a DND window
    // that starts at 00:00.
    const formatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone });
    const hour = parseInt(formatter.format(now), 10) % 24;
    const start = dnd.start;
    const end = dnd.end;
    if (start <= end) return hour >= start && hour < end;
    else return hour >= start || hour < end;
  }

  // REAL‑TIME SUBSCRIPTIONS (multiplexed per userId so MainLayout + NotificationsScreen share 1 listener)
  subscribeToUserNotifications(userId, callback) {
    const subscriptionId = `notif_${userId}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    if (!this._sharedNotifChannels) this._sharedNotifChannels = new Map();

    let channel = this._sharedNotifChannels.get(userId);
    if (!channel) {
      channel = {
        cancelled: false,
        firstEmission: true,
        subscribers: new Map(),
        cachedItems: new Map(),
        lastMeta: null,
        underlyingUnsub: null,
      };
      this._sharedNotifChannels.set(userId, channel);

      const setup = async () => {
        try {
          if (channel.cancelled) return;
          await this.ensureInitialized();
          if (channel.cancelled) return;
          const notifsRef = this.fs.collection(this.firestore, 'users', userId, 'notifications');
          const pageLimit = NOTIFICATIONS_CONFIG.PERFORMANCE.PAGE_LIMIT;
          const q = this.fs.query(notifsRef, this.fs.orderBy('createdAt', 'desc'), this.fs.limit(pageLimit));

          let fallbackUsed = false;
          const sortDescByCreatedAt = (list) => {
            const toMs = (ts) => {
              if (!ts) return 0;
              if (typeof ts.toMillis === 'function') return ts.toMillis();
              if (typeof ts.seconds === 'number') return ts.seconds * 1000;
              if (typeof ts._seconds === 'number') return ts._seconds * 1000;
              const d = new Date(ts).getTime();
              return Number.isFinite(d) ? d : 0;
            };
            return [...list].sort((a, b) => toMs(b?.createdAt) - toMs(a?.createdAt));
          };

          const handleSnapshot = async (snapshot) => {
            if (channel.cancelled) return;
            const isFirstSnapshot = channel.firstEmission;
            channel.firstEmission = false;
            try {
              const changes = snapshot.docChanges();
              let added = [];
              let modified = [];
              const removedCandidates = [];
              const snapshotIds = snapshot.docs.map((d) => d.id);
              changes.forEach(change => {
                if (change.type === 'removed') {
                  removedCandidates.push({ id: change.doc.id, ref: change.doc.ref });
                  return;
                }
                const data = change.doc.data();
                const notification = { id: change.doc.id, ...data };
                if (change.type === 'added') added.push(notification);
                else if (change.type === 'modified') modified.push(notification);
              });
              // Confirm actual deletions vs limited-window evictions
              let removed = [];
              if (removedCandidates.length > 0 && this.fs?.getDoc) {
                const checks = await Promise.all(removedCandidates.map(async ({ id, ref }) => {
                  try {
                    const fresh = await this.fs.getDoc(ref);
                    return fresh?.exists?.() === false ? id : null;
                  } catch (error) {
                    logIgnored('src/services/notificationsService.js:refreshRemovedCandidate')(error);
                    return null;
                  }
                }));
                removed = checks.filter(Boolean);
              }
              const cachedHidden = this.hiddenSendersCache.get(userId);
              const hidden = cachedHidden ?? (isFirstSnapshot
                ? await this._getHiddenSenders(userId)
                : await raceWithTimeout(this._getHiddenSenders(userId), 1500, { fallback: null }));
              if (channel.cancelled) return;
              const hiddenKnown = hidden instanceof Set;
              if (!hiddenKnown && !isFirstSnapshot) {
                logger.warn('[notifications] hidden-sender lookup timed out; suppressing live update', { userId });
                return;
              }
              const effectiveHidden = hiddenKnown ? hidden : new Set();
              if (fallbackUsed) {
                added = sortDescByCreatedAt(added);
                modified = sortDescByCreatedAt(modified);
              }
              const visibleAdded = this._filterHiddenSenders(added, effectiveHidden);
              const visibleModified = this._filterHiddenSenders(modified, effectiveHidden);

              for (const n of visibleAdded) {
                if (n?.id) channel.cachedItems.set(n.id, n);
              }
              for (const n of visibleModified) {
                if (n?.id) channel.cachedItems.set(n.id, n);
              }
              for (const rid of removed) {
                channel.cachedItems.delete(rid);
              }

              if (!isFirstSnapshot && visibleAdded.some((n) => n && (n.read === false || n.read == null))) {
                const curAdj = this._readUnreadAdjustment(userId);
                if (curAdj && typeof curAdj.baselineTotal !== 'number') {
                  this._writeUnreadAdjustment(userId, null);
                }
                this._unreadTotalCache.delete(userId);
                if (hasWindow && typeof window.dispatchEvent === 'function') {
                  window.dispatchEvent(new CustomEvent('arvdoul:notification-incoming'));
                }
                const firstUnread = visibleAdded.find((n) => n && n.read === false) || visibleAdded.find((n) => n && n.read !== true);
                if (firstUnread) {
                  this._emitForegroundNotification({
                    id: firstUnread.id,
                    type: firstUnread.type || 'general',
                    title: firstUnread.title || 'New notification',
                    message: firstUnread.message || '',
                    actionUrl: firstUnread.actionUrl || '/notifications',
                    conversationId: firstUnread.metadata?.conversationId || firstUnread.conversationId || null,
                  });
                }
                playUiSound('notification');
              }
              const lastDoc = snapshot.docs[snapshot.docs.length - 1];
              channel.lastMeta = {
                snapshotIds,
                nextCursor: lastDoc?.id || null,
                hasMore: snapshot.size === NOTIFICATIONS_CONFIG.PERFORMANCE.PAGE_LIMIT,
              };
              const payload = {
                type: 'update',
                added: visibleAdded,
                modified: visibleModified,
                removed,
                snapshotIds,
                isFirstSnapshot,
                nextCursor: channel.lastMeta.nextCursor,
                hasMore: channel.lastMeta.hasMore,
              };
              for (const [subId, subCb] of channel.subscribers.entries()) {
                try {
                  subCb({ ...payload, subscriptionId: subId });
                } catch (cbErr) {
                  logger.warn('[notifications] subscriber callback error', { subId, error: cbErr?.message });
                }
              }
            } catch (snapErr) {
              logger.warn('[notifications] snapshot processing failed', { userId, error: snapErr?.message });
              if (isFirstSnapshot && !channel.cancelled) {
                for (const [subId, subCb] of channel.subscribers.entries()) {
                  subCb({
                    type: 'error',
                    error: snapErr?.message || 'Failed to process notifications',
                    subscriptionId: subId,
                  });
                }
              }
            }
          };

          const attachQueryListener = (targetQuery) =>
            this.fs.onSnapshot(targetQuery, handleSnapshot, (err) => {
              const code = String(err?.code || '').toLowerCase();
              const msg = String(err?.message || '').toLowerCase();
              if (!fallbackUsed && !channel.cancelled && (code.includes('failed-precondition') || msg.includes('index'))) {
                fallbackUsed = true;
                try { channel.underlyingUnsub?.(); } catch (error) { logIgnored('src/services/notificationsService.js:1417')(error); /* noop */ }
                const simpleQ = this.fs.query(notifsRef, this.fs.limit(pageLimit));
                channel.underlyingUnsub = attachQueryListener(simpleQ);
                return;
              }
              if (!channel.cancelled) {
                for (const [subId, subCb] of channel.subscribers.entries()) {
                  subCb({ type: 'error', error: err.message, subscriptionId: subId });
                }
              }
            });

          channel.underlyingUnsub = attachQueryListener(q);
          if (channel.cancelled) {
            try { channel.underlyingUnsub?.(); } catch (e) { logIgnored('src/services/notificationsService.js:cancel')(e); }
            return;
          }
        } catch (setupErr) {
          if (!channel.cancelled) {
            for (const [subId, subCb] of channel.subscribers.entries()) {
              subCb({ type: 'error', error: setupErr?.message || 'Failed to subscribe to notifications', subscriptionId: subId });
            }
          }
        }
      };
      setup();
    } else if (channel.lastMeta) {
      // Late subscriber (e.g. NotificationsScreen mounting while MainLayout holds the channel):
      // replay the current snapshot immediately with zero extra Firestore reads.
      const replayPayload = {
        type: 'update',
        added: [...channel.cachedItems.values()],
        modified: [],
        removed: [],
        snapshotIds: channel.lastMeta.snapshotIds,
        isFirstSnapshot: true,
        nextCursor: channel.lastMeta.nextCursor,
        hasMore: channel.lastMeta.hasMore,
        subscriptionId,
      };
      queueMicrotask(() => {
        if (channel.subscribers.has(subscriptionId)) {
          try {
            callback(replayPayload);
          } catch (cbErr) {
            logger.warn('[notifications] replay callback error', { subscriptionId, error: cbErr?.message });
          }
        }
      });
    }

    channel.subscribers.set(subscriptionId, callback);

    const unsubscribeSub = () => {
      this.realtimeSubscriptions.delete(subscriptionId);
      const activeChannel = this._sharedNotifChannels?.get(userId);
      if (!activeChannel) return;
      activeChannel.subscribers.delete(subscriptionId);
      if (activeChannel.subscribers.size === 0) {
        activeChannel.cancelled = true;
        try { activeChannel.underlyingUnsub?.(); } catch (e) { logIgnored('src/services/notificationsService.js:unsub')(e); }
        this._sharedNotifChannels.delete(userId);
      }
    };
    this.realtimeSubscriptions.set(subscriptionId, unsubscribeSub);
    return unsubscribeSub;
  }

  // Authoritative unread total from the sharded counter. Deliberately a
  // one-shot read: ten shard listeners per inbox open cost far more than the
  // number they display, and the screen re-reads on the read-state events.
  async getUnreadTotal(userId, options = {}) {
    await this.ensureInitialized();
    return this._getTotalUnreadCount(userId, options);
  }

  _readUnreadAdjustment(userId) {
    const memory = this._unreadAdjustment.get(userId);
    if (memory) return memory;
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(`arvdoul_notif_unread_adjustment_${userId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this._unreadAdjustment.set(userId, parsed);
        return parsed;
      }
    } catch (err) {
      logger.debug('[Notifications] unread adjustment cache read skipped', { error: err?.message });
    }
    return null;
  }

  _writeUnreadAdjustment(userId, value) {
    if (!userId) return;
    if (value) this._unreadAdjustment.set(userId, value);
    else this._unreadAdjustment.delete(userId);
    if (typeof localStorage === 'undefined') return;
    try {
      if (value) localStorage.setItem(`arvdoul_notif_unread_adjustment_${userId}`, JSON.stringify(value));
      else localStorage.removeItem(`arvdoul_notif_unread_adjustment_${userId}`);
    } catch (err) {
      logger.debug('[Notifications] unread adjustment cache write skipped', { error: err?.message });
    }
  }

  /**
   * One successful server mark-read decremented one shard. Remove exactly one
   * local offset so the displayed total stays consistent instead of jumping
   * back up (clearing the adjustment) or staying one too low (leaving it).
   */
  _consumeUnreadAdjustment(userId) {
    const adj = this._readUnreadAdjustment(userId);
    if (!adj) return;
    if (Number(adj.delta) > 0) {
      const delta = Number(adj.delta) - 1;
      if (delta > 0) this._writeUnreadAdjustment(userId, { ...adj, delta });
      else if (Number(adj.baselineTotal) > 0) this._writeUnreadAdjustment(userId, { ...adj, delta: 0 });
      else this._writeUnreadAdjustment(userId, null);
    }
    // A baseline represents rows already read locally while the server shard
    // still counts them. A later server mark-read can only be for a *new*
    // notification (which the server also subtracts), so the baseline must stay
    // put; shrinking it too would subtract the same read twice.
  }

  async _getTotalUnreadCount(userId, { force = false } = {}) {
    await this.ensureInitialized();
    if (!userId) return 0;

    if (!force) {
      const cached = this._unreadTotalCache.get(userId);
      if (cached && Date.now() - cached.ts < 30000) {
        return cached.value;
      }
      const inflight = this._inflightUnreadTotal.get(userId);
      if (inflight) return inflight;
    }

    const promise = (async () => {
      try {
        const shardCount = NOTIFICATIONS_CONFIG.PERFORMANCE.NOTIFICATION_SHARDS;
        const reads = [];
        for (let i = 0; i < shardCount; i++) {
          const ref = this.fs.doc(this.firestore, 'notification_counters', `${userId}_shard_${i}`);
          reads.push(this.fs.getDoc(ref));
        }
        const snaps = await Promise.allSettled(reads);
        let total = 0;
        let failedShards = 0;
        for (const res of snaps) {
          if (res.status === 'fulfilled') {
            if (res.value.exists()) total += Number(res.value.data()?.count || 0);
          } else {
            failedShards += 1;
          }
        }
        if (failedShards > 0) {
          // A partial sum is not the account's unread total. Keep the last
          // known badge instead of showing a fabricated lower number.
          throw new Error('Notification unread total is unavailable');
        }
        const adj = this._readUnreadAdjustment(userId);
        let resolved = Math.max(0, total);
        if (typeof adj?.baselineTotal === 'number') {
          if (total < adj.baselineTotal) {
            // Server-side reconciliation caught up; clear fallback offset.
            this._writeUnreadAdjustment(userId, null);
            resolved = Math.max(0, total);
          } else {
            // A client-only mark-all-read fallback never decrements the shard,
            // so the baseline must stay until the shard total drops below it.
            // Expiring it after ten minutes made the cleared badge reappear.
            resolved = Math.max(0, total - adj.baselineTotal - (adj.delta || 0));
          }
        } else if (adj?.delta > 0) {
          resolved = Math.max(0, total - adj.delta);
        } else if (adj?.zeroedAt) {
          // Legacy adjustment shape without a baseline cannot be reconciled.
          this._writeUnreadAdjustment(userId, null);
        }
        this._unreadTotalCache.set(userId, { value: resolved, ts: Date.now() });
        return resolved;
      } finally {
        this._inflightUnreadTotal.delete(userId);
      }
    })();

    this._inflightUnreadTotal.set(userId, promise);
    return promise;
  }

  unsubscribe(subscriptionId) {
    const unsub = this.realtimeSubscriptions.get(subscriptionId);
    if (unsub) {
      unsub();
      this.realtimeSubscriptions.delete(subscriptionId);
      return true;
    }
    return false;
  }

  //  HELPER NOTIFICATION CREATORS (via event bus)
  async createLikeNotification(postId, likerId, ownerId) {
    if (likerId === ownerId) return;
    return this.sendNotification({
      type: NOTIFICATIONS_CONFIG.TYPES.LIKE,
      recipientId: ownerId,
      senderId: likerId,
      title: 'New like',
      message: '',
      actionUrl: postId ? `/post/${postId}` : null,
      metadata: { postId },
      priority: 'normal',
    });
  }

  async createCommentNotification(postId, commenterId, ownerId, commentId, targetTypeOrKind = 'post') {
    if (commenterId === ownerId) return;
    const isReply = targetTypeOrKind === 'reply';
    const targetType = isReply ? 'post' : (targetTypeOrKind || 'post');
    const actionUrl = !postId
      ? null
      : (targetType === 'video' || targetType === 'legacy_video' || targetType === 'spark'
        ? `/sparks/${postId}`
        : `/post/${postId}`);
    return this.sendNotification({
      type: isReply ? NOTIFICATIONS_CONFIG.TYPES.REPLY : NOTIFICATIONS_CONFIG.TYPES.COMMENT,
      recipientId: ownerId,
      senderId: commenterId,
      title: isReply ? 'New reply on your post' : 'New comment',
      message: '',
      actionUrl,
      metadata: { postId, commentId, targetType },
      priority: 'normal',
    });
  }

  async createFollowNotification(followerId, followingId) {
    if (followerId === followingId) return;
    return this.sendNotification({
      type: NOTIFICATIONS_CONFIG.TYPES.FOLLOW,
      recipientId: followingId,
      senderId: followerId,
      title: 'New follower',
      message: '',
      actionUrl: followerId ? `/profile/${followerId}` : null,
      metadata: { followerId, userId: followerId },
      priority: 'normal',
    });
  }

  async createFriendRequestNotification(fromUserId, toUserId, fromDisplayName) {
    if (fromUserId === toUserId) return;
    return this.sendNotification({
      type: NOTIFICATIONS_CONFIG.TYPES.FRIEND_REQUEST,
      recipientId: toUserId,
      senderId: fromUserId,
      title: 'New friend request',
      message: `${fromDisplayName || `user ${String(fromUserId).slice(0, 6)}`} sent you a friend request`,
      actionUrl: '/notifications?tab=network&networkTab=requests',
      // requestId is the friend_requests doc id, so the recipient's Accept /
      // Decline buttons act on the real request document. requestNonce lets
      // a re-sent request notify after a prior decline/cancel.
      metadata: { fromUserId, requestId: `${fromUserId}_${toUserId}`, requestNonce: Date.now() },
      priority: 'normal',
    });
  }

  //  PRIVATE HELPERS
  /**
   * Senders whose notifications the viewer must not see. Resolved through the
   * graph spine's shared hidden set (blocked + blocked-by + muted), the same
   * set every other content surface filters — a mute that only hid feed posts
   * still let the muted author's alerts through.
   *
   * The sharded unread total is a delivery count, not a count of rendered rows,
   * so a muted sender's delivered rows can leave the badge one or two higher
   * than the visible list; the user clears it with "mark all read" and unmuting
   * restores the rows. Suppressing delivery instead would need a per-write
   * safety-edge read on every notification, which the cost baseline forbids.
   */
  async _getHiddenSenders(userId) {
    if (!userId) return new Set();
    const cached = this.hiddenSendersCache.get(userId);
    if (cached) return cached;
    // Blocks only would leave a muted sender's notifications in the inbox; the
    // spine's hidden set is blocked + blocked_by + muted. A failure propagates
    // so the inbox is withheld rather than showing a hidden sender.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const resolved = await getSocialGraphService().getHiddenAuthorIds(userId);
    const hidden = resolved instanceof Set ? resolved : new Set(resolved || []);
    this.hiddenSendersCache.set(userId, hidden);
    return hidden;
  }

  /** Drop notifications authored by a hidden sender (system notifications have
   *  no `senderId` and always survive). An aggregated row may carry several
   *  actors under one id: filter the actors too instead of hiding the whole row
   *  (which would also hide valid actors) or leaving a blocked actor's name in
   *  the summary. */
  _filterHiddenSenders(notifications, hidden) {
    if (!hidden || hidden.size === 0) return notifications;
    return (notifications || []).flatMap((n) => {
      if (!n) return [];
      const originalActors = Array.isArray(n.actors) ? n.actors : null;
      const actors = originalActors
        ? originalActors.filter((actor) => !actor?.id || !hidden.has(actor.id))
        : null;
      const senderHidden = Boolean(n.senderId && hidden.has(n.senderId));
      if (senderHidden && (!actors || actors.length === 0)) return [];
      if (!actors && !senderHidden) return [n];
      const removedActors = originalActors ? originalActors.length - actors.length : (senderHidden ? 1 : 0);
      const actorCount = Math.max(
        actors?.length || 0,
        (Number(n.actorCount) || originalActors?.length || 1) - removedActors
      );
      const last = actors?.[actors.length - 1] || null;
      return [{
        ...n,
        ...(actors ? { actors, actorCount } : {}),
        senderId: senderHidden ? (last?.id || null) : n.senderId,
        senderName: senderHidden ? (last?.name || null) : n.senderName,
        senderAvatar: senderHidden ? (last?.avatar || null) : n.senderAvatar,
        lastActorId: last?.id || (senderHidden ? null : n.lastActorId),
        lastActorName: last?.name || (senderHidden ? null : n.lastActorName),
        lastActorAvatar: last?.avatar || (senderHidden ? null : n.lastActorAvatar),
      }];
    });
  }

  _invalidateUserCache(userId) {
    for (const key of this.notificationsCache.cache.keys()) {
      if (key.startsWith(`notifications_${userId}`)) this.notificationsCache.delete(key);
    }
    this.hiddenSendersCache.delete(userId);
    this._unreadTotalCache.delete(userId);
    this._inflightUnreadTotal.delete(userId);
    this._statsCache.delete(userId);
    this._inflightStats.delete(userId);
  }

  _getPlatform() {
    if (!hasWindow) return 'server';
    const ua = navigator.userAgent;
    if (/android/i.test(ua)) return 'android';
    if (/iPad|iPhone|iPod/.test(ua)) return 'ios';
    return 'web';
  }

  //  SERVICE MANAGEMENT
  getStats() {
    return {
      ...this.metrics,
      cacheSize: this.notificationsCache.size,
      subscriptions: this.realtimeSubscriptions.size,
      initialized: this.initialized,
    };
  }

  clearCache() {
    this.notificationsCache.clear();
    this.userPreferencesCache.clear();
    this.hiddenSendersCache.clear();
    this._unreadTotalCache.clear();
    this._inflightUnreadTotal.clear();
    this._statsCache.clear();
    this._inflightStats.clear();
  }

  destroy() {
    if (this.tokenRefreshInterval) clearInterval(this.tokenRefreshInterval);
    if (this.dedupeCleanupInterval) clearInterval(this.dedupeCleanupInterval);
    if (this.offlineQueue) this.offlineQueue.destroy();
    for (const unsub of this.realtimeSubscriptions.values()) {
      try { unsub(); } catch (e) {
        logger.warn('Notification listener unsubscribe failed', { error: e?.message });
      }
    }
    this.realtimeSubscriptions.clear();
    if (this._sharedNotifChannels) this._sharedNotifChannels.clear();
    this.clearCache();
    if (this._swPushMessageHandler && hasServiceWorker) {
      try { navigator.serviceWorker.removeEventListener?.('message', this._swPushMessageHandler); } catch (e) {
        logger.warn('SW push listener cleanup failed', { error: e?.message });
      }
      this._swPushMessageHandler = null;
    }
    this.initialized = false;
    this.initPromise = null;
  }
}

//  SINGLETON EXPORT
let instance = null;
export function getNotificationsService() {
  if (!instance) instance = new UltimateNotificationsService();
  return instance;
}

const notificationsService = {
  initialize: () => getNotificationsService().initialize(),
  ensureInitialized: () => getNotificationsService().ensureInitialized(),
  sendNotification: (data, opts) => getNotificationsService().sendNotification(data, opts),
  getUserNotifications: (uid, opts) => getNotificationsService().getUserNotifications(uid, opts),
  markNotificationAsRead: (id, uid) => getNotificationsService().markNotificationAsRead(id, uid),
  markAllAsRead: (uid) => getNotificationsService().markAllAsRead(uid),
  deleteNotification: (id, uid) => getNotificationsService().deleteNotification(id, uid),
  getNotificationStats: (uid, opts) => getNotificationsService().getNotificationStats(uid, opts),
  createBulkNotificationJob: (data) => getNotificationsService().createBulkNotificationJob(data),
  subscribeToUserNotifications: (uid, cb) => getNotificationsService().subscribeToUserNotifications(uid, cb),
  getUnreadTotal: (uid, opts) => getNotificationsService().getUnreadTotal(uid, opts),
  unsubscribe: (id) => getNotificationsService().unsubscribe(id),
  requestPushPermission: (uid) => getNotificationsService().requestPushPermission(uid),
  ensurePushRegistration: (uid) => getNotificationsService().ensurePushRegistration(uid),
  sendTestPush: (uid) => getNotificationsService().sendTestPush(uid),
  removePushToken: (uid) => getNotificationsService().removePushToken(uid),
  getUserNotificationPreferences: (uid) => getNotificationsService().getUserNotificationPreferences(uid),
  updateUserNotificationPreferences: (uid, updates) => getNotificationsService().updateUserNotificationPreferences(uid, updates),
  muteNotifications: (uid, mins) => getNotificationsService().muteNotifications(uid, mins),
  unmuteNotifications: (uid) => getNotificationsService().unmuteNotifications(uid),
  createLikeNotification: (pid, liker, owner) => getNotificationsService().createLikeNotification(pid, liker, owner),
  createCommentNotification: (pid, commenter, owner, cid, kindOrTarget) =>
    getNotificationsService().createCommentNotification(pid, commenter, owner, cid, kindOrTarget),
  createFollowNotification: (follower, following) => getNotificationsService().createFollowNotification(follower, following),
  createFriendRequestNotification: (from, to, name) => getNotificationsService().createFriendRequestNotification(from, to, name),
  getService: getNotificationsService,
  getStats: () => getNotificationsService().getStats(),
  invalidate: (uid) => getNotificationsService()._invalidateUserCache(uid),
  clearCache: () => getNotificationsService().clearCache(),
  destroy: () => getNotificationsService().destroy(),
  purgeQueueForOwner: (uid) => {
    const svc = getNotificationsService();
    return svc.offlineQueue ? svc.offlineQueue.purgeOwner(uid) : 0;
  },
  TYPES: NOTIFICATIONS_CONFIG.TYPES
};

export default notificationsService;
