import { logIgnored } from '../utils/logIgnored.js';
import { filterLiveMessages, isMessageExpired } from '../utils/messageExpiry.js';
// src/services/messagesService.js

// 1. Firestore Security Rules (template at end of file).
// 2. Cloud Functions in messaging.js (searchMessages, scheduledMessageDispatcher, etc.)
// 3. STUN/TURN servers for WebRTC (configured via your signaling service).
// 4. Firestore TTL policies on `message_dedupe`, `rate_limits`, `calls/*/signals`.

import { cacheManager } from '../utils/CacheManager.js';
import { logger } from '../utils/Logger.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { pickDisplayName, resolveActorName } from './profileReadModel.js';
import { extractMentions, resolveHandleToUser } from '../utils/entityParser.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import {
  GROUP_MAX_PARTICIPANTS,
  DIRECT_MAX_PARTICIPANTS,
  GROUP_INVITE_BATCH_MAX,
} from '../shared/messagingLimits.cjs';
import {
  collection, collectionGroup, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, startAfter, startAt, serverTimestamp, increment, documentId,
  arrayUnion, arrayRemove, writeBatch, runTransaction, onSnapshot, getCountFromServer,
  Timestamp
} from 'firebase/firestore';
import { getDatabase, ref, onValue, set, remove, onDisconnect, push as rtdbPush } from 'firebase/database';
import { getFirestoreInstance, getAuthInstance } from '../firebase/firebase';
import { openDB } from 'idb';
import storageService from './storageService.js';
import { resolveMediaUrls, extractSupabaseStoragePath, isSignedUrlExpiringSoon } from './supabaseMediaClient.js';
import { featureFlagService } from './featureFlagService.js';
import {
  MESSAGING_PART1_LIMITS,
  validateAttachmentFile,
  sanitizeExternalUrl,
  extractFirstSafeUrl,
  mergeReadCursorMap,
  canSendToGroup,
  GROUP_ROLES,
  MESSAGE_DELIVERY_STATES,
} from '../config/messagingContracts.js';

const MESSAGING_CONFIG = {
  FREE: {
    IMAGE_MAX_SIZE: 5 * 1024 * 1024,
    VIDEO_MAX_SIZE: 50 * 1024 * 1024,
    FILE_MAX_SIZE: 50 * 1024 * 1024,
    VOICE_MAX_DURATION: 300,
    IMAGE_DIMENSIONS: { maxWidth: 1920, maxHeight: 1080 },
    VIDEO_QUALITY: '1080p',
    GROUP_MAX_PARTICIPANTS,
    MESSAGE_HISTORY_FOREVER: true,
  },
  MONETIZATION: {
    ADS_ENABLED: true,
    CONVERSATION_LIST_AD_INTERVAL: 5,
  },
  PRIVACY: {
    MESSAGE_PERMISSIONS: {
      EVERYONE: 'everyone',
      FRIENDS_ONLY: 'friends_only',
      NOBODY: 'nobody',
    },
    DEFAULT_MESSAGE_SETTING: 'everyone',
  },
  PERFORMANCE: {
    CACHE_EXPIRY: {
      CONVERSATIONS: 900,
      MESSAGES: 300,
      PROFILES: 1800,
    },
    READ_BATCH_SIZE: 30,
    // A safety graph read must be bounded: an inbox must never wait minutes
    // for a blocked-pair scan. On timeout the warm both-direction snapshot is
    // used; if that is unavailable the inbox is withheld rather than leaking.
    BLOCK_GRAPH_TIMEOUT_MS: 6000,
    TYPING_INDICATOR_TIMEOUT: 3000,
    RECONNECT_ATTEMPTS: 10,
    OFFLINE_QUEUE_SIZE: 1000,
  },
  // Only the ephemeral typing indicator lives in the Realtime Database. Live
  // presence is read from the scope-gated `user_presence/{uid}` Firestore doc
  // (N321); the old `status/` RTDB path had no writer (N458).
  RTDB_PATHS: {
    TYPING: 'typing',
  },
  MESSAGE_TYPES: {
    TEXT: 'text',
    IMAGE: 'image',
    VIDEO: 'video',
    AUDIO: 'audio',
    FILE: 'file',
    VOICE: 'voice',
    GIF: 'gif',
    STICKER: 'sticker',
    LOCATION: 'location',
    CONTACT: 'contact',
    POLL: 'poll',
    REACTION: 'reaction',
    REPLY: 'reply',
    FORWARD: 'forward',
    CALL: 'call',
    SYSTEM: 'system',
    AD: 'ad',
    VIEW_ONCE: 'view_once',
    LINK: 'link',
    SHARED_CONTENT: 'shared_content',
    GIFT_MESSAGE: 'gift_message',
    ROYAL_ANNOUNCEMENT: 'royal_announcement',
  },
  REACTION_TYPES: ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👏', '🙏', '💯', '🤩', '🤔', '🥂', '💜'],
  BLOCKING: {
    ENABLED: true,
    HIDE_CONVERSATIONS: true,
  },
  REPORTING: {
    ENABLED: true,
    REASONS: ['spam', 'harassment', 'inappropriate', 'other'],
  },
  DEDUPLICATION: {
    ENABLED: true,
    WINDOW_SECONDS: 30,
    HASH_ALGORITHM: 'SHA-256',
    IN_MEMORY_CACHE_SIZE: 1000,
  },
  UNREAD_COUNTERS: {
    SHARD_COUNT: 10,
    TOTAL_SHARD_COUNT: 10,
  },
  ENCRYPTION: {
    ENABLED: true,
    KEK_ITERATIONS: 100000,
    SALT_BYTES: 16,
  },
  SEARCH_INDEXING: {
    ENABLED: true,
    PROVIDER: 'algolia',
  },
  GROUP_ROLES,
  MESSAGE_TTL_DAYS: 365,
  INVITE_BASE_URL: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_INVITE_BASE_URL)
    || (typeof window !== 'undefined' ? window.location.origin : ''),
  EDIT_HISTORY_LIMIT: 10,
  THREAD_DEPTH_MAX: 3,
  TEXT_MAX_LENGTH: 5000,
  GIPHY_API_KEY: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GIPHY_API_KEY) || '',
};

//  CRYPTO HELPERS (FULL IMPLEMENTATION)
async function generateKeyPair() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );
  const publicKey = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const privateKey = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  return {
    publicKey: arrayBufferToBase64(publicKey),
    privateKey: arrayBufferToBase64(privateKey),
  };
}

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function importPublicKey(base64Key) {
  const keyBuffer = base64ToArrayBuffer(base64Key);
  return await crypto.subtle.importKey('spki', keyBuffer, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
}

async function importPrivateKey(base64Key) {
  const keyBuffer = base64ToArrayBuffer(base64Key);
  return await crypto.subtle.importKey('pkcs8', keyBuffer, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
}

async function deriveSharedSecret(privateKey, publicKey) {
  const privateCryptoKey = await importPrivateKey(privateKey);
  const publicCryptoKey = await importPublicKey(publicKey);
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicCryptoKey },
    privateCryptoKey,
    256
  );
  return sharedSecret;
}

async function encryptWithSharedSecret(sharedSecret, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', sharedSecret, { name: 'AES-GCM' }, false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  return { iv: arrayBufferToBase64(iv), data: arrayBufferToBase64(encrypted) };
}

async function decryptWithSharedSecret(sharedSecret, encryptedObj) {
  const iv = base64ToArrayBuffer(encryptedObj.iv);
  const data = base64ToArrayBuffer(encryptedObj.data);
  const key = await crypto.subtle.importKey('raw', sharedSecret, { name: 'AES-GCM' }, false, ['decrypt']);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return new TextDecoder().decode(decrypted);
}

//  ERROR ENHANCER
function enhanceError(error, defaultMessage) {
  const code = error?.code || 'unknown';
  const message = {
    'permission-denied': 'You do not have permission.',
    'unauthenticated': 'Please sign in.',
    'not-found': 'Resource not found.',
    'already-exists': 'Already exists.',
    'resource-exhausted': 'Rate limit exceeded.',
    'unavailable': 'Service unavailable.',
    'storage/unauthorized': 'Storage access denied.',
    'storage/object-not-found': 'File not found.',
    'storage/quota-exceeded': 'Storage quota exceeded.',
    'messaging/blocked': 'You are blocked by this user or have blocked them.',
    'messaging/privacy': 'This user does not accept messages from you.',
    'messaging/rate-limited': 'Too many messages. Please wait.',
    'messaging/duplicate': 'Duplicate message detected.',
    'messaging/encryption-key-required': 'Private key not unlocked.',
    'messaging/not-moderator': 'Moderator or admin required.',
    'messaging/not-admin': 'Admin privileges required.',
    'messaging/channel-post-denied': 'Only admins can post in this channel.',
  }[code] || defaultMessage || 'Messaging operation failed';
  const err = new Error(message);
  err.code = code;
  err.original = error;
  err.timestamp = new Date().toISOString();
  return err;
}

//  LRU CACHE, TTLMap, SHA256, OfflineMessageQueue
const MESSAGING_OFFLINE_DB = 'messaging_offline';

/**
 * Drop every queued offline message owned by `uid` from the device-local
 * queue. Module-level so it can run on sign-out even when the messaging
 * service was never initialized this session (its instance queue is null but
 * the IndexedDB store may still hold a previous session's queued messages).
 */
export async function purgeMessageQueueForOwner(uid) {
  if (!uid || typeof indexedDB === 'undefined') return 0;
  try {
    const db = await openDB(MESSAGING_OFFLINE_DB, 1, {
      upgrade(upgradeDb) {
        if (!upgradeDb.objectStoreNames.contains('queue')) {
          upgradeDb.createObjectStore('queue', { autoIncrement: true });
        }
      },
    });
    const [keys, values] = await Promise.all([db.getAllKeys('queue'), db.getAll('queue')]);
    let removed = 0;
    for (let i = 0; i < values.length; i += 1) {
      if (values[i].ownerUid === uid) {
        await db.delete('queue', keys[i]);
        removed += 1;
      }
    }
    return removed;
  } catch (e) {
    logger.warn('message offline queue purge failed', { error: e?.message });
    return 0;
  }
}

class LRUCache {
  constructor(maxSize = 100, ttl = 5 * 60 * 1000) {
    this.maxSize = maxSize;
    this.ttl = ttl;
    this.cache = new Map();
  }
  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > this.ttl) { this.cache.delete(key); return null; }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }
  set(key, value) {
    if (this.cache.size >= this.maxSize) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
    this.cache.set(key, { value, timestamp: Date.now() });
  }
  delete(key) { this.cache.delete(key); }
  clear() { this.cache.clear(); }
  get size() { return this.cache.size; }
}

class TTLMap {
  constructor(ttlMs, maxSize = 1000) {
    this.ttl = ttlMs;
    this.maxSize = maxSize;
    this.map = new Map();
    this.timeouts = new Map();
  }
  set(key, value) {
    this.cleanup();
    if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      this.delete(oldest);
    }
    this.map.set(key, value);
    const timeout = setTimeout(() => this.delete(key), this.ttl);
    this.timeouts.set(key, timeout);
  }
  get(key) { this.cleanup(); return this.map.get(key); }
  delete(key) {
    this.map.delete(key);
    const timeout = this.timeouts.get(key);
    if (timeout) { clearTimeout(timeout); this.timeouts.delete(key); }
  }
  cleanup() {}
  clear() {
    this.map.clear();
    this.timeouts.forEach(t => clearTimeout(t));
    this.timeouts.clear();
  }
}

