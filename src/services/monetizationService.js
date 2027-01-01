// src/services/monetizationService.js

import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { countersManager } from '../utils/CountersManager.js';
import { getFirestoreInstance, auth } from '../firebase/firebase.js';
import { collection, doc, getDoc, getDocs, query, where, orderBy, limit as firestoreLimit, addDoc, serverTimestamp } from "firebase/firestore";
import { getRemoteConfig, getValue, fetchAndActivate, setLogLevel } from 'firebase/remote-config';
import { openDB } from 'idb';
import { svcLogger } from './ServiceKit.js';
import { PRIVATE_PROFILE_COLLECTION } from '../config/profileContracts.js';
import { unknownNumber } from '../lib/unknownNumber.js';
// Canonical level curve (single source of truth). The previous local copy had
// already drifted from levelConfig.cjs (it stopped at level 15 with a
// different curve), so progression here now reads the shared table.
import { LEVELS as CANONICAL_LEVELS, GIFT_CATALOG, getLevelInfo, MAX_ADS_PER_USER_PER_DAY, resolveSubscriptionEntitlement } from "../shared/levelConfig.cjs";

const log = svcLogger('monetizationService');

const hasDocument = typeof document !== 'undefined';
const hasWindow = typeof window !== 'undefined';
const hasPerformance = typeof performance !== 'undefined' && typeof window !== 'undefined' && 'performance' in window ? !!window.performance.now : false;

function secureRandom() {
  if (typeof window !== 'undefined' && window.crypto) {
    const array = new Uint32Array(1);
    window.crypto.getRandomValues(array);
    return array[0] / 4294967296;
  }
  return Math.random();
}

function generateIdempotencyKey() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  const perf = hasPerformance ? window.performance.now() : 0;
  return `${Date.now()}-${secureRandom().toString(36).slice(2)}-${perf}`;
}

const DEFAULT_CONFIG = {
  LEVELS: CANONICAL_LEVELS,
  GIFTS: GIFT_CATALOG.map((g) => ({ type: g.type, value: g.coins })),
  AD_PLACEMENTS: ['home', 'videos', 'stories', 'messages', 'notifications', 'profile', 'feed', 'conversation_list', 'search'],
  MAX_ADS_PER_USER_PER_DAY: MAX_ADS_PER_USER_PER_DAY,
  AD_CACHE_TTL: 300, // seconds
  POSITION_THRESHOLDS: {
    KING: 1000000,
    QUEEN: 1000000,
    PRINCE: 500000,
    PRINCESS: 500000,
    DUKE: 250000,
    DUCHESS: 250000,
    LORD: 100000,
    LADY: 100000,
    RICH: 50000,
    WEALTHY: 10000,
  },
  POPULARITY_THRESHOLDS: {
    LEGEND: 1000000,
    ICON: 500000,
    SUPERSTAR: 100000,
    STAR: 50000,
    RISING: 10000,
  },
  REMOTE_CONFIG_MIN_FETCH_INTERVAL_MS: 3600000,
};

function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch (e) {
    return fallback;
  }
}

function sanitizeCallableMetadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'function' || v === undefined) continue;
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else if (typeof v === 'object') {
      try {
        out[k] = JSON.parse(JSON.stringify(v));
      } catch (error) { logIgnored('src/services/monetizationService.js:85')(error);
        // skip non-serializable nested values
      }
    }
  }
  return out;
}

function withBoundedTimeout(promise, ms, label = 'operation') {
  let timerId;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timerId = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => {
    if (timerId) clearTimeout(timerId);
  });
}

let cachedConfig = null;
let configPromise = null;
async function getMonetizationConfig(forceRefresh = false) {
  if (!forceRefresh && cachedConfig) return cachedConfig;
  if (configPromise && !forceRefresh) return configPromise;

  configPromise = (async () => {
    try {
      const remoteConfig = getRemoteConfig();
      remoteConfig.settings = {
        minimumFetchIntervalMillis: DEFAULT_CONFIG.REMOTE_CONFIG_MIN_FETCH_INTERVAL_MS,
      };
      if (process.env.NODE_ENV === 'production') {
        setLogLevel(remoteConfig, 'error');
      }
      await withBoundedTimeout(fetchAndActivate(remoteConfig), 2000, 'fetchAndActivate');
      const levelsStr = getValue(remoteConfig, 'monetization_levels').asString();
      const positionsStr = getValue(remoteConfig, 'position_thresholds').asString();
      const popularityStr = getValue(remoteConfig, 'popularity_thresholds').asString();

      const levels = safeJsonParse(levelsStr, null);
      const positionThresholds = safeJsonParse(positionsStr, null);
      const popularityThresholds = safeJsonParse(popularityStr, null);

      const db = await getFirestoreInstance();
      const configDoc = await withBoundedTimeout(getDoc(doc(db, 'config', 'monetization')), 2000, 'monetization config doc');
      let finalConfig = { ...DEFAULT_CONFIG };
      if (configDoc.exists()) {
        finalConfig = { ...finalConfig, ...configDoc.data() };
      }
      if (levels) finalConfig.LEVELS = levels;
      if (positionThresholds) finalConfig.POSITION_THRESHOLDS = positionThresholds;
      if (popularityThresholds) finalConfig.POPULARITY_THRESHOLDS = popularityThresholds;
      // Subscription tiers and ad rewards are NOT overlaid here: they are
      // single-sourced from src/shared/levelConfig.cjs, which the server also
      // reads. A remote-config override would let the client show prices/grants
      // that disagree with what the server actually charges and credits.
      cachedConfig = finalConfig;
      return finalConfig;
    } catch (e) {
      cachedConfig = DEFAULT_CONFIG;
      return DEFAULT_CONFIG;
    } finally {
      configPromise = null;
    }
  })();
  return configPromise;
}

const NON_RETRYABLE_CODES = new Set([
  'permission-denied',
  'functions/permission-denied',
  'unauthenticated',
  'functions/unauthenticated',
  'invalid-argument',
  'functions/invalid-argument',
  'failed-precondition',
  'functions/failed-precondition',
  'not-found',
  'functions/not-found',
  'already-exists',
  'functions/already-exists',
  'unimplemented',
  'functions/unimplemented',
]);

function isNonRetryableError(err) {
  if (!err) return false;
  if (err.nonRetryable === true) return true;
  const code = String(err.code || '').toLowerCase();
  if (NON_RETRYABLE_CODES.has(code)) return true;
  const status = Number(err.status || err.httpStatus || 0);
  return status >= 400 && status < 500 && status !== 429;
}

async function retryOperation(fn, maxRetries = 3, baseDelay = 1000) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (isNonRetryableError(err) || attempt === maxRetries) break;
      const delay = baseDelay * Math.pow(2, attempt - 1) + secureRandom() * 200;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

const MONETIZATION_QUEUE_DB = 'monetization_offline';

function openMonetizationDb() {
  return openDB(MONETIZATION_QUEUE_DB, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('queue')) {
        db.createObjectStore('queue', { autoIncrement: true });
      }
    },
  });
}

/**
 * Drop every queued financial op owned by `uid` from the device-local queue.
 * Module-level so it can run on sign-out even when `monetizationService` was
 * never initialized this session (in which case its instance queue is null but
 * the IndexedDB store may still hold a previous session's ops).
 */
export async function purgeMonetizationQueueForOwner(uid) {
  if (!uid || typeof indexedDB === 'undefined') return 0;
  try {
    const db = await openMonetizationDb();
    const tx = db.transaction('queue', 'readwrite');
    const store = tx.objectStore('queue');
    const [items, keys] = await Promise.all([store.getAll(), store.getAllKeys()]);
    let removed = 0;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].ownerUid === uid) {
        await store.delete(keys[i]);
        removed += 1;
      }
    }
    await tx.done;
    return removed;
  } catch (e) {
    log.warn('monetization offline queue purge failed', { error: e?.message });
    return 0;
  }
}

class OfflineMonetizationQueue {
  constructor(service) {
    this.service = service; // store reference to service for sync
    this.dbPromise = openMonetizationDb();
    this.isSyncing = false;
    this._boundSync = this.sync.bind(this);

    if (hasDocument) {
      document.addEventListener('visibilitychange', this._boundSync);
    }
    if (hasWindow) {
      window.addEventListener('online', this._boundSync);
    }
  }

  async add(operation, params) {
    // The owner is resolved once and stored on the IndexedDB record so a later
    // drain can prove which account queued the op. `params` (packageId /
    // paymentMethodId / placement / adId) never carries the owner, so it must
    // come from the live session.
    const ownerUid = auth?.currentUser?.uid || params?.userId || null;
    const db = await this.dbPromise;
    await db.add('queue', { operation, params, ownerUid, timestamp: Date.now() });
    // Also write to Firestore outbox (backup). firestore.rules authorises the
    // create on `userId == uid()`, so the owner must come from the live session
    // — `params` (packageId/paymentMethodId/placement/…) never carries it, and a
    // null userId would be silently denied.
    if (ownerUid && this.service && this.service.db) {
      try {
        await addDoc(collection(this.service.db, 'monetization_outbox'), {
          operation,
          params,
          createdAt: serverTimestamp(),
          status: 'pending',
          userId: ownerUid,
        });
      } catch (e) {
        // The local IndexedDB copy still holds the op, so a failed Firestore
        // backup is not fatal — but log it so a persistent rules/offline failure
        // is visible rather than silently losing the durable backup.
        log.warn('monetization_outbox backup write failed', { operation, error: e?.message });
      }
    }
    this.sync();
  }

  async getAll() {
    const db = await this.dbPromise;
    const tx = db.transaction('queue', 'readonly');
    const store = tx.objectStore('queue');
    const [items, keys] = await Promise.all([store.getAll(), store.getAllKeys()]);
    return items.map((item, index) => ({
      id: keys[index],
      ...item,
    }));
  }

  async delete(id) {
    const db = await this.dbPromise;
    await db.delete('queue', id);
  }

  async sync() {
    if (!this.service || !this.service.initialized || this.isSyncing) return;
    this.isSyncing = true;
    try {
      // Only replay ops owned by the live session. A queued purchase/ad reward
      // belongs to the account that created it; replaying it under a different
      // signed-in account would charge/mint coins for the wrong user. Ops with
      // no recorded owner (queued before this field existed) are skipped rather
      // than guessed — the Firestore outbox copy remains for manual recovery.
      const sessionUid = auth?.currentUser?.uid || null;
      const queue = await this.getAll();
      for (const item of queue) {
        if (!sessionUid || item.ownerUid !== sessionUid) continue;
        try {
          if (item.operation === 'watchAd') {
            await this.service.watchAd(item.params.placement, item.params.adId, item.params.watchDurationSeconds, {}, item.params.idempotencyKey);
          } else if (item.operation === 'purchaseCoins') {
            await this.service.purchaseCoins(item.params.packageId, item.params.paymentMethodId, {}, item.params.idempotencyKey);
          }
          await this.delete(item.id);
        } catch (err) {
          if (Date.now() - item.timestamp > 7 * 24 * 60 * 60 * 1000) {
            await this.delete(item.id);
          }
        }
      }
    } finally {
      this.isSyncing = false;
    }
  }

  /** Drop every queued op owned by `uid` (account switch / sign-out). */
  async purgeOwner(uid) {
    if (!uid) return 0;
    const db = await this.dbPromise;
    const queue = await this.getAll();
    const owned = queue.filter((item) => item.ownerUid === uid);
    for (const item of owned) await db.delete('queue', item.id);
    return owned.length;
  }

  destroy() {
    if (hasDocument) {
      document.removeEventListener('visibilitychange', this._boundSync);
    }
    if (hasWindow) {
      window.removeEventListener('online', this._boundSync);
    }
  }
}

class MonetizationService {
  constructor() {
    this.db = null;
    this.initialized = false;
    this._initPromise = null;
    this.adCache = new Map();
    this.adInflight = new Map();
    this._balanceCache = new Map();
    this._balanceInflight = new Map();
    this._levelCache = new Map();
    this._levelInflight = new Map();
    this._readCallableCooldownUntil = 0;
    this.config = DEFAULT_CONFIG;
    this.offlineQueue = null; // will be created after _ensureInitialized
    this.cleanupInterval = null;
    this.destroyed = false;
    this.stripe = null;
    this._stripePromise = null;

    // Cloud Functions references
    this.cfAddCoins = null;
    this.cfSpendCoins = null;
    this.cfTransferCoins = null;
    this.cfSendGift = null;
    this.cfSendVibeGift = null;
    this.cfBoostPost = null;
    this.cfRequestWithdrawal = null;
    this.cfRecordAdImpression = null;
    this.cfGetSponsoredSearchResult = null;
    this.cfGetAd = null;
    this.cfWatchAd = null;
    this.cfPurchaseCoins = null;
    this.cfGetSubscriptionStatus = null;
    this.cfCreateSubscription = null;
    this.cfCancelSubscription = null;
    this.cfGetPayoutSettings = null;
    this.cfCreatePayoutAccount = null;

    this._onProgressionEvent = (evt) => {
      const detail = evt?.detail;
      const uid = detail?.userId || auth?.currentUser?.uid || null;
      if (uid) {
        this._levelCache.delete(uid);
        if (detail?.leveledUp || (Number(detail?.coinReward) || 0) > 0) {
          this.invalidateBalanceCache(uid);
        }
      } else {
        this._levelCache.clear();
      }
    };
    if (hasWindow && typeof window.addEventListener === 'function') {
      window.addEventListener('arvdoul:xp_updated', this._onProgressionEvent);
      window.addEventListener('arvdoul:level_up', this._onProgressionEvent);
    }
  }