class OfflineMessageQueue {
  constructor(service) {
    this.service = service;
    // v1 layout preserved (autoIncrement, no keyPath) — keys and values are
    // zipped in getAll so existing queued messages survive upgrades.
    this.dbPromise = openDB(MESSAGING_OFFLINE_DB, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('queue')) {
          db.createObjectStore('queue', { autoIncrement: true });
        }
      },
    });
    this.isSyncing = false;
    this.maxAttempts = 5;
    this._retryTimer = null;
    this._retryAttempt = 0;
    this.statusListeners = new Set();
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'SyncManager' in window) {
      navigator.serviceWorker.ready.then(reg => reg.sync.register('message-queue').catch((e) => {
        logger.debug('Background sync registration failed', { error: e?.message });
      }));
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.sync();
      });
      window.addEventListener('online', () => {
        this._retryAttempt = 0;
        if (this._retryTimer) {
          clearTimeout(this._retryTimer);
          this._retryTimer = null;
        }
        this.sync();
      });
    }
  }

  _sanitizeRecordForIdb(message) {
    const data = message?.data && typeof message.data === 'object' ? { ...message.data } : {};
    if (data.media && typeof data.media === 'object') {
      const nextMedia = { ...data.media };
      const rawFile = nextMedia.file;
      if (rawFile && typeof rawFile === 'object' && typeof Blob !== 'undefined' && rawFile instanceof Blob) {
        nextMedia.__arvdoulBlob = {
          blob: rawFile,
          name: rawFile.name || nextMedia.name || 'attachment',
          type: rawFile.type || nextMedia.type || 'application/octet-stream',
          size: rawFile.size || nextMedia.size || 0,
          lastModified: rawFile.lastModified || Date.now(),
        };
        delete nextMedia.file;
      }
      data.media = nextMedia;
    }
    const rawOpts = message?.options && typeof message.options === 'object' ? message.options : {};
    const safeOptions = {
      idempotencyKey: rawOpts.idempotencyKey || message?.id || null,
      clientId: rawOpts.clientId || null,
      sentAt: rawOpts.sentAt || Date.now(),
      viewOnce: Boolean(rawOpts.viewOnce),
    };
    return {
      id: message?.id || safeOptions.idempotencyKey || `offline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      conversationId: message?.conversationId,
      data,
      options: safeOptions,
    };
  }

  _hydrateRecordFromIdb(msg) {
    if (!msg || typeof msg !== 'object') return msg;
    const data = msg.data && typeof msg.data === 'object' ? { ...msg.data } : {};
    if (data.media && typeof data.media === 'object' && data.media.__arvdoulBlob?.blob) {
      const meta = data.media.__arvdoulBlob;
      const reconstructed = typeof File === 'function'
        ? new File([meta.blob], meta.name || 'attachment', { type: meta.type || 'application/octet-stream', lastModified: meta.lastModified || Date.now() })
        : meta.blob;
      const hydratedMedia = { ...data.media, file: reconstructed };
      delete hydratedMedia.__arvdoulBlob;
      data.media = hydratedMedia;
    }
    return { ...msg, data };
  }

  /** Listen for per-message queue results: cb({ messageId, status: 'queued'|'sending'|'sent'|'failed'|'cancelled', conversationId, error }) */
  onStatus(cb) { this.statusListeners.add(cb); return () => this.statusListeners.delete(cb); }
  _emitStatus(status) { this.statusListeners.forEach((cb) => { try { cb(status); } catch (error) { logIgnored('src/services/messagesService.js:417')(error); /* noop */ } }); }

  async add(message) {
    const db = await this.dbPromise;
    // Stamp the owner so a later drain can prove which account queued the
    // message. Without this a message account A queued offline replayed as
    // account B on the same device (sent into the wrong user's conversation).
    const ownerUid = this.service?.auth?.currentUser?.uid || null;
    const safePayload = this._sanitizeRecordForIdb(message);
    const record = { ...safePayload, ownerUid, attempts: 0, status: 'queued', queuedAt: Date.now() };
    const key = await db.add('queue', record);
    this._emitStatus({
      messageId: record.id,
      _key: key,
      conversationId: record.conversationId,
      status: 'queued',
      message: record,
    });
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      this.sync();
    }
    return key;
  }

  /** Drop every queued message owned by `uid` (account switch / sign-out). */
  async purgeOwner(uid) {
    if (!uid) return 0;
    const all = await this.getAll();
    const owned = all.filter((m) => m.ownerUid === uid);
    for (const m of owned) await this.remove(m._key);
    return owned.length;
  }

  /** Values zipped with their autoIncrement keys so records are addressable. */
  async getAll() {
    const db = await this.dbPromise;
    const [keys, values] = await Promise.all([db.getAllKeys('queue'), db.getAll('queue')]);
    return values.map((v, i) => this._hydrateRecordFromIdb({ ...v, _key: keys[i] }));
  }

  async getQueuedForConversation(conversationId, ownerUid) {
    if (!conversationId || !ownerUid) return [];
    try {
      const all = await this.getAll();
      return all
        .filter((m) => m.ownerUid === ownerUid && m.conversationId === conversationId && m.status !== 'cancelled')
        .sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0));
    } catch {
      return [];
    }
  }

  async cancelQueued(idOrKey, ownerUid) {
    if (idOrKey == null || !ownerUid) return false;
    const all = await this.getAll();
    const target = all.find((m) => m.ownerUid === ownerUid && (m._key === idOrKey || m.id === idOrKey || m.options?.clientId === idOrKey));
    if (!target) return false;
    await this.remove(target._key);
    this._emitStatus({ messageId: target.id, conversationId: target.conversationId, status: 'cancelled' });
    return true;
  }

  async getPendingCount() {
    try {
      const sessionUid = this.service?.auth?.currentUser?.uid || null;
      const all = await this.getAll();
      return all.filter((m) => (!sessionUid || m.ownerUid === sessionUid) && m.status === 'queued').length;
    } catch { return 0; }
  }

  async _update(key, patch) {
    const db = await this.dbPromise;
    const existing = await db.get('queue', key);
    if (existing) await db.put('queue', { ...existing, ...patch }, key);
  }

  async remove(key) {
    if (key == null) return;
    const db = await this.dbPromise;
    await db.delete('queue', key);
  }

  async clear() { const db = await this.dbPromise; await db.clear('queue'); }

  _scheduleRetrySync() {
    if (typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (this._retryTimer) return;
    const delayMs = Math.min(30000, 3000 * Math.pow(2, Math.min(3, this._retryAttempt)));
    this._retryAttempt = Math.min(4, this._retryAttempt + 1);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      this.sync();
    }, delayMs);
  }

  async sync() {
    if (this.isSyncing) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    this.isSyncing = true;
    try {
      // Only replay messages owned by the live session. A queued message
      // belongs to the account that composed it; replaying it under a different
      // signed-in account would send it from the wrong user. Records with no
      // recorded owner (queued before this field existed) are skipped rather
      // than guessed.
      const sessionUid = this.service?.auth?.currentUser?.uid || null;
      const queue = await this.getAll();
      let sentAny = false;
      for (const msg of queue) {
        if (!sessionUid || msg.ownerUid !== sessionUid) continue;
        if (msg.status === 'failed' && (msg.attempts || 0) >= this.maxAttempts) continue;
        this._emitStatus({ messageId: msg.id || msg._key, conversationId: msg.conversationId, status: 'sending' });
        try {
          const result = await this.service.sendMessage(msg.conversationId, msg.data, { ...(msg.options || {}), offlineRetry: true });
          await this.remove(msg._key);
          sentAny = true;
          this._emitStatus({ messageId: result?.messageId || msg.id, originalId: msg.id, status: 'sent', conversationId: msg.conversationId });
        } catch (err) {
          const code = String(err?.code || err?.message || '');
          const transient = (typeof navigator !== 'undefined' && navigator.onLine === false)
            || /unavailable|offline|network|rate-limit|fetch|timed?out|deadline-exceeded|aborted|INTERNAL|UNAVAILABLE/i.test(code);
          if (transient) {
            this._emitStatus({ messageId: msg.id || msg._key, conversationId: msg.conversationId, status: 'queued' });
            this._scheduleRetrySync();
            // Keep at head; retried on the next sync (online event /
            // visibility change / backoff timer). Never dropped.
            break;
          }
          const attempts = (msg.attempts || 0) + 1;
          if (attempts >= this.maxAttempts) {
            await this._update(msg._key, { status: 'failed', attempts, lastError: String(err?.message || err), failedAt: Date.now() });
            this._emitStatus({ messageId: msg.id || msg._key, status: 'failed', error: err?.message || 'Message failed', conversationId: msg.conversationId });
          } else {
            await this._update(msg._key, { attempts, lastError: String(err?.message || err) });
          }
        }
      }
      if (sentAny) {
        this._retryAttempt = 0;
      }
    } finally {
      this.isSyncing = false;
    }
  }
}

/**
 * In-memory holder for the user's *unlocked* E2EE private key.
 *
 * The key is already protected at rest by the password-derived AES-GCM
 * wrapper in IndexedDB (`unlockPrivateKey`); it only lives here once the user
 * has supplied their password. XOR-ing it against a session key that sits in
 * the same heap added no protection (an XSS that can read one map can read
 * the other) and made the code *look* encrypted when it was not. It is kept
 * in memory in the clear and dropped on lock/sign-out.
 */
class SessionPrivateKeyMap {
  constructor() {
    this.keys = new Map(); // userId -> unlocked private key (plaintext, in-memory only)
  }

  set(userId, privateKey) {
    if (!userId || !privateKey) return;
    this.keys.set(userId, privateKey);
  }

  get(userId) {
    if (!userId) return null;
    return this.keys.get(userId) || null;
  }

  delete(userId) {
    if (!userId) return;
    this.keys.delete(userId);
  }

  clear() {
    this.keys.clear();
  }
}

//  MAIN SERVICE CLASS
const CONVERSATION_LIST_AD_EMPTY_COOLDOWN_MS = 60_000;

class UltimateMessagingService {
  constructor() {
    this.firestore = null;
    this.rtdb = null;
    this.storage = null;
    this.auth = null;
    this.fs = null;
    this.rt = null;
    this.st = null;
    this.initialized = false;
    this.initPromise = null;

    // Caches
    this.conversationsCache = cacheManager.namespace('msg_conversations', MESSAGING_CONFIG.PERFORMANCE.CACHE_EXPIRY.CONVERSATIONS * 1000);
    this.messagesCache = cacheManager.namespace('msg_messages', MESSAGING_CONFIG.PERFORMANCE.CACHE_EXPIRY.MESSAGES * 1000);
    this.messageKeysByConversation = new Map();
    this.profileCache = new LRUCache(500, MESSAGING_CONFIG.PERFORMANCE.CACHE_EXPIRY.PROFILES * 1000);
    this.blockCache = new LRUCache(200, 5 * 60 * 1000);
    this.notificationSettingsCache = new LRUCache(500, 5 * 60 * 1000);
    this.dedupeMemoryCache = new TTLMap(
      MESSAGING_CONFIG.DEDUPLICATION.WINDOW_SECONDS * 1000,
      MESSAGING_CONFIG.DEDUPLICATION.IN_MEMORY_CACHE_SIZE
    );
    this.typingTimers = new Map();
    this.lastTypingWriteAt = new Map();
    this.typingChannelCache = new Map();
    this.unreadCountCache = new Map();
    this._totalUnreadCache = new Map();
    this._inflightTotalUnread = new Map();
    this.lastDeliveredWriteAt = new Map();
    this.rtdbListeners = new Map();
    this.firestoreListeners = new Map();
    this.activeStreamUnsubs = new Set();
    this._inflightRequests = new Map();
    this._reactionsCache = new Map();
    this._useSimpleInboxQuery = this._readSparkFallbackHint('inbox');
    this._useSimpleShardsQuery = this._readSparkFallbackHint('msg_shards');
    this._useUnfilteredMessageQuery = this._readSparkFallbackHint('msg_live');
    this._reactionsGroupIndexUnavailable = this._readSparkFallbackHint('msg_reactions');
    this.activeUserId = null;
    this.pendingMessages = new Map();
    this._userService = null;
    this._notificationsService = null;
    this._userServicePromise = null;
    this._notificationsServicePromise = null;
    this.offlineQueue = new OfflineMessageQueue(this);
    this.unlockedPrivateKeys = new SessionPrivateKeyMap();
    this.usernameToIdCache = new Map();
    this.metrics = {
      cacheHits: 0,
      cacheMisses: 0,
      messagesSent: 0,
      messagesReceived: 0,
      mediaUploaded: 0,
      dedupeMemoryHits: 0,
      readsByAction: {},
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('beforeunload', () => {
        this.typingTimers.forEach(timer => clearTimeout(timer));
        this.typingTimers.clear();
      });
    }
  }

  _readSparkFallbackHint(flag) {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return false;
      const raw = window.localStorage.getItem('arvdoul_spark_idx_hints');
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      const ts = Number(parsed?.[flag] || 0);
      return ts > 0 && Date.now() - ts < 24 * 60 * 60 * 1000;
    } catch {
      return false;
    }
  }

  _writeSparkFallbackHint(flag) {
    try {
      if (typeof window === 'undefined' || !window.localStorage || !flag) return;
      const raw = window.localStorage.getItem('arvdoul_spark_idx_hints');
      const parsed = raw ? JSON.parse(raw) : {};
      const next = parsed && typeof parsed === 'object' ? parsed : {};
      next[flag] = Date.now();
      window.localStorage.setItem('arvdoul_spark_idx_hints', JSON.stringify(next));
    } catch (err) {
      logIgnored('src/services/messagesService.js:sparkIndexHints')(err);
    }
  }

  _trackRead(action, count = 1) {
    if (!this.metrics.readsByAction) this.metrics.readsByAction = {};
    this.metrics.readsByAction[action] = (this.metrics.readsByAction[action] || 0) + count;
  }

  _runDeduped(key, factory) {
    if (!this._inflightRequests) this._inflightRequests = new Map();
    if (this._inflightRequests.has(key)) {
      return this._inflightRequests.get(key);
    }
    const p = Promise.resolve()
      .then(factory)
      .finally(() => {
        this._inflightRequests?.delete(key);
      });
    this._inflightRequests.set(key, p);
    return p;
  }

  async ensureInitialized() {
    const currentUid = this.auth?.currentUser?.uid || null;
    if (this.initialized) {
      if (currentUid && this.activeUserId && currentUid !== this.activeUserId) {
        this.resetSession();
      } else {
        if (currentUid && !this.activeUserId) {
          this.activeUserId = currentUid;
          this._watchUserSettings();
        }
        return;
      }
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this.firestore = await getFirestoreInstance();
        this.storage = storageService;
        this.auth = await getAuthInstance();
        this.rtdb = getDatabase();

        this.fs = {
          collection, collectionGroup, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
          query, where, orderBy, limit, startAfter, startAt, serverTimestamp, increment, documentId,
          arrayUnion, arrayRemove, writeBatch, runTransaction, onSnapshot, getCountFromServer,
          Timestamp,
        };
        this.rt = { ref, onValue, set, remove, onDisconnect, push: rtdbPush };

        this.activeUserId = this.auth?.currentUser?.uid || null;
        this._watchUserSettings();
        void this.offlineQueue.sync().catch(logIgnored('messagesService:offlineQueueSync'));

        this.initialized = true;
      } catch (err) {
        logger.error('[Messaging] ❌ Init failed', err);
        this.initPromise = null;
        throw enhanceError(err, 'Failed to initialize messaging');
      }
    })();

    return this.initPromise;
  }

  _watchUserSettings() {
    const userId = this.auth?.currentUser?.uid;
    if (!userId || !this.fs?.doc || !this.fs?.onSnapshot) return;
    // Remove any stale settings listeners before registering the current account listener
    for (const [key, prevUnsub] of this.firestoreListeners.entries()) {
      if (key.startsWith('user_settings_')) {
        try { prevUnsub?.(); } catch (error) { logIgnored('src/services/messagesService.js:723')(error); /* noop */ }
        this.firestoreListeners.delete(key);
      }
    }
    const settingsRef = this.fs.doc(this.firestore, 'user_settings', userId);
    const unsub = this.fs.onSnapshot(settingsRef, () => {
      this.notificationSettingsCache.delete(`push_${userId}`);
    }, (err) => logger.warn('[messagesService] subscription error', err));
    this.firestoreListeners.set(`user_settings_${userId}`, unsub);
  }

  // Broadcast that the unread totals changed so the bottom-nav badges refresh.
  // The badge hook listens for this event; without it a read would only clear
  // on the next window focus.
  _notifyUnreadChanged(detail = null) {
    if (this._totalUnreadCache) {
      if (detail?.userId && typeof detail?.totalUnread === 'number' && Number.isFinite(detail.totalUnread)) {
        this._totalUnreadCache.set(detail.userId, { value: Math.max(0, detail.totalUnread), ts: Date.now() });
      } else if (detail?.userId) {
        this._totalUnreadCache.delete(detail.userId);
      } else {
        this._totalUnreadCache.clear();
      }
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:messages-read', detail ? { detail } : undefined));
      window.dispatchEvent(new CustomEvent('arvdoul:unread-messages-changed', detail ? { detail } : undefined));
    }
  }

  async _getUserService() {
    if (this._userService) return this._userService;
    if (!this._userServicePromise) {
      this._userServicePromise = import('./userService.js').then(module => {
        this._userService = module.default;
        return this._userService;
      });
    }
    return this._userServicePromise;
  }

  async _getNotificationsService() {
    if (this._notificationsService) return this._notificationsService;
    if (!this._notificationsServicePromise) {
      this._notificationsServicePromise = import('./notificationsService.js').then(module => {
        this._notificationsService = module.default;
        return this._notificationsService;
      });
    }
    return this._notificationsServicePromise;
  }

  async generateUserKeys(userId, password) {
    await this.ensureInitialized();
    if (!password) throw new Error('Password required to protect private key');

    const { publicKey, privateKey } = await generateKeyPair();

    const salt = crypto.getRandomValues(new Uint8Array(MESSAGING_CONFIG.ENCRYPTION.SALT_BYTES));
    const encKey = await this._deriveKeyFromPassword(password, salt);

    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrappedPrivateKey = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      encKey,
      new TextEncoder().encode(privateKey)
    );

    // SECURITY FIX: Private key NEVER stored unencrypted in IndexedDB.
    // Only AES-GCM encrypted payload (ciphertext + iv + salt) is stored.
    // The decryption requires the user's password-derived key (derived at unlock time).
    // XSS cannot read the private key without the password.
    const db = await openDB('e2ee_keys_secure', 1, { upgrade(db) { db.createObjectStore('keys'); } });
    await db.put('keys', {
      salt: arrayBufferToBase64(salt),
      iv: arrayBufferToBase64(iv),
      ciphertext: arrayBufferToBase64(wrappedPrivateKey),
      version: 1,
    }, userId);

    const userSettingsRef = this.fs.doc(this.firestore, 'user_settings', userId);
    await this.fs.setDoc(userSettingsRef, { publicKey }, { merge: true });

    this.unlockedPrivateKeys.set(userId, privateKey);
    return { success: true };
  }

  async unlockPrivateKey(userId, password) {
    const db = await openDB('e2ee_keys_secure', 1);
    const stored = await db.get('keys', userId);
    if (!stored) throw new Error('No key stored for this user');

    const encKey = await this._deriveKeyFromPassword(password, base64ToArrayBuffer(stored.salt));
    const iv = base64ToArrayBuffer(stored.iv);
    const ciphertext = base64ToArrayBuffer(stored.ciphertext);

    try {
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, encKey, ciphertext);
      const privateKey = new TextDecoder().decode(decrypted);
      this.unlockedPrivateKeys.set(userId, privateKey);
      return true;
    } catch (e) {
      throw new Error('Wrong password or corrupted key');
    }
  }

  lockPrivateKey(userId) { this.unlockedPrivateKeys.delete(userId); }

  async _deriveKeyFromPassword(password, salt) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: MESSAGING_CONFIG.ENCRYPTION.KEK_ITERATIONS, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
  }

  async getUserPublicKey(userId) {
    if (!userId) return null;
    const authUid = this.auth?.currentUser?.uid || null;
    try {
      if (authUid && authUid === userId) {
        const userSettingsRef = this.fs.doc(this.firestore, 'user_settings', userId);
        const snap = await this.fs.getDoc(userSettingsRef);
        if (snap.exists() && snap.data()?.publicKey) return snap.data().publicKey;
      }
      const userSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'users', userId));
      return userSnap.exists() && userSnap.data()?.publicKey ? userSnap.data().publicKey : null;
    } catch (err) {
      if (String(err?.code || '').includes('permission-denied')) return null;
      throw err;
    }
  }

  _getSessionPrivateKey(userId, { silent = false } = {}) {
    const key = this.unlockedPrivateKeys.get(userId);
    if (!key) {
      if (silent) return null;
      throw enhanceError({ code: 'messaging/encryption-key-required' }, 'Private key not unlocked');
    }
    return key;
  }

  _generateTypingChannelId() {
    const bytes = new Uint8Array(16);
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      return null;
    }
    return `tc_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  }

  async _resolveTypingChannelId(conversationId, { createIfMissing = false } = {}) {
    if (!conversationId || typeof conversationId !== 'string') return null;
    if (/^tc_[a-f0-9]{32}$/.test(conversationId)) return conversationId;

    const cached = this.typingChannelCache?.get(conversationId);
    if (cached && /^tc_[a-f0-9]{32}$/.test(cached)) return cached;

    if (typeof this.fs?.doc !== 'function' || typeof this.fs?.getDoc !== 'function') {
      return null;
    }

    try {
      const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
      const snap = await this.fs.getDoc(convRef);
      const existing = snap?.exists?.() ? snap.data()?.typingChannelId : null;
      if (typeof existing === 'string' && /^tc_[a-f0-9]{32}$/.test(existing)) {
        if (!this.typingChannelCache) this.typingChannelCache = new Map();
        this.typingChannelCache.set(conversationId, existing);
        return existing;
      }

      if (createIfMissing && snap?.exists?.() && typeof this.fs?.updateDoc === 'function') {
        const candidate = this._generateTypingChannelId();
        if (!candidate) return null;
        try {
          await this.fs.updateDoc(convRef, { typingChannelId: candidate });
          if (!this.typingChannelCache) this.typingChannelCache = new Map();
          this.typingChannelCache.set(conversationId, candidate);
          return candidate;
        } catch (err) {
          // Another participant may have initialized typingChannelId concurrently; re-read once.
          logger.debug('[messagesService] typingChannelId update contended, retrying read', {
            conversationId,
            error: err?.message,
          });
          const retrySnap = await this.fs.getDoc(convRef);
          const won = retrySnap?.exists?.() ? retrySnap.data()?.typingChannelId : null;
          if (typeof won === 'string' && /^tc_[a-f0-9]{32}$/.test(won)) {
            if (!this.typingChannelCache) this.typingChannelCache = new Map();
            this.typingChannelCache.set(conversationId, won);
            return won;
          }
        }
      }
    } catch (err) {
      logger.debug('[messagesService] typing channel lookup failed', { conversationId, error: err?.message });
    }
    return null;
  }

  async sendTypingIndicator(conversationId, userId, isTyping = true) {
    await this.ensureInitialized();
    const channelId = await this._resolveTypingChannelId(conversationId, { createIfMissing: Boolean(isTyping) });
    if (!channelId) return;
    const typingRef = this.rt.ref(this.rtdb, `${MESSAGING_CONFIG.RTDB_PATHS.TYPING}/${channelId}/${userId}`);
    const timerKey = `${conversationId}_${userId}`;
    const existing = this.typingTimers.get(timerKey);
    if (existing) { clearTimeout(existing); this.typingTimers.delete(timerKey); }

    if (isTyping) {
      // THROTTLE (spec §19): at most one RTDB write per 2s per conversation —
      // typing is ephemeral, not a keystroke log.
      const now = Date.now();
      const last = this.lastTypingWriteAt.get(timerKey) || 0;
      if (now - last < 2000) {
        // Re-arm the expiry timer so the indicator stays fresh without writing.
        const t = setTimeout(async () => {
          try { await this.rt.remove(typingRef); } catch (e) {
            logger.debug('Typing indicator clear failed', { error: e?.message });
          }
          this.typingTimers.delete(timerKey);
        }, MESSAGING_CONFIG.PERFORMANCE.TYPING_INDICATOR_TIMEOUT);
        this.typingTimers.set(timerKey, t);
        return;
      }
      this.lastTypingWriteAt.set(timerKey, now);
      await this.rt.set(typingRef, { isTyping: true, timestamp: Date.now() });
      this.rt.onDisconnect(typingRef).remove();
      const timer = setTimeout(async () => {
        try { await this.rt.remove(typingRef); } catch (e) {
          logger.debug('Typing indicator clear failed', { error: e?.message });
        }
        this.typingTimers.delete(timerKey);
      }, MESSAGING_CONFIG.PERFORMANCE.TYPING_INDICATOR_TIMEOUT);
      this.typingTimers.set(timerKey, timer);
    } else {
      await this.rt.remove(typingRef);
    }
  }

  subscribeToTyping(conversationId, userId, callback) {
    let unsubscribe = null;
    let cancelled = false;
    this.ensureInitialized().then(async () => {
      if (cancelled) return; // torn down before init resolved — do not leak
      const channelId = await this._resolveTypingChannelId(conversationId, { createIfMissing: false });
      if (cancelled || !channelId) return;
      const typingRef = this.rt.ref(this.rtdb, `${MESSAGING_CONFIG.RTDB_PATHS.TYPING}/${channelId}`);
      unsubscribe = this.rt.onValue(typingRef, snap => {
        const data = snap.val() || {};
        const filtered = Object.entries(data).reduce((acc, [uid, val]) => {
          if (uid !== userId && val.isTyping && Date.now() - val.timestamp < 5000) acc[uid] = val;
          return acc;
        }, {});
        callback(filtered);
      }, (err) => {
        // Without a cancel callback a rules denial or dropped connection kills
        // the listener silently, leaving a stale "typing…" indicator forever.
        logger.warn('[messagesService] typing listener failed', { conversationId, error: err?.message });
        callback({});
      });
      this.rtdbListeners.set(`typing_${conversationId}`, unsubscribe);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
      if (unsubscribe && this.rtdbListeners.get(`typing_${conversationId}`) === unsubscribe) {
        this.rtdbListeners.delete(`typing_${conversationId}`);
      }
    };
  }

  async getUserPrivacySettings(userId) {
    const cacheKey = `privacy_${userId}`;
    const cached = this.profileCache.get(cacheKey);
    if (cached) return cached;

    // `users/{uid}.settings.privacy.allowDMs` is the single source of truth:
    // the Settings screen writes it and `firestore.rules` `dmAllowedTo()`
    // enforces it on the client message write. `user_settings/{uid}` only
    // carries the notification preference mirror.
    const settingsRef = this.fs.doc(this.firestore, 'users', userId);
    const currentUid = this.auth?.currentUser?.uid || null;
    const isSelf = Boolean(currentUid && currentUid === userId);
    const [snap, prefsSnap] = await Promise.all([
      this.fs.getDoc(settingsRef).catch((err) => {
        if (String(err?.code || '').includes('permission-denied')) return null;
        throw err;
      }),
      isSelf
        ? this.fs.getDoc(this.fs.doc(this.firestore, 'user_settings', userId)).catch(() => null)
        : Promise.resolve(null),
    ]);
    const stored = snap?.exists?.() ? (snap.data().settings || {}) : {};
    const privacy = stored.privacy || {};
    const prefs = prefsSnap?.exists?.() ? (prefsSnap.data().notificationPreferences || {}) : {};
    const allowDMs = privacy.allowDMs || 'everyone';
    const permissionMap = { everyone: 'everyone', friends: 'friends_only', none: 'nobody' };
    const settings = {
      allowDMs,
      // Legacy field name consumed by checkMessagePermission; kept in sync so
      // the two vocabularies cannot disagree.
      messagePermission: permissionMap[allowDMs] || MESSAGING_CONFIG.PRIVACY.DEFAULT_MESSAGE_SETTING,
      pushEnabled: prefs.push !== false,
    };
    this.profileCache.set(cacheKey, settings);
    return settings;
  }

  async updatePrivacySettings(userId, updates) {
    await this.ensureInitialized();
    // Normalise the legacy vocabulary onto the canonical `privacy.allowDMs`
    // the Settings screen and `firestore.rules` use, and write it to the
    // document those readers read (`users/{uid}.settings`).
    const reversePermissionMap = { everyone: 'everyone', friends_only: 'friends', nobody: 'none' };
    const allowDMs = updates.allowDMs
      || (updates.messagePermission ? reversePermissionMap[updates.messagePermission] : undefined);
    if (allowDMs) {
      await this.fs.setDoc(
        this.fs.doc(this.firestore, 'users', userId),
        { settings: { privacy: { allowDMs } } },
        { merge: true },
      );
    }
    if (typeof updates.pushEnabled === 'boolean') {
      await this.fs.setDoc(
        this.fs.doc(this.firestore, 'user_settings', userId),
        { notificationPreferences: { push: updates.pushEnabled } },
        { merge: true },
      );
    }
    this.profileCache.delete(`privacy_${userId}`);
    this.notificationSettingsCache.delete(`push_${userId}`);
    return { success: true };
  }

  async blockUser(blockerId, blockedId) {
    await this.ensureInitialized();
    if (blockerId === blockedId) throw new Error('Cannot block yourself');
    const blockRef = this.fs.doc(this.firestore, 'blocks', `${blockerId}_${blockedId}`);
    // Actor-scoped list read (not a point read): a point read of an absent block
    // edge is denied by the `resource.data` rule and would abort the block.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    const edge = await graph.getRelationship(blockerId, blockedId);
    if (edge.isBlocking) return { success: true, alreadyBlocked: true };
    await this.fs.setDoc(blockRef, { blockerId, blockedId, createdAt: this.fs.serverTimestamp() });
    graph.invalidate(blockerId);
    graph.invalidate(blockedId);
    this.blockCache.delete(`block_${blockerId}_${blockedId}`);
    this.blockCache.delete(`block_${blockedId}_${blockerId}`);
    // The direct thread is now hidden from the inbox — drop the cached list so
    // the block takes effect on the next read instead of after the cache TTL.
    this._invalidateUserConversationsCache(blockerId);
    this._invalidateUserConversationsCache(blockedId);
    return { success: true };
  }

  async unblockUser(blockerId, blockedId) {
    await this.ensureInitialized();
    // A delete of an absent block edge is evaluated against a null `resource`
    // and denied by the `resource.data` rule, so resolve existence through the
    // spine first (N033).
    if (!(await this.isBlocked(blockerId, blockedId))) {
      return { success: true, alreadyUnblocked: true };
    }
    const blockRef = this.fs.doc(this.firestore, 'blocks', `${blockerId}_${blockedId}`);
    await this.fs.deleteDoc(blockRef);
    const { getSocialGraphService: getGraph } = await import('./socialGraphService.js');
    getGraph().invalidate(blockerId);
    getGraph().invalidate(blockedId);
    this.blockCache.delete(`block_${blockerId}_${blockedId}`);
    this.blockCache.delete(`block_${blockedId}_${blockerId}`);
    // Unblocking must surface the thread again, so drop the cached inbox too.
    this._invalidateUserConversationsCache(blockerId);
    this._invalidateUserConversationsCache(blockedId);
    return { success: true };
  }

  async isBlocked(userId, otherUserId) {
    const cacheKey = `block_${userId}_${otherUserId}`;
    const cached = this.blockCache.get(cacheKey);
    if (typeof cached === 'boolean') return cached;
    // Actor-scoped list read via the graph spine: a point read of an absent
    // block edge is denied by the `resource.data` rule, which would wrongly
    // report "not blocked" (N033). When checking from `otherUserId`'s signed-in
    // session, evaluate `getRelationship` as `otherUserId` and read `isBlockedBy`
    // so `userId`'s private collections are never queried cross-user.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const authUid = this.auth?.currentUser?.uid || null;
    const graph = getSocialGraphService();
    const reversePerspective = Boolean(authUid && authUid !== userId && authUid === otherUserId);
    const edge = reversePerspective
      ? await graph.getRelationship(otherUserId, userId)
      : await graph.getRelationship(userId, otherUserId);
    const blocked = Boolean(reversePerspective ? edge.isBlockedBy : edge.isBlocking);
    this.blockCache.set(cacheKey, blocked);
    return blocked;
  }

  async _hasAcceptedMessageRequest(userA, userB) {
    if (!userA || !userB || !this.fs?.doc || !this.fs?.getDoc || !this.firestore) return false;
    const candidateIds = [`${userB}_${userA}`, `${userA}_${userB}`];
    for (const reqId of candidateIds) {
      try {
        const snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'message_requests', reqId));
        if (snap.exists() && snap.data()?.status === 'accepted') return true;
      } catch (error) { logIgnored('src/services/messagesService.js:1127')(error);
        // Ignore read error and continue
      }
    }
    return false;
  }

  async checkMessagePermission(senderId, recipientId) {
    const blocked1 = await this.isBlocked(senderId, recipientId);
    const blocked2 = await this.isBlocked(recipientId, senderId);
    if (blocked1 || blocked2) {
      const err = new Error('Message blocked'); err.code = 'messaging/blocked'; throw err;
    }
    // A restrict is softer than a block: an existing accepted request still
    // works, but new traffic is routed to the recipient's request inbox instead
    // of landing in their main thread.
    const userService = await this._getUserService();
    const restricted = await userService.isRestricted(recipientId, senderId);
    if (restricted?.restricted || restricted?.success === false) {
      if (await this._hasAcceptedMessageRequest(senderId, recipientId)) return true;
      const err = new Error('This user has restricted messages from you');
      err.code = 'messaging/privacy';
      err.privacyReason = 'restricted';
      throw err;
    }
    const settings = await this.getUserPrivacySettings(recipientId);
    const permission = settings.messagePermission || MESSAGING_CONFIG.PRIVACY.DEFAULT_MESSAGE_SETTING;
    if (permission === MESSAGING_CONFIG.PRIVACY.MESSAGE_PERMISSIONS.NOBODY) {
      if (await this._hasAcceptedMessageRequest(senderId, recipientId)) return true;
      const err = new Error('This user does not accept messages');
      err.code = 'messaging/privacy';
      err.privacyReason = 'none';
      throw err;
    }
    if (permission === MESSAGING_CONFIG.PRIVACY.MESSAGE_PERMISSIONS.FRIENDS_ONLY) {
      const followStatus = await userService.getFollowStatus(senderId, recipientId);
      const reverseFollow = await userService.getFollowStatus(recipientId, senderId);
      if (!followStatus.isFollowing || !reverseFollow.isFollowing) {
        if (await this._hasAcceptedMessageRequest(senderId, recipientId)) return true;
        const err = new Error('This user only accepts messages from friends');
        err.code = 'messaging/privacy';
        err.privacyReason = 'friends';
        throw err;
      }
    }
    return true;
  }

  async getBlockedUsers(userId) {
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    const ids = [];
    let cursor = null;
    for (let page = 0; page < 10; page += 1) {
      const res = await graph.listConnections(userId, 'blocked', { viewerId: userId, limit: 100, cursor });
      if (res?.success === false) throw new Error('Blocked accounts are unavailable');
      ids.push(...(res?.connections || []).map((c) => c.id || c.uid).filter(Boolean));
      cursor = res?.nextCursor || null;
      if (!cursor) break;
    }
    return ids;
  }

  /** Uids in a block relationship with `userId` in EITHER direction (viewer
   *  blocked them, or they blocked the viewer). Bounded, rules-provable edge
   *  lists. A graph failure is reported as incomplete so the inbox is withheld,
   *  with the both-direction warm snapshot as the only fallback. */
  async _getBlockedPairs(userId) {
    if (!userId) return { ids: new Set(), complete: true, failure: null };
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const ids = await raceWithTimeout(
        getSocialGraphService().getBlockedPairIds(userId),
        MESSAGING_CONFIG.PERFORMANCE.BLOCK_GRAPH_TIMEOUT_MS,
        { fallback: null },
      );
      if (!ids) throw new Error('Blocked relationship graph timed out');
      return { ids, complete: true, failure: null };
    } catch (err) {
      // A safety read must fail closed; the warm snapshot is only accepted when
      // it carries BOTH directions, otherwise a blocked thread could reappear.
      try {
        const { readWarmSafetyGraph } = await import('../utils/localContentCache.js');
        const warm = readWarmSafetyGraph(userId);
        if (Array.isArray(warm?.blockedIds) && Array.isArray(warm?.blockedByIds)) {
          return {
            ids: new Set([...warm.blockedIds, ...warm.blockedByIds]),
            complete: true,
            failure: null,
          };
        }
      } catch (warmErr) {
        logIgnored('src/services/messagesService.js:warm-safety-graph')(warmErr);
      }
      logger.warn('[messagesService] blocked-pair graph lookup unavailable; withholding inbox', {
        error: err?.message,
      });
      return { ids: new Set(), complete: false, failure: err };
    }
  }

  /** True when a 1:1 conversation is between a blocked pair (either direction).
   *  Groups/channels are never "direct", so they are never gated by a block.
   *  One cached spine read (`getRelationship` reports both directions); fails
   *  open on a graph error so a transient blip cannot lock a user out of their
   *  own thread — the block is still enforced at the write path. */
  async _isDirectBlocked(conv, viewerId) {
    if (conv?.type !== 'direct') return false;
    const other = (conv.participants || []).find((p) => p !== viewerId);
    if (!other) return false;
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edge = await getSocialGraphService().getRelationship(viewerId, other);
      return Boolean(edge.isBlocking || edge.isBlockedBy);
    } catch (err) {
      // Fail open for the direct thread: a graph blip must not lock a user out
      // of their own conversation. The block is still enforced on write.
      logger.warn('[messagesService] direct block gate failed; allowing thread', { error: err?.message });
      return false;
    }
  }

  async sendFriendRequest(fromId, toId) { const us = await this._getUserService(); return us.sendFriendRequest(fromId, toId); }
  async acceptFriendRequest(arg1, arg2) {
    const us = await this._getUserService();
    const currentUid = this.auth?.currentUser?.uid || null;
    const looksLikeReqIdFirst = typeof arg1 === 'string' && (arg1.includes('_') || (currentUid && arg2 === currentUid));
    const requestId = looksLikeReqIdFirst ? arg1 : (typeof arg2 === 'string' && arg2.includes('_') ? arg2 : `${arg2}_${arg1}`);
    const userId = looksLikeReqIdFirst ? arg2 : arg1;
    return us.acceptFriendRequest(requestId, userId);
  }
  async rejectFriendRequest(arg1, arg2) {
    const us = await this._getUserService();
    const currentUid = this.auth?.currentUser?.uid || null;
    const looksLikeReqIdFirst = typeof arg1 === 'string' && (arg1.includes('_') || (currentUid && arg2 === currentUid));
    const requestId = looksLikeReqIdFirst ? arg1 : (typeof arg2 === 'string' && arg2.includes('_') ? arg2 : `${arg2}_${arg1}`);
    const userId = looksLikeReqIdFirst ? arg2 : arg1;
    return us.declineFriendRequest(requestId, userId);
  }
  async removeFriend(uid, fid) { const us = await this._getUserService(); return us.removeFriend(uid, fid); }


  _isOfflineDocError(err) {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    return (
      code === 'unavailable' ||
      code.endsWith('/unavailable') ||
      msg.includes('client is offline') ||
      msg.includes('failed to get document')
    );
  }

  async _getDocResilient(docRef) {
    try {
      return await this.fs.getDoc(docRef);
    } catch (err) {
      if (this._isOfflineDocError(err)) {
        try {
          const getDocFromCache =
            this.fs?.getDocFromCache ||
            (await import('firebase/firestore').catch(() => null))?.getDocFromCache;
          if (typeof getDocFromCache === 'function') {
            return await getDocFromCache(docRef);
          }
        } catch (error) { logIgnored('src/services/messagesService.js:1287')(error);
          // Cache miss while offline; fall through to original error
        }
      }
      throw err;
    }
  }

  async createConversation(participants, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new Error('Authentication required');

    const cleanParticipants = [...new Set(participants)].filter(id => id && id !== 'system');
    if (!cleanParticipants.includes(currentUser.uid)) cleanParticipants.push(currentUser.uid);
    if (cleanParticipants.length < DIRECT_MAX_PARTICIPANTS && options.type !== 'channel') throw new Error('Need at least 2 participants');
    if (options.type !== 'direct' && cleanParticipants.length > GROUP_MAX_PARTICIPANTS) {
      throw new Error(`A conversation can hold at most ${GROUP_MAX_PARTICIPANTS} participants.`);
    }

    const isGroup = cleanParticipants.length > 2 || options.type === 'group';
    const isChannel = options.type === 'channel';
    const conversationId = isChannel
      ? `channel_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      : isGroup
        ? `group_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
        : `direct_${cleanParticipants.sort().join('_')}`;

    const now = this.fs.serverTimestamp();
    const conversationData = {
      id: conversationId,
      type: isChannel ? 'channel' : (isGroup ? 'group' : 'direct'),
      participants: cleanParticipants,
      participantCount: cleanParticipants.length,
      createdBy: currentUser.uid,
      createdAt: now,
      updatedAt: now,
      lastActivity: now,
      isActive: true,
      lastRead: cleanParticipants.reduce((acc, id) => ({ ...acc, [id]: null }), {}),
      mutedBy: [],
      silencedBy: [],
      pinnedBy: [],
      archivedBy: [],
      hiddenFor: [],
      pinnedMessages: [],
      disableReadReceipts: options.disableReadReceipts || false,
      ephemeral: options.ephemeral || false,
      disappearAfter: options.disappearAfter || null,
      version: 'v9',
    };

    if (isGroup || isChannel) {
      conversationData.name = options.name || `Group ${cleanParticipants.length}`;
      conversationData.photoURL = options.photoURL || null;
      conversationData.ownerId = currentUser.uid;
      conversationData.admins = [currentUser.uid];
      conversationData.moderators = [];
      conversationData.mutedMembers = [];
      conversationData.description = options.description || '';
      conversationData.rules = options.rules || '';
      const canonicalSettings = {
        whoCanSend: 'everyone',
        whoCanInvite: 'moderators',
        whoCanEditInfo: 'admins',
        whoCanModerate: 'moderators',
        whoCanPin: 'moderators',
        onlyAdminsCanAdd: false,
        onlyAdminsCanRemove: false,
        approvalRequired: options.approvalRequired || false,
        inviteLink: options.inviteLink || null,
        isChannel,
      };
      conversationData.settings = canonicalSettings;
      conversationData.groupSettings = {
        ...canonicalSettings,
        joinRequests: [],
      };
      conversationData.roles = cleanParticipants.reduce((acc, uid) => {
        acc[uid] = uid === currentUser.uid ? 'owner' : 'member';
        return acc;
      }, {});
    }

    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    if (!isGroup && !isChannel && !options.skipExistingCheck) {
      try {
        const existingSnap = await this._getDocResilient(convRef);
        if (existingSnap.exists()) {
          const rawExisting = typeof existingSnap.data === 'function' ? existingSnap.data() : {};
          const existingData = { id: existingSnap.id, ...rawExisting };
          const needsRevive = existingData.isActive === false;
          const isHidden = Array.isArray(existingData.hiddenFor) && existingData.hiddenFor.includes(currentUser.uid);
          if (isHidden) {
            await this.unhideConversation(conversationId, currentUser.uid).catch(logIgnored('src/services/messagesService.js:1133'));
            existingData.hiddenFor = existingData.hiddenFor.filter((id) => id !== currentUser.uid);
          }
          if (needsRevive && typeof this.fs.updateDoc === 'function') {
            await this.fs.updateDoc(convRef, {
              isActive: true,
              updatedAt: this.fs.serverTimestamp(),
            }).catch(logIgnored('src/services/messagesService.js:1143'));
            existingData.isActive = true;
          }
          if (isHidden || needsRevive) {
            this._invalidateUserConversationsCache(currentUser.uid);
          }
          this.conversationsCache.set(conversationId, existingData);
          return { success: true, conversation: existingData, alreadyExisted: true };
        }
      } catch (precheckErr) {
        if (!String(precheckErr?.code || '').includes('permission-denied')) {
          throw precheckErr;
        }
      }
    }
    await this.fs.setDoc(convRef, conversationData);

    if (isGroup || isChannel) {
      await this._sendSystemMessage(conversationId, 'group_created', {
        createdBy: currentUser.uid,
        participantCount: cleanParticipants.length,
        isChannel,
      });
    }

    if (options.participantDetails && typeof options.participantDetails === 'object') {
      this.conversationsCache.set(conversationId, {
        ...conversationData,
        participantDetails: options.participantDetails,
      });
    } else {
      this.conversationsCache.set(conversationId, conversationData);
    }
    this._invalidateUserConversationsCache(currentUser.uid);
    import('./productAnalyticsService.js')
      .then(({ recordProductEvent }) => recordProductEvent('conversation_started', { targetId: conversationId }))
      .catch((err) => logger.debug('Product conversation event skipped', { conversationId, error: err?.message }));
    return { success: true, conversation: conversationData };
  }

  async getConversation(conversationId, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new Error('Auth required');

    const cacheKey = conversationId;
    const cached = this.conversationsCache.get(cacheKey);
    if (cached && options.cacheFirst !== false) {
      if (cached.hiddenFor?.includes(currentUser.uid)) {
        this.conversationsCache.delete(cacheKey);
        return { success: false, error: 'Conversation hidden' };
      }
      if (await this._isDirectBlocked(cached, currentUser.uid)) {
        this.conversationsCache.delete(cacheKey);
        return { success: false, error: 'Conversation unavailable' };
      }
      this.metrics.cacheHits++;
      return { success: true, conversation: cached, cached: true };
    }
    this.metrics.cacheMisses++;

    return this._runDeduped(`conv:${currentUser.uid}:${conversationId}`, async () => {
      const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
      let snap = null;
      try {
        snap = await this._getDocResilient(convRef);
      } catch (err) {
        if (this._isOfflineDocError(err)) {
          const fallbackConv = cached || options.seedConversation || null;
          if (
            fallbackConv &&
            Array.isArray(fallbackConv.participants) &&
            fallbackConv.participants.includes(currentUser.uid)
          ) {
            if (fallbackConv.hiddenFor?.includes(currentUser.uid)) {
              return { success: false, error: 'Conversation hidden' };
            }
            if (await this._isDirectBlocked(fallbackConv, currentUser.uid)) {
              return { success: false, error: 'Conversation unavailable' };
            }
            return { success: true, conversation: fallbackConv, offlineFallback: true };
          }
          throw enhanceError(err, 'You appear to be offline. Reconnect to open this conversation.');
        }
        throw err;
      }
      this._trackRead('getConversation', 1);
      if (!snap.exists()) return { success: false, error: 'Conversation not found' };

      let conv = { id: snap.id, ...snap.data() };
      if (!Array.isArray(conv.participants) || !conv.participants.includes(currentUser.uid)) {
        throw new Error('Not a participant');
      }
      if (conv.hiddenFor?.includes(currentUser.uid)) {
        return { success: false, error: 'Conversation hidden' };
      }
      if (await this._isDirectBlocked(conv, currentUser.uid)) {
        return { success: false, error: 'Conversation unavailable' };
      }
      if (!conv.participantDetails || options.refreshParticipants) {
        conv.participantDetails = await this._getParticipantDetailsBatch(conv.participants).catch(() => ({}));
      }

      this.conversationsCache.set(conversationId, conv);
      return { success: true, conversation: conv };
    });
  }

  async getUserConversations(userId, options = {}) {
    return trackLoadSpan(
      {
        category: 'messages',
        label: 'Load conversations',
        detail: options.startAfter ? 'next page' : 'inbox',
      },
      async (span) => {
        await this.ensureInitialized();
        const cacheKey = `user_convs_${userId}_${options.limit || 50}_${options.startAfter || ''}`;
        const cached = this.messagesCache.get(cacheKey);
        if (cached && options.cacheFirst !== false) {
          this.metrics.cacheHits++;
          span?.setOutcome?.('hit');
          return { ...cached, cached: true };
        }
        this.metrics.cacheMisses++;

        const dedupeKey = `user_convs:${userId}:${options.limit || 50}:${options.startAfter || ''}`;
        return this._runDeduped(dedupeKey, async () => {
          const convsRef = this.fs.collection(this.firestore, 'conversations');
          const pageSize = options.limit || 50;
          let snap;
          let usedFallback = Boolean(this._useSimpleInboxQuery);
          if (usedFallback) {
            const fallbackQ = this.fs.query(
              convsRef,
              this.fs.where('participants', 'array-contains', userId),
              this.fs.limit(pageSize + 1)
            );
            snap = await this.fs.getDocs(fallbackQ);
          } else {
            try {
              let q = this.fs.query(
                convsRef,
                this.fs.where('participants', 'array-contains', userId),
                this.fs.where('isActive', '==', true),
                this.fs.orderBy('lastActivity', 'desc'),
                this.fs.limit(pageSize + 1)
              );
              if (options.startAfter) {
                const cursorSnap = await this.fs.getDoc(
                  this.fs.doc(this.firestore, 'conversations', String(options.startAfter))
                );
                if (cursorSnap.exists()) q = this.fs.query(q, this.fs.startAfter(cursorSnap));
              }

              snap = await this.fs.getDocs(q);
            } catch (indexErr) {
              const msg = String(indexErr?.message || '').toLowerCase();
              const code = String(indexErr?.code || '').toLowerCase();
              if (!code.includes('failed-precondition') && !msg.includes('index')) {
                throw indexErr;
              }
              usedFallback = true;
              this._useSimpleInboxQuery = true;
              this._writeSparkFallbackHint('inbox');
              logger.warn('[messagesService] getUserConversations falling back without isActive index filter', { error: indexErr?.message });
              const fallbackQ = this.fs.query(
                convsRef,
                this.fs.where('participants', 'array-contains', userId),
                this.fs.limit(Math.min(pageSize * 4, 200))
              );
              snap = await this.fs.getDocs(fallbackQ);
            }
          }
          this._trackRead('getUserConversations', 1);
          const hasDirect = snap.docs.some((d) => d.data()?.type === 'direct');
          // The safety graph read used to run serially before the four hydration
          // batches, adding its full latency to every inbox load. Start it now and
          // let it overlap them; the block filter is applied after the await.
          const blockedPromise = (!options.includeHidden && hasDirect)
            ? this._getBlockedPairs(userId)
            : Promise.resolve({ complete: true, ids: new Set() });

          let rawConversations = [];
          snap.forEach(doc => {
            const conv = { id: doc.id, ...doc.data() };
            if (conv.isActive === false) return;
            if (!options.includeHidden && conv.hiddenFor?.includes(userId)) return;
            rawConversations.push(conv);
          });
          rawConversations.sort((a, b) => (this._toMillis(b.lastActivity || b.updatedAt || b.createdAt) || 0) - (this._toMillis(a.lastActivity || a.updatedAt || a.createdAt) || 0));

          const allParticipantIds = new Set();
          rawConversations.forEach(c => (c.participants || []).forEach(p => allParticipantIds.add(p)));
          const directCounterparts = [...new Set(
            rawConversations
              .filter(c => c.type === 'direct' && Array.isArray(c.participants))
              .map(c => c.participants.find(p => p !== userId))
              .filter(Boolean)
          )].slice(0, MESSAGING_CONFIG.PERFORMANCE.READ_BATCH_SIZE);

          const convIds = rawConversations.map(c => c.id);
          const convIdsMissingLastMsg = rawConversations
            .filter((c) => !c.lastMessage || (typeof c.lastMessage === 'object' && !c.lastMessage.messageId && !c.lastMessage.text))
            .map((c) => c.id);
          const activityById = new Map(rawConversations.map((c) => [c.id, this._toMillis(c.lastActivity || c.updatedAt || c.createdAt) || 0]));
          const readAtById = new Map(rawConversations.map((c) => [c.id, this._toMillis(c.lastRead?.[userId]) || 0]));

          const [blocked, details, presenceMap, lastMessages, unreadByConv] = await Promise.all([
            blockedPromise,
            this._getParticipantDetailsBatch([...allParticipantIds]).catch(() => ({})),
            directCounterparts.length
              ? import('./socialGraphService.js')
                  .then(({ getSocialGraphService }) => getSocialGraphService().getPresenceMap(directCounterparts))
                  .catch((err) => {
                    logger.warn('[messagesService] inbox presence read failed; dots render offline', { error: err?.message });
                    return new Map();
                  })
              : Promise.resolve(new Map()),
            convIdsMissingLastMsg.length > 0 ? this._fetchLastMessages(convIdsMissingLastMsg).catch(() => new Map()) : Promise.resolve(new Map()),
            this._fetchUnreadCounts(userId, convIds, { activityById, readAtById }).catch(() => new Map()),
          ]);

          if (!blocked.complete) {
            throw blocked.failure || new Error('messaging/block-filter-unavailable');
          }
          const blockedPairs = blocked.ids;
          let conversations = rawConversations.filter((conv) => {
            if (!options.includeHidden && blockedPairs.size && conv.type === 'direct' && Array.isArray(conv.participants)) {
              const other = conv.participants.find(p => p !== userId);
              if (other && blockedPairs.has(other)) return false;
            }
            return true;
          });

          if (usedFallback && options.startAfter) {
            const cursorIdx = conversations.findIndex((c) => c.id === String(options.startAfter));
            if (cursorIdx === -1) {
              logger.warn('[messagesService] inbox fallback cursor outside window; stopping pagination', {
                userId,
                cursor: String(options.startAfter),
                window: conversations.length,
              });
              conversations = [];
            } else {
              conversations = conversations.slice(cursorIdx + 1);
            }
          }

          const enriched = conversations.map(c => {
            const other = c.type === 'direct' ? (c.participants || []).find(p => p !== userId) : null;
            const clearedMs = this._getClearedAtMs(c, userId);
            const candidateLast = lastMessages.get(c.id) || c.lastMessage || null;
            const lastMs = this._toMillis(candidateLast?.timestamp || candidateLast?.createdAt) || 0;
            const visibleLast = (clearedMs > 0 && lastMs > 0 && lastMs <= clearedMs) ? null : candidateLast;
            const peerPresence = other ? presenceMap.get(other) : null;
            return {
              ...c,
              participantDetails: (c.participants || []).map(pid => details[pid] || null).filter(Boolean),
              presenceOnline: Boolean(peerPresence?.isOnline),
              presenceLastActive: peerPresence?.lastActive || null,
              lastMessage: visibleLast,
              unreadCount: unreadByConv.has(c.id) ? unreadByConv.get(c.id) : null,
            };
          });

          let finalConversations = enriched;
          if (MESSAGING_CONFIG.MONETIZATION.ADS_ENABLED) {
            finalConversations = await this._injectConversationListAds(enriched, userId, options).catch(() => enriched);
          }

          const hasMore = snap.docs.length > pageSize;
          const pageConvs = finalConversations.slice(0, pageSize);
          const realConvs = pageConvs.filter((c) => !c?.isAd);
          const result = {
            success: true,
            conversations: pageConvs,
            total: finalConversations.length,
            unreadCount: pageConvs.reduce((sum, c) => sum + (Number(c.unreadCount) || 0), 0),
            hasMore,
            nextCursor: hasMore && realConvs.length ? realConvs[realConvs.length - 1].id : null,
          };

          if (!this.messageKeysByConversation.has('user_convs')) this.messageKeysByConversation.set('user_convs', new Set());
          this.messageKeysByConversation.get('user_convs').add(cacheKey);
          this.messagesCache.set(cacheKey, result);
          return result;
        }).catch((err) => {
          const code = String(err?.code || '').toLowerCase();
          const msg = String(err?.message || '').toLowerCase();
          if (code.includes('failed-precondition') || msg.includes('requires an index') || msg.includes('index')) {
            throw new Error(this._sanitizeStreamError(err, 'Messages are syncing. Tap Retry to refresh.'));
          }
          throw err;
        });
      }
    );
  }

  _isTransientNetworkError(err, options = {}) {
    if (options.offlineRetry) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const code = String(err?.code || '').toLowerCase();
    if (
      code === 'messaging/blocked' ||
      code === 'messaging/privacy' ||
      code === 'messaging/request-sent' ||
      code === 'messaging/channel-post-denied' ||
      code === 'permission-denied' ||
      code === 'storage/canceled'
    ) {
      return false;
    }
    const sig = `${code} ${String(err?.message || '')}`;
    return /unavailable|offline|network|failed to fetch|timed?out|deadline-exceeded|aborted|econnreset|etimedout|INTERNAL|UNAVAILABLE/i.test(sig);
  }

  async _queueOfflineMessage(conversationId, messageData, options = {}, idempotencyKey = null, senderId = null) {
    const uid = senderId || this.auth?.currentUser?.uid || null;
    const offlineKey = idempotencyKey || options.idempotencyKey || await this._generateIdempotencyKey(messageData, uid, conversationId);
    await this.offlineQueue.add({
      id: offlineKey,
      conversationId,
      data: messageData,
      options: { ...options, idempotencyKey: offlineKey },
    });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:message-sent', {
        detail: {
          conversationId,
          messageId: offlineKey,
          senderId: uid,
          preview: typeof messageData?.content === 'string' ? messageData.content : undefined,
          type: messageData?.type,
          queued: true,
          timestamp: Date.now(),
        },
      }));
    }
    return {
      success: true,
      offlineQueued: true,
      deliveryState: MESSAGE_DELIVERY_STATES.QUEUED,
      messageId: offlineKey,
    };
  }

  async sendMessage(conversationId, messageData, options = {}) {
    await this.ensureInitialized();
    const currentUser = this.auth.currentUser;
    if (!currentUser) throw new Error('Authentication required');

    if (messageData.scheduleAt) {
      return this._scheduleMessage(conversationId, messageData, options);
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return this._queueOfflineMessage(conversationId, messageData, options, options.idempotencyKey, currentUser.uid);
    }

    let conv;
    try {
      conv = await this.getConversation(conversationId, { cacheFirst: true });
    } catch (convErr) {
      if (this._isTransientNetworkError(convErr, options)) {
        return this._queueOfflineMessage(conversationId, messageData, options, options.idempotencyKey, currentUser.uid);
      }
      throw convErr;
    }
    if (!conv.success) throw new Error(conv.error || 'Conversation not found');
    if (conv.conversation.isActive === false) {
      throw new Error('This conversation is no longer active');
    }
    if (conv.conversation.silencedBy?.includes(currentUser.uid)) {
      throw new Error('You have been muted in this conversation by a moderator');
    }
    if (conv.conversation.type === 'group' && !canSendToGroup(conv.conversation, currentUser.uid)) {
      throw new Error('Only group moderators or admins can send messages right now');
    }

    // Channel: only admins/moderators can send
    if (conv.conversation.type === 'channel') {
      const isAdmin = conv.conversation.admins?.includes(currentUser.uid);
      const isMod = conv.conversation.moderators?.includes(currentUser.uid);
      if (!isAdmin && !isMod) {
        throw enhanceError({ code: 'messaging/channel-post-denied' }, 'Only admins can post in channels');
      }
    }

    if (conv.conversation.type === 'direct') {
      const other = conv.conversation.participants.find(p => p !== currentUser.uid);
      if (other) {
        try {
          await this.checkMessagePermission(currentUser.uid, other);
        } catch (err) {
          // Privacy gate: offer a real MESSAGE REQUEST instead of a dead end
          // (spec §35). The request is idempotent. A BLOCK is terminal and must
          // NOT be downgraded to a request — doing so let a blocked sender still
          // reach their blocker through the request inbox, defeating the block.
          // "Nobody" is terminal: a message request must not become the
          // loophole that still reaches someone who disabled DMs.
          if (err.code === 'messaging/privacy' && err.privacyReason !== 'none') {
            const req = await this.sendMessageRequest(other, currentUser.uid).catch(() => null);
            if (req?.success) {
              const reqErr = new Error('Message request sent — they will be notified.');
              reqErr.code = 'messaging/request-sent';
              throw reqErr;
            }
          }
          if (this._isTransientNetworkError(err, options)) {
            return this._queueOfflineMessage(conversationId, messageData, options, options.idempotencyKey, currentUser.uid);
          }
          throw err;
        }
      }
    }

    const idempotencyKey = options.idempotencyKey || await this._generateIdempotencyKey(messageData, currentUser.uid, conversationId);
    if (MESSAGING_CONFIG.DEDUPLICATION.ENABLED && await this._checkDuplicate(idempotencyKey)) {
      // A duplicate means THIS send already committed (retry after a lost ack
      // or a killed app). Throwing turned a persisted message into a "failed"
      // queue item that was parked forever while the recipient already had it.
      try {
        const existingSnap = await this.fs.getDoc(this.fs.doc(this.firestore, 'conversations', conversationId, 'messages', idempotencyKey));
        if (existingSnap.exists()) {
          return { success: true, messageId: idempotencyKey, message: { id: idempotencyKey, ...existingSnap.data() }, duplicate: true };
        }
      } catch (error) { logIgnored('src/services/messagesService.js:1788')(error); /* fall through to a normal send if the read fails */ }
    }

    // Resolve @mentions
    if (messageData.type === MESSAGING_CONFIG.MESSAGE_TYPES.TEXT && messageData.content) {
      messageData.mentions = await this._resolveMentions(messageData.content, conv.conversation.participants);
    }

    if (messageData.threadId) {
      await this._enforceThreadDepth(conversationId, messageData.threadId);
    }

    const validated = await this._validateMessage(messageData, conversationId, currentUser.uid);
    let mediaInfo = null;
    let encryptedPayload = null;
    let message = null;
    let previewText = '';

    try {
      if (this._isMediaMessage(validated.type) && validated.media?.file) {
        mediaInfo = await this._uploadMessageMedia(idempotencyKey, validated.media.file, currentUser.uid, options, conversationId);
      }

      const disappearSeconds = conv.conversation?.ephemeral && Number(conv.conversation?.disappearAfter) > 0
        ? Number(conv.conversation.disappearAfter)
        : null;
      const ttlExpiresAt = disappearSeconds
        ? new Date(Date.now() + disappearSeconds * 1000)
        : new Date(Date.now() + MESSAGING_CONFIG.MESSAGE_TTL_DAYS * 24 * 60 * 60 * 1000);

      if (MESSAGING_CONFIG.ENCRYPTION.ENABLED && featureFlagService.isEnabled('messaging.e2ee') && validated.type === MESSAGING_CONFIG.MESSAGE_TYPES.TEXT) {
        const currentPrivateKey = this._getSessionPrivateKey(currentUser.uid, { silent: true });
        const currentPublicKey = await this.getUserPublicKey(currentUser.uid);
        const participantPublicKeys = {};
        let canEncrypt = Boolean(currentPrivateKey && currentPublicKey);
        if (canEncrypt) {
          for (const userId of conv.conversation.participants) {
            const publicKey = await this.getUserPublicKey(userId);
            if (!publicKey) { canEncrypt = false; break; }
            participantPublicKeys[userId] = publicKey;
          }
        }
        if (canEncrypt) {
          const plaintext = validated.content;
          const symKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
          const symKeyRaw = await crypto.subtle.exportKey('raw', symKey);
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, symKey, new TextEncoder().encode(plaintext));

          const recipientKeys = {};
          for (const userId of conv.conversation.participants) {
            const sharedSecret = await deriveSharedSecret(currentPrivateKey, participantPublicKeys[userId]);
            recipientKeys[userId] = await encryptWithSharedSecret(sharedSecret, arrayBufferToBase64(symKeyRaw));
          }
          encryptedPayload = {
            iv: arrayBufferToBase64(iv),
            data: arrayBufferToBase64(encrypted),
            recipientKeys,
            senderPublicKey: currentPublicKey,
          };
          validated.content = null;
        }
      }

      message = this._buildMessage(
        idempotencyKey,
        conversationId,
        currentUser,
        validated,
        mediaInfo || validated.media || null,
        ttlExpiresAt,
        encryptedPayload
      );

      const messagesSubPath = this._getMessageSubcollectionPath(conversationId, conv.conversation, new Date());
      const msgRef = this.fs.doc(this.firestore, ...messagesSubPath.split('/'), idempotencyKey);
      const lastMessageRef = this.fs.doc(this.firestore, 'last_messages', conversationId);
      const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);

      previewText = this._getMessagePreview(message);
      await this.fs.runTransaction(this.firestore, async (transaction) => {
        transaction.set(msgRef, message);
        transaction.set(lastMessageRef, {
          messageId: idempotencyKey,
          text: previewText,
          senderId: currentUser.uid,
          type: message.type,
          timestamp: message.createdAt,
          updatedAt: this.fs.serverTimestamp(),
        });
        transaction.update(convRef, {
          lastMessage: {
            messageId: idempotencyKey,
            text: previewText,
            senderId: currentUser.uid,
            type: message.type,
            timestamp: message.createdAt,
          },
          lastActivity: message.createdAt,
          updatedAt: message.createdAt,
          // A new message revives a conversation the recipient deleted; a
          // hidden thread must not swallow its next message forever.
          hiddenFor: this.fs.arrayRemove(...conv.conversation.participants),
        });
        if (MESSAGING_CONFIG.DEDUPLICATION.ENABLED) {
          const dedupeRef = this.fs.doc(this.firestore, 'message_dedupe', idempotencyKey);
          transaction.set(dedupeRef, {
            senderId: currentUser.uid,
            createdAt: this.fs.serverTimestamp(),
            expiresAt: new Date(Date.now() + MESSAGING_CONFIG.DEDUPLICATION.WINDOW_SECONDS * 1000),
          });
        }
      });
    } catch (sendErr) {
      if (this._isTransientNetworkError(sendErr, options)) {
        return this._queueOfflineMessage(conversationId, messageData, options, idempotencyKey, currentUser.uid);
      }
      throw sendErr;
    }

    // Unread counters are incremented SERVER-SIDE by the
    // onMessageCreated trigger (functions/messaging.js) — client-side writes
    // to other users' counters are denied by rules by design.

    this._invalidateConversationMessagesCache(conversationId);
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache(currentUser.uid);

    this.metrics.messagesSent++;
    this.dedupeMemoryCache.set(idempotencyKey, true);

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('arvdoul:message-sent', {
          detail: {
            conversationId,
            messageId: idempotencyKey,
            senderId: currentUser.uid,
            preview: previewText,
            type: message.type,
            timestamp: Date.now(),
          },
        }));
      } catch (eventErr) {
        logger.debug('[Messaging] message-sent event dispatch skipped', { error: eventErr?.message });
      }
    }

    // Telemetry — metadata only, never message content (spec §69/70).
    try {
      const { metricsService } = await import('./metricsService.js');
      metricsService.incrementCounter('messaging_message_sent', 1);
      metricsService.incrementCounter(`messaging_message_sent_type_${validated.type || 'text'}`, 1);
      const latencyMs = Date.now() - (options.sentAt || Date.now());
      metricsService.recordHistogram('messaging_send_latency_ms', latencyMs);
    } catch (e) { /* telemetry is best-effort */
      logger.debug('Send telemetry failed', { error: e?.message });
    }

    // Rate limit: messages per user per minute (UX guard; server/RTDB rules enforce).
    rateLimiter.checkAndHit(`msg:send:${currentUser.uid}`, { max: MESSAGING_CONFIG.PERFORMANCE.SEND_RATE_LIMIT_MAX || 60, windowMs: 60000 });
    // Audit metadata only - never message content (privacy by design).
    auditLogger.log('message.sent', {
      userId: currentUser.uid,
      meta: {
        conversationIdHash: String(conversationId).split('').reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7).toString(36),
        type: messageData.type || 'text',
        encrypted: !!messageData.encryptedPayload || !!messageData.encryptedContent,
      },
    });

    // Disappearing messages enforce server/client expiry via `ttlExpiresAt` computed above.

    // Push notifications — routed through the server `sendNotification`
    // callable, which writes push_queue for the sendPushNotification trigger to
    // deliver. Previously this block was an empty shell (no push was ever
    // sent) and the only helper called a Firestore trigger as if it were a
    // callable. Best-effort: a push failure must never fail the send.
    const recipients = conv.conversation.participants.filter(p => p !== currentUser.uid);
    const mentionedIds = message.mentions || [];
    const isGroupWithMentions = conv.conversation.type === 'group' && mentionedIds.length > 0;
    const cachedSelfProfile = this.profileCache.get(`profile_${currentUser.uid}`) || this.profileCache.get(currentUser.uid) || null;
    const senderName = pickDisplayName(
      [cachedSelfProfile?.displayName, currentUser.displayName, cachedSelfProfile?.username],
      { fallback: `user ${String(currentUser.uid).slice(0, 6)}` }
    );
    const preview = this._getMessagePreview(message);
    Promise.allSettled(recipients.map(async (uid) => {
      try {
        if (!conv.conversation.mutedBy?.includes(uid) && await this._shouldSendPushNotification(uid)) {
          if (!isGroupWithMentions || !mentionedIds.includes(uid)) {
            const notificationsService = await this._getNotificationsService();
            await notificationsService.sendNotification({
              recipientId: uid,
              senderId: currentUser.uid,
              type: conv.conversation.type === 'group' ? 'group_message' : 'message',
              title: `Message from ${senderName}`,
              message: preview,
              actionUrl: `/messages/${conversationId}`,
              metadata: { conversationId, messageId: idempotencyKey, kind: 'message' },
            });
          }
        }
      } catch (err) {
        logger.debug('[messagesService] message push skipped', { uid, error: err?.message });
      }
    }));

    if (isGroupWithMentions) {
      import('./callableService.js')
        .then(({ callFunction, FUNCTIONS }) =>
          callFunction(FUNCTIONS.SEND_MENTION_NOTIFICATIONS, {
            conversationId,
            messageId: idempotencyKey,
            mentionedUserIds: mentionedIds,
            snippet: preview,
          })
        )
        .catch((err) => logger.warn('[messagesService] mention notification skipped', { error: err?.message }));
    }

    const meaningfulMessage = (typeof message.content === 'string' && message.content.trim().length >= 2)
      || Boolean(message.mediaUrl || message.fileUrl || message.audioUrl);
    if (meaningfulMessage) {
      import('./productAnalyticsService.js')
        .then(({ recordProductEvent }) => recordProductEvent('meaningful_message_sent', {
          targetId: idempotencyKey,
          parentId: conversationId,
        }))
        .catch((err) => logger.debug('Product message event skipped', { conversationId, error: err?.message }));
    }

    return {
      success: true,
      deliveryState: MESSAGE_DELIVERY_STATES.PERSISTED,
      message: {
        ...message,
        status: 'sent',
        deliveryState: MESSAGE_DELIVERY_STATES.PERSISTED,
        _persisted: true,
      },
      optimisticMessage: {
        ...message,
        status: 'sending',
        deliveryState: MESSAGE_DELIVERY_STATES.SENDING,
        _optimistic: true,
        _clientId: options.clientId,
      },
      messageId: idempotencyKey,
    };
  }

  async _resolveMentions(text, participantIds) {
    const handles = extractMentions(text);
    if (!handles.length) return [];

    const mentions = [];
    let participantProfiles = null;

    for (const handle of handles) {
      let userId = null;
      if (!participantProfiles && Array.isArray(participantIds) && participantIds.length > 0) {
        participantProfiles = await this._getParticipantDetailsBatch(participantIds);
      }
      if (participantProfiles) {
        const matched = Object.values(participantProfiles).find(
          (p) => p?.username && String(p.username).replace(/^@/, '').toLowerCase() === handle
        );
        if (matched?.uid || matched?.id) userId = matched.uid || matched.id;
      }
      if (!userId) {
        const resolved = await resolveHandleToUser(handle, { firestore: this.firestore }).catch(() => null);
        if (resolved?.uid) {
          userId = resolved.uid;
          this.profileCache.set(userId, { uid: userId, username: resolved.username || handle });
        }
      }
      if (userId && !mentions.includes(userId)) mentions.push(userId);
    }
    return mentions;
  }

  async _enforceThreadDepth(conversationId, threadId) {
    if (conversationId && threadId) {
      const rootMessage = await this._getMessage(conversationId, threadId);
      if (rootMessage && rootMessage.threadDepth !== undefined && rootMessage.threadDepth >= MESSAGING_CONFIG.THREAD_DEPTH_MAX) {
        throw new Error(`Maximum thread depth of ${MESSAGING_CONFIG.THREAD_DEPTH_MAX} reached`);
      }
    }
  }

  async _scheduleMessage(conversationId, messageData, _options) {
    const currentUser = this.auth.currentUser;
    const scheduleId = `sched_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const scheduleRef = this.fs.doc(this.firestore, 'scheduled_messages', scheduleId);
    await this.fs.setDoc(scheduleRef, {
      conversationId,
      data: messageData,
      senderId: currentUser.uid,
      scheduleAt: this.fs.Timestamp.fromDate(new Date(messageData.scheduleAt)),
      status: 'pending',
      createdAt: this.fs.serverTimestamp(),
    });
    return { success: true, scheduled: true, scheduleId };
  }

  async getScheduledMessages(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!uid || !conversationId) return { success: true, scheduled: [] };
    const q = this.fs.query(
      this.fs.collection(this.firestore, 'scheduled_messages'),
      this.fs.where('senderId', '==', uid),
      this.fs.limit(50)
    );
    const snap = await this.fs.getDocs(q);
    const items = [];
    snap.forEach((d) => {
      const data = d.data() || {};
      if (data.conversationId === conversationId && data.status === 'pending') {
        items.push({
          id: d.id,
          ...data,
          scheduleAtMs: this._toMillis(data.scheduleAt) || 0,
        });
      }
    });
    items.sort((a, b) => a.scheduleAtMs - b.scheduleAtMs);
    return { success: true, scheduled: items };
  }

  async sendScheduledMessageNow(scheduleId) {
    await this.ensureInitialized();
    const uid = this.auth?.currentUser?.uid;
    if (!uid) throw new Error('Auth required');
    const ref = this.fs.doc(this.firestore, 'scheduled_messages', scheduleId);
    const snap = await this.fs.getDoc(ref);
    if (!snap.exists()) throw new Error('Scheduled message not found');
    const docData = snap.data() || {};
    if (docData.senderId !== uid) throw new Error('Not authorized');
    const payload = { ...(docData.data || {}) };
    delete payload.scheduleAt;
    const sendRes = await this.sendMessage(docData.conversationId, payload);
    await this.fs.deleteDoc(ref);
    return sendRes;
  }

  async loadMessagePollVotes(conversationId, messages = []) {
    const votesMap = new Map();
    if (!conversationId || !Array.isArray(messages) || messages.length === 0) return votesMap;
    const pollMsgs = messages.filter((m) => m?.type === MESSAGING_CONFIG.MESSAGE_TYPES.POLL && m?.id);
    if (pollMsgs.length === 0) return votesMap;
    try {
      await this.ensureInitialized();
      const uid = this.auth?.currentUser?.uid || null;
      await Promise.all(
        pollMsgs.map(async (pollMsg) => {
          const votesRef = this.fs.collection(
            this.firestore,
            'conversations',
            conversationId,
            'messages',
            pollMsg.id,
            'votes'
          );
          const vSnap = await this.fs.getDocs(this.fs.query(votesRef, this.fs.limit(200)));
          const optionCount = Array.isArray(pollMsg.pollOptions) ? pollMsg.pollOptions.length : 0;
          const counts = new Array(optionCount).fill(0);
          const voterIdsByOption = {};
          let myVotes = [];
          let totalVotes = 0;

          vSnap.forEach((d) => {
            const data = d.data() || {};
            const voterId = data.userId || d.id;
            const selected = Array.isArray(data.optionIndices)
              ? [...new Set(data.optionIndices.map(Number).filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < optionCount))]
              : [];
            if (selected.length > 0) totalVotes += 1;
            selected.forEach((idx) => {
              counts[idx] = (counts[idx] || 0) + 1;
              if (!voterIdsByOption[idx]) voterIdsByOption[idx] = [];
              if (!pollMsg.anonymousVotes) voterIdsByOption[idx].push(voterId);
            });
            if (uid && voterId === uid) myVotes = selected;
          });

          const result = { counts, voterIdsByOption, totalVotes, myVotes };
          votesMap.set(pollMsg.id, result);
          pollMsg.pollResults = result;
        })
      );
    } catch (err) {
      logger.warn('[Messaging] Poll vote hydration failed', { error: err?.message });
    }
    return votesMap;
  }

  async voteMessagePoll(conversationId, messageId, userId, optionIndices) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!uid || !conversationId || !messageId) throw new Error('Missing poll vote context');
    const conv = await this.getConversation(conversationId, { cacheFirst: true });
    if (!conv.success) throw new Error('Access denied');

    const msgRef = this.fs.doc(this.firestore, 'conversations', conversationId, 'messages', messageId);
    const msgSnap = await this.fs.getDoc(msgRef);
    if (!msgSnap.exists()) throw new Error('Poll message not found');
    const msgData = msgSnap.data() || {};
    if (msgData.type !== MESSAGING_CONFIG.MESSAGE_TYPES.POLL) throw new Error('Not a poll message');
    if (msgData.pollClosed) throw new Error('This poll has closed');
    const expMs = this._toMillis(msgData.pollExpiresAt);
    if (expMs && expMs < Date.now()) throw new Error('This poll has expired');

    const optionCount = Array.isArray(msgData.pollOptions) ? msgData.pollOptions.length : 0;
    const rawList = Array.isArray(optionIndices) ? optionIndices : [optionIndices];
    let cleanIndices = [...new Set(rawList.map(Number).filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < optionCount))];
    if (!msgData.allowMultiple && cleanIndices.length > 1) {
      cleanIndices = [cleanIndices[0]];
    }

    const voteRef = this.fs.doc(this.firestore, 'conversations', conversationId, 'messages', messageId, 'votes', uid);
    await this.fs.setDoc(voteRef, {
      conversationId,
      messageId,
      userId: uid,
      optionIndices: cleanIndices,
      updatedAt: this.fs.serverTimestamp(),
    });
    this._invalidateConversationMessagesCache(conversationId);
    return { success: true, optionIndices: cleanIndices };
  }

  async closeMessagePoll(conversationId, messageId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!uid || !conversationId || !messageId) throw new Error('Missing poll context');
    const conv = await this.getConversation(conversationId, { cacheFirst: true });
    if (!conv.success) throw new Error('Access denied');
    const msgRef = this.fs.doc(this.firestore, 'conversations', conversationId, 'messages', messageId);
    const msgSnap = await this.fs.getDoc(msgRef);
    if (!msgSnap.exists()) throw new Error('Poll not found');
    const msg = msgSnap.data() || {};
    const isMod = conv.conversation?.admins?.includes(uid) || conv.conversation?.moderators?.includes(uid);
    if (msg.senderId !== uid && !isMod) throw new Error('Only the poll creator or a group admin can close this poll');
    await this.fs.updateDoc(msgRef, {
      pollClosed: true,
      updatedAt: this.fs.serverTimestamp(),
    });
    this._invalidateConversationMessagesCache(conversationId);
    return { success: true };
  }

  async _decryptMessageIfUnlocked(msg, userId) {
    if (!msg || !msg.encrypted || !msg.encryptedData || !userId) return msg;
    if (!MESSAGING_CONFIG.ENCRYPTION.ENABLED || !featureFlagService.isEnabled('messaging.e2ee')) return msg;
    const privateKey = this.unlockedPrivateKeys.get(userId);
    if (!privateKey) return msg;
    try {
      const payload = msg.encryptedData;
      if (!payload?.senderPublicKey || !payload?.recipientKeys?.[userId]) return msg;
      const sharedSecret = await deriveSharedSecret(privateKey, payload.senderPublicKey);
      const symKeyBase64 = await decryptWithSharedSecret(sharedSecret, payload.recipientKeys[userId]);
      const symKeyBuffer = base64ToArrayBuffer(symKeyBase64);
      const symKey = await crypto.subtle.importKey('raw', symKeyBuffer, { name: 'AES-GCM' }, false, ['decrypt']);
      const iv = base64ToArrayBuffer(payload.iv);
      const ciphertext = base64ToArrayBuffer(payload.data);
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, symKey, ciphertext);
      msg.content = new TextDecoder().decode(decrypted);
      msg.decrypted = true;
    } catch {
      msg.content = '[Decryption error]';
    }
    return msg;
  }

  async decryptMessage(msg, userId) {
    const uid = userId || this.auth?.currentUser?.uid;
    return this._decryptMessageIfUnlocked(msg ? { ...msg } : msg, uid);
  }

  async cancelScheduledMessage(scheduleId) {
    await this.ensureInitialized();
    const ref = this.fs.doc(this.firestore, 'scheduled_messages', scheduleId);
    const snap = await this.fs.getDoc(ref);
    if (!snap.exists()) throw new Error('Scheduled message not found');
    if (snap.data().senderId !== this.auth.currentUser.uid) throw new Error('Not yours');
    await this.fs.deleteDoc(ref);
    return { success: true };
  }

  _sanitizeStreamError(err, fallback = 'Messages are syncing. Tap Retry to refresh.') {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '');
    const lower = msg.toLowerCase();
    if (code.includes('failed-precondition') || lower.includes('requires an index') || lower.includes('index')) {
      return fallback;
    }
    return msg || fallback;
  }

  async loadMessageReactions(conversationId, messages = []) {
    const reactionsMap = new Map();
    if (!conversationId || !Array.isArray(messages) || messages.length === 0) return reactionsMap;
    try {
      await this.ensureInitialized();
      const ids = messages.map((m) => m?.id).filter(Boolean);
      const nowMs = Date.now();
      const missingIds = [];
      for (const mid of ids) {
        const cached = this._reactionsCache?.get(`${conversationId}:${mid}`);
        if (cached && nowMs - cached.at < 45000) {
          reactionsMap.set(mid, cached.data);
        } else {
          missingIds.push(mid);
        }
      }

      if (missingIds.length > 0 && !this._reactionsGroupIndexUnavailable) {
        try {
          for (let i = 0; i < missingIds.length; i += 30) {
            const chunk = missingIds.slice(i, i + 30);
            const rSnap = await this.fs.getDocs(
              this.fs.query(
                this.fs.collectionGroup(this.firestore, 'reactions'),
                this.fs.where('conversationId', '==', conversationId),
                this.fs.where('messageId', 'in', chunk),
                this.fs.limit(300)
              )
            );
            this._trackRead('loadMessageReactions', 1);
            rSnap.forEach((d) => {
              const data = d.data() || {};
              if (!reactionsMap.has(data.messageId)) reactionsMap.set(data.messageId, {});
              reactionsMap.get(data.messageId)[d.id] = data.emoji;
            });
          }
          missingIds.forEach((mid) => {
            if (!reactionsMap.has(mid)) reactionsMap.set(mid, {});
            this._reactionsCache?.set(`${conversationId}:${mid}`, { data: reactionsMap.get(mid), at: nowMs });
          });
        } catch (groupErr) {
          const code = String(groupErr?.code || '').toLowerCase();
          const msg = String(groupErr?.message || '').toLowerCase();
          if (code.includes('failed-precondition') || msg.includes('index')) {
            this._reactionsGroupIndexUnavailable = true;
            this._writeSparkFallbackHint('msg_reactions');
          } else {
            throw groupErr;
          }
        }
      }

      if (missingIds.length > 0 && this._reactionsGroupIndexUnavailable) {
        // Spark fallback: read reactions subcollection only for the latest 12 messages
        // and cache for 45s to avoid N1004 poll amplification.
        const convMeta = this.conversationsCache.get(conversationId) || null;
        const recentTargets = messages
          .filter((m) => m?.id && missingIds.includes(m.id))
          .slice(-12);
        await Promise.allSettled(
          recentTargets.map(async (m) => {
            const subPath = this._getMessageSubcollectionPath(conversationId, convMeta, m.createdAt);
            const rRef = this.fs.collection(this.firestore, ...subPath.split('/'), m.id, 'reactions');
            const snap = await this.fs.getDocs(this.fs.query(rRef, this.fs.limit(50)));
            const entry = {};
            snap.forEach((d) => {
              const emoji = d.data()?.emoji;
              if (emoji) entry[d.id] = emoji;
            });
            reactionsMap.set(m.id, entry);
            this._reactionsCache?.set(`${conversationId}:${m.id}`, { data: entry, at: Date.now() });
          })
        );
      }

      messages.forEach((m) => {
        if (m?.id && reactionsMap.has(m.id)) {
          m.reactions = reactionsMap.get(m.id) || {};
        }
      });
    } catch (err) {
      logger.warn('[Messaging] Reaction merge failed', { error: err?.message });
    }
    return reactionsMap;
  }

  async getMessages(conversationId, options = {}) {
    return trackLoadSpan(
      {
        category: 'messages',
        label: 'Load chat messages',
        detail: options.startAfter ? 'older page' : 'thread',
      },
      async (span) => {
        await this.ensureInitialized();
        const currentUser = this.auth.currentUser;
        if (!currentUser) throw new Error('Auth required');

        const conv = await this.getConversation(conversationId, { cacheFirst: true });
        if (!conv.success) throw new Error('Access denied');

        const cacheKey = `msgs_${conversationId}_${options.limit || 50}_${options.startAfter || '0'}_${options.threadId || 'main'}`;
        const cached = this.messagesCache.get(cacheKey);
        if (cached && options.cacheFirst !== false) {
          this.metrics.cacheHits++;
          span?.setOutcome?.('hit');
          return { ...cached, cached: true };
        }
        this.metrics.cacheMisses++;

        const executeFetch = async () => {
          const startAfterDate = options.startAfter ? new Date(options.startAfter) : null;
          const fetched = await this._fetchMessagesFromShards(conversationId, conv.conversation, {
            limit: options.limit || MESSAGING_CONFIG.PERFORMANCE.READ_BATCH_SIZE,
            startAfterDate,
            threadId: options.threadId || null,
          });
          this._trackRead('getMessages', 1);
          let messages = fetched.messages;
          const clearedMs = this._getClearedAtMs(conv.conversation, currentUser.uid);
          messages = messages.filter((m) => (
            (!Array.isArray(m.deletedFor) || !m.deletedFor.includes(currentUser.uid))
            && (clearedMs <= 0 || this._messageTime(m) > clearedMs)
          ));

          if (MESSAGING_CONFIG.ENCRYPTION.ENABLED && featureFlagService.isEnabled('messaging.e2ee') && this.unlockedPrivateKeys.get(currentUser.uid)) {
            await Promise.all(messages.map((msg) => this._decryptMessageIfUnlocked(msg, currentUser.uid)));
          }

          if (options.markAsRead && messages.length > 0) {
            this.markConversationAsRead(conversationId, currentUser.uid).catch((e) => {
              logger.warn('markConversationAsRead failed; unread badge may be stale', { conversationId, error: e?.message });
            });
          }

          const liveMessages = filterLiveMessages(messages);
          liveMessages.sort((a, b) => this._messageTime(a) - this._messageTime(b));

          await Promise.all([
            this._hydrateMessagesMediaUrls(liveMessages),
            this.loadMessagePollVotes(conversationId, liveMessages),
          ]);

          if (options.deferReactions) {
            this.loadMessageReactions(conversationId, liveMessages)
              .then((reactionsMap) => {
                if (typeof options.onReactionsLoaded === 'function' && reactionsMap.size > 0) {
                  options.onReactionsLoaded(reactionsMap);
                }
              })
              .catch(logIgnored('src/services/messagesService.js:1791'));
          } else {
            await this.loadMessageReactions(conversationId, liveMessages);
          }

          const result = {
            success: true,
            messages: liveMessages,
            hasMore: fetched.hasMore,
            conversationId,
          };

          if (!this.messageKeysByConversation.has(conversationId)) this.messageKeysByConversation.set(conversationId, new Set());
          this.messageKeysByConversation.get(conversationId).add(cacheKey);
          this.messagesCache.set(cacheKey, result);
          return result;
        };

        if (options.skipDedupe) return executeFetch();
        return this._runDeduped(`msgs:${currentUser.uid}:${cacheKey}`, executeFetch);
      }
    );
  }

  _toMillis(ts) {
    if (!ts) return null;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (ts instanceof Date) return ts.getTime();
    const parsed = new Date(ts).getTime();
    return Number.isNaN(parsed) ? null : parsed;
  }

  _messageTime(msg) {
    return this._toMillis(msg?.createdAt) ?? 0;
  }

  _getClearedAtMs(conversation, userId) {
    if (!conversation?.clearedAt || !userId) return 0;
    return this._toMillis(conversation.clearedAt[userId]) || 0;
  }

  async markConversationAsRead(conversationId, userId) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) {
      logger.warn('[messagesService] markConversationAsRead skipped; conversation unavailable', {
        conversationId,
        error: conv.error || null,
      });
      return { success: false, error: conv.error || 'Conversation unavailable' };
    }
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);

    let totalReset = 0;
    await this.fs.runTransaction(this.firestore, async (transaction) => {
      const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT;
      const counterId = `unread_${conversationId}_${userId}`;
      const shardRefs = [];
      for (let shard = 0; shard < shardCount; shard++) {
        shardRefs.push(this.fs.doc(this.firestore, 'unread_counters', counterId, 'shards', shard.toString()));
      }
      const shardSnaps = await Promise.all(shardRefs.map((ref) => transaction.get(ref)));
      shardSnaps.forEach((snap, idx) => {
        const count = snap.exists() ? (Number(snap.data()?.count) || 0) : 0;
        // The counter's value is the SUM of its shards, including negative
        // shards left by a decrement that landed on an empty shard. Adding only
        // the positives zeroed the shards but left the total too high, which is
        // how the badge drifted upward and could go negative on the next read.
        totalReset += count;
        if (snap.exists() && count !== 0) {
          transaction.set(shardRefs[idx], { count: 0, updatedAt: this.fs.serverTimestamp() });
        }
      });
      if (totalReset !== 0) {
        await this._adjustTotalUnread(userId, -totalReset, transaction);
      }
      // `lastRead` is the local unread watermark the server trigger uses to
      // avoid re-arming a cleared badge; it must advance even when read
      // receipts are disabled. Only the outbound receipt is suppressed.
      transaction.update(convRef, {
        [`lastRead.${userId}`]: this.fs.serverTimestamp(),
        updatedAt: this.fs.serverTimestamp(),
      });
    });
    this.conversationsCache.delete(conversationId);
    this._invalidateUnreadCountCache(conversationId);
    this._invalidateUserConversationsCache?.(userId);
    this._notifyUnreadChanged({ conversationId, userId, cleared: Math.max(0, totalReset) });
    return { success: true, cleared: Math.max(0, totalReset) };
  }

  async markConversationAsUnread(conversationId, userId) {
    await this.ensureInitialized();
    if (!conversationId || !userId) return { success: false };
    const conv = await this.getConversation(conversationId);
    if (!conv.success) return { success: false };

    let changed = false;
    await this.fs.runTransaction(this.firestore, async (transaction) => {
      const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT;
      const counterId = `unread_${conversationId}_${userId}`;
      const shardRefs = [];
      for (let shard = 0; shard < shardCount; shard++) {
        shardRefs.push(this.fs.doc(this.firestore, 'unread_counters', counterId, 'shards', shard.toString()));
      }
      const shardSnaps = await Promise.all(shardRefs.map((ref) => transaction.get(ref)));
      const total = shardSnaps.reduce((sum, snap) => sum + (snap.exists() ? (Number(snap.data()?.count) || 0) : 0), 0);
      if (total > 0) return;
      changed = true;
      transaction.set(shardRefs[0], { count: this.fs.increment(1), updatedAt: this.fs.serverTimestamp() }, { merge: true });
      transaction.update(this.fs.doc(this.firestore, 'conversations', conversationId), {
        [`lastRead.${userId}`]: null,
        updatedAt: this.fs.serverTimestamp(),
      });
      await this._adjustTotalUnread(userId, 1, transaction);
    });
    if (changed) {
      this.conversationsCache.delete(conversationId);
      this._invalidateUnreadCountCache(conversationId);
      this._invalidateUserConversationsCache?.(userId);
      this._notifyUnreadChanged({ conversationId, userId, markedUnread: true });
    }
    return { success: true, markedUnread: changed };
  }

  async markAllConversationsAsRead(userId, conversationIds = []) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!uid || !Array.isArray(conversationIds) || conversationIds.length === 0) return { success: true, cleared: 0 };
    const targets = [...new Set(conversationIds.filter(Boolean))];
    let cleared = 0;
    const failedIds = [];
    const failures = [];
    for (let i = 0; i < targets.length; i += 25) {
      const chunk = targets.slice(i, i + 25);
      const results = await Promise.allSettled(chunk.map((cid) => this.markConversationAsRead(cid, uid)));
      results.forEach((result, idx) => {
        if (result.status === 'fulfilled' && result.value?.success) {
          cleared += 1;
        } else {
          failedIds.push(chunk[idx]);
          failures.push(result.status === 'rejected' ? result.reason : result.value?.error);
        }
      });
    }
    if (failedIds.length > 0) {
      logger.warn('[messagesService] markAllConversationsAsRead completed with failures', {
        failed: failedIds.length,
        total: targets.length,
        error: failures.find(Boolean)?.message || String(failures.find(Boolean) || ''),
      });
    }
    const remainingTotal = await this.getTotalUnreadCount(uid).catch((err) => {
      logger.warn('[messagesService] unread total refresh after mark-all failed', { error: err?.message });
      return null;
    });
    this._notifyUnreadChanged({
      userId: uid,
      allRead: true,
      cleared,
      failed: failedIds.length,
      ...(typeof remainingTotal === 'number' ? { totalUnread: remainingTotal } : {}),
    });
    return {
      success: failedIds.length === 0,
      cleared,
      failedIds,
      ...(typeof remainingTotal === 'number' ? { totalUnread: remainingTotal } : {}),
    };
  }

  /**
   * Update conversation-level delivery watermark once per incoming batch
   * (debounced per conversation to minimize Firestore writes).
   */
  async markConversationDelivered(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!conversationId || !uid) return { success: false };

    const now = Date.now();
    const lastWrite = this.lastDeliveredWriteAt.get(conversationId) || 0;
    if (now - lastWrite < 5000) return { success: true, throttled: true };

    const conv = await this.getConversation(conversationId, { cacheFirst: true });
    if (!conv.success || conv.conversation.disableReadReceipts) return { success: false };

    this.lastDeliveredWriteAt.set(conversationId, now);
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, {
      [`lastDelivered.${uid}`]: this.fs.serverTimestamp(),
      updatedAt: this.fs.serverTimestamp(),
    });
    this.conversationsCache.delete(conversationId);
    return { success: true };
  }

  async setConversationReadReceipts(conversationId, userId, disableReadReceipts) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const c = conv.conversation;
    const isConvAdmin = c.admins?.includes(uid) || c.ownerId === uid || c.createdBy === uid || ['owner', 'admin'].includes(c.roles?.[uid]);
    if (isConvAdmin || c.type === 'direct') {
      const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
      await this.fs.updateDoc(convRef, { disableReadReceipts, updatedAt: this.fs.serverTimestamp() });
      this.conversationsCache.delete(conversationId);
      this._invalidateUserConversationsCache?.(uid);
      return { success: true };
    } else {
      throw new Error('Only admins can change read receipt settings');
    }
  }

  async setConversationDisappearingTimer(conversationId, userId, secondsOrNull) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const c = conv.conversation;
    const isConvAdmin = c.admins?.includes(uid) || c.ownerId === uid || c.createdBy === uid || ['owner', 'admin'].includes(c.roles?.[uid]);
    const allowed = c.type === 'direct' || isConvAdmin;
    if (!allowed) throw new Error('Only group admins can change disappearing message timers');

    const seconds = Number(secondsOrNull) > 0 ? Math.floor(Number(secondsOrNull)) : null;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, {
      ephemeral: Boolean(seconds),
      disappearAfter: seconds,
      updatedAt: this.fs.serverTimestamp(),
    });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true, ephemeral: Boolean(seconds), disappearAfter: seconds };
  }

  subscribeToConversation(conversationId, userId, callback, options = {}) {
    let unsubscribeMessages, unsubscribeConversation, unsubscribeTyping, monthlyRebindTimer;
    let tornDown = false;
    let currentState = 'connecting';
    const emitState = (state, error = null) => {
      if (tornDown) return;
      currentState = state;
      callback({ type: 'subscription_state', state, error, conversationId });
    };

    const cleanup = () => {
      tornDown = true;
      clearTimeout(monthlyRebindTimer);
      try { unsubscribeMessages?.(); } catch (error) { logIgnored('src/services/messagesService.js:2653')(error); /* noop */ }
      try { unsubscribeConversation?.(); } catch (error) { logIgnored('src/services/messagesService.js:2654')(error); /* noop */ }
      try { unsubscribeTyping?.(); } catch (error) { logIgnored('src/services/messagesService.js:2655')(error); /* noop */ }
      this.activeStreamUnsubs?.delete(cleanup);
    };
    this.activeStreamUnsubs?.add(cleanup);

    emitState('connecting');

    this.ensureInitialized().then(async () => {
      const conv = await this.getConversation(conversationId, { cacheFirst: true });
      if (!conv.success) {
        const errMsg = conv.error || 'Access denied';
        emitState('error', errMsg);
        callback({ type: 'subscription_error', error: errMsg, message: errMsg, conversationId });
        return;
      }
      if (tornDown) return;

      const listenMessages = (targetQuery, onSnap, isFallback = false, messagesRefForFallback = null) =>
        this.fs.onSnapshot(
          targetQuery,
          (snap) => {
            if (currentState !== 'live') emitState('live');
            onSnap(snap);
          },
          (err) => {
            const code = String(err?.code || '').toLowerCase();
            const rawMsg = String(err?.message || 'Live message stream interrupted');
            if (!isFallback && !tornDown && messagesRefForFallback && (code.includes('failed-precondition') || rawMsg.toLowerCase().includes('index'))) {
              this._useUnfilteredMessageQuery = true;
              this._writeSparkFallbackHint('msg_live');
              logger.warn('[messagesService] live message stream falling back without composite index', { conversationId, error: rawMsg });
              try { unsubscribeMessages?.(); } catch (error) { logIgnored('src/services/messagesService.js:2687')(error); /* noop */ }
              const fallbackQ = this.fs.query(
                messagesRefForFallback,
                this.fs.orderBy('createdAt', 'desc'),
                this.fs.limit(50)
              );
              unsubscribeMessages = listenMessages(fallbackQ, onSnap, true, null);
              return;
            }
            logger.warn('[messagesService] subscription error', err);
            const msg = this._sanitizeStreamError(err, 'Live message stream interrupted');
            const isRecoverable = err?.code === 'unavailable' || err?.code === 'deadline-exceeded';
            emitState(isRecoverable ? 'reconnecting' : 'error', msg);
            callback({ type: 'subscription_error', error: msg, message: msg, conversationId });
          }
        );

      const emitPreparedMessage = async (eventType, docSnap, rawMsg) => {
        const prepared = { id: docSnap.id, ...rawMsg };
        if (prepared.encrypted && prepared.encryptedData && this.unlockedPrivateKeys.get(userId)) {
          await this._decryptMessageIfUnlocked(prepared, userId);
        }
        await this._hydrateMessagesMediaUrls([prepared]);
        if (prepared.type === MESSAGING_CONFIG.MESSAGE_TYPES.POLL) {
          await this.loadMessagePollVotes(conversationId, [prepared]);
        }
        if (!tornDown) {
          callback({ type: eventType, message: prepared, conversationId });
        }
      };

      const needsMediaSign = (m) => {
        const target = m?.media?.path || m?.media?.url;
        return Boolean(target && extractSupabaseStoragePath(target) && (!m?.media?.url || isSignedUrlExpiringSoon(m.media.url) || String(m.media.url).startsWith('supabase://')));
      };

      let activeConversation = conv.conversation;
      const targetThreadId = options.threadId || null;
      const handleSnapshot = (snap) => {
        const clearedMs = this._getClearedAtMs(activeConversation, userId);
        snap.docChanges().forEach((change) => {
          const msg = change.doc.data() || {};
          // The live query is not filtered by `threadId` (legacy messages lack
          // the field), so a reply would otherwise appear inline in the main
          // thread and then vanish on reload. A thread view keeps only its own
          // replies; the main view drops every reply.
          const isReply = Boolean(msg.threadId);
          if (targetThreadId ? msg.threadId !== targetThreadId : isReply) return;
          const msgMs = this._messageTime(msg);
          const hiddenByClear = clearedMs > 0 && msgMs > 0 && msgMs <= clearedMs;
          const hiddenForViewer = hiddenByClear || (Array.isArray(msg.deletedFor) && msg.deletedFor.includes(userId));
          // Expiry is a read-time contract on every path, not only getMessages.
          // Without this, a message that expired while the chat was open stayed
          // visible through the live snapshot (and could be re-cached).
          if (isMessageExpired(msg)) {
            if (change.type !== 'added' && !hiddenForViewer) {
              callback({ type: 'message_removed', messageId: change.doc.id, conversationId });
            }
            return;
          }
          if (change.type === 'added' && !change.doc.metadata.hasPendingWrites) {
            if (!hiddenForViewer && !msg.isDeleted) {
              const needsAsyncHydrate = (msg.encrypted && msg.encryptedData && this.unlockedPrivateKeys.get(userId))
                || msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.POLL
                || needsMediaSign(msg);
              if (needsAsyncHydrate) {
                emitPreparedMessage('new_message', change.doc, msg).catch((err) =>
                  logger.debug('[messagesService] live message hydrate skipped', { error: err?.message })
                );
              } else {
                callback({ type: 'new_message', message: { id: change.doc.id, ...msg }, conversationId });
              }
            }
          } else if (change.type === 'modified') {
            if (hiddenForViewer || msg.isDeleted) {
              callback({ type: 'message_removed', messageId: change.doc.id, conversationId });
            } else {
              const needsAsyncHydrate = (msg.encrypted && msg.encryptedData && this.unlockedPrivateKeys.get(userId))
                || msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.POLL
                || needsMediaSign(msg);
              if (needsAsyncHydrate) {
                emitPreparedMessage('message_updated', change.doc, msg).catch((err) =>
                  logger.debug('[messagesService] live message update hydrate skipped', { error: err?.message })
                );
              } else {
                callback({ type: 'message_updated', message: { id: change.doc.id, ...msg }, conversationId });
              }
            }
          }
          // No 'removed' branch: Firestore emits `removed` both for a real
          // delete and for a doc falling out of the `limit(50)` window, so every
          // new message evicted the 50th from an open chat (it still existed).
          // Real deletions arrive as `modified` with isDeleted above.
        });
      };

      const bindMonth = (date) => {
        unsubscribeMessages?.();
        unsubscribeMessages = undefined;
        if (tornDown) return;
        const messagesSubPath = this._getMessageSubcollectionPath(conversationId, conv.conversation, date);
        const messagesRef = this.fs.collection(this.firestore, ...messagesSubPath.split('/'));
        const q = this._useUnfilteredMessageQuery
          ? this.fs.query(
              messagesRef,
              this.fs.orderBy('createdAt', 'desc'),
              this.fs.limit(50)
            )
          : this.fs.query(
              messagesRef,
              this.fs.where('isDeleted', '==', false),
              this.fs.orderBy('createdAt', 'desc'),
              this.fs.limit(50)
            );
        unsubscribeMessages = listenMessages(q, handleSnapshot, Boolean(this._useUnfilteredMessageQuery), messagesRef);

        clearTimeout(monthlyRebindTimer);
        if (messagesSubPath.startsWith(`conversations/${conversationId}/messages_`)) {
          const nextMonth = new Date(date.getFullYear(), date.getMonth() + 1, 1);
          monthlyRebindTimer = setTimeout(
            () => { if (!tornDown) bindMonth(new Date()); },
            Math.max(1000, nextMonth.getTime() - Date.now() + 5000)
          );
          if (typeof monthlyRebindTimer?.unref === 'function') monthlyRebindTimer.unref();
        }
      };
      bindMonth(new Date());

      const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
      unsubscribeConversation = this.fs.onSnapshot(convRef, (snap) => {
        if (!snap.exists()) return;
        const cachedConv = this.conversationsCache.get(conversationId);
        const incomingData = { id: snap.id, ...snap.data() };
        if (cachedConv?.lastRead || incomingData.lastRead) {
          incomingData.lastRead = mergeReadCursorMap(cachedConv?.lastRead || {}, incomingData.lastRead || {});
        }
        if (cachedConv?.lastDelivered || incomingData.lastDelivered) {
          incomingData.lastDelivered = mergeReadCursorMap(cachedConv?.lastDelivered || {}, incomingData.lastDelivered || {});
        }
        activeConversation = incomingData;
        this.conversationsCache.set(conversationId, { ...(cachedConv || {}), ...incomingData });
        callback({ type: 'conversation_updated', conversation: incomingData, conversationId });
      }, (err) => {
        const msg = this._sanitizeStreamError(err, 'Conversation metadata stream error');
        logger.warn('[messagesService] conversation subscription error', err);
        callback({ type: 'subscription_error', error: msg, message: msg, conversationId });
      });

      unsubscribeTyping = this.subscribeToTyping(conversationId, userId, (typing) => {
        callback({ type: 'typing_update', typing, conversationId });
      });
    }).catch((err) => {
      const msg = this._sanitizeStreamError(err, 'Failed to subscribe to conversation');
      logger.warn('[messagesService] subscribeToConversation failed', { error: err?.message || msg });
      emitState('error', msg);
      callback({ type: 'subscription_error', error: msg, message: msg, conversationId });
    });

    return cleanup;
  }

  subscribeToUserConversations(userId, callback, options = {}) {
    if (!userId || typeof callback !== 'function') return () => {};
    let unsubscribe = null;
    let tornDown = false;
    let enrichGeneration = 0;

    const cleanup = () => {
      tornDown = true;
      if (typeof unsubscribe === 'function') {
        try { unsubscribe(); } catch (error) { logIgnored('src/services/messagesService.js:2857')(error); /* noop */ }
      }
      this.activeStreamUnsubs?.delete(cleanup);
    };
    this.activeStreamUnsubs?.add(cleanup);

    this.ensureInitialized().then(() => {
      if (tornDown) return;
      const convsRef = this.fs.collection(this.firestore, 'conversations');
      const pageSize = Math.min(Math.max(1, Number(options.limit) || 50), 100);
      const q = this.fs.query(
        convsRef,
        this.fs.where('participants', 'array-contains', userId),
        this.fs.where('isActive', '==', true),
        this.fs.orderBy('lastActivity', 'desc'),
        this.fs.limit(pageSize + 1)
      );

      let fallbackUnsub = null;
      let retriedAuthRefresh = false;
      const handleSnapshot = async (snap, sortClientSide = false) => {
        if (tornDown) return;
        const gen = ++enrichGeneration;
        try {
          const hasDirect = snap.docs.some((d) => d.data()?.type === 'direct');
          let blockedPairs = new Set();
          if (!options.includeHidden && hasDirect) {
            const blocked = await this._getBlockedPairs(userId);
            if (!blocked.complete) {
              logger.warn('[messagesService] live inbox withheld: block filter unavailable');
              return;
            }
            blockedPairs = blocked.ids;
          }
          if (tornDown || gen !== enrichGeneration) return;

          const rawConvs = [];
          snap.forEach((docSnap) => {
            const conv = { id: docSnap.id, ...docSnap.data() };
            if (conv.isActive === false) return;
            if (!options.includeHidden && conv.hiddenFor?.includes(userId)) return;
            if (blockedPairs.size && conv.type === 'direct' && Array.isArray(conv.participants)) {
              const other = conv.participants.find((p) => p !== userId);
              if (other && blockedPairs.has(other)) return;
            }
            rawConvs.push(conv);
          });

          if (sortClientSide) {
            rawConvs.sort((a, b) => this._toMillis(b.lastActivity || b.updatedAt || b.createdAt) - this._toMillis(a.lastActivity || a.updatedAt || a.createdAt));
          }

          const allParticipantIds = new Set();
          rawConvs.forEach((c) => (c.participants || []).forEach((p) => allParticipantIds.add(p)));
          const details = await this._getParticipantDetailsBatch([...allParticipantIds]).catch(() => ({}));

          const directCounterparts = [...new Set(
            rawConvs
              .filter((c) => c.type === 'direct' && Array.isArray(c.participants))
              .map((c) => c.participants.find((p) => p !== userId))
              .filter(Boolean)
          )].slice(0, MESSAGING_CONFIG.PERFORMANCE.READ_BATCH_SIZE);

          let presenceMap = new Map();
          if (directCounterparts.length) {
            try {
              const { getSocialGraphService } = await import('./socialGraphService.js');
              presenceMap = await getSocialGraphService().getPresenceMap(directCounterparts);
            } catch (err) {
              logger.warn('[messagesService] inbox live presence failed', { error: err?.message });
            }
          }

          const convIds = rawConvs.map((c) => c.id);
          const convIdsMissingLastMsg = rawConvs
            .filter((c) => !c.lastMessage || (typeof c.lastMessage === 'object' && !c.lastMessage.messageId && !c.lastMessage.text))
            .map((c) => c.id);
          const activityById = new Map(rawConvs.map((c) => [c.id, this._toMillis(c.lastActivity || c.updatedAt || c.createdAt) || 0]));
          const readAtById = new Map(rawConvs.map((c) => [c.id, this._toMillis(c.lastRead?.[userId]) || 0]));
          const [lastMessages, unreadByConv] = await Promise.all([
            convIdsMissingLastMsg.length > 0 ? this._fetchLastMessages(convIdsMissingLastMsg).catch(() => new Map()) : Promise.resolve(new Map()),
            this._fetchUnreadCounts(userId, convIds, { activityById, readAtById }).catch(() => new Map()),
          ]);
          if (tornDown || gen !== enrichGeneration) return;

          const enriched = rawConvs.slice(0, pageSize).map((c) => {
            const other = c.type === 'direct' ? (c.participants || []).find((p) => p !== userId) : null;
            const clearedMs = this._getClearedAtMs(c, userId);
            const candidateLast = lastMessages.get(c.id) || c.lastMessage || null;
            const lastMs = this._toMillis(candidateLast?.timestamp || candidateLast?.createdAt) || 0;
            const visibleLast = (clearedMs > 0 && lastMs > 0 && lastMs <= clearedMs) ? null : candidateLast;
            const peerPresence = other ? presenceMap.get(other) : null;
            return {
              ...c,
              participantDetails: (c.participants || []).map((pid) => details[pid] || null).filter(Boolean),
              presenceOnline: Boolean(peerPresence?.isOnline),
              presenceLastActive: peerPresence?.lastActive || null,
              lastMessage: visibleLast,
              unreadCount: unreadByConv.has(c.id) ? unreadByConv.get(c.id) : null,
            };
          });

          const totalUnread = enriched.reduce(
            (sum, c) => sum + (c?.isAd || c?.archivedBy?.includes(userId) ? 0 : Math.max(0, Number(c?.unreadCount) || 0)),
            0
          );
          if ((!snap.metadata?.fromCache || totalUnread > 0 || enriched.length > 0) && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('arvdoul:unread-messages-changed', {
              detail: { userId, totalUnread, source: 'subscription' },
            }));
          }

          callback({
            success: true,
            state: 'live',
            fromCache: Boolean(snap.metadata?.fromCache),
            conversations: enriched,
            totalUnread,
            hasMore: snap.docs.length > pageSize,
            nextCursor: enriched.length ? enriched[enriched.length - 1].id : null,
          });
        } catch (err) {
          logger.warn('[messagesService] inbox snapshot enrich failed', { error: err?.message });
          callback({
            success: false,
            state: 'error',
            error: this._sanitizeStreamError(err, 'Inbox refresh failed'),
          });
        }
      };

      const attachInboxListener = (targetQuery, isFallback) =>
        this.fs.onSnapshot(
          targetQuery,
          (snap) => handleSnapshot(snap, isFallback),
          async (err) => {
            const code = String(err?.code || '').toLowerCase();
            const msg = String(err?.message || '').toLowerCase();
            if (!isFallback && !tornDown && !fallbackUnsub && (code.includes('failed-precondition') || msg.includes('index'))) {
              this._useSimpleInboxQuery = true;
              this._writeSparkFallbackHint('inbox');
              logger.warn('[messagesService] inbox index missing, switching to client-sorted fallback');
              if (typeof unsubscribe === 'function') {
                try { unsubscribe(); } catch (error) { logIgnored('src/services/messagesService.js:2994')(error); /* noop */ }
              }
              const simpleQ = this.fs.query(
                convsRef,
                this.fs.where('participants', 'array-contains', userId),
                this.fs.limit(pageSize * 2)
              );
              fallbackUnsub = attachInboxListener(simpleQ, true);
              unsubscribe = fallbackUnsub;
              return;
            }
            const isAuthStale = (code.includes('permission-denied') || code.includes('unauthenticated')) && !retriedAuthRefresh;
            const currentAuthUser = this.auth?.currentUser || (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser : null);
            if (isAuthStale && !tornDown && typeof currentAuthUser?.getIdToken === 'function') {
              retriedAuthRefresh = true;
              callback({ success: false, state: 'reconnecting', error: null });
              try {
                await currentAuthUser.getIdToken(true);
                if (tornDown) return;
                if (typeof unsubscribe === 'function') {
                  try { unsubscribe(); } catch (error) { logIgnored('src/services/messagesService.js:3014')(error); /* noop */ }
                }
                unsubscribe = attachInboxListener(targetQuery, isFallback);
                return;
              } catch (tokenErr) {
                logger.warn('[messagesService] inbox token refresh retry failed', { error: tokenErr?.message });
              }
            }
            logger.warn(
              isFallback ? '[messagesService] inbox fallback subscription error' : '[messagesService] inbox subscription error',
              { error: err?.message }
            );
            const isRecoverable = err?.code === 'unavailable' || err?.code === 'deadline-exceeded';
            callback({
              success: false,
              state: isRecoverable ? 'reconnecting' : 'error',
              error: this._sanitizeStreamError(err, 'Inbox stream error'),
            });
          }
        );

      if (this._useSimpleInboxQuery) {
        const simpleQ = this.fs.query(
          convsRef,
          this.fs.where('participants', 'array-contains', userId),
          this.fs.limit(pageSize * 2)
        );
        unsubscribe = attachInboxListener(simpleQ, true);
      } else {
        unsubscribe = attachInboxListener(q, false);
      }
    }).catch((err) => {
      logger.warn('[messagesService] inbox subscription init failed', { error: err?.message });
      callback({
        success: false,
        state: 'error',
        error: this._sanitizeStreamError(err, 'Inbox initialization failed'),
      });
    });

    return cleanup;
  }

  async reactToMessage(conversationId, messageId, userId, reaction, options = {}) {
    if (!MESSAGING_CONFIG.REACTION_TYPES.includes(reaction)) throw new Error('Invalid reaction');
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const resolved = await this._resolveMessageRef(conversationId, conv.conversation, messageId, options?.createdAt || null);
    const messagesSubPath = resolved.subPath;

    // SCALABLE REACTIONS (spec §26): each user owns one reaction doc in the
    // message's reactions subcollection — toggling never rewrites the message
    // doc and never causes cross-user write conflicts. Rules enforce
    // userId == uid().
    const reactionRef = this.fs.doc(this.firestore, ...messagesSubPath.split('/'), messageId, 'reactions', userId);
    const existingSnap = await this.fs.getDoc(reactionRef);
    if (existingSnap.exists() && existingSnap.data().emoji === reaction) {
      await this.fs.deleteDoc(reactionRef);
    } else {
      await this.fs.setDoc(reactionRef, {
        emoji: reaction,
        at: this.fs.serverTimestamp(),
        conversationId,
        messageId,
      });
    }
    this._invalidateConversationMessagesCache(conversationId);
    this._reactionsCache?.delete(`${conversationId}:${messageId}`);
    return { success: true };
  }

  async replyToMessage(conversationId, replyToMessageId, userId, content, options = {}) {
    const replyToMsg = await this._getMessage(conversationId, replyToMessageId);
    if (!replyToMsg) throw new Error('Original message not found');
    if (replyToMsg.threadDepth >= MESSAGING_CONFIG.THREAD_DEPTH_MAX) {
      throw new Error(`Cannot reply: max thread depth ${MESSAGING_CONFIG.THREAD_DEPTH_MAX} reached`);
    }
    const threadId = replyToMsg.threadId || replyToMsg.id;
    const newDepth = (replyToMsg.threadDepth || 0) + 1;
    const messageData = {
      type: MESSAGING_CONFIG.MESSAGE_TYPES.REPLY,
      content,
      replyTo: {
        messageId: replyToMessageId,
        senderId: replyToMsg.senderId,
        senderName: replyToMsg.senderName,
        contentPreview: this._getMessagePreview(replyToMsg),
      },
      threadId,
      threadDepth: newDepth,
    };
    return this.sendMessage(conversationId, messageData, options);
  }

  async forwardMessage(sourceConversationId, messageId, targetConversationId, userId, options = {}) {
    await this.ensureInitialized();
    const originalMsg = await this._getMessage(sourceConversationId, messageId);
    if (!originalMsg) throw new Error('Original message not found');
    if (originalMsg.isDeleted || originalMsg.deletedFor?.includes(userId)) {
      throw new Error('Deleted messages cannot be forwarded');
    }
    if (originalMsg.type === MESSAGING_CONFIG.MESSAGE_TYPES.VIEW_ONCE || originalMsg.media?.viewOnce) {
      throw new Error('View-once media cannot be forwarded');
    }

    const forwardMeta = {
      messageId,
      conversationId: sourceConversationId,
      senderId: originalMsg.senderId,
      senderName: originalMsg.senderName || null,
    };

    if (originalMsg.type === MESSAGING_CONFIG.MESSAGE_TYPES.SHARED_CONTENT && originalMsg.sharedContent) {
      return this.sendMessage(targetConversationId, {
        type: MESSAGING_CONFIG.MESSAGE_TYPES.SHARED_CONTENT,
        content: originalMsg.content || '',
        sharedContent: originalMsg.sharedContent,
        forwardFrom: forwardMeta,
      }, options);
    }

    if (originalMsg.media?.url && [
      MESSAGING_CONFIG.MESSAGE_TYPES.IMAGE,
      MESSAGING_CONFIG.MESSAGE_TYPES.VIDEO,
      MESSAGING_CONFIG.MESSAGE_TYPES.AUDIO,
      MESSAGING_CONFIG.MESSAGE_TYPES.FILE,
      MESSAGING_CONFIG.MESSAGE_TYPES.VOICE,
      MESSAGING_CONFIG.MESSAGE_TYPES.GIF,
    ].includes(originalMsg.type)) {
      return this.sendMessage(targetConversationId, {
        type: originalMsg.type,
        content: originalMsg.content || '',
        media: originalMsg.media,
        forwardFrom: forwardMeta,
      }, options);
    }

    const messageData = {
      type: MESSAGING_CONFIG.MESSAGE_TYPES.FORWARD,
      content: originalMsg.content || '',
      media: originalMsg.media || null,
      linkPreview: originalMsg.linkPreview || null,
      forwardFrom: forwardMeta,
    };
    return this.sendMessage(targetConversationId, messageData, options);
  }

  async deleteMessage(messageId, conversationId, userId, deleteOption = false) {
    await this.ensureInitialized();
    const deleteForEveryone = typeof deleteOption === 'object' && deleteOption !== null
      ? Boolean(deleteOption.forEveryone ?? deleteOption.deleteForEveryone)
      : Boolean(deleteOption);
    const hintDate = typeof deleteOption === 'object' && deleteOption !== null ? deleteOption.createdAt || null : null;
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    if (!conv.conversation.participants?.includes(userId)) {
      throw new Error('Not a participant in this conversation');
    }
    const { ref: msgRef, snap: msgSnap } = await this._resolveMessageRef(
      conversationId,
      conv.conversation,
      messageId,
      hintDate
    );
    if (!msgSnap.exists()) throw new Error('Message not found');
    const msg = msgSnap.data();

    let canDeleteForEveryone = msg.senderId === userId;
    if (!canDeleteForEveryone && (conv.conversation.type === 'group' || conv.conversation.type === 'channel')) {
      if (conv.conversation.admins?.includes(userId) || conv.conversation.moderators?.includes(userId)) {
        canDeleteForEveryone = true;
      }
    }

    if (deleteForEveryone) {
      if (!canDeleteForEveryone) {
        throw new Error('Only the sender or a moderator can delete a message for everyone');
      }
      const callerUnread = msg.senderId !== userId && !msg.readBy?.includes(userId);
      const lastMessageRef = this.fs.doc(this.firestore, 'last_messages', conversationId);
      await this.fs.runTransaction(this.firestore, async (transaction) => {
        const lastSnap = await transaction.get(lastMessageRef);
        let lastMessagePatch;
        if (lastSnap.exists() && lastSnap.data().messageId === messageId) {
          const deletedAt = msg.createdAt?.toDate ? msg.createdAt.toDate() : new Date(msg.createdAt || Date.now());
          const prev = await this._getPreviousMessage(conversationId, conv.conversation, deletedAt);
          lastMessagePatch = prev
            ? {
                messageId: prev.id,
                text: this._getMessagePreview(prev),
                senderId: prev.senderId,
                type: prev.type,
                timestamp: prev.createdAt,
                updatedAt: this.fs.serverTimestamp(),
              }
            : null;
        }

        transaction.update(msgRef, {
          isDeleted: true,
          deletedAt: this.fs.serverTimestamp(),
          deletedBy: userId,
          updatedAt: this.fs.serverTimestamp(),
        });
        // `unread_counters` is owner-scoped (`counterId.endsWith('_' + uid())`),
        // so only decrement the caller's own unread counter on the client.
        if (callerUnread) {
          await this._decrementUnreadCounter(conversationId, userId, 1, transaction);
        }
        if (lastMessagePatch === null && lastSnap.exists() && lastSnap.data().messageId === messageId) {
          transaction.delete(lastMessageRef);
        } else if (lastMessagePatch) {
          transaction.set(lastMessageRef, lastMessagePatch);
        }
      });
      if (conv.conversation?.lastMessage?.messageId === messageId) {
        this.fs.updateDoc(this.fs.doc(this.firestore, 'conversations', conversationId), {
          lastMessage: {
            ...conv.conversation.lastMessage,
            text: 'Message deleted',
          },
          updatedAt: this.fs.serverTimestamp(),
        }).catch(logIgnored('src/services/messagesService.js:deleteLastMessageConvSync'));
      }
      if (msg.media?.path) {
        storageService.deleteFile(msg.media.path, { userId }).catch((delErr) => {
          logger.debug('[messagesService] attachment cleanup skipped', { messageId, error: delErr?.message });
        });
      }
    } else {
      await this.fs.updateDoc(msgRef, {
        deletedFor: this.fs.arrayUnion(userId),
        updatedAt: this.fs.serverTimestamp(),
      });
      if (!msg.readBy?.includes(userId)) {
        await this._decrementUnreadCounter(conversationId, userId, 1);
      }
    }
    this._invalidateConversationMessagesCache(conversationId);
    this._invalidateUserConversationsCache(userId);
    return { success: true, deleteForEveryone };
  }

  async editMessage(messageId, conversationId, userId, newContent, options = {}) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const { ref: msgRef, snap: msgSnap, subPath: messagesSubPath } = await this._resolveMessageRef(
      conversationId,
      conv.conversation,
      messageId,
      options?.createdAt || null
    );
    if (!msgSnap.exists()) throw new Error('Message not found');
    const msgData = msgSnap.data();
    if (msgData.senderId !== userId) throw new Error('Cannot edit others’ messages');
    if (msgData.isDeleted) throw new Error('Deleted messages cannot be edited');
    if (this._isMediaMessage(msgData.type) && !msgData.content) {
      throw new Error('This message type cannot be edited');
    }

    const trimmed = String(newContent || '').trim();
    if (!trimmed) throw new Error('Edited message cannot be empty');
    if (trimmed.length > MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH) {
      throw new Error(`Message too long (max ${MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH} characters)`);
    }

    const createdMs = this._toMillis(msgData.createdAt);
    if (createdMs && Date.now() - createdMs > MESSAGING_PART1_LIMITS.EDIT_WINDOW_MS) {
      throw new Error('Messages can only be edited within 15 minutes');
    }

    const historyRef = this.fs.collection(this.firestore, ...messagesSubPath.split('/'), messageId, 'history');
    const previousVersion = {
      content: msgData.content || '',
      editedAt: msgData.editedAt || msgData.createdAt || this.fs.serverTimestamp(),
      editedBy: msgData.editedBy || userId,
    };
    await this.fs.addDoc(historyRef, previousVersion);

    await this.fs.updateDoc(msgRef, {
      content: trimmed,
      isEdited: true,
      editedAt: this.fs.serverTimestamp(),
      editedBy: userId,
      updatedAt: this.fs.serverTimestamp(),
    });

    const lastMessageRef = this.fs.doc(this.firestore, 'last_messages', conversationId);
    try {
      const lastSnap = await this.fs.getDoc(lastMessageRef);
      if (lastSnap.exists() && lastSnap.data().messageId === messageId) {
        const previewText = trimmed.length > 50 ? `${trimmed.slice(0, 50)}…` : trimmed;
        await this.fs.updateDoc(lastMessageRef, {
          text: previewText,
          updatedAt: this.fs.serverTimestamp(),
        });
        if (conv.conversation?.lastMessage?.messageId === messageId) {
          await this.fs.updateDoc(this.fs.doc(this.firestore, 'conversations', conversationId), {
            lastMessage: {
              ...conv.conversation.lastMessage,
              text: previewText,
            },
            updatedAt: this.fs.serverTimestamp(),
          }).catch(logIgnored('src/services/messagesService.js:editLastMessageConvSync'));
        }
      }
    } catch (e) {
      logger.warn('last_messages edit sync skipped', { conversationId, error: e?.message });
    }

    const historySnap = await this.fs.getDocs(
      this.fs.query(historyRef, this.fs.orderBy('editedAt', 'desc'), this.fs.limit(MESSAGING_PART1_LIMITS.EDIT_HISTORY_MAX_ENTRIES + 1))
    );
    if (historySnap.size > MESSAGING_PART1_LIMITS.EDIT_HISTORY_MAX_ENTRIES) {
      const toDelete = historySnap.docs.slice(MESSAGING_PART1_LIMITS.EDIT_HISTORY_MAX_ENTRIES);
      for (const hDoc of toDelete) await this.fs.deleteDoc(hDoc.ref);
    }

    this._invalidateConversationMessagesCache(conversationId);
    this._invalidateUserConversationsCache(userId);
    return { success: true };
  }

  async reportMessage(messageId, conversationId, userId, reason, details = '') {
    await this.ensureInitialized();
    // Route through the reportContent callable like every other report type:
    // the direct write used `reportedBy`, but the rules authorise on
    // `reporterId`, so it was silently denied and the report never reached the
    // moderator queue. The callable rate-limits, de-duplicates and writes the
    // queue-compatible record.
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const data = await callFunction(FUNCTIONS.REPORT_MESSAGE, {
      targetId: messageId,
      conversationId,
      reason,
      details,
    });
    return { success: true, ...(data || {}) };
  }

  async viewOnceMessage(messageId, conversationId, userId, options = {}) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const { ref: msgRef, snap: msgSnap } = await this._resolveMessageRef(
      conversationId,
      conv.conversation,
      messageId,
      options?.createdAt || null
    );
    if (!msgSnap.exists() || msgSnap.data().type !== MESSAGING_CONFIG.MESSAGE_TYPES.VIEW_ONCE) {
      throw new Error('Not a view-once message or already expired.');
    }
    const data = msgSnap.data() || {};
    await this.fs.updateDoc(msgRef, { readBy: this.fs.arrayUnion(userId) });
    if (data.senderId === userId) {
      await this.fs.updateDoc(msgRef, { deletedFor: this.fs.arrayUnion(userId) }).catch(logIgnored('src/services/messagesService.js:2442'));
    }
    this._invalidateConversationMessagesCache(conversationId);
    return { success: true };
  }

  async muteConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { mutedBy: arrayUnion(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async unmuteConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { mutedBy: arrayRemove(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async archiveConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { archivedBy: arrayUnion(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async pinConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { pinnedBy: arrayUnion(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async unpinConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { pinnedBy: arrayRemove(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async unarchiveConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { archivedBy: arrayRemove(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async hideConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { hiddenFor: arrayUnion(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async unhideConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { hiddenFor: arrayRemove(uid), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    return { success: true };
  }

  async clearConversationHistory(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!conversationId || !uid) return { success: false };
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error(conv.error || 'Conversation not found');

    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.runTransaction(this.firestore, async (transaction) => {
      const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT;
      const counterId = `unread_${conversationId}_${uid}`;
      const shardRefs = [];
      for (let shard = 0; shard < shardCount; shard++) {
        shardRefs.push(this.fs.doc(this.firestore, 'unread_counters', counterId, 'shards', shard.toString()));
      }
      const shardSnaps = await Promise.all(shardRefs.map((ref) => transaction.get(ref)));
      let totalReset = 0;
      shardSnaps.forEach((snap, idx) => {
        const count = snap.exists() ? (Number(snap.data()?.count) || 0) : 0;
        totalReset += count;
        if (snap.exists() && count !== 0) {
          transaction.set(shardRefs[idx], { count: 0, updatedAt: this.fs.serverTimestamp() });
        }
      });
      if (totalReset !== 0) {
        await this._adjustTotalUnread(uid, -totalReset, transaction);
      }
      transaction.update(convRef, {
        [`clearedAt.${uid}`]: this.fs.serverTimestamp(),
        [`lastRead.${uid}`]: this.fs.serverTimestamp(),
        updatedAt: this.fs.serverTimestamp(),
      });
    });

    this.conversationsCache.delete(conversationId);
    this._invalidateConversationMessagesCache(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    import('../utils/localContentCache.js')
      .then(({ removeWarmThread }) => removeWarmThread?.(uid, conversationId))
      .catch(logIgnored('src/services/messagesService.js:3178'));
    this._notifyUnreadChanged({ conversationId, userId: uid });
    return { success: true };
  }

  async deleteConversation(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!conversationId || !uid) return { success: false };
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error(conv.error || 'Conversation not found');

    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.runTransaction(this.firestore, async (transaction) => {
      const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT;
      const counterId = `unread_${conversationId}_${uid}`;
      const shardRefs = [];
      for (let shard = 0; shard < shardCount; shard++) {
        shardRefs.push(this.fs.doc(this.firestore, 'unread_counters', counterId, 'shards', shard.toString()));
      }
      const shardSnaps = await Promise.all(shardRefs.map((ref) => transaction.get(ref)));
      let totalReset = 0;
      shardSnaps.forEach((snap, idx) => {
        const count = snap.exists() ? (Number(snap.data()?.count) || 0) : 0;
        totalReset += count;
        if (snap.exists() && count !== 0) {
          transaction.set(shardRefs[idx], { count: 0, updatedAt: this.fs.serverTimestamp() });
        }
      });
      if (totalReset !== 0) {
        await this._adjustTotalUnread(uid, -totalReset, transaction);
      }
      transaction.update(convRef, {
        hiddenFor: this.fs.arrayUnion(uid),
        pinnedBy: this.fs.arrayRemove(uid),
        [`clearedAt.${uid}`]: this.fs.serverTimestamp(),
        [`lastRead.${uid}`]: this.fs.serverTimestamp(),
        updatedAt: this.fs.serverTimestamp(),
      });
    });

    this.conversationsCache.delete(conversationId);
    this._invalidateConversationMessagesCache(conversationId);
    this._invalidateUserConversationsCache?.(uid);
    import('../utils/localContentCache.js')
      .then(({ removeWarmThread }) => removeWarmThread?.(uid, conversationId))
      .catch(logIgnored('src/services/messagesService.js:3224'));
    this._notifyUnreadChanged({ conversationId, userId: uid, deleted: true });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:conversation_deleted', { detail: { conversationId, userId: uid } }));
      window.dispatchEvent(new CustomEvent('arvdoul:conversation-deleted', { detail: { conversationId, userId: uid } }));
    }
    return { success: true };
  }

  async exportConversationText(conversationId, userId, options = {}) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!conversationId || !uid) throw new Error('Conversation and user required');

    const convRes = await this.getConversation(conversationId, { cacheFirst: true });
    if (!convRes?.success || !convRes.conversation) {
      throw new Error(convRes?.error || 'Conversation not found');
    }
    const conv = convRes.conversation;

    let rawMessages = Array.isArray(options?.messages) ? options.messages : null;
    if (!rawMessages) {
      const msgRes = await this.getMessages(conversationId, { userId: uid, limit: 250 });
      rawMessages = msgRes?.messages || [];
    }

    const nameMap = new Map();
    if (Array.isArray(conv.participantDetails)) {
      conv.participantDetails.forEach((p) => {
        const pid = p?.id || p?.uid;
        if (pid) nameMap.set(pid, resolveActorName([p.displayName, p.username], pid));
      });
    } else if (conv.participantDetails && typeof conv.participantDetails === 'object') {
      Object.entries(conv.participantDetails).forEach(([pid, p]) => {
        if (p) nameMap.set(pid, resolveActorName([p.displayName, p.username], pid));
      });
    }

    const ordered = [...rawMessages]
      .filter((m) => m && !m.isDeleted && !(Array.isArray(m.deletedFor) && m.deletedFor.includes(uid)))
      .sort((a, b) => this._toMillis(a.createdAt) - this._toMillis(b.createdAt));

    const decrypted = await Promise.all(
      ordered.map(async (m) => {
        let body = m.content || '';
        if (m.encrypted && typeof this.decryptMessage === 'function') {
          try {
            const dec = await this.decryptMessage(m, uid);
            body = dec?.content || '[Encrypted message]';
          } catch {
            body = '[Encrypted message]';
          }
        }
        const tsMs = this._toMillis(m.createdAt);
        const stamp = tsMs ? new Date(tsMs).toISOString() : '';
        const sender =
          m.senderId === 'system'
            ? 'System'
            : m.senderId === uid
              ? 'You'
              : m.senderName || nameMap.get(m.senderId) || resolveActorName([], m.senderId);
        const mediaNote = !body && m.type && m.type !== 'text' ? `[${m.type}]` : '';
        const lineBody = body || mediaNote || '[Message]';
        return `[${stamp}] ${sender}: ${lineBody}`;
      })
    );

    const title = conv.name || conv.title || (conv.type === 'direct' ? 'Direct Conversation' : 'Group Chat');
    const header = [
      `ARVDOUL CHAT EXPORT — ${title}`,
      `Conversation ID: ${conversationId}`,
      `Exported at: ${new Date().toISOString()}`,
      `Messages exported: ${decrypted.length}`,
      '------------------------------------------------------------',
      '',
    ].join('\n');

    const text = `${header}${decrypted.join('\n')}\n`;
    const safeSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'arvdoul-chat';
    const filename = `${safeSlug}-${new Date().toISOString().slice(0, 10)}.txt`;

    if (options.download !== false && typeof document !== 'undefined' && typeof URL !== 'undefined') {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }

    return { success: true, text, filename, messageCount: decrypted.length };
  }

  async leaveGroup(conversationId, userId) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    const res = await this.manageGroupMember({
      conversationId,
      targetUserId: uid,
      action: 'leave',
    });
    this.conversationsCache.delete(conversationId);
    this._invalidateConversationMessagesCache(conversationId);
    if (uid) this._invalidateUserConversationsCache?.(uid);
    return { success: true, ...res };
  }

  async addParticipants(conversationId, userIds, adminId) {
    await this.ensureInitialized();
    const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))];
    if (ids.length === 0) return { success: true, added: 0, addedIds: [], skipped: [] };

    let added = 0;
    const addedIds = [];
    const skipped = [];
    let lastError = null;
    for (const targetUserId of ids) {
      try {
        await this.manageGroupMember({
          conversationId,
          targetUserId,
          action: 'add',
        });
        added += 1;
        addedIds.push(targetUserId);
      } catch (err) {
        lastError = err;
        skipped.push({ userId: targetUserId, reason: err?.message || 'Could not add member' });
      }
    }
    if (added === 0 && lastError) {
      throw lastError;
    }
    this.conversationsCache.delete(conversationId);
    this._invalidateConversationMessagesCache(conversationId);
    if (adminId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(adminId || this.auth.currentUser.uid);
    }
    return { success: true, added, addedIds, skipped };
  }

  async removeParticipants(conversationId, userIds, adminId) {
    await this.ensureInitialized();
    const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))];
    if (ids.length === 0) return { success: true, removed: 0 };

    let removed = 0;
    let lastError = null;
    for (const targetUserId of ids) {
      try {
        await this.manageGroupMember({
          conversationId,
          targetUserId,
          action: 'remove',
        });
        removed += 1;
      } catch (err) {
        lastError = err;
      }
    }
    if (removed === 0 && lastError) {
      throw lastError;
    }
    if (removed > 0 && typeof this.fs?.doc === 'function' && typeof this.fs?.updateDoc === 'function') {
      const rotated = this._generateTypingChannelId?.();
      if (rotated) {
        try {
          await this.fs.updateDoc(
            this.fs.doc(this.firestore, 'conversations', conversationId),
            { typingChannelId: rotated }
          );
          this.typingChannelCache?.set(conversationId, rotated);
        } catch (rotateErr) {
          this.typingChannelCache?.delete(conversationId);
          logger.debug('[messagesService] typing channel rotation skipped', {
            conversationId,
            error: rotateErr?.message,
          });
        }
      } else {
        this.typingChannelCache?.delete(conversationId);
      }
    }
    this.conversationsCache.delete(conversationId);
    this._invalidateConversationMessagesCache(conversationId);
    if (adminId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(adminId || this.auth.currentUser.uid);
    }
    return { success: true, removed };
  }

  async updateGroupInfo(conversationId, updates, adminId) {
    await this.ensureInitialized();
    if (!updates || typeof updates !== 'object') return { success: true, noChanges: true };
    const payload = {};
    if (typeof updates.name === 'string') payload.name = updates.name;
    if (typeof updates.description === 'string') payload.description = updates.description;
    if (typeof updates.photoURL === 'string') payload.photoURL = updates.photoURL;
    const rawSettings = updates.settings || updates.groupSettings;
    if (rawSettings && typeof rawSettings === 'object') {
      const normalized = { ...rawSettings };
      for (const k of ['whoCanSend', 'whoCanInvite', 'whoCanEditInfo', 'whoCanPin']) {
        if (normalized[k] === 'all') normalized[k] = 'everyone';
      }
      payload.settings = normalized;
    }
    if (Object.keys(payload).length === 0) return { success: true, noChanges: true };

    await this.updateGroupSettings(conversationId, payload);
    this.conversationsCache.delete(conversationId);
    if (adminId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(adminId || this.auth.currentUser.uid);
    }
    return { success: true, updated: payload };
  }

  async setUserRole(conversationId, targetUserId, newRole, adminId) {
    await this.ensureInitialized();
    if (!MESSAGING_CONFIG.GROUP_ROLES.includes(newRole)) throw new Error('Invalid role');
    await this.manageGroupMember({
      conversationId,
      targetUserId,
      action: 'assignRole',
      role: newRole,
    });
    this.conversationsCache.delete(conversationId);
    if (adminId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(adminId || this.auth.currentUser.uid);
    }
    return { success: true };
  }

  async addModerator(conversationId, userId, adminId) { return this.setUserRole(conversationId, userId, 'moderator', adminId); }

  async removeModerator(conversationId, userId, adminId) {
    return this.setUserRole(conversationId, userId, 'member', adminId);
  }

  async transferAdmin(conversationId, newAdminId, currentAdminId) {
    await this.ensureInitialized();
    await this.manageGroupMember({
      conversationId,
      targetUserId: newAdminId,
      action: 'assignRole',
      role: 'owner',
    });
    this.conversationsCache.delete(conversationId);
    if (currentAdminId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(currentAdminId || this.auth.currentUser.uid);
    }
    return { success: true };
  }

  async muteMember(conversationId, targetUserId, byUserId) {
    await this.ensureInitialized();
    await this.manageGroupMember({
      conversationId,
      targetUserId,
      action: 'toggleMuteMember',
      muted: true,
    });
    this.conversationsCache.delete(conversationId);
    if (byUserId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(byUserId || this.auth.currentUser.uid);
    }
    return { success: true };
  }

  async unmuteMember(conversationId, targetUserId, byUserId) {
    await this.ensureInitialized();
    await this.manageGroupMember({
      conversationId,
      targetUserId,
      action: 'toggleMuteMember',
      muted: false,
    });
    this.conversationsCache.delete(conversationId);
    if (byUserId || this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache?.(byUserId || this.auth.currentUser.uid);
    }
    return { success: true };
  }

  /**
   * Join a group, or ask to. Server-authoritative: the `conversations` update
   * rule refuses a write from a non-participant, so the previous client-side
   * write of `groupSettings.joinRequests` was always denied — and it targeted a
   * field the server never reads (the canonical shape is the top-level
   * `joinRequests` map gated by `settings.approvalRequired`). The callable
   * adds the member directly, or records the pending request and notifies the
   * group's reviewers.
   */
  async requestToJoinGroup(conversationId, userId) {
    await this.ensureInitialized();
    if (!conversationId) throw new Error('conversationId is required');
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.REQUEST_GROUP_JOIN, { conversationId });
    this.conversationsCache.delete(conversationId);
    const uid = userId || this.auth?.currentUser?.uid;
    if (uid) this._invalidateUserConversationsCache?.(uid);
    return {
      success: true,
      alreadyMember: Boolean(res?.alreadyMember),
      pendingApproval: Boolean(res?.pendingApproval),
      alreadyRequested: Boolean(res?.alreadyRequested),
      message: res?.pendingApproval ? 'Join request sent' : 'Joined the group',
      userId: userId || null,
    };
  }

  async createGroupConversation(payload) {
    await this.ensureInitialized();
    const memberIds = Array.isArray(payload?.memberIds) ? payload.memberIds : [];
    if (memberIds.length > GROUP_INVITE_BATCH_MAX) {
      throw new Error(`You can invite at most ${GROUP_INVITE_BATCH_MAX} people at a time.`);
    }
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.CREATE_GROUP_CONVERSATION, payload || {});
    if (res?.conversationId) {
      this.conversationsCache.delete(res.conversationId);
    }
    if (this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache(this.auth.currentUser.uid);
    }
    return res;
  }

  async manageGroupMember(payload) {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.MANAGE_GROUP_MEMBER, payload || {});
    if (payload?.conversationId) {
      this.conversationsCache.delete(payload.conversationId);
    }
    if (this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache(this.auth.currentUser.uid);
    }
    return res;
  }

  async updateGroupSettings(conversationId, payload) {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.UPDATE_GROUP_SETTINGS, {
      conversationId,
      ...(payload || {}),
    });
    this.conversationsCache.delete(conversationId);
    if (this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache(this.auth.currentUser.uid);
    }
    return res;
  }

  async respondGroupJoinRequest(conversationId, requesterId, decision) {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.RESPOND_GROUP_JOIN_REQUEST, {
      conversationId,
      requesterId,
      decision,
    });
    this.conversationsCache.delete(conversationId);
    return res;
  }

  async approveJoinRequest(conversationId, requestingUserId) {
    return this.respondGroupJoinRequest(conversationId, requestingUserId, 'approve');
  }

  async rejectJoinRequest(conversationId, requestingUserId) {
    return this.respondGroupJoinRequest(conversationId, requestingUserId, 'reject');
  }

  async createInviteLink(conversationId, adminId, options = {}) {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const expiresInHours = options.expiresInHours
      ?? (options.expiresAt ? Math.max(1, Math.round((new Date(options.expiresAt).getTime() - Date.now()) / 3600000)) : 168);
    const res = await callFunction(FUNCTIONS.CREATE_GROUP_INVITE, {
      conversationId,
      expiresInHours,
      maxUses: options.maxUses === undefined ? 50 : options.maxUses,
    });
    const inviteId = res?.inviteId;
    const link = `${MESSAGING_CONFIG.INVITE_BASE_URL}/join-group?invite=${inviteId}`;
    return { success: true, inviteId, link, maxUses: res?.maxUses ?? null, expiresAt: res?.expiresAt || null };
  }

  async revokeInviteLink(inviteId) {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    return callFunction(FUNCTIONS.REVOKE_GROUP_INVITE, { inviteId });
  }

  async sendMessageGift({ conversationId, recipientId, giftType, note = '', idempotencyKey = null }) {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const resolvedKey = idempotencyKey || `gift_${conversationId}_${recipientId}_${giftType}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const res = await callFunction(FUNCTIONS.SEND_MESSAGE_GIFT, {
      conversationId,
      recipientId,
      giftType,
      note,
      idempotencyKey: resolvedKey,
    });
    this._invalidateConversationMessagesCache(conversationId);
    this.conversationsCache.delete(conversationId);
    if (this.auth?.currentUser?.uid) {
      this._invalidateUserConversationsCache(this.auth.currentUser.uid);
    }
    return res;
  }

  async reportGroup(conversationId, reason, details = '') {
    await this.ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    return callFunction(FUNCTIONS.REPORT_GROUP, {
      targetId: conversationId,
      reason,
      details,
    });
  }

  async listInviteLinks(conversationId, adminId) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success || conv.conversation.type !== 'group') throw new Error('Not a group');
    const c = conv.conversation;
    const isReviewer = Boolean(
      c.admins?.includes(adminId) ||
      c.ownerId === adminId ||
      c.createdBy === adminId ||
      c.moderators?.includes(adminId) ||
      ['owner', 'admin', 'moderator'].includes(c.roles?.[adminId])
    );
    if (!isReviewer) throw new Error('Admin or moderator required');

    const invitesRef = this.fs.collection(this.firestore, 'group_invites');
    const q = this.fs.query(invitesRef, this.fs.where('conversationId', '==', conversationId), this.fs.limit(50));
    const snap = await this.fs.getDocs(q);
    return { success: true, invites: snap.docs.map(d => ({ id: d.id, ...d.data() })) };
  }

  async joinGroupViaInvite(inviteId, userId) {
    await this.ensureInitialized();
    if (!inviteId) throw new Error('Invite id is required');
    // The join is a server-authoritative mutation: it adds the caller to
    // `participants`, which the `conversations` update rule refuses for a
    // non-admin. A client transaction was therefore always denied. The
    // `joinGroupViaInvite` callable validates expiry/max-uses and applies the
    // join atomically with the Admin SDK.
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const res = await callFunction(FUNCTIONS.JOIN_GROUP_VIA_INVITE, { inviteId });
    const conversationId = res?.conversationId;
    if (conversationId) {
      this.conversationsCache.delete(conversationId);
    }
    if (userId) this._invalidateUserConversationsCache?.(userId);
    cacheManager.invalidateUser(userId);
    auditLogger.log('messaging.group_joined', { userId, meta: { inviteId } });
    return {
      success: true,
      conversationId,
      alreadyMember: res?.alreadyMember === true,
      // Approval-required invites record a pending request; dropping this flag
      // made JoinGroupScreen navigate into a group the caller cannot read.
      pendingApproval: res?.pendingApproval === true,
    };
  }

  async pinMessage(conversationId, messageId, userId) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const c = conv.conversation;
    const isDirectParticipant = c.type === 'direct' && c.participants?.includes(userId);
    const whoCanPin = c.groupSettings?.whoCanPin || c.settings?.whoCanPin || 'moderators';
    const isAdminOrOwner = c.admins?.includes(userId) || c.ownerId === userId || c.createdBy === userId;
    const isMod = isAdminOrOwner || c.moderators?.includes(userId);
    const canPin = isDirectParticipant
      || (c.participants?.includes(userId) && whoCanPin === 'everyone')
      || (whoCanPin === 'admins' ? isAdminOrOwner : isMod);
    if (!canPin) {
      throw new Error('Only authorized members can pin messages');
    }
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { pinnedMessages: arrayUnion(messageId), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    return { success: true };
  }

  async unpinMessage(conversationId, messageId, userId) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const c = conv.conversation;
    const isDirectParticipant = c.type === 'direct' && c.participants?.includes(userId);
    const whoCanPin = c.groupSettings?.whoCanPin || c.settings?.whoCanPin || 'moderators';
    const isAdminOrOwner = c.admins?.includes(userId) || c.ownerId === userId || c.createdBy === userId;
    const isMod = isAdminOrOwner || c.moderators?.includes(userId);
    const canUnpin = isDirectParticipant
      || (c.participants?.includes(userId) && whoCanPin === 'everyone')
      || (whoCanPin === 'admins' ? isAdminOrOwner : isMod);
    if (!canUnpin) {
      throw new Error('Only authorized members can unpin messages');
    }
    const convRef = this.fs.doc(this.firestore, 'conversations', conversationId);
    await this.fs.updateDoc(convRef, { pinnedMessages: arrayRemove(messageId), updatedAt: this.fs.serverTimestamp() });
    this.conversationsCache.delete(conversationId);
    return { success: true };
  }

  async getPinnedMessages(conversationId) {
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    return { success: true, pinnedMessageIds: conv.conversation.pinnedMessages || [] };
  }

  async markMessageAsRead(messageId, conversationId, userId, options = {}) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (conv.success && conv.conversation.disableReadReceipts) return { success: true };
    const { ref: msgRef } = await this._resolveMessageRef(
      conversationId,
      conv.conversation,
      messageId,
      options?.createdAt || null
    );
    await this.fs.updateDoc(msgRef, { readBy: arrayUnion(userId) });
    return { success: true };
  }

  async markMessageAsDelivered(messageId, conversationId, userId, options = {}) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (conv.success && conv.conversation.disableReadReceipts) return { success: true };
    const { ref: msgRef } = await this._resolveMessageRef(
      conversationId,
      conv.conversation,
      messageId,
      options?.createdAt || null
    );
    await this.fs.updateDoc(msgRef, { deliveredTo: arrayUnion(userId) });
    return { success: true };
  }

  async getGroupStats(conversationId) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success || conv.conversation.type !== 'group') throw new Error('Not a group');

    const messagesRef = this.fs.collection(this.firestore, 'conversations', conversationId, 'messages');
    const countSnap = await this.fs.getCountFromServer(messagesRef);
    const totalMessages = countSnap.data().count;

    const activeMembersQuery = this.fs.query(messagesRef, this.fs.orderBy('createdAt', 'desc'), this.fs.limit(1000));
    const activeSnap = await this.fs.getDocs(activeMembersQuery);
    const activeMemberIds = new Set();
    activeSnap.forEach(doc => activeMemberIds.add(doc.data().senderId));

    this.fs.updateDoc(this.fs.doc(this.firestore, 'conversations', conversationId), {
      activeMembers: Array.from(activeMemberIds),
      totalMessages,
      lastStatsUpdate: this.fs.serverTimestamp(),
    }).catch((e) => logger.warn('Conversation stats update failed', { conversationId, error: e?.message }));

    return {
      success: true,
      stats: {
        totalMembers: conv.conversation.participantCount,
        totalMessages,
        activeMembers: activeMemberIds.size,
        createdAt: conv.conversation.createdAt,
        lastActivity: conv.conversation.lastActivity,
      },
    };
  }

  async searchMessagesAlgolia(conversationId, queryText, options = {}) {
    await this.ensureInitialized();
    // The callable searches by conversation id and does not know about a
    // client-side block; gate the thread before exposing any hit.
    const conv = await this.getConversation(conversationId, { cacheFirst: true });
    if (!conv.success) return { success: false, results: [] };
    if (MESSAGING_CONFIG.SEARCH_INDEXING.ENABLED) {
      try {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        const results = await callFunction(FUNCTIONS.SEARCH_MESSAGES, {
          conversationId, query: queryText, limit: options.limit || 20,
        });
        if (Array.isArray(results) && results.length > 0) {
          const activeUid = options.userId || this.auth?.currentUser?.uid || null;
          const visible = results.filter((m) => m
            && m.isDeleted !== true
            && !(activeUid && Array.isArray(m.deletedFor) && m.deletedFor.includes(activeUid)));
          return { success: true, results: visible, indexed: true, truncated: false };
        }
      } catch (e) {
        logger.debug('Callable search unavailable, using bounded conversation search', { error: e?.message });
      }
    }
    return this.searchMessagesInConversation(conversationId, queryText, options.userId || this.auth?.currentUser?.uid, options);
  }

  async searchMessagesInConversation(conversationId, queryText, userId, options = {}) {
    await this.ensureInitialized();
    const cleanQuery = String(queryText || '').trim().toLowerCase();
    if (!cleanQuery) return { success: true, results: [] };
    const conv = await this.getConversation(conversationId, { cacheFirst: true });
    if (!conv.success) return { success: false, results: [] };
    const activeUid = userId || this.auth?.currentUser?.uid;
    const shardPath = this._getMessageSubcollectionPath(conversationId, conv.conversation, new Date());
    const messagesRef = this.fs.collection(this.firestore, ...shardPath.split('/'));
    const scanCap = Math.min(options.scanLimit || 100, 100);
    let snap;
    try {
      snap = await this.fs.getDocs(
        this.fs.query(
          messagesRef,
          this.fs.where('isDeleted', '==', false),
          this.fs.orderBy('createdAt', 'desc'),
          this.fs.limit(scanCap)
        )
      );
    } catch (indexErr) {
      const code = String(indexErr?.code || '').toLowerCase();
      const msg = String(indexErr?.message || '').toLowerCase();
      if (!code.includes('failed-precondition') && !msg.includes('index')) {
        throw indexErr;
      }
      logger.warn('[messagesService] searchMessagesInConversation falling back without composite index');
      snap = await this.fs.getDocs(
        this.fs.query(
          messagesRef,
          this.fs.orderBy('createdAt', 'desc'),
          this.fs.limit(scanCap)
        )
      );
    }
    const candidates = [];
    snap.forEach((d) => {
      const msg = { id: d.id, ...d.data() };
      if (msg.isDeleted) return;
      if (activeUid && Array.isArray(msg.deletedFor) && msg.deletedFor.includes(activeUid)) return;
      candidates.push(msg);
    });
    if (activeUid && this.unlockedPrivateKeys.get(activeUid)) {
      await Promise.all(candidates.map((m) => this._decryptMessageIfUnlocked(m, activeUid)));
    }
    const matches = [];
    for (const msg of candidates) {
      const pollText = Array.isArray(msg.pollOptions)
        ? msg.pollOptions.map((o) => o?.label || o).filter(Boolean).join(' ')
        : '';
      const hay = [
        msg.content,
        msg.senderName,
        msg.pollQuestion,
        pollText,
        msg.media?.name,
        msg.linkPreview?.title,
        msg.linkPreview?.url,
        msg.sharedContent?.title,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (hay.includes(cleanQuery)) matches.push(msg);
    }
    return {
      success: true,
      results: matches.slice(0, options.limit || 25),
      indexed: false,
      // The scan is the most recent `scanCap` messages, not the whole thread.
      // A caller must say so instead of rendering "No results" as a total.
      truncated: snap.size >= scanCap,
      scanned: candidates.length,
    };
  }

  async generateInviteQRCode(inviteId, _adminId) {
    await this.ensureInitialized();
    // Resolve the invite to find its conversation (fixes undefined `conv`).
    const inviteRef = this.fs.doc(this.firestore, 'group_invites', inviteId);
    const inviteSnap = await this.fs.getDoc(inviteRef);
    if (!inviteSnap.exists()) throw new Error('Invite not found');
    const invite = inviteSnap.data();
    const inviteUrl = `${MESSAGING_CONFIG.INVITE_BASE_URL}/join-group?invite=${inviteId}`;
    return { success: true, inviteUrl, conversationId: invite.conversationId || null, code: inviteId };
  }

  async saveDraft(conversationId, userId, content) {
    const uid = userId || this.auth?.currentUser?.uid || 'anon';
    const db = await openDB('drafts', 1, { upgrade(db) { if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts'); } });
    await db.put('drafts', { content, updatedAt: Date.now() }, `${uid}:${conversationId}`);
  }

  async getDraft(conversationId, userId) {
    const uid = userId || this.auth?.currentUser?.uid || 'anon';
    const db = await openDB('drafts', 1, { upgrade(db) { if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts'); } });
    return db.get('drafts', `${uid}:${conversationId}`);
  }

  async deleteDraft(conversationId, userId) {
    const uid = userId || this.auth?.currentUser?.uid || 'anon';
    const db = await openDB('drafts', 1, { upgrade(db) { if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts'); } });
    await db.delete('drafts', `${uid}:${conversationId}`);
  }

  async searchStickers(query) {
    if (MESSAGING_CONFIG.GIPHY_API_KEY) {
      const resp = await fetch(`https://api.giphy.com/v1/stickers/search?api_key=${MESSAGING_CONFIG.GIPHY_API_KEY}&q=${encodeURIComponent(query)}&limit=20`);
      if (resp.ok) {
        const data = await resp.json();
        return data.data.map(item => ({
          id: item.id,
          url: item.images.fixed_height.url,
          width: item.images.fixed_height.width,
          height: item.images.fixed_height.height,
        }));
      }
    }
    // No GIPHY key configured and no bundled sticker pack ships with the app;
    // return an honest empty result so the UI renders its empty state rather
    // than pointing at /stickers/*.png assets that do not exist.
    return [];
  }

  async searchGifs(query) {
    if (MESSAGING_CONFIG.GIPHY_API_KEY) {
      const resp = await fetch(`https://api.giphy.com/v1/gifs/search?api_key=${MESSAGING_CONFIG.GIPHY_API_KEY}&q=${encodeURIComponent(query)}&limit=20`);
      if (resp.ok) {
        const data = await resp.json();
        return data.data.map(item => ({
          id: item.id,
          url: item.images.fixed_height.url,
          width: item.images.fixed_height.width,
          height: item.images.fixed_height.height,
        }));
      }
    }
    return [];
  }

  async getConversationMedia(conversationId, options = {}) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const activeUid = this.auth?.currentUser?.uid || null;
    const boundedLimit = Math.min(Math.max(1, Number(options.limit) || 50), 100);
    const shardPath = this._getMessageSubcollectionPath(conversationId, conv.conversation, new Date());
    const messagesRef = this.fs.collection(this.firestore, ...shardPath.split('/'));
    let snap;
    try {
      const q = this.fs.query(
        messagesRef,
        this.fs.where('type', 'in', ['image', 'video', 'gif']),
        this.fs.where('isDeleted', '==', false),
        this.fs.orderBy('createdAt', 'desc'),
        this.fs.limit(boundedLimit)
      );
      snap = await this.fs.getDocs(q);
    } catch (indexErr) {
      const code = String(indexErr?.code || '').toLowerCase();
      const msg = String(indexErr?.message || '').toLowerCase();
      if (!code.includes('failed-precondition') && !msg.includes('index')) {
        throw indexErr;
      }
      logger.warn('[messagesService] getConversationMedia falling back without composite index');
      snap = await this.fs.getDocs(
        this.fs.query(
          messagesRef,
          this.fs.orderBy('createdAt', 'desc'),
          this.fs.limit(Math.min(boundedLimit * 2, 100))
        )
      );
    }
    const media = [];
    snap.forEach((d) => {
      const m = { id: d.id, ...d.data() };
      if (m.isDeleted || !['image', 'video', 'gif'].includes(m.type)) return;
      if (activeUid && Array.isArray(m.deletedFor) && m.deletedFor.includes(activeUid)) return;
      media.push(m);
    });
    return { success: true, media: media.slice(0, boundedLimit) };
  }

  async getConversationSharedItems(conversationId, { category = 'media', limit: pageLimit = 30, userId = null } = {}) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId, { cacheFirst: true });
    if (!conv.success) return { success: false, items: [] };
    const activeUid = userId || this.auth?.currentUser?.uid;
    const boundedLimit = category === 'links'
      ? Math.min(Math.max(80, Number(pageLimit) || 80), 100)
      : Math.min(Math.max(1, Number(pageLimit) || 30), 80);
    const shardPath = this._getMessageSubcollectionPath(conversationId, conv.conversation, new Date());
    const messagesRef = this.fs.collection(this.firestore, ...shardPath.split('/'));

    const constraints = [];
    if (category === 'media') {
      constraints.push(this.fs.where('type', 'in', ['image', 'video', 'gif']));
    } else if (category === 'files') {
      constraints.push(this.fs.where('type', 'in', ['file', 'audio', 'voice']));
    } else if (category === 'shared') {
      constraints.push(this.fs.where('type', '==', 'shared_content'));
    }

    let snap;
    try {
      snap = await this.fs.getDocs(
        this.fs.query(
          messagesRef,
          ...constraints,
          this.fs.where('isDeleted', '==', false),
          this.fs.orderBy('createdAt', 'desc'),
          this.fs.limit(boundedLimit)
        )
      );
    } catch (indexErr) {
      const code = String(indexErr?.code || '').toLowerCase();
      const msg = String(indexErr?.message || '').toLowerCase();
      if (!code.includes('failed-precondition') && !msg.includes('index')) {
        throw indexErr;
      }
      logger.warn('[messagesService] getConversationSharedItems falling back without composite index', { category });
      snap = await this.fs.getDocs(
        this.fs.query(
          messagesRef,
          this.fs.orderBy('createdAt', 'desc'),
          this.fs.limit(Math.min(boundedLimit * 2, 100))
        )
      );
    }
    const items = [];
    snap.forEach((d) => {
      const m = { id: d.id, ...d.data() };
      if (m.isDeleted) return;
      if (category === 'media' && !['image', 'video', 'gif'].includes(m.type)) return;
      if (category === 'files' && !['file', 'audio', 'voice'].includes(m.type)) return;
      if (category === 'shared' && m.type !== 'shared_content') return;
      if (activeUid && Array.isArray(m.deletedFor) && m.deletedFor.includes(activeUid)) return;
      if (category === 'links') {
        const safeUrl = sanitizeExternalUrl(m.linkPreview?.url) || extractFirstSafeUrl(m.content);
        if (!safeUrl) return;
        items.push({ ...m, resolvedUrl: safeUrl });
        return;
      }
      items.push(m);
    });
    return { success: true, items: items.slice(0, boundedLimit) };
  }

  async resolveSharedContentItem(sharedContent) {
    if (!sharedContent?.contentId) return { available: false, reason: 'Content unavailable or private' };
    await this.ensureInitialized();
    const collectionName =
      sharedContent.contentType === 'spark'
        ? 'videos'
        : sharedContent.contentType === 'vibe'
          ? 'stories'
          : sharedContent.contentType === 'event'
            ? 'events'
            : 'posts';
    try {
      let snap = await this.fs.getDoc(this.fs.doc(this.firestore, collectionName, sharedContent.contentId));
      // New Sparks are canonical `posts/{id}` documents; `videos/{id}` is the
      // legacy media mirror. A shared Spark must resolve from either.
      if (!snap.exists() && sharedContent.contentType === 'spark') {
        snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'posts', sharedContent.contentId));
      }
      if (!snap.exists()) return { available: false, reason: 'Content unavailable or private' };
      const data = snap.data() || {};
      if (data.isDeleted || data.status === 'deleted') {
        return { available: false, reason: 'Content unavailable or private' };
      }
      // A shared-content card is a direct detail read. A block/mute is not
      // enforced by a point read, so resolve the viewer's hidden set before
      // returning the payload (the same rule every feed/comment surface uses).
      const viewerId = this.auth?.currentUser?.uid || null;
      const authorId = data.authorId || data.userId || data.ownerId || data.hostId || data.organizerId || null;
      if (viewerId && authorId && authorId !== viewerId) {
        try {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          const graph = getSocialGraphService();
          const [hidden, edge] = await Promise.all([
            graph.getHiddenAuthorIds(viewerId),
            graph.getRelationship(viewerId, authorId),
          ]);
          if (hidden.has(authorId)) {
            return { available: false, reason: 'Content unavailable or private' };
          }
          // A shared card must honour the same audience as a direct detail
          // read: a private author's post is not public because it was forwarded.
          // The owner always sees their own content.
          const isOwner = authorId === viewerId;
          const postLike = sharedContent.contentType === 'post' || sharedContent.contentType === 'spark';
          const authorPrivate = postLike ? data.authorIsPrivate !== false : data.isPrivate === true;
          if (!isOwner && authorPrivate) {
            if (!edge?.isFollowing && !edge?.isMutualFriend) {
              return { available: false, reason: 'Content unavailable or private' };
            }
          }
          const visibility = data.visibility || 'public';
          if (!isOwner && visibility === 'private') {
            return { available: false, reason: 'Content unavailable or private' };
          }
          if (!isOwner && visibility === 'followers' && !edge?.isFollowing) {
            return { available: false, reason: 'Content unavailable or private' };
          }
          if (!isOwner && (visibility === 'friends' || visibility === 'connections')) {
            if (!(edge?.isMutualFriend || (edge?.isFollowing && edge?.isFollower))) {
              return { available: false, reason: 'Content unavailable or private' };
            }
          }
          if (!isOwner && visibility === 'selected' && !(Array.isArray(data.selectedUserIds) && data.selectedUserIds.includes(viewerId))) {
            return { available: false, reason: 'Content unavailable or private' };
          }
        } catch (error) {
          logger.warn('Shared-content hidden-author check failed; withholding item', {
            contentType: sharedContent.contentType,
            contentId: sharedContent.contentId,
            error: error?.message,
          });
          return { available: false, reason: 'Content unavailable or private' };
        }
      }
      return { available: true, item: { id: snap.id, ...data } };
    } catch {
      return { available: false, reason: 'Content unavailable or private' };
    }
  }

  async getMessageHistory(conversationId, messageId) {
    await this.ensureInitialized();
    const conv = await this.getConversation(conversationId);
    if (!conv.success) throw new Error('Conversation not found');
    const messagesSubPath = this._getMessageSubcollectionPath(conversationId, conv.conversation, new Date());
    const historyRef = this.fs.collection(this.firestore, ...messagesSubPath.split('/'), messageId, 'history');
    const q = this.fs.query(historyRef, this.fs.orderBy('editedAt', 'desc'), this.fs.limit(MESSAGING_CONFIG.EDIT_HISTORY_LIMIT));
    const snap = await this.fs.getDocs(q);
    return { success: true, history: snap.docs.map(d => ({ id: d.id, ...d.data() })) };
  }

  // When a privacy rule blocks a direct message, the sender can request a
  // conversation instead. The request id is deterministic
  // (`${recipientId}_${senderId}`) so retries/offline never duplicate it.
  async sendMessageRequest(recipientId, senderId) {
    await this.ensureInitialized();
    if (!recipientId || !senderId || recipientId === senderId) {
      throw new Error('Invalid request');
    }
    // A block is terminal: never file a message request that would let a blocked
    // party reach their blocker (the rules also deny the resulting conversation,
    // but refusing here keeps the request inbox clean and returns an honest
    // status instead of a phantom "pending" request).
    if ((await this.isBlocked(senderId, recipientId)) || (await this.isBlocked(recipientId, senderId))) {
      return { success: false, blocked: true };
    }
    const recipientPrivacy = await this.getUserPrivacySettings(recipientId);
    if (recipientPrivacy.messagePermission === MESSAGING_CONFIG.PRIVACY.MESSAGE_PERMISSIONS.NOBODY) {
      return { success: false, disabled: true };
    }
    // Idempotent: an existing pending/blocked request is not re-created.
    const ref = this.fs.doc(this.firestore, 'message_requests', `${recipientId}_${senderId}`);
    const existing = await this._getDocResilient(ref);
    if (existing.exists()) {
      if (existing.data().status === 'accepted') return { success: true, status: 'accepted' };
      return { success: true, status: existing.data().status || 'pending' };
    }
    // Resolve sender identity for the recipient's inbox.
    let senderName = null;
    let senderAvatar = null;
    try {
      const us = await this._getUserService();
      const profile = await us.getUserProfile(senderId);
      if (profile) {
        senderName = pickDisplayName([profile.displayName, profile.username], { fallback: null });
        senderAvatar = profile.photoURL || null;
      }
    } catch (e) { /* identity optional */
      logger.warn('System message sender identity read failed', { senderId, error: e?.message });
    }
    await this.fs.setDoc(ref, {
      senderId,
      recipientId,
      senderName,
      senderAvatar,
      status: 'pending',
      createdAt: this.fs.serverTimestamp(),
    });
    if (typeof this._getNotificationsService === 'function') {
      const actorLabel = resolveActorName([senderName], senderId);
      this._getNotificationsService()
        .then((ns) => ns?.sendNotification?.({
          type: 'message_request',
          recipientId,
          senderId,
          senderName: actorLabel,
          title: 'New message request',
          message: `${actorLabel} sent you a message request`,
          actionUrl: '/messages?tab=requests',
          metadata: { senderId, requestId: `${recipientId}_${senderId}` },
          priority: 'normal',
        }))
        .catch(logIgnored('src/services/messagesService.js:3290'));
    }
    return { success: true, status: 'pending' };
  }

  /**
   * Opens a 1:1 conversation, falling back to a message request when the
   * recipient's allowDMs preference refuses the caller (the rules reject the
   * conversation create). Returns a discriminated result so the UI can tell
   * the outcomes apart.
   * @returns {Promise<{status:'conversation'|'request', conversationId?:string, requestStatus?:string}>}
   */
  async startDirectConversation(recipientId, senderId, options = {}) {
    await this.ensureInitialized();
    if (!recipientId || !senderId || recipientId === senderId) throw new Error('Invalid request');

    // A block is terminal even when a direct conversation already exists: the
    // inbox hides the thread, but opening it from a profile must not revive it.
    const blocked = await this._getBlockedPairs(senderId);
    if (!blocked.complete) throw blocked.failure || new Error('messaging/block-filter-unavailable');
    if (blocked.ids.has(recipientId)) return { status: 'blocked' };

    const directId = `direct_${[senderId, recipientId].sort().join('_')}`;
    try {
      const existing = await this._getDocResilient(this.fs.doc(this.firestore, 'conversations', directId));
      if (existing.exists()) {
        const existingData = typeof existing.data === 'function' ? existing.data() : {};
        const hiddenFor = existingData?.hiddenFor;
        const isHidden = Array.isArray(hiddenFor) && hiddenFor.includes(senderId);
        const needsRevive = existingData?.isActive === false;
        if (isHidden) {
          await this.unhideConversation(directId, senderId).catch(logIgnored('src/services/messagesService.js:3312'));
          existingData.hiddenFor = hiddenFor.filter((id) => id !== senderId);
        }
        if (needsRevive && typeof this.fs.updateDoc === 'function') {
          await this.fs.updateDoc(this.fs.doc(this.firestore, 'conversations', directId), {
            isActive: true,
            updatedAt: this.fs.serverTimestamp(),
          }).catch(logIgnored('src/services/messagesService.js:3331'));
          existingData.isActive = true;
        }
        if (isHidden || needsRevive) {
          this.conversationsCache.delete(directId);
          this._invalidateUserConversationsCache(senderId);
        } else {
          this.conversationsCache.set(directId, {
            id: directId,
            ...existingData,
            ...(options.participantDetails && !existingData.participantDetails
              ? { participantDetails: options.participantDetails }
              : {}),
          });
        }
        return { status: 'conversation', conversationId: directId };
      }
    } catch (precheckErr) {
      if (this._isOfflineDocError(precheckErr)) {
        const cached = this.conversationsCache.get(directId);
        if (cached && cached.isActive !== false && !cached.hiddenFor?.includes(senderId)) {
          return { status: 'conversation', conversationId: directId, cached: true };
        }
      }
      if (!String(precheckErr?.code || '').includes('permission-denied')) {
        throw precheckErr;
      }
    }

    try {
      const conv = await this.createConversation([senderId, recipientId], {
        skipExistingCheck: true,
        ...(options.participantDetails ? { participantDetails: options.participantDetails } : {}),
      });
      if (conv?.success && conv.conversation?.id) {
        return { status: 'conversation', conversationId: conv.conversation.id };
      }
    } catch (err) {
      // A permission-denied create is the allowDMs gate (firestore.rules
      // dmAllowedTo); any other failure is real and must surface.
      if (err?.code && !String(err.code).includes('permission-denied')) {
        throw err;
      }
    }

    const req = await this.sendMessageRequest(recipientId, senderId);
    if (req?.blocked) return { status: 'blocked' };
    if (req?.disabled) return { status: 'disabled', reason: 'dm_disabled' };
    return { status: 'request', requestStatus: req?.status || 'pending' };
  }

  async getMessageRequests(userId, options = {}) {
    await this.ensureInitialized();
    const colRef = this.fs.collection(this.firestore, 'message_requests');
    const reqLimit = options.limit || 20;
    let snap;
    let usedFallback = false;
    try {
      const q = this.fs.query(
        colRef,
        this.fs.where('recipientId', '==', userId),
        this.fs.where('status', '==', 'pending'),
        this.fs.orderBy('createdAt', 'desc'),
        this.fs.limit(reqLimit)
      );
      snap = await this.fs.getDocs(q);
    } catch (indexErr) {
      const msg = String(indexErr?.message || '').toLowerCase();
      const code = String(indexErr?.code || '').toLowerCase();
      if (!code.includes('failed-precondition') && !msg.includes('index')) {
        throw indexErr;
      }
      usedFallback = true;
      const fallbackQ = this.fs.query(
        colRef,
        this.fs.where('recipientId', '==', userId),
        this.fs.limit(Math.max(reqLimit * 2, 40))
      );
      snap = await this.fs.getDocs(fallbackQ);
    }
    // A pending request from a user the recipient has since blocked (or who
    // blocked them) must not render — otherwise the block leaves an actionable
    // "accept" affordance for the very person it should hide.
    const blocked = await this._getBlockedPairs(userId);
    if (!blocked.complete) {
      throw blocked.failure || new Error('messaging/block-filter-unavailable');
    }
    const blockedPairs = blocked.ids;
    const items = [];
    snap.forEach((d) => {
      const data = d.data();
      if (data.status && data.status !== 'pending') return;
      if (blockedPairs.has(data.senderId)) return;
      items.push({ id: d.id, ...data });
    });
    if (usedFallback) {
      items.sort((a, b) => (this._toMillis(b.createdAt) || 0) - (this._toMillis(a.createdAt) || 0));
      if (items.length > reqLimit) items.length = reqLimit;
    }
    return { success: true, requests: items };
  }

  async respondToMessageRequest(requestId, recipientId, accept) {
    await this.ensureInitialized();
    const ref = this.fs.doc(this.firestore, 'message_requests', requestId);
    const snap = await this.fs.getDoc(ref);
    if (!snap.exists()) throw new Error('Request not found');
    const data = snap.data();
    if (data.recipientId !== recipientId) throw new Error('Not your request');
    if (data.status !== 'pending') throw new Error('Request already handled');
    // The inbox hides a blocked sender's request, but a direct call with the
    // request id must not bypass that: accepting would create the thread the
    // block is meant to prevent.
    const blocked = await this._getBlockedPairs(recipientId);
    if (!blocked.complete) throw blocked.failure || new Error('messaging/block-filter-unavailable');
    if (data.senderId && blocked.ids.has(data.senderId)) {
      throw new Error('Request unavailable');
    }

    if (accept) {
      // Create the conversation while the request is still `pending`: the
      // `conversations` create rule accepts a pending message request as the
      // recipient's consent. Marking it accepted first made `dmRequestFrom`
      // false, so accepting a request from a `allowDMs: 'none'` user was
      // denied by the rules and the request could never be approved.
      const conv = await this.createConversation([data.senderId, data.recipientId]);
      await this.fs.updateDoc(ref, { status: 'accepted', handledAt: this.fs.serverTimestamp() });
      this._invalidateUserConversationsCache(recipientId);
      this._notifyUnreadChanged({ userId: recipientId });
      return { success: true, accepted: true, conversationId: conv.conversation.id };
    }
    await this.fs.updateDoc(ref, { status: 'declined', handledAt: this.fs.serverTimestamp() });
    this._notifyUnreadChanged({ userId: recipientId });
    return { success: true, accepted: false };
  }

  // References to original messages — never duplicated content. If the
  // original message is deleted, the saved reference stays but the snapshot
  // shows 'Message no longer available' (the reference itself is inert).
  async saveMessage(conversationId, messageId, userId) {
    await this.ensureInitialized();
    const msg = await this._getMessage(conversationId, messageId);
    if (!msg) throw new Error('Message not found');
    const ref = this.fs.doc(this.firestore, 'users', userId, 'saved_messages', messageId);
    const snap = await this.fs.getDoc(ref);
    if (snap.exists()) return { success: true, alreadySaved: true };
    await this.fs.setDoc(ref, {
      messageId,
      conversationId,
      savedAt: this.fs.serverTimestamp(),
      snapshot: {
        type: msg.type || 'text',
        content: msg.content || null,
        senderId: msg.senderId || null,
        senderName: msg.senderName || null,
        createdAt: msg.createdAt || null,
        media: msg.media || null,
      },
    });
    return { success: true, alreadySaved: false };
  }

  async unsaveMessage(messageId, userId) {
    await this.ensureInitialized();
    await this.fs.deleteDoc(this.fs.doc(this.firestore, 'users', userId, 'saved_messages', messageId));
    return { success: true };
  }

  async isMessageSaved(messageId, userId) {
    await this.ensureInitialized();
    const snap = await this.fs.getDoc(this.fs.doc(this.firestore, 'users', userId, 'saved_messages', messageId));
    return snap.exists();
  }

  async getSavedMessages(userId, options = {}) {
    await this.ensureInitialized();
    const colRef = this.fs.collection(this.firestore, 'users', userId, 'saved_messages');
    const q = this.fs.query(colRef, this.fs.orderBy('savedAt', 'desc'), this.fs.limit(options.limit || 50));
    const snap = await this.fs.getDocs(q);
    let items = [];
    snap.forEach((d) => {
      const data = d.data() || {};
      items.push({
        id: d.id,
        messageId: data.messageId || d.id,
        conversationId: data.conversationId || null,
        savedAt: data.savedAt?.toDate?.()?.toISOString() || null,
        ...(data.snapshot || {}),
      });
    });
    let hiddenSenders = new Set();
    if (userId && items.length > 0) {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      hiddenSenders = await getSocialGraphService().getHiddenAuthorIds(userId);
    }
    // A saved row is a snapshot, not proof the message still exists. Re-resolve
    // the live message so a deleted/removed message cannot keep rendering its
    // old content; a missing or unreadable message becomes an explicit
    // "no longer available" row instead of a stale copy.
    items = await Promise.all(items.map(async (item) => {
      if (!item?.conversationId || !item?.messageId) {
        return { ...item, unavailable: true, content: null, media: null };
      }
      const snap = await this.fs
        .getDoc(this.fs.doc(this.firestore, 'conversations', item.conversationId, 'messages', item.messageId))
        .catch(() => null);
      if (!snap?.exists?.()) {
        return { ...item, unavailable: true, content: null, media: null };
      }
      const live = snap.data() || {};
      if (live.isDeleted === true) {
        return { ...item, unavailable: true, content: null, media: null };
      }
      return {
        ...item,
        ...live,
        id: item.id,
        messageId: item.messageId,
        conversationId: item.conversationId,
        savedAt: item.savedAt,
        unavailable: false,
      };
    }));
    // Filter after the live merge: a legacy snapshot may lack `senderId`, and
    // the live row is the authoritative author.
    if (hiddenSenders.size > 0) {
      items = items.filter((item) => !item?.senderId || !hiddenSenders.has(item.senderId));
    }
    return { success: true, messages: items };
  }

  async registerPushToken(userId, token) {
    await this.ensureInitialized();
    const settingsRef = this.fs.doc(this.firestore, 'user_settings', userId);
    await this.fs.setDoc(
      settingsRef,
      { fcmToken: token, tokenUpdatedAt: this.fs.serverTimestamp() },
      { merge: true }
    );
    return { success: true };
  }

  /**
   * Batch-read the `last_messages/{conversationId}` preview docs. `sendMessage`
   * writes one per conversation (in the same transaction as the message), but
   * nothing ever READ it back — the inbox previewed `c.lastMessage`, a field no
   * writer sets, so every row showed "No messages yet" (N453). One
   * `documentId() in` read per 30 ids; the rules authorize each doc against the
   * caller's participation in that conversation.
   */
  async _fetchLastMessages(conversationIds) {
    const map = new Map();
    const ids = [...new Set((conversationIds || []).filter(Boolean))];
    if (!ids.length) return map;
    // Security rule on `last_messages` calls `get()` on `conversations/{cid}` per doc;
    // Firestore rejects queries that evaluate more than 10 `get()` calls in one request.
    const batchSize = Math.min(10, MESSAGING_CONFIG.PERFORMANCE.READ_BATCH_SIZE || 10);
    const chunks = [];
    for (let i = 0; i < ids.length; i += batchSize) {
      chunks.push(ids.slice(i, i + batchSize));
    }
    // The chunks are independent. Running ten sequential round trips was the
    // inbox's dominant cold-path cost; keep the per-request limit but overlap a
    // bounded number of chunks.
    const results = new Array(chunks.length);
    let nextChunk = 0;
    const worker = async () => {
      while (nextChunk < chunks.length) {
        const chunkIndex = nextChunk++;
        const chunk = chunks[chunkIndex];
        try {
          const snap = await this.fs.getDocs(
            this.fs.query(
              this.fs.collection(this.firestore, 'last_messages'),
              this.fs.where(documentId(), 'in', chunk),
              this.fs.limit(chunk.length)
            )
          );
          const entries = [];
          if (Array.isArray(snap?.docs)) {
            snap.docs.forEach((d) => entries.push([d.id, d.data()]));
          } else if (typeof snap?.forEach === 'function') {
            snap.forEach((d) => entries.push([d.id, d.data()]));
          }
          results[chunkIndex] = entries;
        } catch (err) {
          logger.warn('[messagesService] last-message batch failed; falling back per conversation', { error: err?.message });
          if (typeof this.fs.doc !== 'function' || typeof this.fs.getDoc !== 'function') {
            results[chunkIndex] = [];
            continue;
          }
          const singles = await Promise.allSettled(
            chunk.map((id) => this.fs.getDoc(this.fs.doc(this.firestore, 'last_messages', id)))
          );
          results[chunkIndex] = singles
            .filter((res) => res.status === 'fulfilled' && res.value?.exists?.())
            .map((res) => [res.value.id, res.value.data()]);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, chunks.length) }, () => worker())
    );
    for (const entries of results) {
      for (const [id, data] of entries || []) map.set(id, data);
    }
    return map;
  }

  /**
   * Real per-conversation unread counts. The inbox read `c.unreadCounts[uid]`,
   * a field NO writer ever sets — the server (`functions/messaging.js`
   * `incrementUnreadForMessage`) and `markConversationAsRead` maintain sharded
   * `unread_counters/unread_{cid}_{uid}/shards/{n}` docs instead, so every row
   * badge rendered 0 (N454). One bounded `getDocs` per conversation (limit =
   * shard count) sums the shards. Conversations we could not read are omitted
   * from the map so the screen shows no badge rather than a fabricated 0.
   */
  _unreadCacheKey(userId, conversationId) {
    return `${userId}:${conversationId}`;
  }

  _invalidateUnreadCountCache(conversationId) {
    if (!conversationId || !this.unreadCountCache) return;
    const suffix = `:${conversationId}`;
    for (const key of this.unreadCountCache.keys()) {
      if (key.endsWith(suffix)) this.unreadCountCache.delete(key);
    }
  }

  _rememberUnreadCount(userId, conversationId, count, activity) {
    if (!this.unreadCountCache) return;
    const key = this._unreadCacheKey(userId, conversationId);
    this.unreadCountCache.delete(key);
    this.unreadCountCache.set(key, { count, at: Date.now(), activity: activity ?? null });
    while (this.unreadCountCache.size > 1000) {
      const oldest = this.unreadCountCache.keys().next().value;
      if (!oldest) break;
      this.unreadCountCache.delete(oldest);
    }
  }

  async _fetchUnreadCounts(userId, conversationIds, { activityById = null, readAtById = null, maxAgeMs = 45000 } = {}) {
    const map = new Map();
    if (!userId) return map;
    // The inbox page can carry up to 100 conversations. The old 60-id slice
    // silently dropped badges for conversations 61-100.
    const ids = [...new Set((conversationIds || []).filter(Boolean))].slice(0, 100);
    if (!ids.length) return map;

    const now = Date.now();
    const pending = [];
    for (const conversationId of ids) {
      const key = this._unreadCacheKey(userId, conversationId);
      const cached = this.unreadCountCache?.get(key);
      const activity = activityById?.get?.(conversationId) ?? null;
      const readAt = readAtById?.get?.(conversationId) ?? 0;
      if (readAt > 0 && activity !== null && activity > 0 && readAt >= activity) {
        map.set(conversationId, 0);
        this._rememberUnreadCount(userId, conversationId, 0, activity);
      } else if (cached
        && now - cached.at < maxAgeMs
        && (activity === null || cached.activity === activity)) {
        map.set(conversationId, cached.count);
      } else {
        pending.push({ conversationId, activity });
      }
    }
    if (pending.length === 0) return map;
    ids.length = 0;
    ids.push(...pending.map((entry) => entry.conversationId));
    const activityFor = new Map(pending.map((entry) => [entry.conversationId, entry.activity]));

    if (ids.length > 5) {
      try {
        const totalShardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.TOTAL_SHARD_COUNT;
        const totalSnaps = await Promise.all(
          Array.from({ length: totalShardCount }, (_, shard) =>
            this.fs.getDoc(this.fs.doc(this.firestore, 'user_unread_totals', userId, 'shards', String(shard)))
          )
        );
        let knownTotal = 0;
        let hasAnyTotalShard = false;
        totalSnaps.forEach((s) => {
          if (s.exists()) {
            hasAnyTotalShard = true;
            knownTotal += Number(s.data()?.count) || 0;
          }
        });
        if (hasAnyTotalShard && knownTotal === 0) {
          ids.forEach((cid) => {
            map.set(cid, 0);
            this._rememberUnreadCount(userId, cid, 0, activityFor.get(cid));
          });
          return map;
        }
      } catch (error) { logIgnored('src/services/messagesService.js:4755')(error);
        // Fall through to per-conversation read if total read is unavailable
      }
    }

    const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT;
    if (ids.length > 5) {
      try {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        const res = await callFunction(FUNCTIONS.GET_CONVERSATION_UNREAD_COUNTS, {
          conversationIds: ids,
        });
        const counts = res?.counts && typeof res.counts === 'object' ? res.counts : null;
        if (counts) {
          ids.forEach((cid) => {
            const value = Math.max(0, Number(counts[cid]) || 0);
            map.set(cid, value);
            this._rememberUnreadCount(userId, cid, value, activityFor.get(cid));
          });
          return map;
        }
      } catch (err) {
        // Fall through to the bounded per-conversation read. The batch route is
        // the fast path, not a second source of truth.
        logger.debug('[messagesService] batched unread route unavailable', { error: err?.message });
      }
    }
    await Promise.all(ids.map(async (conversationId) => {
      try {
        const snap = await this.fs.getDocs(
          this.fs.query(
            this.fs.collection(this.firestore, 'unread_counters', `unread_${conversationId}_${userId}`, 'shards'),
            this.fs.limit(shardCount)
          )
        );
        let total = 0;
        snap.forEach(d => { total += Number(d.data()?.count) || 0; });
        map.set(conversationId, total);
        this._rememberUnreadCount(userId, conversationId, total, activityFor.get(conversationId));
      } catch (err) {
        logger.debug('[messagesService] unread-count read skipped', { conversationId, error: err?.message });
      }
    }));
    return map;
  }

  async getUnreadCountsForUser(userId, conversationIds = []) {
    await this.ensureInitialized();
    const uid = userId || this.auth?.currentUser?.uid;
    if (!uid) return new Map();
    return this._fetchUnreadCounts(uid, conversationIds);
  }

  async _getParticipantDetailsBatch(userIds) {
    const result = {};
    const uncached = [];
    for (const uid of (userIds || [])) {
      if (!uid) continue;
      const cached = this.profileCache.get(uid);
      if (cached) { result[uid] = cached; } else { uncached.push(uid); }
    }
    if (uncached.length > 0) {
      try {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const viewerId = this.auth?.currentUser?.uid || null;
        const profiles = await getSocialGraphService().hydrateProfiles(uncached, { viewerId });
        for (const profile of (profiles || [])) {
          const pid = profile?.id || profile?.uid;
          if (pid) {
            this.profileCache.set(pid, profile);
            result[pid] = profile;
          }
        }
      } catch (err) {
        logger.debug('[messagesService] batched participant hydration fallback', { error: err?.message });
        const userService = await this._getUserService();
        const promises = uncached.map(async (uid) => {
          const profile = await userService.getUserProfile(uid);
          if (profile) {
            this.profileCache.set(uid, profile);
            result[uid] = profile;
          }
        });
        await Promise.allSettled(promises);
      }
    }
    return result;
  }

  async _resolveMessageRef(conversationId, conversation, messageId, hintDate = null) {
    const now = hintDate ? new Date(hintDate) : new Date();
    const validBase = Number.isNaN(now.getTime()) ? new Date() : now;
    const subPath = this._getMessageSubcollectionPath(conversationId, conversation, validBase);
    const ref = this.fs.doc(this.firestore, ...subPath.split('/'), messageId);
    const snap = await this.fs.getDoc(ref);
    return { ref, snap, subPath };
  }

  async _getMessage(conversationId, messageId, timestamp = null) {
    if (!conversationId) {
      return null;
    }
    const conv = await this.getConversation(conversationId);
    const { snap } = await this._resolveMessageRef(conversationId, conv.conversation, messageId, timestamp);
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  }

  async _getPreviousMessage(conversationId, conversation, afterDate) {
    const baseDate = afterDate instanceof Date && !Number.isNaN(afterDate.getTime()) ? afterDate : new Date();
    const messagesSubPath = this._getMessageSubcollectionPath(conversationId, conversation, baseDate);
    const messagesRef = this.fs.collection(this.firestore, ...messagesSubPath.split('/'));
    let snap;
    try {
      const q = this.fs.query(
        messagesRef,
        this.fs.where('isDeleted', '==', false),
        this.fs.where('createdAt', '<', this.fs.Timestamp.fromDate(baseDate)),
        this.fs.orderBy('createdAt', 'desc'),
        this.fs.limit(1)
      );
      snap = await this.fs.getDocs(q);
    } catch (indexErr) {
      const code = String(indexErr?.code || '').toLowerCase();
      const msg = String(indexErr?.message || '').toLowerCase();
      if (!code.includes('failed-precondition') && !msg.includes('index')) {
        throw indexErr;
      }
      const fallbackQ = this.fs.query(
        messagesRef,
        this.fs.where('createdAt', '<', this.fs.Timestamp.fromDate(baseDate)),
        this.fs.orderBy('createdAt', 'desc'),
        this.fs.limit(10)
      );
      snap = await this.fs.getDocs(fallbackQ);
    }
    if (!snap.empty) {
      for (const docSnap of snap.docs) {
        const data = docSnap.data() || {};
        if (!data.isDeleted) {
          return { id: docSnap.id, ...data };
        }
      }
    }
    return null;
  }

  async _validateMessage(data, _conversationId, _senderId) {
    const validTypes = Object.values(MESSAGING_CONFIG.MESSAGE_TYPES);
    if (!validTypes.includes(data.type)) throw new Error(`Invalid type: ${data.type}`);
    if (data.type === MESSAGING_CONFIG.MESSAGE_TYPES.TEXT || data.type === MESSAGING_CONFIG.MESSAGE_TYPES.REPLY) {
      const hasVibeAttachment = data.attachment?.type === 'vibe' && data.attachment?.vibeId;
      if (!hasVibeAttachment && (!data.content || !String(data.content).trim())) throw new Error('Message cannot be empty');
      if (data.content && data.content.length > MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH) {
        throw new Error(`Message too long (max ${MESSAGING_PART1_LIMITS.TEXT_MAX_LENGTH} characters)`);
      }
    }
    if (data.type === MESSAGING_CONFIG.MESSAGE_TYPES.POLL) {
      const question = String(data.pollQuestion || data.content || '').trim();
      if (!question) throw new Error('Poll question is required');
      const rawOptions = Array.isArray(data.pollOptions) ? data.pollOptions : [];
      const cleanedOptions = rawOptions
        .map((opt, idx) => ({
          id: typeof opt === 'object' && opt?.id ? String(opt.id) : `opt_${idx}`,
          label: String(typeof opt === 'object' ? (opt?.label ?? opt?.text ?? '') : opt).trim().slice(0, 120),
        }))
        .filter((opt) => opt.label.length > 0)
        .slice(0, 8);
      if (cleanedOptions.length < 2) throw new Error('Polls need at least 2 options');
      data.pollQuestion = question.slice(0, 240);
      data.content = data.pollQuestion;
      data.pollOptions = cleanedOptions;
      data.allowMultiple = Boolean(data.allowMultiple);
      data.anonymousVotes = data.anonymousVotes === true;
    }
    if (data.type === MESSAGING_CONFIG.MESSAGE_TYPES.LINK) {
      const safeUrl = sanitizeExternalUrl(data.linkPreview?.url || data.content);
      if (!safeUrl) throw new Error('Valid http/https URL required');
      data.linkPreview = { ...(data.linkPreview || {}), url: safeUrl };
    }
    if (data.type === MESSAGING_CONFIG.MESSAGE_TYPES.SHARED_CONTENT) {
      if (!data.sharedContent?.contentId || !['post', 'vibe', 'spark', 'event'].includes(data.sharedContent?.contentType)) {
        throw new Error('Valid Arvdoul shared content reference required');
      }
    }
    if (data.type === MESSAGING_CONFIG.MESSAGE_TYPES.GIF) {
      if (!data.media?.url && !data.media?.file && !data.content) throw new Error('GIF URL or file required');
    } else if (this._isMediaMessage(data.type) && !data.media?.file && !data.media?.url) {
      throw new Error('Media file required');
    }
    return data;
  }

  _isMediaMessage(type) {
    return [
      MESSAGING_CONFIG.MESSAGE_TYPES.IMAGE, MESSAGING_CONFIG.MESSAGE_TYPES.VIDEO,
      MESSAGING_CONFIG.MESSAGE_TYPES.AUDIO, MESSAGING_CONFIG.MESSAGE_TYPES.FILE,
      MESSAGING_CONFIG.MESSAGE_TYPES.VOICE, MESSAGING_CONFIG.MESSAGE_TYPES.GIF,
      MESSAGING_CONFIG.MESSAGE_TYPES.VIEW_ONCE
    ].includes(type);
  }

  _buildMessage(id, conversationId, sender, validated, mediaInfo, ttlExpiresAt, encryptedPayload = null) {
    const now = this.fs.serverTimestamp();
    return {
      id,
      conversationId,
      senderId: sender.uid,
      // Identity is stored only when real; a nameless sender stays null so the
      // reader can resolve the participant rather than assert a generic 'User'.
      senderName: pickDisplayName([sender.displayName, sender.username], { fallback: null }),
      senderPhoto: sender.photoURL || null,
      type: validated.type,
      content: encryptedPayload ? null : (validated.content ?? null),
      encrypted: !!encryptedPayload,
      encryptedData: encryptedPayload,
      media: mediaInfo,
      linkPreview: validated.linkPreview || null,
      sharedContent: validated.sharedContent || null,
      attachment: validated.attachment || null,
      metadata: validated.metadata || null,
      replyTo: validated.replyTo || null,
      forwardFrom: validated.forwardFrom || null,
      mentions: validated.mentions || [],
      threadId: validated.threadId || null,
      threadDepth: validated.threadDepth || 0,
      pollQuestion: validated.pollQuestion || null,
      pollOptions: validated.pollOptions || null,
      allowMultiple: Boolean(validated.allowMultiple),
      pollClosed: validated.pollClosed || false,
      pollExpiresAt: validated.pollExpiresAt || null,
      anonymousVotes: validated.anonymousVotes === true,
      reactions: {},
      isEdited: false,
      isDeleted: false,
      deletedFor: [],
      readBy: [],
      deliveredTo: [],
      createdAt: now,
      updatedAt: now,
      ttlExpiresAt,
    };
  }

  _getMessagePreview(msg) {
    if (msg.isDeleted) return 'Message deleted';
    if (msg.attachment?.type === 'vibe') {
      if (msg.metadata?.type === 'vibe_reply') {
        return msg.content ? `Vibe reply: ${msg.content.slice(0, 40)}` : 'Replied to your Vibe';
      }
      return msg.content ? `Shared a Vibe: ${msg.content.slice(0, 40)}` : 'Shared a Vibe';
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.LINK) {
      return msg.linkPreview?.title || msg.linkPreview?.url || msg.content || 'Shared link';
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.SHARED_CONTENT) {
      if (msg.sharedContent?.contentType === 'event') {
        return msg.sharedContent?.title ? `Event: ${msg.sharedContent.title}` : 'Shared event';
      }
      return msg.sharedContent?.title || `Shared ${msg.sharedContent?.contentType || 'post'}`;
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.GIFT_MESSAGE) {
      return msg.giftData?.giftType
        ? `Gift: ${msg.giftData.giftType} (${msg.giftData.coinValue || ''} coins)`
        : (msg.content || 'Sent a gift');
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.ROYAL_ANNOUNCEMENT) {
      return msg.content ? `Royal Dispatch: ${msg.content.slice(0, 44)}` : 'Royal Dispatch';
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.TEXT || msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.REPLY) {
      if (msg.content) return msg.content.length > 50 ? msg.content.slice(0, 50) + '…' : msg.content;
      if (msg.encrypted) return '[Encrypted]';
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.IMAGE) return 'Photo';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.VIDEO) return 'Video';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.AUDIO) return 'Audio';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.FILE) return msg.media?.name ? `File: ${msg.media.name}` : 'File';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.VOICE) return 'Voice message';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.GIF) return 'GIF';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.LOCATION) return 'Location';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.CONTACT) return 'Contact';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.POLL) {
      return msg.pollQuestion ? `Poll: ${String(msg.pollQuestion).slice(0, 44)}` : 'Poll';
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.FORWARD) return msg.content ? `Forwarded: ${String(msg.content).slice(0, 40)}` : 'Forwarded message';
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.CALL || msg.type === 'call') {
      if (msg.content) return msg.content;
      const callLabel = msg.callData?.callType === 'video' ? 'video call' : 'voice call';
      return msg.callData?.status === 'ended' ? `Call · ${callLabel}` : `Missed ${callLabel}`;
    }
    if (msg.type === MESSAGING_CONFIG.MESSAGE_TYPES.VIEW_ONCE) return 'View-once media';
    return 'Message';
  }

  async _hydrateMessagesMediaUrls(messages = []) {
    if (!Array.isArray(messages) || messages.length === 0) return messages;
    const targets = [];
    messages.forEach((msg, idx) => {
      if (!msg?.media || typeof msg.media !== 'object') return;
      const candidate = msg.media.path || msg.media.url;
      if (!candidate || !extractSupabaseStoragePath(candidate)) return;
      const needsRefresh =
        !msg.media.url ||
        String(msg.media.url).startsWith('supabase://') ||
        isSignedUrlExpiringSoon(msg.media.url);
      if (needsRefresh) {
        targets.push({ idx, candidate });
      }
    });
    if (targets.length === 0) return messages;
    const resolved = await resolveMediaUrls(targets.map((t) => t.candidate), { expiresIn: 1800 }).catch(() => []);
    targets.forEach((t, i) => {
      const freshUrl = resolved[i];
      if (freshUrl && messages[t.idx]?.media) {
        messages[t.idx].media = { ...messages[t.idx].media, url: freshUrl };
      }
    });
    return messages;
  }

  async _uploadMessageMedia(messageId, file, userId, options = {}, conversationId) {
    const check = validateAttachmentFile(file);
    if (!check.valid) {
      throw new Error(check.error);
    }

    const isImage = file.type?.startsWith('image/') || check.kind === 'image';
    const isVideo = file.type?.startsWith('video/') || check.kind === 'video';

    let processedFile = file;
    if (isImage) {
      const { normalizeImageFile } = await import('../utils/imageUploadUtils.js');
      processedFile = normalizeImageFile(file);
    }
    let dimensions = null;
    let duration = null;

    if (isImage) {
      processedFile = await this._compressImage(processedFile, 1920, 0.82);
      dimensions = await this._getImageDimensions(processedFile);
    } else if (isVideo) {
      duration = await this._getVideoDuration(file);
    }

    const ext = (processedFile.name || 'jpg').split('.').pop() || 'jpg';
    const path = `messages/${conversationId}/${messageId}.${ext}`;
    const controller = new AbortController();
    const uploadTask = { cancel: () => controller.abort() };
    options.onUploadTask?.(uploadTask);

    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener?.('abort', () => controller.abort(), { once: true });
    }

    const allowedTypes = check.kind === 'image'
      ? 'IMAGES'
      : check.kind === 'video'
      ? 'VIDEO'
      : check.kind === 'audio'
      ? 'AUDIO'
      : ['IMAGES', 'VIDEO', 'AUDIO', 'DOCUMENTS', 'ARCHIVES'];

    try {
      const uploaded = await storageService.uploadFileWithProgress(processedFile, path, {
        userId,
        signal: controller.signal,
        maxSize: 25 * 1024 * 1024,
        allowedTypes,
        compressImages: false,
        metadata: {
          messageId,
          userId,
          originalName: processedFile.name || 'attachment',
          contentType: processedFile.type || (isImage ? 'image/jpeg' : 'application/octet-stream'),
        },
        onProgress: (p) => {
          const pct = Math.min(1, Math.max(0, Number(p?.progress || 0) / 100));
          options.onProgress?.(pct);
        },
      });
      return {
        url: uploaded.downloadURL,
        path: uploaded.path || path,
        name: processedFile.name || file.name,
        size: uploaded.size || processedFile.size,
        type: uploaded.type || processedFile.type,
        mediaKind: check.kind,
        viewOnce: Boolean(options.viewOnce),
        width: dimensions?.width || null,
        height: dimensions?.height || null,
        duration: duration,
      };
    } catch (err) {
      if (err?.code === 'storage/canceled') {
        const cancelErr = new Error('Upload canceled');
        cancelErr.code = 'storage/canceled';
        throw cancelErr;
      }
      throw enhanceError(err, 'Upload failed');
    }
  }

  async _compressImage(file, maxWidth, quality = 0.8) {
    const cleanType = String(file?.type || '').toLowerCase().split(';')[0].trim();
    if (cleanType === 'image/gif' || cleanType === 'image/svg+xml') {
      return file;
    }
    const { replaceFileExtension } = await import('../utils/imageUploadUtils.js');
    return new Promise((resolve) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      let settled = false;
      const finish = (out) => {
        if (settled) return;
        settled = true;
        try { URL.revokeObjectURL(objectUrl); } catch (error) { logIgnored('src/services/messagesService.js:5148')(error); /* noop */ }
        resolve(out);
      };
      const timer = setTimeout(() => finish(file), 8000);
      img.onload = () => {
        clearTimeout(timer);
        if (!img.naturalWidth || !img.naturalHeight) {
          finish(file);
          return;
        }
        const canvas = document.createElement('canvas');
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > maxWidth) {
          height = Math.max(1, Math.round(height * (maxWidth / width)));
          width = maxWidth;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(file);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => {
          if (!blob) {
            finish(file);
            return;
          }
          if (blob.size >= file.size && file.size <= 5 * 1024 * 1024) {
            finish(file);
            return;
          }
          const outName = replaceFileExtension(file.name || 'image.jpg', 'jpg');
          finish(new File([blob], outName, { type: 'image/jpeg', lastModified: Date.now() }));
        }, 'image/jpeg', quality);
      };
      img.onerror = () => {
        clearTimeout(timer);
        finish(file);
      };
      img.src = objectUrl;
    });
  }

  async _sendSystemMessage(conversationId, eventType, eventData) {
    const msgId = `sys_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const msgRef = this.fs.doc(this.firestore, 'conversations', conversationId, 'messages', msgId);
    try {
      await this.fs.setDoc(msgRef, {
        id: msgId,
        conversationId,
        type: MESSAGING_CONFIG.MESSAGE_TYPES.SYSTEM,
        eventType,
        eventData,
        senderId: 'system',
        senderName: 'System',
        createdAt: this.fs.serverTimestamp(),
        isSystem: true,
        isDeleted: false,
      });
    } catch (e) {
      // The membership/role mutation that triggered this notice is the primary
      // operation and has already succeeded; a missing timeline chip must not
      // roll it back. Log so a persistent rules denial is still visible.
      logger.warn('System message write failed', { conversationId, eventType, error: e?.message });
    }
  }

  async _generateIdempotencyKey(messageData, senderId, conversationId) {
    // Deterministic, or deduplication can never match anything: a key built
    // from Date.now()+Math.random() is unique per call, so a double-tap or a
    // retry after a lost ack wrote a second message and uploaded a second
    // media object under a new key.
    const prefix = senderId ? String(senderId).slice(0, 9) : 'msg';
    const convHint = conversationId ? String(conversationId).slice(0, 9) : 'conv';
    const seed = [
      senderId || '',
      conversationId || '',
      messageData?.type || '',
      messageData?.content || '',
      messageData?.clientId || messageData?.localId || '',
    ].join('|');
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `msg_${prefix}_${convHint}_${(hash >>> 0).toString(36)}`;
  }

  async _checkDuplicate(idempotencyKey) {
    if (this.dedupeMemoryCache.get(idempotencyKey)) {
      this.metrics.dedupeMemoryHits++;
      return true;
    }
    const dedupeRef = this.fs.doc(this.firestore, 'message_dedupe', idempotencyKey);
    try {
      const snap = await this.fs.getDoc(dedupeRef);
      if (!snap.exists()) return false;
      const expiresAt = snap.data()?.expiresAt;
      const expiresMs = expiresAt?.toMillis?.() ?? (expiresAt ? new Date(expiresAt).getTime() : null);
      if (expiresMs !== null && Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
        // The record is a retry guard, not a permanent content ban. Without
        // this check an identical message could never be sent again.
        return false;
      }
      return true;
    } catch (err) {
      // A denied read (a record that names another sender, or a rules change)
      // must not block the send: treat it as "no duplicate of mine".
      if (err?.code === 'permission-denied') return false;
      throw err;
    }
  }

  async _decrementUnreadCounter(conversationId, userId, delta, transaction) {
    if (delta <= 0) return;
    const counterId = `unread_${conversationId}_${userId}`;
    const shard = Math.floor(Math.random() * MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT);
    const shardedCounterRef = this.fs.doc(this.firestore, 'unread_counters', counterId, 'shards', String(shard));
    this._writeShardDelta(shardedCounterRef, -delta, transaction);

    await this._decrementTotalUnread(userId, delta, transaction);
  }

  async _decrementTotalUnread(userId, delta, transaction) {
    if (delta <= 0) return;
    return this._adjustTotalUnread(userId, -delta, transaction);
  }

  /**
   * Apply a signed delta to the user total. `markConversationAsRead` reconciles
   * the exact sum of the conversation shards, which can be negative; the total
   * must move in either direction or it permanently over/under-counts.
   */
  async _adjustTotalUnread(userId, delta, transaction) {
    if (!userId || !Number.isFinite(delta) || delta === 0) return;
    const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.TOTAL_SHARD_COUNT;
    const shard = Math.floor(Math.random() * shardCount);
    const totalCounterRef = this.fs.doc(this.firestore, 'user_unread_totals', userId, 'shards', shard.toString());
    await this._writeShardDelta(totalCounterRef, delta, transaction);
  }

  /**
   * Apply a shard delta atomically. The shards of a counter are a SUM (every
   * reader adds all of them), so the delta must be applied with
   * `FieldValue.increment` and MUST NOT be clamped per shard: the previous
   * read-then-`Math.max(0, current - delta)` dropped the decrement whenever the
   * chosen shard happened to be empty, so the unread badge drifted upward and
   * never reached zero. `increment` keeps the sum exact even when a single
   * shard dips negative. `transaction` is optional — a caller with no ambient
   * transaction writes directly.
   */
  _writeShardDelta(ref, delta, transaction) {
    const payload = { count: this.fs.increment(delta), updatedAt: this.fs.serverTimestamp() };
    if (transaction) {
      transaction.set(ref, payload, { merge: true });
      return Promise.resolve();
    }
    return this.fs.setDoc(ref, payload, { merge: true }).catch((err) => {
      logger.warn('[Messaging] unread shard update failed', { error: err?.message });
    });
  }

  async getTotalUnreadCount(userId, { force = false } = {}) {
    if (!userId) return 0;
    if (!this._totalUnreadCache) this._totalUnreadCache = new Map();
    if (!this._inflightTotalUnread) this._inflightTotalUnread = new Map();

    if (!force) {
      const cached = this._totalUnreadCache.get(userId);
      if (cached && Date.now() - cached.ts < 45000) {
        return cached.value;
      }
      const inflight = this._inflightTotalUnread.get(userId);
      if (inflight) return inflight;
    }

    const promise = (async () => {
      try {
        await this.ensureInitialized();
        const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.TOTAL_SHARD_COUNT;
        // One collection read instead of N single-document reads. The shards
        // live under this user, so the list is bounded by the limit.
        let shardSnap;
        try {
          shardSnap = await this.fs.getDocs(
            this.fs.query(
              this.fs.collection(this.firestore, 'user_unread_totals', userId, 'shards'),
              this.fs.limit(shardCount),
            ),
          );
        } catch (error) {
          // A partial/failed shard read is not the account's unread total.
          // Throwing keeps the last known badge instead of showing a low one.
          throw new Error('Message unread total is unavailable');
        }
        let total = 0;
        let found = 0;
        shardSnap.forEach((docSnap) => {
          found += 1;
          total += Number(docSnap.data()?.count) || 0;
        });
        // A missing shard is normal (never written yet); a failed read throws
        // from getDocs and keeps the previous badge instead of fabricating zero.
        if (found === 0 && shardCount > 0) total = 0;
        // A negative sum is a corrupt projection, never a negative badge.
        const resolved = Math.max(0, total);
        this._totalUnreadCache.set(userId, { value: resolved, ts: Date.now() });
        return resolved;
      } finally {
        if (this._inflightTotalUnread.get(userId) === promise) {
          this._inflightTotalUnread.delete(userId);
        }
      }
    })();

    this._inflightTotalUnread.set(userId, promise);
    return promise;
  }

  /**
   * Reconcile positive/negative drift on `user_unread_totals/{uid}/shards` against
   * an authoritative full inbox snapshot so the bottom-nav badge never stays stuck
   * when all active threads are already read.
   */
  async reconcileTotalUnread(userId, authoritativeTotal) {
    if (!userId || !Number.isFinite(authoritativeTotal) || authoritativeTotal < 0) return false;
    await this.ensureInitialized();
    const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.TOTAL_SHARD_COUNT;
    const refs = [];
    for (let shard = 0; shard < shardCount; shard++) {
      refs.push(this.fs.doc(this.firestore, 'user_unread_totals', userId, 'shards', shard.toString()));
    }
    const snaps = await Promise.all(refs.map((ref) => this.fs.getDoc(ref)));
    let currentSum = 0;
    snaps.forEach((snap) => {
      if (snap.exists()) {
        currentSum += Number(snap.data()?.count) || 0;
      }
    });
    const clampedCurrent = Math.max(0, currentSum);
    if (authoritativeTotal === 0 && (clampedCurrent !== 0 || currentSum !== 0)) {
      await Promise.all(
        snaps.map((snap, idx) => {
          const val = snap.exists() ? (Number(snap.data()?.count) || 0) : 0;
          if (val !== 0) {
            return this.fs.setDoc(refs[idx], { count: 0, updatedAt: this.fs.serverTimestamp() });
          }
          return Promise.resolve();
        })
      );
      this._notifyUnreadChanged({ userId, totalUnread: 0, reconciled: true });
      return true;
    }
    if (clampedCurrent !== authoritativeTotal) {
      await this._adjustTotalUnread(userId, authoritativeTotal - currentSum);
      this._notifyUnreadChanged({ userId, totalUnread: authoritativeTotal, reconciled: true });
      return true;
    }
    return false;
  }

  async getUnreadCount(userId, conversationId) {
    if (!userId || !conversationId) return 0;
    await this.ensureInitialized();
    const shardCount = MESSAGING_CONFIG.UNREAD_COUNTERS.SHARD_COUNT;
    const counterId = `unread_${conversationId}_${userId}`;
    const shardPromises = [];
    for (let shard = 0; shard < shardCount; shard++) {
      const shardedCounterRef = this.fs.doc(this.firestore, 'unread_counters', counterId, 'shards', shard.toString());
      shardPromises.push(this.fs.getDoc(shardedCounterRef));
    }
    const results = await Promise.allSettled(shardPromises);
    const failed = results.filter((res) => res.status === 'rejected');
    if (failed.length > 0) {
      // Never report a partial conversation unread count as the real one.
      throw new Error('Conversation unread count is unavailable');
    }
    let total = 0;
    results.forEach((res) => {
      if (res.status === 'fulfilled' && res.value.exists()) {
        total += Number(res.value.data().count) || 0;
      }
    });
    return Math.max(0, total);
  }

  /**
   * One canonical message collection for every conversation.
   *
   * Supergroups used to write `messages_YYYY_MM` shards. A Firestore composite
   * index is bound to a collection *id*, so the next month's shard could never
   * be indexed — from the first new month on, every supergroup read failed with
   * "The query requires an index" (N634). Shard documents are folded back into
   * `messages` by `functions/messaging.js#migrateMessageShards`; the rules still
   * accept the legacy shard names so the migration can read them.
   */
  _getMessageSubcollectionPath(conversationId) {
    return `conversations/${conversationId}/messages`;
  }

  _buildMessageQuery(messagesRef, take, startAfterDate, threadId) {
    let q = this.fs.query(
      messagesRef,
      this.fs.where('isDeleted', '==', false),
      this.fs.orderBy('createdAt', 'desc'),
      this.fs.limit(take)
    );
    if (startAfterDate) {
      // Inclusive: several messages can share the boundary millisecond, and an
      // exclusive `startAfter(ts)` dropped every one of them. The result is
      // deduped by id, so re-reading the boundary document is safe.
      q = this.fs.query(q, this.fs.startAt(this.fs.Timestamp.fromDate(startAfterDate)));
    }
    if (threadId) q = this.fs.query(q, this.fs.where('threadId', '==', threadId));
    return q;
  }

  /**
   * Read up to `limit` messages, newest first — one bounded, cursor-paged query
   * on the canonical `messages` collection (see `_getMessageSubcollectionPath`).
   */
  async _fetchMessagesFromShards(conversationId, conversation, { limit, startAfterDate, threadId }) {
    const path = `conversations/${conversationId}/messages`;
    const ref = this.fs.collection(this.firestore, ...path.split('/'));
    const runSingleFieldFallback = async () => {
      const fallbackWindow = Math.min(Math.max((limit + 1) * 3, 60), 200);
      let fallbackQ = this.fs.query(
        ref,
        this.fs.orderBy('createdAt', 'desc'),
        this.fs.limit(fallbackWindow)
      );
      if (startAfterDate) {
        fallbackQ = this.fs.query(
          fallbackQ,
          this.fs.startAt(this.fs.Timestamp.fromDate(startAfterDate)),
          this.fs.limit(fallbackWindow)
        );
      }
      const fallbackSnap = await this.fs.getDocs(fallbackQ);
      const targetThreadId = threadId || null;
      const filtered = fallbackSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((m) => !m.isDeleted && (targetThreadId ? m.threadId === targetThreadId : !m.threadId));
      return {
        messages: filtered.slice(0, limit),
        hasMore: filtered.length > limit || fallbackSnap.docs.length === fallbackWindow,
      };
    };

    if (this._useSimpleShardsQuery) {
      return runSingleFieldFallback();
    }

    // The page size is applied at this call site (not only inside the helper)
    // so the bounded-read contract is visible to the cost analyzer.
    const pageQuery = this.fs.query(
      this._buildMessageQuery(ref, limit + 1, startAfterDate, threadId),
      this.fs.limit(limit + 1)
    );
    try {
      const snapshot = await this.fs.getDocs(pageQuery);
      const rawMessages = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      // The main thread query deliberately carries no `threadId == null`
      // filter: legacy messages predate the field and Firestore equality does
      // not match a missing field. Drop reply rows here so they cannot leak into
      // the main list; a thread view (`threadId` set) keeps only its replies.
      const messages = (threadId ? rawMessages : rawMessages.filter((m) => !m.threadId)).slice(0, limit);
      return { messages, hasMore: rawMessages.length > limit };
    } catch (indexErr) {
      const msg = String(indexErr?.message || '').toLowerCase();
      const code = String(indexErr?.code || '').toLowerCase();
      if (!code.includes('failed-precondition') && !msg.includes('index')) {
        throw indexErr;
      }
      this._useSimpleShardsQuery = true;
      this._writeSparkFallbackHint('msg_shards');
      logger.warn('[messagesService] _fetchMessagesFromShards falling back to single-field createdAt query', {
        conversationId,
        error: indexErr?.message,
      });
      return runSingleFieldFallback();
    }
  }

  async _shouldSendPushNotification(userId) {
    const cacheKey = `push_${userId}`;
    const cached = this.notificationSettingsCache.get(cacheKey);
    if (typeof cached === 'boolean') return cached;

    const settings = await this.getUserPrivacySettings(userId);
    const enabled = settings.pushEnabled !== false;
    this.notificationSettingsCache.set(cacheKey, enabled);
    return enabled;
  }

  _invalidateConversationMessagesCache(conversationId) {
    const keys = this.messageKeysByConversation.get(conversationId);
    if (keys) {
      keys.forEach(key => this.messagesCache.delete(key));
      keys.clear();
    }
  }

  _invalidateUserConversationsCache(userId) {
    const keys = this.messageKeysByConversation.get('user_convs');
    if (keys) {
      keys.forEach(key => {
        if (key.includes(`_${userId}_`)) {
          this.messagesCache.delete(key);
          keys.delete(key);
        }
      });
    }
    cacheManager.invalidateUser(userId);
  }

  async _getImageDimensions(file) {
    return new Promise((resolve) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve({ width: img.width, height: img.height });
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
      };
      img.src = objectUrl;
    });
  }

  async _getVideoDuration(file) {
    return new Promise((resolve) => {
      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.onloadedmetadata = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(video.duration);
      };
      video.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
      };
      video.src = objectUrl;
    });
  }

  async _injectConversationListAds(conversations, userId, _options) {
    if (!conversations.length) return conversations;
    if (Number(this._emptyConversationAdUntil) > Date.now()) return conversations;
    const { getMonetizationService } = await import('./monetizationService.js');
    const monetization = getMonetizationService();
    const interval = Math.max(1, Number(MESSAGING_CONFIG.MONETIZATION.CONVERSATION_LIST_AD_INTERVAL) || 5);

    const slots = [];
    for (let index = interval; index <= conversations.length; index += interval) {
      slots.push({
        afterIndex: index,
        // Preserve the insertion position semantics when earlier ad slots fill.
        resultPosition: index + slots.length,
      });
    }
    if (!slots.length) return conversations;

    // Resolve only two sponsored slots at a time. The page is bounded, so this
    // avoids sequential network latency without creating an unbounded burst.
    const ads = new Array(slots.length);
    let nextSlot = 0;
    const resolveWorker = async () => {
      while (nextSlot < slots.length) {
        const slotIndex = nextSlot++;
        ads[slotIndex] = await this._fetchConversationListAd(
          monetization,
          userId,
          slots[slotIndex].resultPosition,
        );
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(2, slots.length) }, () => resolveWorker()),
    );
    if (ads.every((ad) => !ad)) {
      this._emptyConversationAdUntil = Date.now() + CONVERSATION_LIST_AD_EMPTY_COOLDOWN_MS;
    } else {
      this._emptyConversationAdUntil = 0;
    }

    const adByAfterIndex = new Map(
      slots.map((slot, index) => [slot.afterIndex, ads[index]]),
    );
    const result = [];
    conversations.forEach((conversation, index) => {
      result.push(conversation);
      const ad = adByAfterIndex.get(index + 1);
      if (ad) result.push(ad);
    });
    return result;
  }

  async _fetchConversationListAd(monetization, userId, position) {
    try {
      let campaignAd = null;
      try {
        const { selectAdForPlacement } = await import('./adDecisionEngine.js');
        campaignAd = await selectAdForPlacement({
          placement: 'messages',
          userId,
          position,
          limit: 3,
          allowLegacyFallback: false,
        });
      } catch (error) { logIgnored('src/services/messagesService.js:5609')(error); /* fall back to monetizationService */ }

      if (campaignAd) {
        const adName = campaignAd.title || campaignAd.headline || campaignAd.advertiserName || 'Sponsored';
        const thumb = campaignAd.mediaUrl || campaignAd.thumbnailUrl || campaignAd.imageUrl || null;
        return {
          id: `ad_${campaignAd.id}`,
          type: 'ad',
          adType: campaignAd.mediaType || campaignAd.promotionKind || 'sponsored',
          name: adName,
          photoURL: thumb,
          ctaText: campaignAd.ctaText || campaignAd.ctaLabel || 'Learn more',
          clickUrl: campaignAd.clickUrl || campaignAd.destinationUrl || null,
          lastMessage: {
            text: campaignAd.description || campaignAd.body || campaignAd.advertiserName || 'Promoted campaign',
            senderId: 'system',
            timestamp: new Date().toISOString(),
          },
          unreadCounts: { [userId]: 0 },
          participantDetails: [{
            displayName: campaignAd.advertiserName || adName,
            photoURL: thumb,
          }],
          isAd: true,
          _adData: {
            adId: campaignAd.id,
            campaignId: campaignAd.campaignId || campaignAd.id,
            advertiserId: campaignAd.advertiserId || null,
            placement: 'messages',
            isCampaignAd: Boolean(campaignAd.campaignId),
            clickUrl: campaignAd.clickUrl || campaignAd.destinationUrl || null,
            ctaText: campaignAd.ctaText || campaignAd.ctaLabel || 'Learn more',
          },
          createdAt: new Date().toISOString(),
          lastActivity: new Date().toISOString(),
        };
      }

      const ad = await monetization.getAd('conversation_list', userId, { position });
      if (!ad) return null;
      const adName = ad.advertiserName || ad.advertiser || ad.advertiserId || ad.title || 'Sponsored';
      const thumb = ad.media?.url || ad.imageUrl || ad.image || ad.mediaUrl || null;
      const clickUrl = ad.clickUrl || ad.targetUrl || null;
      return {
        id: `ad_${ad.id}`,
        type: 'ad',
        adType: ad.type || 'sponsored',
        name: ad.title || adName,
        photoURL: thumb,
        ctaText: ad.ctaText || 'Learn more',
        clickUrl,
        lastMessage: {
          text: ad.description || ad.content || ad.title || '',
          senderId: 'system',
          timestamp: new Date().toISOString(),
        },
        unreadCounts: { [userId]: 0 },
        participantDetails: [{
          displayName: adName,
          photoURL: thumb,
        }],
        isAd: true,
        _adData: {
          adId: ad.id,
          campaignId: ad.campaignId || ad.id,
          advertiserId: ad.advertiserId || null,
          placement: 'conversation_list',
          clickUrl,
          ctaText: ad.ctaText || 'Learn more',
        },
        createdAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
      };
    } catch (err) {
      logger.warn('[messagesService] conversation-list ad unavailable', err);
      return null;
    }
  }

  getStats() {
    return {
      cache: {
        conversations: this.conversationsCache.size,
        messagesCache: this.messagesCache.size,
        profiles: this.profileCache.size,
        blockCache: this.blockCache.size,
        hits: this.metrics.cacheHits,
        misses: this.metrics.cacheMisses,
        hitRate: this.metrics.cacheHits / (this.metrics.cacheHits + this.metrics.cacheMisses) || 0,
        dedupeMemoryHits: this.metrics.dedupeMemoryHits,
      },
      listeners: {
        rtdb: this.rtdbListeners.size,
        firestore: this.firestoreListeners.size,
        activeStreams: this.activeStreamUnsubs?.size || 0,
      },
      inflightRequests: this._inflightRequests?.size || 0,
      metrics: { ...this.metrics },
      initialized: this.initialized,
      activeUserId: this.activeUserId,
    };
  }

  clearCache() {
    this.conversationsCache.clear();
    this.messagesCache.clear();
    this.profileCache.clear();
    this.blockCache.clear();
    this.notificationSettingsCache.clear();
    this.dedupeMemoryCache.clear();
    this.messageKeysByConversation.clear();
    this.lastDeliveredWriteAt?.clear();
    this.lastTypingWriteAt?.clear();
    this.typingChannelCache?.clear();
    this.unreadCountCache?.clear();
    this._totalUnreadCache?.clear();
    this._inflightTotalUnread?.clear();
    this.unlockedPrivateKeys?.clear();
    this._inflightRequests?.clear();
  }

  resetSession() {
    if (this.activeStreamUnsubs) {
      Array.from(this.activeStreamUnsubs).forEach((unsub) => {
        try { unsub?.(); } catch (error) { logIgnored('src/services/messagesService.js:5730')(error); /* noop */ }
      });
      this.activeStreamUnsubs.clear();
    }
    this.rtdbListeners.forEach((unsub) => {
      try { unsub?.(); } catch (error) { logIgnored('src/services/messagesService.js:5735')(error); /* noop */ }
    });
    this.rtdbListeners.clear();
    this.firestoreListeners.forEach((unsub) => {
      try { unsub?.(); } catch (error) { logIgnored('src/services/messagesService.js:5739')(error); /* noop */ }
    });
    this.firestoreListeners.clear();
    this.typingTimers.forEach((timer) => clearTimeout(timer));
    this.typingTimers.clear();
    this.clearCache();
    this.activeUserId = null;
    this.initialized = false;
    this.initPromise = null;
  }

  destroy() {
    this.resetSession();
  }
}