  async _ensureInitialized() {
    if (this.destroyed) throw new Error('MonetizationService has been destroyed');
    if (this.initialized) return this.db;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      this.db = await getFirestoreInstance();
      // Refresh config without ever stalling profile or balance callers beyond defaults.
      getMonetizationConfig()
        .then((cfg) => { if (cfg) this.config = cfg; })
        .catch(() => { this.config = DEFAULT_CONFIG; });

      // create offline queue with reference to this service
      this.offlineQueue = new OfflineMonetizationQueue(this);

      // Every callable goes through the canonical callableService. `cf` re-wraps
      // the data-returning helper in the `{ data }` envelope the call sites
      // below destructure.
      const { makeCallable, FUNCTIONS } = await import('./callableService.js');
      const cf = makeCallable;
      this.cfAddCoins = cf(FUNCTIONS.ADD_COINS);
      this.cfSpendCoins = cf(FUNCTIONS.SPEND_COINS);
      this.cfTransferCoins = cf(FUNCTIONS.TRANSFER_COINS);
      this.cfSendGift = cf(FUNCTIONS.SEND_GIFT);
      this.cfSendVibeGift = cf(FUNCTIONS.SEND_VIBE_GIFT);
      this.cfBoostPost = cf(FUNCTIONS.BOOST_POST);
      this.cfRequestWithdrawal = cf(FUNCTIONS.REQUEST_WITHDRAWAL);
      this.cfRecordAdImpression = cf(FUNCTIONS.RECORD_AD_IMPRESSION);
      this.cfGetSponsoredSearchResult = cf(FUNCTIONS.GET_SPONSORED_SEARCH_RESULT);
      this.cfGetAd = cf(FUNCTIONS.GET_AD);
      this.cfWatchAd = cf(FUNCTIONS.WATCH_AD);
      this.cfReportAd = cf(FUNCTIONS.REPORT_AD);
      this.cfPurchaseCoins = cf(FUNCTIONS.PURCHASE_COINS);
      this.cfConfirmCoinPurchaseIntent = cf(FUNCTIONS.CONFIRM_COIN_PURCHASE_INTENT);
      this.cfGetSubscriptionStatus = cf(FUNCTIONS.GET_SUBSCRIPTION_STATUS);
      this.cfCreateSubscription = cf(FUNCTIONS.CREATE_SUBSCRIPTION);
      this.cfChangeSubscriptionTier = cf(FUNCTIONS.CHANGE_SUBSCRIPTION_TIER);
      this.cfCancelSubscription = cf(FUNCTIONS.CANCEL_SUBSCRIPTION);
      this.cfGetPayoutSettings = cf(FUNCTIONS.GET_PAYOUT_SETTINGS);
      this.cfCreatePayoutAccount = cf(FUNCTIONS.CREATE_PAYOUT_ACCOUNT);

      // Initialize Stripe SDK asynchronously without blocking read-only wallet/profile paths
      const stripePublicKey = import.meta.env?.VITE_STRIPE_PUBLISHABLE_KEY;
      if (stripePublicKey) {
        this._stripePromise = import('@stripe/stripe-js/pure')
          .then(({ loadStripe }) => loadStripe(stripePublicKey))
          .then((stripe) => {
            this.stripe = stripe;
            log.info('Stripe successfully loaded with public key');
            return stripe;
          })
          .catch((err) => {
            log.error('Stripe load error', err);
            return null;
          });
      } else {
        // No publishable key configured: the SDK is not loaded and the card
        // flow reports "unavailable". Coin grants still go through the
        // server-verified `purchaseCoins` callable (no client-side minting).
        log.info('Stripe publishable key unconfigured; card checkout unavailable (server-verified purchase path still used).');
      }

      this.initialized = true;
      this.cleanupInterval = unrefTimer(setInterval(() => this._cleanupExpiredAds(), 5 * 60 * 1000));
      this.offlineQueue.sync();
      return this.db;
    })().finally(() => {
      this._initPromise = null;
    });

    return this._initPromise;
  }

  invalidateBalanceCache(userId) {
    if (!userId) {
      this._balanceCache.clear();
      this._levelCache.clear();
    } else {
      this._balanceCache.delete(userId);
      this._levelCache.delete(userId);
    }
    if (hasWindow) {
      window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', {
        detail: { userId: userId || null },
      }));
    }
  }

  async ensureInitialized() {
    return this._ensureInitialized();
  }

  async initialize() {
    return this._ensureInitialized();
  }

  _cleanupExpiredAds() {
    const now = Date.now();
    for (const [key, value] of this.adCache.entries()) {
      if (value.expires < now) {
        this.adCache.delete(key);
      }
    }
  }

  async _isActuallyOnline() {
    if (hasWindow && typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    return true;
  }

  // Returns a number when the balance is known, `null` when it could not be
  // read. Callers already gate on `typeof bal === 'number'`; the previous
  // `return 0` on failure told every screen the wallet was empty.
  //
  // The authoritative balance lives on `users_private/{uid}` (owner/admin
  // readable) — NOT the world-signed-in `users/{uid}` doc, which would leak any
  // balance to every signed-in user regardless of the owner's `economicStatus`
  // scope (N324). A cross-viewer read is denied by the rules and returns null.
  async getBalance(userId, { forceRefresh = false } = {}) {
    if (!userId) return null;
    if (!forceRefresh) {
      const cached = this._balanceCache.get(userId);
      if (cached && Date.now() - cached.at < 15_000) return cached.value;
      const inflight = this._balanceInflight.get(userId);
      if (inflight) return inflight;
    }

    const req = (async () => {
      await this._ensureInitialized();
      try {
        const privateRef = doc(this.db, PRIVATE_PROFILE_COLLECTION, userId);
        const privateSnap = await withBoundedTimeout(getDoc(privateRef), 3500, 'balance read');
        if (!privateSnap.exists()) return null;
        const coins = privateSnap.data().coins;
        const value = coins == null ? null : Number(coins);
        this._balanceCache.set(userId, { value, at: Date.now() });
        return value;
      } catch (e) {
        log.error('Failed to get balance:', e);
        return null;
      } finally {
        this._balanceInflight.delete(userId);
      }
    })();

    this._balanceInflight.set(userId, req);
    return req;
  }

  /**
   * Spendable balance: coins minus the amount locked by a pending withdrawal.
   * `getBalance` reports the total for display; a payout screen must use this
   * one, or it offers to withdraw coins the server will refuse.
   */
  async getAvailableBalance(userId) {
    if (!userId) return null;
    await this._ensureInitialized();
    try {
      const privateRef = doc(this.db, PRIVATE_PROFILE_COLLECTION, userId);
      const snap = await withBoundedTimeout(getDoc(privateRef), 3500, 'available balance read');
      if (!snap.exists()) return null;
      const data = snap.data();
      const coins = unknownNumber(data.coins);
      if (coins == null) return null;
      const locked = unknownNumber(data.lockedCoins) ?? 0;
      return Math.max(0, coins - locked);
    } catch (e) {
      log.error('Failed to get available balance:', e);
      return null;
    }
  }

  // Cursor-paginated: `cursor` is the ISO `createdAt` of the last row the
  // caller already holds. Ordering is by createdAt only (a server-side
  // timestamp), so the cursor is a stable, gap-free page boundary.
  async getTransactionHistory(userId, limitCount = 50, cursor = null) {
    if (!userId) return { items: [], nextCursor: null };
    await this._ensureInitialized();
    try {
      const pageSize = Math.max(1, Math.min(Number(limitCount) || 50, 200));
      const txRef = collection(this.db, 'coin_transactions');
      const clauses = [where('userId', '==', userId)];
      if (cursor) clauses.push(where('createdAt', '<', new Date(cursor)));
      clauses.push(orderBy('createdAt', 'desc'), firestoreLimit(pageSize));
      const snapshot = await getDocs(query(txRef, ...clauses));
      const items = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      const last = items[items.length - 1];
      const nextCursor =
        snapshot.docs.length === pageSize && last?.createdAt?.toDate
          ? last.createdAt.toDate().toISOString()
          : null;
      return { items, nextCursor };
    } catch (e) {
      log.error('Failed to get transaction history:', e);
      throw e;
    }
  }

  async getUserLevel(userId, { forceRefresh = false } = {}) {
    if (userId && !forceRefresh) {
      const cached = this._levelCache.get(userId);
      if (cached && Date.now() - cached.at < 15_000) return cached.value;
      const inflight = this._levelInflight.get(userId);
      if (inflight) return inflight;
    }

    const run = (async () => {
      try {
        await this._ensureInitialized();
        let experience = null;
        let hasStanding = false;
        let readSucceeded = false;
        if (userId) {
          try {
            const userRef = doc(this.db, 'users', userId);
            const userSnap = await withBoundedTimeout(getDoc(userRef), 3500, 'user level read');
            readSucceeded = true;
            if (userSnap.exists()) {
              const data = userSnap.data() || {};
              const rawXp = data.experience ?? data.xp;
              const parsedXp = Number(rawXp);
              hasStanding = data.level !== undefined || rawXp !== undefined;
              experience = Number.isFinite(parsedXp) && parsedXp >= 0 ? parsedXp : (hasStanding ? 0 : null);
            }
          } catch (e) {
            log.error('Failed to fetch user level info:', e);
          }
        }
        // Delegate to the canonical curve (src/shared/levelConfig.cjs). Absent or
        // unreadable standing stays null so callers never pair a stale level with 0 XP.
        if (!hasStanding || experience === null) {
          return {
            level: null,
            experience: null,
            nextLevelXP: null,
            xpToNextLevel: null,
            progress: null,
          };
        }
        const info = getLevelInfo(experience);
        const value = {
          level: info.level,
          experience,
          nextLevelXP: info.nextLevelXp,
          xpToNextLevel: info.xpToNext,
          progress: info.progress,
        };
        if (userId && readSucceeded) {
          this._levelCache.set(userId, { value, at: Date.now() });
        }
        return value;
      } finally {
        if (userId) this._levelInflight.delete(userId);
      }
    })();

    if (userId) this._levelInflight.set(userId, run);
    return run;
  }

  async getMonetizationStats(userId) {
    // No uid means nothing is known: a fabricated `balance: 0` / `level: 1`
    // would render as a measured empty account. Unknown stays null (N404).
    if (!userId) return { balance: null, level: null, totalTransactions: null };
    const [balance, levelInfo, history] = await Promise.all([
      this.getBalance(userId),
      this.getUserLevel(userId),
      this.getTransactionHistory(userId, 100).catch(() => ({ items: null })),
    ]);
    // A 100-row page is not a total. Only report a number when the history
    // read reached the end; otherwise the count is unknown.
    const totalTransactions = Array.isArray(history?.items)
      ? (history.nextCursor ? null : history.items.length)
      : null;
    return { balance, level: levelInfo, totalTransactions };
  }

  // GENDER‑AWARE ROYAL POSITIONS (safe config access)
  async getUserPosition(userId, gender = 'other') {
    await this._ensureInitialized();
    const balance = await this.getBalance(userId);
    // An unknown balance cannot be ranked; returning the lowest title would
    // fabricate a standing the ledger never confirmed.
    if (balance === null) return null;
    const thresholds = this.config.POSITION_THRESHOLDS;

    if (balance >= thresholds.KING) {
      if (gender === 'female') return { title: 'Queen', emoji: '👑', minCoins: thresholds.QUEEN, type: 'coin' };
      return { title: 'King', emoji: '👑', minCoins: thresholds.KING, type: 'coin' };
    }
    if (balance >= thresholds.PRINCE) {
      if (gender === 'female') return { title: 'Princess', emoji: '👸', minCoins: thresholds.PRINCESS, type: 'coin' };
      return { title: 'Prince', emoji: '🤴', minCoins: thresholds.PRINCE, type: 'coin' };
    }
    if (balance >= thresholds.DUKE) {
      if (gender === 'female') return { title: 'Duchess', emoji: '👒', minCoins: thresholds.DUCHESS, type: 'coin' };
      return { title: 'Duke', emoji: '🎩', minCoins: thresholds.DUKE, type: 'coin' };
    }
    if (balance >= thresholds.LORD) {
      if (gender === 'female') return { title: 'Lady', emoji: '💎', minCoins: thresholds.LADY, type: 'coin' };
      return { title: 'Lord', emoji: '🏰', minCoins: thresholds.LORD, type: 'coin' };
    }
    if (balance >= thresholds.RICH) return { title: 'Rich', emoji: '💰', minCoins: thresholds.RICH, type: 'coin' };
    if (balance >= thresholds.WEALTHY) return { title: 'Wealthy', emoji: '💵', minCoins: thresholds.WEALTHY, type: 'coin' };
    return { title: 'Commoner', emoji: '🪙', minCoins: 0, type: 'coin' };
  }

  async getUserPopularityPosition(userId) {
    await this._ensureInitialized();
    // `null` means the follower count could not be resolved; the lowest tier
    // ("Community Member") would be a fabricated standing.
    let followers = null;
    if (userId) {
      try {
        const userRef = doc(this.db, 'users', userId);
        const userSnap = await getDoc(userRef);
        if (userSnap.exists()) {
          const raw = userSnap.data().followerCount;
          // `followerCount` is a mirrored aggregate; the live value is the
          // sharded counter. Reading the raw field ranks a stale number.
          const live = await countersManager.get({
            docPath: `users/${userId}`,
            field: 'followerCount',
            fallback: raw,
          }).catch(() => raw);
          followers = live == null ? null : Number(live);
        }
      } catch (e) {
        log.error('Failed to get user popularity:', e);
      }
    }
    if (followers === null) return null;
    const thresholds = this.config.POPULARITY_THRESHOLDS;
    if (followers >= thresholds.LEGEND) return { title: 'Legend', emoji: '🏆', minFollowers: thresholds.LEGEND, type: 'popularity' };
    if (followers >= thresholds.ICON) return { title: 'Icon', emoji: '⭐', minFollowers: thresholds.ICON, type: 'popularity' };
    if (followers >= thresholds.SUPERSTAR) return { title: 'Superstar', emoji: '🌟', minFollowers: thresholds.SUPERSTAR, type: 'popularity' };
    if (followers >= thresholds.STAR) return { title: 'Star', emoji: '✨', minFollowers: thresholds.STAR, type: 'popularity' };
    if (followers >= thresholds.RISING) return { title: 'Rising Star', emoji: '🌱', minFollowers: thresholds.RISING, type: 'popularity' };
    return { title: 'Community Member', emoji: '👥', minFollowers: 0, type: 'popularity' };
  }

  getPositionTitle(coins) {
    if (!this.config) return 'Commoner';
    const thresholds = this.config.POSITION_THRESHOLDS;
    if (coins >= thresholds.KING) return 'King/Queen';
    if (coins >= thresholds.PRINCE) return 'Prince/Princess';
    if (coins >= thresholds.DUKE) return 'Duke/Duchess';
    if (coins >= thresholds.LORD) return 'Lord/Lady';
    if (coins >= thresholds.RICH) return 'Rich';
    if (coins >= thresholds.WEALTHY) return 'Wealthy';
    return 'Commoner';
  }

  async getAd(placement, userId, context = {}) {
    await this._ensureInitialized();
    if (!this.config.AD_PLACEMENTS.includes(placement)) {
      placement = 'interstitial';
    }

    const cacheKey = `${placement}_${userId || 'anon'}_${context.category || 'any'}_${context.adId || 'any'}`;
    const cached = this.adCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) {
      return cached.ad;
    }

    const inflight = this.adInflight.get(cacheKey);
    if (inflight) {
      return inflight;
    }

    const req = (async () => {
      try {
        if (Date.now() < (this._readCallableCooldownUntil || 0)) {
          throw Object.assign(new Error('Read callable cooldown active'), { nonRetryable: true });
        }
        const result = await retryOperation(() => this.cfGetAd({ placement, userId, context }));
        const ad = result.data?.ad || null;
        const ttlSec = Number(result.data?.cacheTTL) > 0 ? Number(result.data.cacheTTL) : (ad ? 60 : 30);
        this.adCache.set(cacheKey, {
          ad,
          expires: Date.now() + ttlSec * 1000,
        });
        return ad;
      } catch (err) {
        if (!err?.nonRetryable) {
          this._readCallableCooldownUntil = Date.now() + 5 * 60 * 1000;
        }
        // Direct Firestore ad query fallback, filtered to the requested
        // placement. A placement with no matching inventory returns null.
        try {
          const adsRef = collection(this.db, 'ads');
          const q = query(
            adsRef,
            where('active', '==', true),
            where('placements', 'array-contains', placement),
            firestoreLimit(1)
          );
          const snap = await getDocs(q);
          if (!snap.empty) {
            const ad = { id: snap.docs[0].id, ...snap.docs[0].data() };
            this.adCache.set(cacheKey, { ad, expires: Date.now() + 60 * 1000 });
            return ad;
          }
          this.adCache.set(cacheKey, { ad: null, expires: Date.now() + 30 * 1000 });
        } catch (adErr) {
          log.error('Ad query fallback failed:', adErr);
        }
        // No inventory means no ad. Never invent a sponsor or a coin reward:
        // rewarded ads are credited by the server only for a real campaign.
        return null;
      } finally {
        if (this.adInflight.get(cacheKey) === req) {
          this.adInflight.delete(cacheKey);
        }
      }
    })();

    this.adInflight.set(cacheKey, req);
    return req;
  }

  async watchAd(placement, adId, watchDurationSeconds, deviceMetadata = {}, idempotencyKey = null) {
    await this._ensureInitialized();
    // One key per logical view, reused across every retry (and stored with an
    // offline-queued op). The server credits the reward keyed on this value, so
    // generating a fresh key per retry would let a retried request credit the
    // reward more than once.
    const key = idempotencyKey || generateIdempotencyKey();
    const isOnline = await this._isActuallyOnline();
    if (!isOnline) {
      await this.offlineQueue.add('watchAd', { placement, adId, watchDurationSeconds, idempotencyKey: key });
      // Queued is NOT earned: reporting success here made the UI announce a
      // coin reward for an ad that was never verified (and may never replay).
      return { success: false, offlineQueued: true, message: 'Will be processed when online' };
    }
    const cleanMeta = sanitizeCallableMetadata(deviceMetadata);
    try {
      const result = await retryOperation(() =>
        this.cfWatchAd({ placement, adId, watchDurationSeconds, deviceMetadata: cleanMeta, idempotencyKey: key })
      );
      if (result.data?.success) {
        this.invalidateBalanceCache(auth?.currentUser?.uid || null);
      }
      return result.data;
    } catch (err) {
      // No client-side reward fallback: ad rewards are server-verified. If the
      // callable fails, surface it rather than crediting coins locally.
      log.warn('Cloud Function watchAd failed', err);
      throw err;
    }
  }

  async recordAdImpression(adId, placement, deviceMetadata = {}) {
    await this._ensureInitialized();
    const cleanMeta = sanitizeCallableMetadata(deviceMetadata);
    // ad_impressions is server-write-only (see firestore.rules), so a direct
    // addDoc is denied. The callable is the only path that actually records it.
    try {
      await this.cfRecordAdImpression({ adId, placement, deviceMetadata: cleanMeta });
    } catch (e) {
      log.error('Failed to log ad impression:', e);
    }
  }

  /**
   * Flags a creative for review. Server-stored (ad_reports) so the moderation
   * queue sees it alongside every other report type.
   */
  async reportAd(adId, placement, reason = '', details = '') {
    await this._ensureInitialized();
    const result = await retryOperation(() => this.cfReportAd({ adId, placement, reason, details }));
    return result.data;
  }

  async getSponsoredSearchResult(userId, query, context = {}) {
    await this._ensureInitialized();
    if (Date.now() < (this._readCallableCooldownUntil || 0)) {
      return null;
    }
    try {
      const result = await retryOperation(() => this.cfGetSponsoredSearchResult({ userId, query, context }));
      return result.data.sponsoredResult;
    } catch (err) {
      this._readCallableCooldownUntil = Date.now() + 5 * 60 * 1000;
      log.warn('Sponsored search result unavailable', { error: err?.message });
      return null;
    }
  }

  async _completeCoinPurchase3ds(resData, { packageId, key, cleanDeviceMetadata, confirmCardPayment }) {
    if (resData?.requiresAction && resData?.clientSecret) {
      if (!confirmCardPayment) {
        throw new Error('Additional card authentication (3D Secure) is required.');
      }
      const { error, paymentIntent } = await confirmCardPayment(resData.clientSecret);
      if (error) {
        throw new Error(error.message || '3D Secure authentication failed.');
      }
      const confirmRes = await retryOperation(() =>
        this.cfConfirmCoinPurchaseIntent({
          packageId,
          paymentIntentId: paymentIntent?.id || resData.paymentIntentId,
          idempotencyKey: resData.idempotencyKey || key,
          deviceMetadata: cleanDeviceMetadata,
        })
      );
      return confirmRes.data;
    }
    return resData;
  }

  /**
   * Start a Paystack checkout. The server returns an authorization URL and a
   * reference; the caller redirects the browser. Coins are credited only by
   * `verifyPaystackPurchase` / the signed webhook after Paystack confirms.
   */
  async initializePaystackPurchase(packageId, idempotencyKey = null) {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const callbackUrl = typeof window !== 'undefined'
      ? `${window.location.origin}/coins`
      : undefined;
    return callFunction(FUNCTIONS.INITIALIZE_PAYSTACK_PURCHASE, {
      packageId,
      idempotencyKey: idempotencyKey || generateIdempotencyKey(),
      ...(callbackUrl ? { callbackUrl } : {}),
    });
  }

  async verifyPaystackPurchase(reference) {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    return callFunction(FUNCTIONS.VERIFY_PAYSTACK_PURCHASE, { reference });
  }

  async purchaseCoins(packageId, paymentMethodId = null, deviceMetadata = {}, idempotencyKey = null) {
    await this._ensureInitialized();
    // One key per logical purchase, reused across every retry (and stored with
    // an offline-queued op). The server mints coins keyed on this value, so a
    // fresh key per retry would allow a double credit after a transient error.
    const key = idempotencyKey || generateIdempotencyKey();
    if (!this.stripe && this._stripePromise) {
      await this._stripePromise.catch(() => null);
    }
    const { confirmCardPayment: modalConfirmFn, ...cleanDeviceMetadata } =
      deviceMetadata && typeof deviceMetadata === 'object' ? deviceMetadata : {};
    const confirmCardPayment = typeof modalConfirmFn === 'function'
      ? modalConfirmFn
      : (this.stripe && typeof this.stripe.confirmCardPayment === 'function'
          ? (secret) => this.stripe.confirmCardPayment(secret)
          : null);

    const isOnline = await this._isActuallyOnline();
    if (!isOnline) {
      await this.offlineQueue.add('purchaseCoins', { packageId, paymentMethodId, idempotencyKey: key });
      return { success: false, offlineQueued: true, message: 'Will be processed when online' };
    }

    const helperArgs = { packageId, key, cleanDeviceMetadata, confirmCardPayment };
    if (this.stripe) {
      try {
        log.info('Proceeding with real Stripe purchase flow', { packageId });
        const result = await retryOperation(() => this.cfPurchaseCoins({
          packageId, paymentMethodId, deviceMetadata: cleanDeviceMetadata, idempotencyKey: key, allow3ds: Boolean(confirmCardPayment),
        }));
        if (result.data?.sessionId) {
          const redirect = await this.stripe.redirectToCheckout({ sessionId: result.data.sessionId });
          if (redirect?.error) throw new Error(redirect.error.message || 'Stripe checkout could not be opened.');
          return {
            success: false,
            redirecting: true,
            stripeRedirect: true,
            message: 'Complete the payment in the Stripe checkout window.',
          };
        }
        const finalData = await this._completeCoinPurchase3ds(result.data, helperArgs);
        if (finalData?.success) {
          this.invalidateBalanceCache(auth?.currentUser?.uid || null);
          return {
            success: true,
            receipt: {
              id: finalData.receiptId || finalData.transactionId || finalData.allocationId,
              provider: 'stripe', serverVerified: true, packageId,
              coinsAdded: finalData.coinsAdded || 0, timestamp: Date.now(),
            },
            coinsAdded: finalData.coinsAdded || 0,
            newBalance: finalData.newBalance,
          };
        }
        throw new Error(finalData?.error || 'Purchase was not completed');
      } catch (err) {
        log.error('Real Stripe purchase flow error', err);
        throw new Error(`PAYMENT_FAILED: ${err.message || 'payment could not be verified'}`);
      }
    }

    if (!this.cfPurchaseCoins) {
      throw new Error('PAYMENT_GATEWAY_NOT_CONFIGURED: purchaseCoins Cloud Function is not reachable. Coins are never granted without server-side payment verification.');
    }
    try {
      const result = await retryOperation(() => this.cfPurchaseCoins({
        packageId, paymentMethodId, deviceMetadata: cleanDeviceMetadata, idempotencyKey: key, allow3ds: Boolean(confirmCardPayment),
      }));
      const finalData = await this._completeCoinPurchase3ds(result.data, helperArgs);
      if (finalData?.success) {
        this.invalidateBalanceCache(auth?.currentUser?.uid || null);
        return {
          success: true,
          receipt: {
            id: finalData.receiptId || finalData.transactionId || finalData.allocationId,
            provider: 'stripe', serverVerified: true, packageId,
            coinsAdded: finalData.coinsAdded || 0, timestamp: Date.now(),
          },
          coinsAdded: finalData.coinsAdded || 0,
          newBalance: finalData.newBalance,
        };
      }
      throw new Error(finalData?.error || 'Purchase was not completed');
    } catch (err) {
      throw new Error(`PAYMENT_FAILED: ${err.message || 'payment could not be verified'}`);
    }
  }

  async getSubscriptionStatus() {
    await this._ensureInitialized();
    const normalize = (raw) => {
      if (!raw || typeof raw !== 'object') {
        return {
          success: true,
          active: false,
          tier: null,
          inGracePeriod: false,
          gracePeriodEndsAt: null,
          subscription: null,
        };
      }
      const sub = raw.subscription && typeof raw.subscription === 'object' ? raw.subscription : (raw.tier ? raw : null);
      const entitlement = sub ? resolveSubscriptionEntitlement(sub, Date.now()) : null;
      const active = typeof raw.active === 'boolean' ? raw.active : Boolean(entitlement?.active);
      const tier = active ? (raw.tier || entitlement?.tier || sub?.tier || null) : null;
      const inGracePeriod = typeof raw.inGracePeriod === 'boolean'
        ? raw.inGracePeriod
        : Boolean(entitlement?.inGracePeriod);
      const gracePeriodEndsAt = raw.gracePeriodEndsAt
        || sub?.gracePeriodEndsAt
        || (entitlement?.gracePeriodEndsAtMs ? new Date(entitlement.gracePeriodEndsAtMs).toISOString() : null);
      return {
        success: true,
        active,
        tier,
        inGracePeriod,
        gracePeriodEndsAt,
        subscription: sub,
      };
    };
    try {
      if (Date.now() < (this._readCallableCooldownUntil || 0)) {
        throw Object.assign(new Error('Read callable cooldown active'), { nonRetryable: true });
      }
      const result = await retryOperation(() => this.cfGetSubscriptionStatus());
      return normalize(result.data);
    } catch (err) {
      if (!err?.nonRetryable) {
        this._readCallableCooldownUntil = Date.now() + 5 * 60 * 1000;
      }
      const uid = auth?.currentUser?.uid;
      if (!uid) {
        return { success: true, active: false, tier: null, inGracePeriod: false, gracePeriodEndsAt: null, subscription: null };
      }
      try {
        const subDoc = await getDoc(doc(this.db, 'subscriptions', uid));
        if (subDoc.exists()) return normalize(subDoc.data());
      } catch (e) {
        log.warn('Subscription fallback read failed', { uid, error: e?.message });
      }
      return { success: true, active: false, tier: null, inGracePeriod: false, gracePeriodEndsAt: null, subscription: null };
    }
  }

  async createSubscription(tier, paymentMethodId = null, deviceMetadata = {}, idempotencyKey = null) {
    await this._ensureInitialized();
    // One key per logical subscription intent, reused across retries: the server
    // charges Stripe and credits the first month's coins keyed on this value, so
    // a fresh key per retry could double-charge and double-credit.
    const key = idempotencyKey || generateIdempotencyKey();
    const { confirmCardPayment: passedConfirmCardPayment, ...metaInput } = deviceMetadata || {};
    const confirmCardPayment =
      typeof passedConfirmCardPayment === 'function'
        ? passedConfirmCardPayment
        : (this.stripe && typeof this.stripe.confirmCardPayment === 'function'
            ? (secret) => this.stripe.confirmCardPayment(secret)
            : null);
    const cleanMeta = sanitizeCallableMetadata(metaInput);
    try {
      let result = await retryOperation(() =>
        this.cfCreateSubscription({
          tier,
          paymentMethodId,
          allow3ds: Boolean(confirmCardPayment),
          deviceMetadata: cleanMeta,
          idempotencyKey: key,
        })
      );
      if (result.data?.requiresAction && result.data?.clientSecret && confirmCardPayment) {
        const confirmed = await confirmCardPayment(result.data.clientSecret);
        if (confirmed?.error) {
          throw new Error(confirmed.error.message || '3D Secure authentication failed.');
        }
        result = await retryOperation(() =>
          this.cfCreateSubscription({
            tier,
            paymentMethodId,
            subscriptionId: result.data.subscriptionId,
            deviceMetadata: cleanMeta,
            idempotencyKey: result.data.idempotencyKey || key,
          })
        );
      }
      if (result.data?.success) {
        this.invalidateBalanceCache(auth?.currentUser?.uid || null);
      }
      return result.data;
    } catch (err) {
      // Entitlement state is server-owned (subscriptions is server-write-only).
      // Never mint an "active" subscription client-side.
      log.error('Create subscription callable failed (no client fallback):', err);
      throw err;
    }
  }

  async changeSubscriptionTier(tier, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    const result = await retryOperation(() => this.cfChangeSubscriptionTier({ tier, idempotencyKey: key }));
    if (result.data?.success) {
      this.invalidateBalanceCache(auth?.currentUser?.uid || null);
    }
    return result.data;
  }

  async cancelSubscription(idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    try {
      const result = await retryOperation(() => this.cfCancelSubscription({ idempotencyKey: key }));
      if (result.data?.success) {
        this.invalidateBalanceCache(auth?.currentUser?.uid || null);
      }
      return result.data;
    } catch (err) {
      // Cancellation is server-owned; do not flip entitlement locally.
      log.error('Cancel subscription callable failed (no client fallback):', err);
      throw err;
    }
  }

  async getPayoutSettings() {
    await this._ensureInitialized();
    // The callable returns `{ success, settings }`; the settings document is
    // the payout account record (`status: 'onboarding' | 'ready'`,
    // `stripeAccountId`). Unwrap it so callers read the record, not the
    // envelope — reading `accountStatus` off the envelope always missed.
    const unwrap = (data) => (data && typeof data === 'object' ? (data.settings ?? data) : null);
    try {
      if (Date.now() < (this._readCallableCooldownUntil || 0)) {
        throw Object.assign(new Error('Read callable cooldown active'), { nonRetryable: true });
      }
      const result = await retryOperation(() => this.cfGetPayoutSettings());
      return unwrap(result.data);
    } catch (err) {
      if (!err?.nonRetryable) {
        this._readCallableCooldownUntil = Date.now() + 5 * 60 * 1000;
      }
      const uid = auth?.currentUser?.uid;
      if (!uid) return { status: 'unconfigured' };
      try {
        const snap = await getDoc(doc(this.db, 'payout_settings', uid));
        if (snap.exists()) return snap.data();
      } catch (e) {
        log.warn('Payout-settings fallback read failed', { uid, error: e?.message });
      }
      // Honest unconfigured state — never claim an active payout account
      // that does not exist.
      return { status: 'unconfigured', currency: 'USD' };
    }
  }

  async createPayoutAccount(countryCode = 'US', returnUrl = '', deviceMetadata = {}) {
    await this._ensureInitialized();
    const cleanMeta = sanitizeCallableMetadata(deviceMetadata);
    try {
      const result = await retryOperation(() =>
        this.cfCreatePayoutAccount({ countryCode, returnUrl, deviceMetadata: cleanMeta })
      );
      return result.data;
    } catch (err) {
      // A Stripe Connect account only exists once the server/Stripe creates it;
      // a locally "verified" record would be fabricated financial state.
      log.error('Create payout account callable failed (no client fallback):', err);
      throw err;
    }
  }

  async addCoins(userId, amount, reason = 'credit', metadata = {}, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    try {
      const result = await retryOperation(() =>
        this.cfAddCoins({ userId, amount, reason, metadata, idempotencyKey: key })
      );
      this.invalidateBalanceCache(userId);
      return result.data;
    } catch (err) {
      // Server-authoritative money path: there is deliberately NO
      // client-side fallback. A local write could mint or move value
      // without server validation, so a callable failure is surfaced
      // to the caller instead of being papered over.
      log.error('Monetary callable failed (no client fallback):', err);
      throw err;
    }
  }

  async spendCoins(userId, amount, reason = 'debit', metadata = {}, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    try {
      const result = await retryOperation(() =>
        this.cfSpendCoins({ userId, amount, reason, metadata, idempotencyKey: key })
      );
      this.invalidateBalanceCache(userId);
      return result.data;
    } catch (err) {
      // Server-authoritative money path: there is deliberately NO
      // client-side fallback. A local write could mint or move value
      // without server validation, so a callable failure is surfaced
      // to the caller instead of being papered over.
      log.error('Monetary callable failed (no client fallback):', err);
      throw err;
    }
  }

  async transferCoins(fromUserId, toUserId, amount, reason = 'transfer', metadata = {}, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    try {
      const result = await retryOperation(() =>
        this.cfTransferCoins({ fromUserId, toUserId, amount, reason, metadata, idempotencyKey: key })
      );
      this.invalidateBalanceCache(fromUserId);
      this.invalidateBalanceCache(toUserId);
      return result.data;
    } catch (err) {
      // Server-authoritative money path: there is deliberately NO
      // client-side fallback. A local write could mint or move value
      // without server validation, so a callable failure is surfaced
      // to the caller instead of being papered over.
      log.error('Monetary callable failed (no client fallback):', err);
      throw err;
    }
  }

  async sendGift(senderId, postId, giftType, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();

    // Validate the gift type FIRST - unknown gifts are rejected, never
    // silently charged a default cost.
    const giftConfig = (this.config.GIFTS || DEFAULT_CONFIG.GIFTS).find(g => g.type === giftType);
    if (!giftConfig) {
      throw new Error(`Unknown gift type: ${giftType}`);
    }

    try {
      const result = await retryOperation(() =>
        this.cfSendGift({ senderId, postId, giftType, idempotencyKey: key })
      );
      this.invalidateBalanceCache(senderId);
      // The receiver's in-app `gift_received` notification is written server-side
      // in `sendGift` (the only place that can prove the gift); a client cannot
      // mint that trusted type. Nothing further to do here.
      return result.data;
    } catch (err) {
      // Server-authoritative money path: there is deliberately NO
      // client-side fallback. A local write could mint or move value
      // without server validation, so a callable failure is surfaced
      // to the caller instead of being papered over.
      log.error('Monetary callable failed (no client fallback):', err);
      throw err;
    }
  }

  async sendVibeGift(vibeId, giftType, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();

    const giftConfig = (this.config?.GIFTS || DEFAULT_CONFIG.GIFTS).find(g => g.type === giftType);
    if (!giftConfig) {
      throw new Error(`Unknown gift type: ${giftType}`);
    }

    try {
      const result = await retryOperation(() =>
        this.cfSendVibeGift({ vibeId, giftType, idempotencyKey: key })
      );
      this.invalidateBalanceCache(auth?.currentUser?.uid || null);
      return result.data;
    } catch (err) {
      log.error('sendVibeGift callable failed (no client fallback):', err);
      throw err;
    }
  }

  async boostPost(userId, postId, days = 1, idempotencyKey = null) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    try {
      const result = await retryOperation(() =>
        this.cfBoostPost({ userId, postId, days, idempotencyKey: key })
      );
      this.invalidateBalanceCache(userId);
      return result.data;
    } catch (err) {
      // Server-authoritative money path: there is deliberately NO
      // client-side fallback. A local write could mint or move value
      // without server validation, so a callable failure is surfaced
      // to the caller instead of being papered over.
      log.error('Monetary callable failed (no client fallback):', err);
      throw err;
    }
  }

  async requestWithdrawal(userId, amount, paymentMethod, paymentDetails = {}, idempotencyKey = null, deviceMetadata = {}) {
    await this._ensureInitialized();
    const key = idempotencyKey || generateIdempotencyKey();
    const cleanMeta = sanitizeCallableMetadata(deviceMetadata);
    try {
      const result = await retryOperation(() =>
        this.cfRequestWithdrawal({ userId, amount, paymentMethod, paymentDetails, idempotencyKey: key, deviceMetadata: cleanMeta })
      );
      this.invalidateBalanceCache(userId);
      return result.data;
    } catch (err) {
      // Server-authoritative money path: there is deliberately NO
      // client-side fallback. A local write could mint or move value
      // without server validation, so a callable failure is surfaced
      // to the caller instead of being papered over.
      log.error('Monetary callable failed (no client fallback):', err);
      throw err;
    }
  }

  destroy() {
    this.destroyed = true;
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    if (hasWindow && this._onProgressionEvent && typeof window.removeEventListener === 'function') {
      window.removeEventListener('arvdoul:xp_updated', this._onProgressionEvent);
      window.removeEventListener('arvdoul:level_up', this._onProgressionEvent);
    }
    if (this.offlineQueue) this.offlineQueue.destroy();
    this.adCache.clear();
    this.initialized = false;
  }
}

let instance = null;
export function getMonetizationService() {
  if (!instance) instance = new MonetizationService();
  return instance;
}

// Named exports for convenience
export const getBalance = (userId) => getMonetizationService().getBalance(userId);
export const getAvailableBalance = (userId) => getMonetizationService().getAvailableBalance(userId);
export const getTransactionHistory = (userId, limitCount, cursor) => getMonetizationService().getTransactionHistory(userId, limitCount, cursor);
export const getUserLevel = (userId) => getMonetizationService().getUserLevel(userId);
export const getMonetizationStats = (userId) => getMonetizationService().getMonetizationStats(userId);
export const getAd = (placement, userId, context) => getMonetizationService().getAd(placement, userId, context);
export const watchAd = (placement, adId, watchDurationSeconds, deviceMetadata, idempotencyKey) =>
  getMonetizationService().watchAd(placement, adId, watchDurationSeconds, deviceMetadata, idempotencyKey);
export const recordAdImpression = (adId, placement, deviceMetadata) =>
  getMonetizationService().recordAdImpression(adId, placement, deviceMetadata);
export const getSponsoredSearchResult = (userId, query, context) =>
  getMonetizationService().getSponsoredSearchResult(userId, query, context);
export const purchaseCoins = (packageId, paymentMethodId, deviceMetadata, idempotencyKey) =>
  getMonetizationService().purchaseCoins(packageId, paymentMethodId, deviceMetadata, idempotencyKey);