//  SINGLETON EXPORT
let instance = null;
function getMessagingService() {
  if (!instance) instance = new UltimateMessagingService();
  return instance;
}

const messagingService = {
  initialize: () => getMessagingService().ensureInitialized(),
  ensureInitialized: () => getMessagingService().ensureInitialized(),
  sendTypingIndicator: (cid, uid, typing) => getMessagingService().sendTypingIndicator(cid, uid, typing),
  subscribeToTyping: (cid, uid, cb) => getMessagingService().subscribeToTyping(cid, uid, cb),
  createConversation: (participants, opts) => getMessagingService().createConversation(participants, opts),
  startDirectConversation: (recipientId, senderId) => getMessagingService().startDirectConversation(recipientId, senderId),
  getConversation: (cid, opts) => getMessagingService().getConversation(cid, opts),
  getUserConversations: (uid, opts) => getMessagingService().getUserConversations(uid, opts),
  subscribeToUserConversations: (uid, cb, opts) => getMessagingService().subscribeToUserConversations(uid, cb, opts),
  sendMessage: (cid, data, opts) => getMessagingService().sendMessage(cid, data, opts),
  getMessages: (cid, opts) => getMessagingService().getMessages(cid, opts),
  loadMessageReactions: (cid, msgs) => getMessagingService().loadMessageReactions(cid, msgs),
  loadMessagePollVotes: (cid, msgs) => getMessagingService().loadMessagePollVotes(cid, msgs),
  voteMessagePoll: (cid, mid, uid, optionIndices) => getMessagingService().voteMessagePoll(cid, mid, uid, optionIndices),
  closeMessagePoll: (cid, mid, uid) => getMessagingService().closeMessagePoll(cid, mid, uid),
  decryptMessage: (msg, uid) => getMessagingService().decryptMessage(msg, uid),
  deleteMessage: (mid, cid, uid, everyone) => getMessagingService().deleteMessage(mid, cid, uid, everyone),
  editMessage: (mid, cid, uid, content) => getMessagingService().editMessage(mid, cid, uid, content),
  reactToMessage: (cid, mid, uid, reaction) => getMessagingService().reactToMessage(cid, mid, uid, reaction),
  replyToMessage: (cid, replyToId, uid, content, opts) => getMessagingService().replyToMessage(cid, replyToId, uid, content, opts),
  forwardMessage: (srcCid, mid, targetCid, uid, opts) => getMessagingService().forwardMessage(srcCid, mid, targetCid, uid, opts),
  markConversationAsRead: (cid, uid) => getMessagingService().markConversationAsRead(cid, uid),
  markAllConversationsAsRead: (uid, cids) => getMessagingService().markAllConversationsAsRead(uid, cids),
  markConversationDelivered: (cid, uid) => getMessagingService().markConversationDelivered(cid, uid),
  subscribeToConversation: (cid, uid, cb, opts) => getMessagingService().subscribeToConversation(cid, uid, cb, opts),
  getUserPrivacySettings: (uid) => getMessagingService().getUserPrivacySettings(uid),
  updatePrivacySettings: (uid, updates) => getMessagingService().updatePrivacySettings(uid, updates),
  blockUser: (blockerId, blockedId) => getMessagingService().blockUser(blockerId, blockedId),
  unblockUser: (blockerId, blockedId) => getMessagingService().unblockUser(blockerId, blockedId),
  isBlocked: (userId, otherUserId) => getMessagingService().isBlocked(userId, otherUserId),
  getBlockedUsers: (uid) => getMessagingService().getBlockedUsers(uid),
  checkMessagePermission: (senderId, recipientId) => getMessagingService().checkMessagePermission(senderId, recipientId),
  sendFriendRequest: (fromId, toId) => getMessagingService().sendFriendRequest(fromId, toId),
  acceptFriendRequest: (requestIdOrUserId, userIdOrRequesterId) => getMessagingService().acceptFriendRequest(requestIdOrUserId, userIdOrRequesterId),
  rejectFriendRequest: (requestIdOrUserId, userIdOrRequesterId) => getMessagingService().rejectFriendRequest(requestIdOrUserId, userIdOrRequesterId),
  removeFriend: (userId, friendId) => getMessagingService().removeFriend(userId, friendId),
  addParticipants: (cid, uids, admin) => getMessagingService().addParticipants(cid, uids, admin),
  removeParticipants: (cid, uids, admin) => getMessagingService().removeParticipants(cid, uids, admin),
  updateGroupInfo: (cid, updates, admin) => getMessagingService().updateGroupInfo(cid, updates, admin),
  createGroupConversation: (payload) => getMessagingService().createGroupConversation(payload),
  manageGroupMember: (payload) => getMessagingService().manageGroupMember(payload),
  updateGroupSettings: (cid, payload) => getMessagingService().updateGroupSettings(cid, payload),
  respondGroupJoinRequest: (cid, reqUid, decision) => getMessagingService().respondGroupJoinRequest(cid, reqUid, decision),
  setUserRole: (cid, targetUid, role, admin) => getMessagingService().setUserRole(cid, targetUid, role, admin),
  addModerator: (cid, uid, admin) => getMessagingService().addModerator(cid, uid, admin),
  removeModerator: (cid, uid, admin) => getMessagingService().removeModerator(cid, uid, admin),
  transferAdmin: (cid, newAdmin, currentAdmin) => getMessagingService().transferAdmin(cid, newAdmin, currentAdmin),
  muteMember: (cid, targetUid, byUid) => getMessagingService().muteMember(cid, targetUid, byUid),
  unmuteMember: (cid, targetUid, byUid) => getMessagingService().unmuteMember(cid, targetUid, byUid),
  muteConversation: (cid, uid) => getMessagingService().muteConversation(cid, uid),
  unmuteConversation: (cid, uid) => getMessagingService().unmuteConversation(cid, uid),
  archiveConversation: (cid, uid) => getMessagingService().archiveConversation(cid, uid),
  unarchiveConversation: (cid, uid) => getMessagingService().unarchiveConversation(cid, uid),
  pinConversation: (cid, uid) => getMessagingService().pinConversation(cid, uid),
  unpinConversation: (cid, uid) => getMessagingService().unpinConversation(cid, uid),
  hideConversation: (cid, uid) => getMessagingService().hideConversation(cid, uid),
  unhideConversation: (cid, uid) => getMessagingService().unhideConversation(cid, uid),
  clearConversationHistory: (cid, uid) => getMessagingService().clearConversationHistory(cid, uid),
  deleteConversation: (cid, uid) => getMessagingService().deleteConversation(cid, uid),
  exportConversationText: (cid, uid, opts) => getMessagingService().exportConversationText(cid, uid, opts),
  getQueuedMessages: (cid, uid) => {
    const svc = getMessagingService();
    const owner = uid || svc.auth?.currentUser?.uid;
    return svc.offlineQueue ? svc.offlineQueue.getQueuedForConversation(cid, owner) : Promise.resolve([]);
  },
  cancelQueuedMessage: (idOrKey, uid) => {
    const svc = getMessagingService();
    const owner = uid || svc.auth?.currentUser?.uid;
    return svc.offlineQueue ? svc.offlineQueue.cancelQueued(idOrKey, owner) : Promise.resolve(false);
  },
  onOfflineQueueStatus: (cb) => {
    const svc = getMessagingService();
    return svc.offlineQueue ? svc.offlineQueue.onStatus(cb) : () => {};
  },
  leaveGroup: (cid, uid) => getMessagingService().leaveGroup(cid, uid),
  requestToJoinGroup: (cid, uid) => getMessagingService().requestToJoinGroup(cid, uid),
  approveJoinRequest: (cid, reqUid, admin) => getMessagingService().approveJoinRequest(cid, reqUid, admin),
  rejectJoinRequest: (cid, reqUid, admin) => getMessagingService().rejectJoinRequest(cid, reqUid, admin),
  createInviteLink: (cid, admin, opts) => getMessagingService().createInviteLink(cid, admin, opts),
  revokeInviteLink: (inviteId, admin) => getMessagingService().revokeInviteLink(inviteId, admin),
  listInviteLinks: (cid, admin) => getMessagingService().listInviteLinks(cid, admin),
  joinGroupViaInvite: (inviteId, userId) => getMessagingService().joinGroupViaInvite(inviteId, userId),
  sendMessageGift: (payload) => getMessagingService().sendMessageGift(payload),
  reportGroup: (cid, reason, details) => getMessagingService().reportGroup(cid, reason, details),
  pinMessage: (cid, mid, uid) => getMessagingService().pinMessage(cid, mid, uid),
  unpinMessage: (cid, mid, uid) => getMessagingService().unpinMessage(cid, mid, uid),
  getPinnedMessages: (cid) => getMessagingService().getPinnedMessages(cid),
  markMessageAsRead: (mid, cid, uid) => getMessagingService().markMessageAsRead(mid, cid, uid),
  markMessageAsDelivered: (mid, cid, uid) => getMessagingService().markMessageAsDelivered(mid, cid, uid),
  setConversationReadReceipts: (cid, uid, disable) => getMessagingService().setConversationReadReceipts(cid, uid, disable),
  setConversationDisappearingTimer: (cid, uid, seconds) => getMessagingService().setConversationDisappearingTimer(cid, uid, seconds),
  getGroupStats: (cid) => getMessagingService().getGroupStats(cid),
  searchMessagesAlgolia: (cid, query, opts) => getMessagingService().searchMessagesAlgolia(cid, query, opts),
  searchMessagesInConversation: (cid, query, uid, opts) => getMessagingService().searchMessagesInConversation(cid, query, uid, opts),
  sendMessageRequest: (rid, sid) => getMessagingService().sendMessageRequest(rid, sid),
  getMessageRequests: (uid, opts) => getMessagingService().getMessageRequests(uid, opts),
  respondToMessageRequest: (rid, uid, accept) => getMessagingService().respondToMessageRequest(rid, uid, accept),
  saveMessage: (cid, mid, uid) => getMessagingService().saveMessage(cid, mid, uid),
  unsaveMessage: (mid, uid) => getMessagingService().unsaveMessage(mid, uid),
  isMessageSaved: (mid, uid) => getMessagingService().isMessageSaved(mid, uid),
  getSavedMessages: (uid, opts) => getMessagingService().getSavedMessages(uid, opts),
  generateInviteQRCode: (inviteId, admin) => getMessagingService().generateInviteQRCode(inviteId, admin),
  generateUserKeys: (uid, password) => getMessagingService().generateUserKeys(uid, password),
  unlockPrivateKey: (uid, password) => getMessagingService().unlockPrivateKey(uid, password),
  lockPrivateKey: (uid) => getMessagingService().lockPrivateKey(uid),
  getUserPublicKey: (uid) => getMessagingService().getUserPublicKey(uid),
  viewOnceMessage: (mid, cid, uid, opts) => getMessagingService().viewOnceMessage(mid, cid, uid, opts),
  scheduleMessage: (cid, data, opts) => getMessagingService()._scheduleMessage(cid, data, opts),
  getScheduledMessages: (cid, uid) => getMessagingService().getScheduledMessages(cid, uid),
  sendScheduledMessageNow: (schedId) => getMessagingService().sendScheduledMessageNow(schedId),
  cancelScheduledMessage: (schedId) => getMessagingService().cancelScheduledMessage(schedId),
  saveDraft: (cid, uid, content) => getMessagingService().saveDraft(cid, uid, content),
  getDraft: (cid, uid) => getMessagingService().getDraft(cid, uid),
  deleteDraft: (cid, uid) => getMessagingService().deleteDraft(cid, uid),
  searchStickers: (query) => getMessagingService().searchStickers(query),
  searchGifs: (query) => getMessagingService().searchGifs(query),
  uploadMessageMedia: (mid, file, uid, opts, conversationId) => getMessagingService()._uploadMessageMedia(mid, file, uid, opts, conversationId),
  reportMessage: (mid, cid, uid, reason, details) => getMessagingService().reportMessage(mid, cid, uid, reason, details),
  getConversationMedia: (cid, opts) => getMessagingService().getConversationMedia(cid, opts),
  getConversationSharedItems: (cid, opts) => getMessagingService().getConversationSharedItems(cid, opts),
  resolveSharedContentItem: (sharedContent) => getMessagingService().resolveSharedContentItem(sharedContent),
  getMessageHistory: (cid, mid) => getMessagingService().getMessageHistory(cid, mid),
  registerPushToken: (uid, token) => getMessagingService().registerPushToken(uid, token),
  getUnreadCount: (userId, conversationId) => getMessagingService().getUnreadCount(userId, conversationId),
  getTotalUnreadCount: (userId) => getMessagingService().getTotalUnreadCount(userId),
  getService: getMessagingService,
  getStats: () => getMessagingService().getStats(),
  clearCache: () => getMessagingService().clearCache(),
  resetSession: () => getMessagingService().resetSession(),
  destroy: () => getMessagingService().destroy(),
  purgeQueueForOwner: (uid) => {
    const svc = getMessagingService();
    return svc.offlineQueue ? svc.offlineQueue.purgeOwner(uid) : 0;
  },
  CONFIG: MESSAGING_CONFIG,
  MESSAGE_TYPES: MESSAGING_CONFIG.MESSAGE_TYPES,
  REACTION_TYPES: MESSAGING_CONFIG.REACTION_TYPES,
};

const messagesService = messagingService;
const getMessagesService = getMessagingService;

export default messagingService;
export { messagingService, messagesService, getMessagingService, getMessagesService, MESSAGING_CONFIG };