export const getSubscriptionStatus = () => getMonetizationService().getSubscriptionStatus();
export const createSubscription = (tier, paymentMethodId, deviceMetadata, idempotencyKey) =>
  getMonetizationService().createSubscription(tier, paymentMethodId, deviceMetadata, idempotencyKey);
export const changeSubscriptionTier = (tier, idempotencyKey) =>
  getMonetizationService().changeSubscriptionTier(tier, idempotencyKey);
export const cancelSubscription = (idempotencyKey) => getMonetizationService().cancelSubscription(idempotencyKey);
export const getPayoutSettings = () => getMonetizationService().getPayoutSettings();
export const createPayoutAccount = (countryCode, returnUrl, deviceMetadata) =>
  getMonetizationService().createPayoutAccount(countryCode, returnUrl, deviceMetadata);
export const getUserPosition = (userId, gender = 'other') =>
  getMonetizationService().getUserPosition(userId, gender);
export const getUserPopularityPosition = (userId) =>
  getMonetizationService().getUserPopularityPosition(userId);

export const addCoins = (userId, amount, reason, metadata, idempotencyKey) =>
  getMonetizationService().addCoins(userId, amount, reason, metadata, idempotencyKey);
export const spendCoins = (userId, amount, reason, metadata, idempotencyKey) =>
  getMonetizationService().spendCoins(userId, amount, reason, metadata, idempotencyKey);
export const transferCoins = (fromUserId, toUserId, amount, reason, metadata, idempotencyKey) =>
  getMonetizationService().transferCoins(fromUserId, toUserId, amount, reason, metadata, idempotencyKey);
export const sendGift = (senderId, postId, giftType, idempotencyKey) =>
  getMonetizationService().sendGift(senderId, postId, giftType, idempotencyKey);
export const sendVibeGift = (vibeId, giftType, idempotencyKey) =>
  getMonetizationService().sendVibeGift(vibeId, giftType, idempotencyKey);
export const boostPost = (userId, postId, days, idempotencyKey) =>
  getMonetizationService().boostPost(userId, postId, days, idempotencyKey);
export const requestWithdrawal = (userId, amount, paymentMethod, paymentDetails, idempotencyKey, deviceMetadata) =>
  getMonetizationService().requestWithdrawal(userId, amount, paymentMethod, paymentDetails, idempotencyKey, deviceMetadata);

export default getMonetizationService;