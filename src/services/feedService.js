import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/services/feedService.js

import { cacheManager } from '../utils/CacheManager.js';
import { LOCAL_POSTS_KEY, readWarmProfile } from '../utils/localContentCache.js';
import { countersManager } from '../utils/CountersManager.js';
import { logger } from '../utils/Logger.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { firestoreService } from './firestoreService.js';
import { featureFlagService } from './featureFlagService.js';
import { isSafeFeedItem } from '../utils/contentSafety.js';
import { isPostExpired } from '../utils/postLifecycle.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
} from '../utils/sparkIndexHints.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';

export { raceWithTimeout };

const FEED_CONFIG = {
  FEED_TYPES: {
    FOLLOWING: 'following',
    FRIENDS: 'friends',
    FOR_YOU: 'for_you',
    TRENDING: 'trending',
    DISCOVER: 'discover',
    VIDEOS: 'videos',
    SPARKS: 'sparks',
    AUDIO: 'audio',
    NEARBY: 'nearby',
    PREMIUM: 'premium',
    SPONSORED: 'sponsored',
    LATEST: 'latest'
  },
  ALGORITHM: {
    BASE_WEIGHTS: {
      following: 0.35,
      for_you: 0.35,
      trending: 0.10,
      discover: 0.05,
      videos: 0.03,
      audio: 0.01,
      nearby: 0.005,
      premium: 0.005,
      sponsored: 0.05,
      latest: 0.0
    },
    MAX_POSTS_PER_SOURCE: 20,
    MAX_TOTAL_FETCH: 100,
    DEFAULT_PAGE_LIMIT: 20,
    MIN_SCORE_THRESHOLD: 0.1,
    EXPERIMENT_GROUPS: ['control', 'weight_tuning', 'exploration_boost', 'ml_personalized'],
    SESSION_BOOST_TTL_MS: 5 * 60 * 1000,
    MAX_BOOST_FACTOR: 2.0,
    BOOST_COOLDOWN_MS: 10 * 1000,
    MAX_BOOSTS_PER_MINUTE: 5,
    FALLBACK_SCORE_WEIGHTS: {
      likes: 0.3,
      comments: 0.2,
      shares: 0.15,
      saves: 0.25,
      views: 0.1,
      recency: 0.25,
      // Blend of the three normalised terms (sums to 1).
      engagementBlend: 0.5,
      qualityBlend: 0.15,
      recencyBlend: 0.35,
      // Interaction rate that counts as "the audience loved it".
      qualityTargetRate: 0.15,
    },
    PULL_MODEL_FOLLOW_THRESHOLD: 10000,
    ML_ENDPOINT: 'getPersonalizedFeedML',
    ML_CACHE_TTL: 2 * 60 * 1000,
    DIVERSITY: {
      // Consecutive posts by one author. `MAX_SAME_AUTHOR_PER_PAGE` is the
      // page-level cap (Instagram/Facebook keep a page from being one account).
      MAX_SAME_USER: 1,
      MAX_SAME_AUTHOR_PER_PAGE: 2,
      MAX_SAME_TYPE: 3,
      MAX_SAME_TOPIC: 2,
      MAX_SAME_CATEGORY: 2,
      MIN_DIVERSE_POSTS_RATIO: 0.3
    },
    RANKING_SIGNALS: {
      ENGAGEMENT_WEIGHT: 0.4,
      RELEVANCE_WEIGHT: 0.3,
      CREATOR_TRUST: 0.15,
      FRESHNESS: 0.15
    }
  },
  RANDOMNESS: {
    EXPLORATION_BOOST: 0.08,
    ANTI_STALE_PENALTY: 0.7,
    AD_INTERVAL_RANDOM_RANGE: 1,
    MAX_RANDOM_POSTS_PER_PAGE: 3,
  },
  MONETISATION: {
    AD_INTERVAL: 4,
    MIN_VIEW_TIME: 5000,
    AD_PLACEMENT: 'feed',
    AD_CACHE_TTL: 5 * 60 * 1000,
    AD_PREFETCH_BATCH: 3,
    AD_PREFETCH_DELAY: 2000,
    SPONSORED_AUCTION_ENABLED: true,
    SPONSORED_BID_FACTOR: 0.001,
    // Paid self-promotion (`boostPost` debits coins and writes `boosted_posts`).
    // An active boost must raise the post's ranking score for every viewer —
    // otherwise the paid feature silently no-ops. `BOOST_COLLECTION` is read by
    // the *viewer's* feed (public read), not the boosted author's own read of
    // their posts. A modest factor keeps a paid post competitive, not dominant.
    BOOSTED_COLLECTION: 'boosted_posts',
    BOOST_RANKING_FACTOR: 1.5,
    BOOST_FETCH_LIMIT: 30,
  },
  PERFORMANCE: {
    REQUEST_TIMEOUT: 8000,
    DEBOUNCE_TIME: 500,
    PAGE_CACHE_TTL: 3 * 60 * 1000,
    CONFIG_CACHE_TTL: 15 * 60 * 1000,
    PROFILE_CACHE_TTL: 15 * 60 * 1000,
    PREF_CACHE_TTL: 10 * 60 * 1000,
    MAX_CACHE_SIZE: 100,
    SESSION_SAVE_DEBOUNCE: 2000,
    FANOUT_BATCH_SIZE: 400,
    FOLLOW_COUNT_CACHE_TTL: 5 * 60 * 1000,
  },
  DIVERSITY: {
    MAX_SAME_USER: 1,
    MAX_SAME_TYPE: 3,
    MAX_SAME_TOPIC: 2,
  },
  BLOCK_CACHE_TTL: 5 * 60 * 1000,
  SESSION: {
    COLLECTION: 'user_sessions',
    SEEN_POSTS_MAX: 500,
    HIDDEN_POSTS_MAX: 200,
    NOT_INTERESTED_MAX: 500
  },
  SPONSORED: {
    COLLECTION: 'sponsored_posts',
    CACHE_TTL: 15 * 60 * 1000,
    MAX_PER_PAGE: 1,
    AUCTION_QUERY_LIMIT: 20
  },
  DEBUG: false,
};

let firestoreModule = null;
let monetizationService = null;

async function _lazyImportFirestore() {
  if (firestoreModule) return firestoreModule;
  const fstore = await import('firebase/firestore');
  firestoreModule = fstore;
  return fstore;
}

async function _getFirestoreInstance() {
  const fb = await import('../firebase/firebase.js');
  return fb.getFirestoreInstance();
}

async function _getMonetization() {
  if (monetizationService) return monetizationService;
  const mod = await import('./monetizationService.js');
  monetizationService = mod.default || mod.getMonetizationService?.() || mod;
  return monetizationService;
}

class UltimateFeedService {
  constructor() {
    this.firestore = null;
    this.firestoreMethods = null;
    this.initialized = false;
    this.offlineMode = false;

    this.cache = cacheManager.namespace('feed', FEED_CONFIG.PERFORMANCE.PAGE_CACHE_TTL || 30 * 1000);
    this.userFeedState = new Map();
    this.userPreferences = new Map();
    this.blockCache = cacheManager.namespace('blocks_feed', FEED_CONFIG.BLOCK_CACHE_TTL);
    this.configCache = { weights: null, timestamp: 0 };
    this.sponsoredCache = { posts: [], timestamp: 0 };
    this.adCache = new Map();
    this.feedHistory = new Map();
    this.sessionWriteDebounce = new Map();
    this.sessionBoosts = new Map();
    this.lastBoostTimes = new Map();
    this.boostCounters = new Map();
    this.realtimeSubscriptions = new Map();
    this.lastRequestTime = new Map();
    this.debounceTimers = new Map();
    this.cursorStore = new Map();
    this.notInterestedPosts = new Map();
    this.interestVectorCache = new Map();
    this.feedbackCache = new Map();
    this._pendingVectorFlushes = new Set();
    this._flushBound = false;
    this.activeUsers = new Set();
    this.algorithmVersion = 'v25.0';
    this.mlCache = new Map();
    this._inflightPromises = new Map();
    this._activeScrollSeen = new Map();
    this.sessionStateCache = new Map();
    this._sessionSyncMeta = new Map();
    this._emptyAdCheckAt = 0;
    this._sourceBuffers = new Map();

    this._readyPromise = this._initWithTimeout();
  }

  _dedupePromise(key, factory) {
    if (this._inflightPromises.has(key)) {
      return this._inflightPromises.get(key);
    }
    const promise = Promise.resolve()
      .then(factory)
      .finally(() => {
        if (this._inflightPromises.get(key) === promise) {
          this._inflightPromises.delete(key);
        }
      });
    this._inflightPromises.set(key, promise);
    return promise;
  }

  _setBoundedMap(map, key, value, maxSize = 40) {
    if (!map || key === undefined || key === null) return;
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxSize) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  async _initWithTimeout() {
    try {
      await raceWithTimeout(this._init(), 5000, { timeoutError: 'Init timeout' });
    } catch (err) {
      logger.error('❌ Feed service init failed, entering offline mode:', err.message);
      this.offlineMode = true;
      // Reads fail closed (empty results); writes must fail LOUDLY. A write
      // stub that resolves `{ id: 'dummy' }` would let an unguarded path report
      // a fabricated success and hand callers a nonexistent document id.
      const offlineWrite = () => {
        throw new Error('FEED_OFFLINE: feed service write attempted while offline');
      };
      this.firestoreMethods = {
        collection: () => this._dummyCollectionRef(),
        query: () => this._dummyQuery(),
        where: () => this._dummyConstraint(),
        orderBy: () => this._dummyConstraint(),
        limit: () => this._dummyConstraint(),
        startAfter: () => this._dummyConstraint(),
        getDocs: async () => ({ docs: [], empty: true, size: 0 }),
        getDoc: async () => ({ exists: () => false }),
        getAll: async () => [],
        doc: () => ({}),
        setDoc: offlineWrite,
        updateDoc: offlineWrite,
        deleteDoc: offlineWrite,
        increment: () => 0,
        serverTimestamp: () => new Date(),
        onSnapshot: () => () => {},
        runTransaction: offlineWrite,
        writeBatch: offlineWrite,
        arrayUnion: () => {},
        arrayRemove: () => {},
        addDoc: offlineWrite,
        Timestamp: { fromDate: () => ({ toDate: () => new Date() }) }
      };
      this.firestore = {};
    }
    this.initialized = true;
  }

  async _init() {
    const fb = await import('../firebase/firebase.js');
    this.firestore = await fb.getFirestoreInstance();
    const fstore = await _lazyImportFirestore();
    this.firestoreMethods = {
      collection: fstore.collection,
      query: fstore.query,
      where: fstore.where,
      orderBy: fstore.orderBy,
      limit: fstore.limit,
      startAfter: fstore.startAfter,
      getDocs: fstore.getDocs,
      getAll: fstore.getAll,
      onSnapshot: fstore.onSnapshot,
      doc: fstore.doc,
      getDoc: fstore.getDoc,
      increment: fstore.increment,
      serverTimestamp: fstore.serverTimestamp,
      setDoc: fstore.setDoc,
      updateDoc: fstore.updateDoc,
      Timestamp: fstore.Timestamp,
      runTransaction: fstore.runTransaction,
      writeBatch: fstore.writeBatch,
      arrayUnion: fstore.arrayUnion,
      arrayRemove: fstore.arrayRemove,
      addDoc: fstore.addDoc
    };
    // Keep BASE_WEIGHTS active on startup so initial feed queries do not block on config/feed_weights.
    this._loadWeightsFromConfig().catch(logIgnored('src/services/feedService.js:283'));
  }

  _dummyCollectionRef() { return { id: 'dummy', path: 'dummy' }; }
  _dummyQuery() { return { type: 'query' }; }
  _dummyConstraint() { return { type: 'constraint' }; }

  async _ensureInitialized() {
    if (!this.initialized) await this._readyPromise;
    return this.firestore;
  }

  /**
   * A 5 s cold-start timeout used to pin the service offline for the whole
   * session. Retry once on the next feed request; if it succeeds, normal reads
   * resume. If it still fails the caller gets a real failure, never an empty
   * success.
   */
  async _retryOfflineInit() {
    if (!this.offlineMode) return true;
    try {
      await raceWithTimeout(this._init(), 5000, { timeoutError: 'Init retry timeout' });
      this.offlineMode = false;
      logger.info('Feed service recovered after a previous init timeout');
      return true;
    } catch (err) {
      logger.warn('Feed service init retry failed', { error: err?.message });
      return false;
    }
  }

  async ensureInitialized() {
    return this._ensureInitialized();
  }

  async _loadWeightsFromConfig(force = false) {
    if (this.offlineMode) return { ...FEED_CONFIG.ALGORITHM.BASE_WEIGHTS };
    const now = Date.now();
    if (!force && this.configCache.weights && (now - this.configCache.timestamp) < FEED_CONFIG.PERFORMANCE.CONFIG_CACHE_TTL) {
      return this.configCache.weights;
    }
    return this._dedupePromise(`weights_${force ? '1' : '0'}`, async () => {
      try {
        if (!this.firestore || !this.firestoreMethods) return { ...FEED_CONFIG.ALGORITHM.BASE_WEIGHTS };
        const { doc, getDoc } = this.firestoreMethods;
        const snap = await getDoc(doc(this.firestore, 'config', 'feed_weights'));
        let weights = { ...FEED_CONFIG.ALGORITHM.BASE_WEIGHTS };
        if (snap.exists()) {
          weights = { ...weights, ...snap.data() };
          const total = Object.values(weights).reduce((a, b) => a + b, 0);
          if (Math.abs(total - 1) > 0.01) Object.keys(weights).forEach(k => weights[k] /= total);
        }
        this.configCache = { weights, timestamp: Date.now() };
        return weights;
      } catch (e) {
        const fallback = { ...FEED_CONFIG.ALGORITHM.BASE_WEIGHTS };
        this.configCache = { weights: fallback, timestamp: Date.now() - Math.max(0, (FEED_CONFIG.PERFORMANCE.CONFIG_CACHE_TTL || 300000) - 60000) };
        return fallback;
      }
    });
  }

  _getUserExperimentGroup(userId) {
    const cacheKey = `exp_${userId}`;
    if (this.userPreferences.has(cacheKey)) return this.userPreferences.get(cacheKey);
    let hash = 0;
    for (let i = 0; i < userId.length; i++) hash = ((hash << 5) - hash) + userId.charCodeAt(i);
    const group = FEED_CONFIG.ALGORITHM.EXPERIMENT_GROUPS[Math.abs(hash) % FEED_CONFIG.ALGORITHM.EXPERIMENT_GROUPS.length];
    this.userPreferences.set(cacheKey, group);
    return group;
  }

  _bindVectorFlush() {
    if (this._flushBound || typeof window === 'undefined' || typeof document === 'undefined') return;
    this._flushBound = true;
    const flushAll = () => {
      for (const uid of Array.from(this._pendingVectorFlushes)) {
        this._flushInterestVectorNow(uid).catch(logIgnored('src/services/feedService.js:339'));
      }
      if (this._sessionSyncMeta) {
        for (const [uid, meta] of Array.from(this._sessionSyncMeta.entries())) {
          if (meta?.dirty) {
            this._flushSessionStateNow(uid).catch(logIgnored('src/services/feedService.js:sessionPagehideFlush'));
          }
        }
      }
    };
    window.addEventListener('pagehide', flushAll);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushAll();
    });
  }

  _extractSignalTokens(postOrTopics) {
    if (Array.isArray(postOrTopics)) {
      const cleaned = [];
      for (const item of postOrTopics) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!trimmed) continue;
        cleaned.push(trimmed.startsWith('creator:') || trimmed.startsWith('type:') ? trimmed : trimmed.toLowerCase());
      }
      return Array.from(new Set(cleaned)).slice(0, 12);
    }
    if (!postOrTopics || typeof postOrTopics !== 'object') return [];
    const tokens = [];
    const pushLower = (val, prefix = '') => {
      if (typeof val !== 'string') return;
      const clean = val.trim().replace(/^#/, '').toLowerCase();
      if (clean && clean.length <= 48) tokens.push(`${prefix}${clean}`);
    };
    if (Array.isArray(postOrTopics.topics)) postOrTopics.topics.forEach((t) => pushLower(t));
    if (Array.isArray(postOrTopics.tags)) postOrTopics.tags.forEach((t) => pushLower(t));
    if (Array.isArray(postOrTopics.hashtags)) postOrTopics.hashtags.forEach((t) => pushLower(t));
    if (typeof postOrTopics.category === 'string') pushLower(postOrTopics.category);
    if (typeof postOrTopics.type === 'string') pushLower(postOrTopics.type, 'type:');
    if (typeof postOrTopics.authorId === 'string' && postOrTopics.authorId.trim()) {
      tokens.push(`creator:${postOrTopics.authorId.trim()}`);
    }
    return Array.from(new Set(tokens)).slice(0, 12);
  }

  _readLocalInterestVector(userId) {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(`arvdoul_iv_${userId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.vector === 'object') return parsed;
    } catch (error) { logIgnored('src/services/feedService.js:404')(error);
      // ignore storage quota / parse failures
    }
    return null;
  }

  _writeLocalInterestVector(userId, vector, decayTs = Date.now()) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(
        `arvdoul_iv_${userId}`,
        JSON.stringify({ vector, ts: decayTs })
      );
    } catch (error) { logIgnored('src/services/feedService.js:417')(error);
      // ignore storage quota errors
    }
  }

  _pruneAndDecayVector(rawVector, lastDecayTs = Date.now()) {
    const now = Date.now();
    const elapsedDays = Math.max(0, (now - lastDecayTs) / (1000 * 60 * 60 * 24));
    const decayFactor = elapsedDays > 0.04 ? Math.pow(0.96, elapsedDays) : 1;
    const entries = [];
    for (const [key, value] of Object.entries(rawVector || {})) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const decayed = Math.max(-5, Math.min(25, value * decayFactor));
      if (Math.abs(decayed) >= 0.01) {
        entries.push([key, Number(decayed.toFixed(4))]);
      }
    }
    entries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    return Object.fromEntries(entries.slice(0, 80));
  }

  async _flushInterestVectorNow(userId) {
    if (this.offlineMode || !userId || userId === 'guest_user') return;
    const cached = this.interestVectorCache.get(userId);
    if (!cached?.vector) return;
    this._pendingVectorFlushes.delete(userId);
    try {
      await this._ensureInitialized();
      const { doc, setDoc } = this.firestoreMethods;
      await setDoc(
        doc(this.firestore, 'user_interest_vectors', userId),
        { vector: cached.vector, updatedAt: Date.now() },
        { merge: true }
      );
    } catch (e) {
      logger.warn('Interest-vector persist failed; ranking signal not stored', { userId, error: e?.message });
    }
  }

  async getUserInterestVector(userId) {
    if (this.offlineMode || !userId || userId === 'guest_user') return {};
    if (this.interestVectorCache.has(userId)) {
      const cached = this.interestVectorCache.get(userId);
      if (Date.now() - cached.ts < FEED_CONFIG.PERFORMANCE.PREF_CACHE_TTL) return cached.vector;
    }
    const local = this._readLocalInterestVector(userId);
    if (local?.vector && Date.now() - (local.ts || 0) < FEED_CONFIG.PERFORMANCE.PREF_CACHE_TTL) {
      const pruned = this._pruneAndDecayVector(local.vector, local.ts);
      this.interestVectorCache.set(userId, { vector: pruned, ts: Date.now() });
      return pruned;
    }
    try {
      await this._ensureInitialized();
      const { doc, getDoc } = this.firestoreMethods;

      // Reuse already-cached local profile interests when available instead of reading users/{uid} again.
      let cachedProfileInterests = null;
      try {
        const warmProf = readWarmProfile(userId);
        if (warmProf && (Array.isArray(warmProf.interests) || Array.isArray(warmProf.favoriteTopics))) {
          cachedProfileInterests = {
            interests: warmProf.interests,
            favoriteTopics: warmProf.favoriteTopics,
          };
        }
      } catch (err) { logIgnored('src/services/feedService.js:warmProfileRead')(err); }

      const [vecSnap, userSnap] = await Promise.all([
        getDoc(doc(this.firestore, 'user_interest_vectors', userId)).catch(() => null),
        cachedProfileInterests
          ? Promise.resolve(null)
          : getDoc(doc(this.firestore, 'users', userId)).catch(() => null),
      ]);
      const baseVec = {};
      const interestSource = cachedProfileInterests || (userSnap?.exists?.() ? userSnap.data() : null);
      if (interestSource) {
        const uData = interestSource;
        [
          ...(Array.isArray(uData.interests) ? uData.interests : []),
          ...(Array.isArray(uData.favoriteTopics) ? uData.favoriteTopics : []),
        ].forEach((raw) => {
          const clean = String(raw || '').trim().replace(/^#/, '').toLowerCase();
          if (clean && clean.length <= 48) {
            baseVec[clean] = Math.max(baseVec[clean] || 0, 1.25);
          }
        });
      }
      if (vecSnap?.exists?.()) {
        const data = vecSnap.data() || {};
        const merged = { ...baseVec, ...(data.vector || {}) };
        const pruned = this._pruneAndDecayVector(merged, data.updatedAt || Date.now());
        this.interestVectorCache.set(userId, { vector: pruned, ts: Date.now() });
        this._writeLocalInterestVector(userId, pruned, Date.now());
        return pruned;
      }
      if (Object.keys(baseVec).length > 0) {
        const pruned = this._pruneAndDecayVector(baseVec, Date.now());
        this.interestVectorCache.set(userId, { vector: pruned, ts: Date.now() });
        this._writeLocalInterestVector(userId, pruned, Date.now());
        return pruned;
      }
    } catch (e) {
      logger.warn('Interest-vector read failed; ranking falls back to defaults', { userId, error: e?.message });
    }
    return local?.vector ? this._pruneAndDecayVector(local.vector, local.ts || Date.now()) : {};
  }

  async updateUserInterestVector(userId, postOrTopics, action = 'view') {
    if (!userId || userId === 'guest_user') return {};
    const tokens = this._extractSignalTokens(postOrTopics);
    if (tokens.length === 0) return {};
    const cached = this.interestVectorCache.get(userId);
    const baseVector = cached?.vector
      ? { ...cached.vector }
      : (this.offlineMode ? {} : { ...(await this.getUserInterestVector(userId)) });
    const weights = {
      watch_complete: 0.25,
      save: 0.22,
      share: 0.20,
      comment: 0.18,
      dwell: 0.12,
      like: 0.10,
      view: 0.04,
      skip: -0.06,
      not_interested: -0.35,
      demote: -0.40,
    };
    const delta = weights[action] ?? 0.05;
    tokens.forEach((topic) => {
      const multiplier = topic.startsWith('creator:') ? 1.25 : 1;
      const next = (baseVector[topic] || 0) + (delta * multiplier);
      baseVector[topic] = Math.max(-5, Math.min(25, next));
    });
    const pruned = this._pruneAndDecayVector(baseVector, Date.now());
    this.interestVectorCache.set(userId, { vector: pruned, ts: Date.now() });
    this._writeLocalInterestVector(userId, pruned, Date.now());
    if (this.offlineMode) return pruned;

    this._bindVectorFlush();
    this._pendingVectorFlushes.add(userId);
    const timerKey = `iv_persist_${userId}`;
    if (this.debounceTimers.has(timerKey)) clearTimeout(this.debounceTimers.get(timerKey));
    const delayMs = action === 'not_interested' || action === 'demote' ? 2000 : 12000;
    const timer = setTimeout(() => {
      this.debounceTimers.delete(timerKey);
      this._flushInterestVectorNow(userId).catch(logIgnored('src/services/feedService.js:503'));
    }, delayMs);
    this.debounceTimers.set(timerKey, timer);
    return pruned;
  }

  _readLocalSessionState(userId) {
    if (!userId || typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(`arvdoul_feed_session_${userId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.state) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _writeLocalSessionState(userId, state) {
    if (!userId || !state || typeof window === 'undefined' || !window.localStorage) return;
    try {
      const compactState = {
        ...state,
        seenPosts: Array.isArray(state.seenPosts) ? state.seenPosts.slice(0, 200) : [],
      };
      window.localStorage.setItem(
        `arvdoul_feed_session_${userId}`,
        JSON.stringify({ state: compactState, ts: Date.now() })
      );
    } catch (e) {
      logger.debug('Local feed session persist skipped', { userId, error: e?.message });
    }
  }

  async _loadSessionState(userId) {
    if (this.offlineMode) return { sessionSeed: Math.random(), lastAuthor: null, seenPosts: [], hiddenPosts: [], notInterested: [], topicStreaks: {} };
    const cached = this.sessionStateCache.get(userId);
    if (cached && (Date.now() - cached.ts) < 10 * 60 * 1000) {
      return cached.state;
    }
    const local = this._readLocalSessionState(userId);
    if (local?.state && Date.now() - (local.ts || 0) < 30 * 60 * 1000) {
      this._setBoundedMap(this.sessionStateCache, userId, { state: local.state, ts: Date.now() }, 20);
      return local.state;
    }
    return this._dedupePromise(`session_${userId}`, async () => {
      try {
        await this._ensureInitialized();
        const { doc, getDoc } = this.firestoreMethods;
        const snap = await getDoc(doc(this.firestore, FEED_CONFIG.SESSION.COLLECTION, userId));
        if (snap.exists()) {
          const data = snap.data();
          const state = {
            sessionSeed: data.sessionSeed ?? Math.random(),
            lastAuthor: data.lastAuthor ?? null,
            seenPosts: data.seenPosts ?? [],
            hiddenPosts: data.hiddenPosts ?? [],
            notInterested: data.notInterested ?? [],
            topicStreaks: data.topicStreaks ?? {},
          };
          this._setBoundedMap(this.sessionStateCache, userId, { state, ts: Date.now() }, 20);
          this._writeLocalSessionState(userId, state);
          return state;
        }
      } catch (e) {
        logger.warn('Feed session state read failed; starting a fresh session', { userId, error: e?.message });
      }
      const fallback = local?.state || { sessionSeed: Math.random(), lastAuthor: null, seenPosts: [], hiddenPosts: [], notInterested: [], topicStreaks: {} };
      this._setBoundedMap(this.sessionStateCache, userId, { state: fallback, ts: Date.now() }, 20);
      return fallback;
    });
  }

  /**
   * Durable recommendation feedback. Session state is device-scoped and can be
   * lost when storage is cleared; the owner-scoped `user_feedback` row is the
   * source that must survive a reinstall or a second device. The read is one
   * bounded owner query (the rules permit own reads) and the result is cached
   * for five minutes. A failed read fails open: losing a preference must not
   * break the feed, but a successful row must keep suppressing the post.
   */
  async _loadPersistentFeedback(userId) {
    if (this.offlineMode || !userId || userId === 'guest_user') {
      return { postIds: new Set(), signals: new Set() };
    }
    const cached = this.feedbackCache.get(userId);
    if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
      return cached.value;
    }
    const empty = { postIds: new Set(), signals: new Set() };
    try {
      await this._ensureInitialized();
      const { collection, query, where, getDocs, limit } = this.firestoreMethods;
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
            const signal = String(raw || '').trim().replace(/^#/, '').toLowerCase();
            if (!signal) continue;
            signals.add(`${field === 'topics' ? 'topic' : 'tag'}_${signal}`);
          }
        }
        if (typeof data.authorId === 'string' && data.authorId) signals.add(`creator_${data.authorId}`);
      });
      const value = { postIds, signals };
      this._setBoundedMap(this.feedbackCache, userId, { value, ts: Date.now() }, 50);
      return value;
    } catch (error) {
      logger.debug('Persistent recommendation feedback unavailable', { userId, error: error?.message });
      return empty;
    }
  }

  _mergePersistentFeedback(state, feedback) {
    if (!state || !feedback) return state;
    const hiddenPosts = new Set(state.hiddenPosts || []);
    const notInterested = new Set(state.notInterested || []);
    for (const id of feedback.postIds || []) if (id) hiddenPosts.add(id);
    for (const signal of feedback.signals || []) if (signal) notInterested.add(signal);
    // The session document is remote state. A user with hundreds of feedback
    // rows must not turn it into a multi-thousand-element document.
    return {
      ...state,
      hiddenPosts: Array.from(hiddenPosts).slice(0, 200),
      notInterested: Array.from(notInterested).slice(0, 200),
    };
  }

  async _flushSessionStateNow(userId) {
    if (this.offlineMode || !userId || userId === 'guest_user' || !this._sessionSyncMeta) return;
    const m = this._sessionSyncMeta.get(userId);
    if (!m || !m.latestState) return;
    if (m.timer) {
      clearTimeout(m.timer);
      m.timer = null;
    }
    const payload = {
      ...m.latestState,
      seenPosts: Array.isArray(m.latestState.seenPosts) ? m.latestState.seenPosts.slice(0, 200) : [],
    };
    m.dirty = false;
    m.lastRemoteWriteAt = Date.now();
    m.lastHiddenSig = `${(payload.hiddenPosts || []).length}:${(payload.notInterested || []).length}`;
    try {
      await this._ensureInitialized();
      const { doc, setDoc, serverTimestamp } = this.firestoreMethods;
      await setDoc(doc(this.firestore, FEED_CONFIG.SESSION.COLLECTION, userId), {
        ...payload,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (e) {
      m.dirty = true;
      logger.warn('Feed session-state persist failed; seen/hidden posts not remembered', { userId, error: e?.message });
    }
  }

  async _saveSessionState(userId, state, immediate = false) {
    if (this.offlineMode) return;
    if (!state || !userId || userId === 'guest_user') return;
    this._setBoundedMap(this.sessionStateCache, userId, { state, ts: Date.now() }, 20);
    this._writeLocalSessionState(userId, state);

    if (!this._sessionSyncMeta) this._sessionSyncMeta = new Map();
    const meta = this._sessionSyncMeta.get(userId) || {
      lastRemoteWriteAt: 0,
      lastHiddenSig: '',
      timer: null,
      latestState: null,
      dirty: false,
    };
    const hiddenSig = `${(state.hiddenPosts || []).length}:${(state.notInterested || []).length}`;
    const moderationChanged = meta.lastHiddenSig !== '' && meta.lastHiddenSig !== hiddenSig;
    meta.latestState = state;
    meta.dirty = true;
    this._sessionSyncMeta.set(userId, meta);
    this._bindVectorFlush();

    if (immediate || moderationChanged) {
      await this._flushSessionStateNow(userId);
      return;
    }

    const SESSION_REMOTE_SYNC_INTERVAL_MS = 10 * 60 * 1000;
    const elapsed = Date.now() - meta.lastRemoteWriteAt;
    if (!meta.timer) {
      const waitMs = elapsed >= SESSION_REMOTE_SYNC_INTERVAL_MS
        ? 30000
        : (SESSION_REMOTE_SYNC_INTERVAL_MS - elapsed);
      meta.timer = setTimeout(() => {
        this._flushSessionStateNow(userId).catch(logIgnored('src/services/feedService.js:sessionFlush'));
      }, waitMs);
    }
  }

  _mergeSeenPosts(userId, persisted) {
    let hist = this.feedHistory.get(userId);
    if (!hist) { hist = { posts: [], timestamp: Date.now() }; this._setBoundedMap(this.feedHistory, userId, hist, 20); }
    const existingIds = new Set(hist.posts.map(p => p.id));
    persisted.forEach(id => {
      if (!existingIds.has(id)) { hist.posts.unshift({ id }); existingIds.add(id); }
    });
    if (hist.posts.length > FEED_CONFIG.SESSION.SEEN_POSTS_MAX) hist.posts = hist.posts.slice(0, FEED_CONFIG.SESSION.SEEN_POSTS_MAX);
  }

  async _getHiddenAuthorsCached(userId) {
    if (this.offlineMode || !userId || userId === 'guest_user') return new Set();
    const key = `hidden_${userId}`;
    const cached = this.blockCache.get(key);
    if (cached && Date.now() - cached.ts < FEED_CONFIG.BLOCK_CACHE_TTL) return cached.data;
    return this._dedupePromise(key, async () => {
      try {
        await this._ensureInitialized();
        // Single graph reader: the spine's `getHiddenAuthorIds` unions blocked +
        // blocked_by + muted + restricted through the rules-provable edge lists (ids only — no
        // wasted profile hydration, unlike `listConnections`). A MUTE must hide
        // the author's posts (it was written but never read = dead control), and
        // the reverse block must too (someone who blocks the viewer must not keep
        // surfacing their posts).
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const hidden = await getSocialGraphService().getHiddenAuthorIds(userId);
        this._setBoundedMap(this.blockCache, key, { data: hidden, ts: Date.now() }, 50);
        return hidden;
      } catch (e) {
        logger.error('Hidden-author safety read failed; withholding feed', { error: e?.message });
        const safetyError = new Error('Safety graph unavailable');
        safetyError.code = 'hidden-authors-unavailable';
        throw safetyError;
      }
    });
  }

  // The public-feed predicate the Firestore list rule proves. Every public
  // post query must constrain exactly these fields (rules are not filters), or
  // the whole query is denied — and a query that omits them could surface a
  // draft/scheduled/only-me post. Keep in sync with `postQueryConstrainsPublic`
  // in firestore.rules.
  _publicPostFilters() {
    const { where } = this.firestoreMethods;
    return [
      where('authorIsPrivate', '==', false),
      where('status', '==', 'published'),
      where('isDeleted', '==', false),
      where('visibility', '==', 'public'),
    ];
  }

  async _queryPostsWithSparkFallback({ filters, cursorTs = null, fetchLimit = 30, hintKey = 'feed_public_order' }) {
    const { collection, query, where, orderBy, limit: firestoreLimit, getDocs } = this.firestoreMethods;
    const postsRef = collection(this.firestore, 'posts');
    const runUnordered = async () => {
      const snap = await getDocs(query(postsRef, ...filters, firestoreLimit(fetchLimit)));
      return { snapshot: snap, usedUnorderedFallback: true };
    };
    if (hasSparkIndexHint(hintKey)) {
      if (cursorTs) {
        return { snapshot: { docs: [], empty: true, forEach: () => {} }, usedUnorderedFallback: true };
      }
      return runUnordered();
    }
    try {
      const snapshot = await getDocs(
        query(
          postsRef,
          ...filters,
          ...(cursorTs && where ? [where('createdAt', '<=', cursorTs)] : []),
          orderBy('createdAt', 'desc'),
          firestoreLimit(fetchLimit)
        )
      );
      return { snapshot, usedUnorderedFallback: false };
    } catch (err) {
      if (!isMissingIndexError(err) && cursorTs) throw err;
      if (isMissingIndexError(err)) {
        markSparkIndexMissing(hintKey);
      }
      if (cursorTs) {
        return { snapshot: { docs: [], empty: true, forEach: () => {} }, usedUnorderedFallback: true };
      }
      return runUnordered();
    }
  }

  // The Following/Friends feed is author-scoped to the viewer's graph, so it
  // may include an approved follower's view of a private account and its
  // followers-only posts. The list rule proves the follow edge per candidate.
  _followingPostFilters() {
    const { where } = this.firestoreMethods;
    return [
      where('status', '==', 'published'),
      where('isDeleted', '==', false),
      where('visibility', 'in', ['public', 'followers']),
    ];
  }

  // Friends feed queries mutual connections (`following` intersected with
  // `followers`), so `postListableShape()` permits `friends`-scoped posts too.
  _friendsPostFilters() {
    const { where } = this.firestoreMethods;
    return [
      where('status', '==', 'published'),
      where('isDeleted', '==', false),
      where('visibility', 'in', ['public', 'followers', 'friends']),
    ];
  }

  _serializeCursorKey(cursor) {
    if (!cursor) return 'first';
    if (typeof cursor === 'string') return cursor;
    if (typeof cursor === 'object') {
      if (cursor.postId) return `id_${cursor.postId}_${cursor.c || ''}`;
      try {
        const sorted = Object.keys(cursor).sort().reduce((acc, k) => {
          acc[k] = cursor[k];
          return acc;
        }, {});
        return JSON.stringify(sorted);
      } catch {
        return String(cursor);
      }
    }
    return String(cursor);
  }

  _parseCursorTimestamp(lastDoc) {
    if (!lastDoc) return null;
    const raw = lastDoc?.lastCreatedAt || lastDoc?.t || lastDoc?.c || null;
    if (!raw) return null;
    const dt = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(dt.getTime())) return null;
    const tsFactory = this.firestoreMethods?.Timestamp?.fromDate;
    return typeof tsFactory === 'function' ? tsFactory(dt) : dt;
  }

  _parseCursorExcludedIds(lastDoc) {
    const excluded = new Set();
    if (!lastDoc || typeof lastDoc !== 'object') return excluded;
    if (typeof lastDoc.i === 'string' && lastDoc.i) excluded.add(lastDoc.i);
    if (typeof lastDoc.p === 'string' && lastDoc.p) excluded.add(lastDoc.p);
    if (typeof lastDoc.postId === 'string' && lastDoc.postId) excluded.add(lastDoc.postId);
    if (Array.isArray(lastDoc.ids)) {
      lastDoc.ids.forEach((id) => {
        if (typeof id === 'string' && id) excluded.add(id);
      });
    }
    return excluded;
  }

  _isPostVisibleForViewer(data, userId, hiddenAuthors, allowedAuthorIds = null) {
    if (!data || typeof data !== 'object') return false;
    if (data.isDeleted === true) return false;
    if (isPostExpired(data)) return false;
    if (data.status && data.status !== 'published') return false;
    const authorId = data.authorId || data.userId;
    if (hiddenAuthors?.has?.(authorId)) return false;
    const isAllowedAuthor = Boolean(allowedAuthorIds?.has?.(authorId));
    if (data.authorIsPrivate === true && authorId !== userId && !isAllowedAuthor) return false;
    if (data.visibility && !['public', 'followers', 'friends'].includes(data.visibility) && authorId !== userId) return false;
    if (data.visibility === 'followers' && authorId !== userId && !isAllowedAuthor) return false;
    if (data.visibility === 'friends' && authorId !== userId && !isAllowedAuthor) return false;
    return true;
  }

  _attachChronologicalCursor(posts, boundaryPosts, hasMore) {
    const target = Array.isArray(boundaryPosts) && boundaryPosts.length > 0 ? boundaryPosts : posts;
    if (!Array.isArray(posts)) return posts;
    if (target.length > 0) {
      const oldest = target[target.length - 1];
      const oldestMs = this._toMillis(oldest.createdAt);
      const oldestIso = oldestMs != null
        ? new Date(oldestMs).toISOString()
        : (oldest.createdAt instanceof Date ? oldest.createdAt.toISOString() : new Date().toISOString());
      const sameMsIds = target
        .filter((p) => this._toMillis(p.createdAt) === oldestMs)
        .map((p) => p.id)
        .filter(Boolean)
        .slice(-60);
      posts._rawCursor = {
        t: oldestIso,
        i: oldest.id,
        ids: sameMsIds,
      };
    }
    posts._hasMore = Boolean(hasMore);
    return posts;
  }

  async _getFollowingFeedEfficient(userId, options = {}) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc, throwOnError = false } = options || {};
    // The For You pool already has a public-post source; following only needs a
    // recent slice there. The Following tab keeps the full 300-id window.
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const graph = getSocialGraphService();
      const followingLimit = options.followingLimit
        ? Math.min(Math.max(1, Number(options.followingLimit) || 300), 300)
        : 300;
      const followingPromise = graph.listFollowingIdsByRecency(userId, { limit: followingLimit });
      const followingRes = throwOnError
        ? await followingPromise
        : await followingPromise.catch(() => ({ ids: [] }));
      const hiddenAuthors = await hiddenAuthorsPromise;
      const followedIds = (Array.isArray(followingRes?.ids) ? followingRes.ids : []).filter(
        (id) => id && !hiddenAuthors.has(id)
      );
      if (followedIds.length === 0) {
        const empty = [];
        empty._hasMore = false;
        return empty;
      }

      const cursorTs = this._parseCursorTimestamp(lastDoc);
      const excludedIds = this._parseCursorExcludedIds(lastDoc);
      const posts = [];
      const seenIds = new Set();
      const chunkSize = 30;
      const chunks = [];
      for (let i = 0; i < followedIds.length; i += chunkSize) {
        chunks.push(followedIds.slice(i, i + chunkSize));
      }
      const perChunkLimit = Math.max(10, Math.min(30, Math.ceil((limit * 2) / Math.max(1, chunks.length))));
      const hintKey = 'feed_following_order';
      let usedUnorderedFallback = false;
      const runChunkQuery = (chunk, ordered) =>
        this.firestoreMethods.getDocs(
          this.firestoreMethods.query(
            this.firestoreMethods.collection(this.firestore, 'posts'),
            this.firestoreMethods.where('authorId', 'in', chunk),
            ...this._followingPostFilters(),
            ...(ordered && cursorTs ? [this.firestoreMethods.where('createdAt', '<=', cursorTs)] : []),
            ...(ordered ? [this.firestoreMethods.orderBy('createdAt', 'desc')] : []),
            this.firestoreMethods.limit(perChunkLimit)
          )
        );

      let chunkResults;
      if (hasSparkIndexHint(hintKey)) {
        if (cursorTs) {
          const empty = [];
          empty._hasMore = false;
          return empty;
        }
        usedUnorderedFallback = true;
        chunkResults = await Promise.all(chunks.map((chunk) => runChunkQuery(chunk, false)));
      } else {
        try {
          chunkResults = await Promise.all(chunks.map((chunk) => runChunkQuery(chunk, true)));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing(hintKey);
          if (cursorTs) {
            const empty = [];
            empty._hasMore = false;
            return empty;
          }
          usedUnorderedFallback = true;
          chunkResults = await Promise.all(chunks.map((chunk) => runChunkQuery(chunk, false)));
        }
      }
      const allowedAuthorIds = new Set(followedIds);
      let anyChunkFull = false;
      chunkResults.forEach((snap) => {
        if ((snap?.docs?.length || snap?.size || 0) >= perChunkLimit) anyChunkFull = true;
        snap.forEach((doc) => {
          if (excludedIds.has(doc.id) || seenIds.has(doc.id)) return;
          const data = doc.data();
          if (this._isPostVisibleForViewer(data, userId, hiddenAuthors, allowedAuthorIds)) {
            seenIds.add(doc.id);
            posts.push({
              id: doc.id,
              ...data,
              _source: 'following',
              createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
            });
          }
        });
      });

      posts.sort((a, b) => (b.createdAt - a.createdAt) || String(a.id).localeCompare(String(b.id)));
      const paginated = posts.slice(0, limit);
      const nextCursor = !usedUnorderedFallback && paginated.length > 0
        ? {
            lastCreatedAt: paginated[paginated.length - 1].createdAt.toISOString(),
            i: paginated[paginated.length - 1].id,
            ids: paginated
              .filter((p) => p.createdAt.getTime() === paginated[paginated.length - 1].createdAt.getTime())
              .map((p) => p.id),
          }
        : null;
      paginated._nextCursor = nextCursor;
      this._attachChronologicalCursor(paginated, paginated, !usedUnorderedFallback && (anyChunkFull || posts.length > limit));
      if (nextCursor) paginated._rawCursor.o = nextCursor;
      return paginated;
    } catch (error) {
      logger.warn('Following feed source failed', { userId, error: error?.message });
      if (throwOnError) throw error;
      return [];
    }
  }

  async _getFriendsFeedEfficient(userId, options = {}) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc, throwOnError = false } = options || {};
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const graph = getSocialGraphService();
      const [followingRes, followersRes] = await Promise.all([
        throwOnError
          ? graph.listEdges(userId, 'following', { limit: 120 })
          : graph.listEdges(userId, 'following', { limit: 120 }).catch(() => ({ ids: [] })),
        throwOnError
          ? graph.listEdges(userId, 'followers', { limit: 120 })
          : graph.listEdges(userId, 'followers', { limit: 120 }).catch(() => ({ ids: [] })),
      ]);
      const followerSet = new Set(Array.isArray(followersRes?.ids) ? followersRes.ids : []);
      const hiddenAuthors = await hiddenAuthorsPromise;
      const friendIds = (Array.isArray(followingRes?.ids) ? followingRes.ids : [])
        .filter((id) => id && followerSet.has(id) && !hiddenAuthors.has(id));
      if (friendIds.length === 0) {
        const empty = [];
        empty._hasMore = false;
        return empty;
      }

      const cursorTs = this._parseCursorTimestamp(lastDoc);
      const excludedIds = this._parseCursorExcludedIds(lastDoc);
      const posts = [];
      const seenIds = new Set();
      const chunkSize = 30;
      const chunks = [];
      for (let i = 0; i < friendIds.length; i += chunkSize) {
        chunks.push(friendIds.slice(i, i + chunkSize));
      }
      const perChunkLimit = Math.max(10, Math.min(30, Math.ceil((limit * 2) / Math.max(1, chunks.length))));
      const hintKey = 'feed_friends_order';
      let usedUnorderedFallback = false;
      const runChunkQuery = (chunk, ordered) =>
        this.firestoreMethods.getDocs(
          this.firestoreMethods.query(
            this.firestoreMethods.collection(this.firestore, 'posts'),
            this.firestoreMethods.where('authorId', 'in', chunk),
            ...this._friendsPostFilters(),
            ...(ordered && cursorTs ? [this.firestoreMethods.where('createdAt', '<=', cursorTs)] : []),
            ...(ordered ? [this.firestoreMethods.orderBy('createdAt', 'desc')] : []),
            this.firestoreMethods.limit(perChunkLimit)
          )
        );

      let chunkResults;
      if (hasSparkIndexHint(hintKey)) {
        if (cursorTs) {
          const empty = [];
          empty._hasMore = false;
          return empty;
        }
        usedUnorderedFallback = true;
        chunkResults = await Promise.all(chunks.map((chunk) => runChunkQuery(chunk, false)));
      } else {
        try {
          chunkResults = await Promise.all(chunks.map((chunk) => runChunkQuery(chunk, true)));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing(hintKey);
          if (cursorTs) {
            const empty = [];
            empty._hasMore = false;
            return empty;
          }
          usedUnorderedFallback = true;
          chunkResults = await Promise.all(chunks.map((chunk) => runChunkQuery(chunk, false)));
        }
      }
      const allowedAuthorIds = new Set(friendIds);
      let anyChunkFull = false;
      chunkResults.forEach((snap) => {
        if ((snap?.docs?.length || snap?.size || 0) >= perChunkLimit) anyChunkFull = true;
        snap.forEach((doc) => {
          if (excludedIds.has(doc.id) || seenIds.has(doc.id)) return;
          const data = doc.data();
          if (this._isPostVisibleForViewer(data, userId, hiddenAuthors, allowedAuthorIds)) {
            seenIds.add(doc.id);
            posts.push({
              id: doc.id,
              ...data,
              _source: 'friends',
              createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
            });
          }
        });
      });

      posts.sort((a, b) => (b.createdAt - a.createdAt) || String(a.id).localeCompare(String(b.id)));
      const paginated = posts.slice(0, limit);
      const nextCursor = !usedUnorderedFallback && paginated.length > 0
        ? {
            lastCreatedAt: paginated[paginated.length - 1].createdAt.toISOString(),
            i: paginated[paginated.length - 1].id,
            ids: paginated
              .filter((p) => p.createdAt.getTime() === paginated[paginated.length - 1].createdAt.getTime())
              .map((p) => p.id),
          }
        : null;
      paginated._nextCursor = nextCursor;
      this._attachChronologicalCursor(paginated, paginated, !usedUnorderedFallback && (anyChunkFull || posts.length > limit));
      return paginated;
    } catch (error) {
      logger.warn('Friends feed source failed', { userId, error: error?.message });
      if (throwOnError) throw error;
      return [];
    }
  }

  async _fetchWithBuffer({ bufferKey, limit = 20, lastDoc = null, fetcher, sortPool = null }) {
    if (!lastDoc) {
      this._sourceBuffers.delete(bufferKey);
    }
    const existing = lastDoc ? this._sourceBuffers.get(bufferKey) : null;
    const pool = Array.isArray(existing?.items) ? [...existing.items] : [];
    const seenIds = new Set(pool.map((item) => item?.id).filter(Boolean));
    let nextRawCursor = existing?.rawCursor || null;
    let nextRawHasMore = existing ? Boolean(existing.rawHasMore) : true;
    let fetchCursor = existing ? existing.rawCursor : (lastDoc || null);

    let hops = 0;
    while (pool.length < limit && nextRawHasMore && hops < 6) {
      hops += 1;
      const res = await fetcher(fetchCursor);
      const incoming = Array.isArray(res?.visibleItems) ? res.visibleItems : [];
      for (const item of incoming) {
        if (item?.id && !seenIds.has(item.id)) {
          seenIds.add(item.id);
          pool.push(item);
        }
      }
      if (res?.boundaryCursor) {
        nextRawCursor = res.boundaryCursor;
        fetchCursor = res.boundaryCursor;
      }
      nextRawHasMore = Boolean(res?.rawHasMore);
      if (!res?.rawCount || !nextRawCursor) break;
    }

    let orderedPool = pool;
    if (typeof sortPool === 'function' && orderedPool.length > 1) {
      orderedPool = await sortPool(orderedPool);
    }

    const page = orderedPool.slice(0, limit);
    const leftover = orderedPool.slice(limit, limit + 100);
    const cursorCandidate = nextRawCursor || null;

    if (leftover.length > 0 || (nextRawHasMore && cursorCandidate)) {
      this._setBoundedMap(this._sourceBuffers, bufferKey, {
        items: leftover,
        rawCursor: cursorCandidate,
        rawHasMore: nextRawHasMore,
      }, 24);
    } else {
      this._sourceBuffers.delete(bufferKey);
    }

    const hasMore = leftover.length > 0 || (nextRawHasMore && Boolean(cursorCandidate));
    const fallbackBoundary = page.length > 0 ? [page[page.length - 1]] : [];
    const attached = this._attachChronologicalCursor(page, fallbackBoundary, hasMore);
    attached._rawHasMore = Boolean(nextRawHasMore);
    if (cursorCandidate) {
      attached._rawCursor = cursorCandidate;
    }
    return attached;
  }

  async _getForYouFeedFromServer(userId, options) {
    if (this.offlineMode) return [];
    // Directly use paginated client-side query for instant speed
    return this._getForYouFeedPaginated(userId, {}, options);
  }

  async _getForYouFeedPaginated(userId, preferences, options) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc } = options;
    const bufferKey = `for_you:${userId}`;
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const fetchLimit = Math.max(limit * 2, 30);

      const page = await this._fetchWithBuffer({
        bufferKey,
        limit,
        lastDoc,
        fetcher: async (cursor) => {
          const cursorTs = this._parseCursorTimestamp(cursor);
          const excludedIds = this._parseCursorExcludedIds(cursor);
          const [hiddenAuthors, { snapshot, usedUnorderedFallback }] = await Promise.all([
            hiddenAuthorsPromise,
            this._queryPostsWithSparkFallback({
              filters: this._publicPostFilters(),
              cursorTs,
              fetchLimit,
              hintKey: 'feed_public_order',
            }),
          ]);

          const visibleItems = [];
          const scanned = [];
          let rawCount = 0;
          snapshot.forEach(doc => {
            rawCount += 1;
            const data = doc.data();
            const createdAt = data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date());
            scanned.push({ id: doc.id, createdAt });
            if (excludedIds.has(doc.id)) return;
            if (!this._isPostVisibleForViewer(data, userId, hiddenAuthors)) return;

            visibleItems.push({
              id: doc.id,
              ...data,
              _source: 'for_you',
              _score: data.personalizationScore ?? 0,
              createdAt,
              updatedAt: data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : new Date())
            });
          });
          if (usedUnorderedFallback && visibleItems.length > 1) {
            visibleItems.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
          }

          const rawHasMore = !usedUnorderedFallback && rawCount >= fetchLimit;
          const meta = this._attachChronologicalCursor([], scanned, rawHasMore);
          return {
            visibleItems,
            rawCount,
            rawHasMore,
            boundaryCursor: meta._rawCursor || null,
          };
        },
      });

      if (page.length === 0 && !lastDoc) {
        return this._getFallbackSimpleFeed(userId, options, 'for_you');
      }
      return page;
    } catch (error) {
      if (lastDoc) {
        logger.warn('ForYou paginated feed source failed', { userId, error: error?.message });
        // An empty page is not an end-of-feed claim: surface the failure so the
        // cursor stays valid and the screen can offer retry.
        throw error;
      }
      return this._getFallbackSimpleFeed(userId, options, 'for_you');
    }
  }

  async _getFallbackFeed(userId, options = {}) {
    return this._getFallbackSimpleFeed(userId, options, 'fallback');
  }

  async _getFallbackSimpleFeed(userId, options, sourceName) {
    if (this.offlineMode) return [];
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      await this._ensureInitialized();
      const { limit = 20, lastDoc = null } = options;
      const cursorTs = this._parseCursorTimestamp(lastDoc);
      const excludedIds = this._parseCursorExcludedIds(lastDoc);
      const { collection } = this.firestoreMethods || {};
      if (!collection) return [];
      const fetchLimit = Math.max(limit * 2, 30);
      const [hiddenAuthors, { snapshot, usedUnorderedFallback }] = await Promise.all([
        hiddenAuthorsPromise,
        this._queryPostsWithSparkFallback({
          filters: this._publicPostFilters(),
          cursorTs,
          fetchLimit,
          hintKey: 'feed_public_order',
        }),
      ]);
      const posts = [];
      let rawCount = 0;
      snapshot.forEach(doc => {
        rawCount += 1;
        if (excludedIds.has(doc.id)) return;
        const data = doc.data();
        if (data.isDeleted === true || isPostExpired(data) || hiddenAuthors.has(data.authorId || data.userId)) return;
        posts.push({
          id: doc.id,
          ...data,
          _source: sourceName || 'fallback',
          _score: 0.5,
          createdAt: data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date()),
          updatedAt: data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : new Date())
        });
      });
      if (!cursorTs) {
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            const localPosts = JSON.parse(localStorage.getItem(LOCAL_POSTS_KEY) || '[]');
            if (Array.isArray(localPosts) && localPosts.length > 0) {
              const existingIds = new Set(posts.map(p => p.id));
              for (const lp of localPosts) {
                if (lp && lp.id && lp.authorId === userId && lp.visibility !== 'community'
                  && !existingIds.has(lp.id) && this._isPostVisibleForViewer(lp, userId, hiddenAuthors)) {
                  posts.unshift({
                    ...lp,
                    _source: 'local_storage',
                    _score: 1.0,
                    createdAt: lp.createdAt ? new Date(lp.createdAt) : new Date(),
                    updatedAt: lp.updatedAt ? new Date(lp.updatedAt) : new Date()
                  });
                  existingIds.add(lp.id);
                }
              }
            }
          }
        } catch (e) {
          logger.warn('Local optimistic-post merge failed', { error: e?.message });
        }
      }
      posts.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
      const page = posts.slice(0, limit);
      await this._overlayFeedCounters({ fallback: page });
      const hasMore = !usedUnorderedFallback && (posts.length > limit || rawCount >= fetchLimit);
      this._attachChronologicalCursor(page, page, hasMore);
      if (usedUnorderedFallback) {
        page._hasMore = false;
      }
      return page;
    } catch (error) {
      logger.warn('Latest feed source failed', { userId, error: error?.message });
      return [];
    }
  }

  async _getTrendingFeedPaginated(userId, options) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc } = options;
    const bufferKey = `trending:${userId}`;
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const fetchLimit = Math.max(limit * 2, 30);

      const page = await this._fetchWithBuffer({
        bufferKey,
        limit,
        lastDoc,
        fetcher: async (cursor) => {
          const cursorTs = this._parseCursorTimestamp(cursor);
          const excludedIds = this._parseCursorExcludedIds(cursor);
          const [hiddenAuthors, { snapshot, usedUnorderedFallback }] = await Promise.all([
            hiddenAuthorsPromise,
            this._queryPostsWithSparkFallback({
              filters: this._publicPostFilters(),
              cursorTs,
              fetchLimit,
              hintKey: 'feed_public_order',
            }),
          ]);

          const visibleItems = [];
          const scanned = [];
          let rawCount = 0;
          snapshot.forEach(doc => {
            rawCount += 1;
            const data = doc.data();
            const createdAt = data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date());
            scanned.push({ id: doc.id, createdAt });
            if (excludedIds.has(doc.id)) return;
            if (!this._isPostVisibleForViewer(data, userId, hiddenAuthors)) return;
            visibleItems.push({
              id: doc.id,
              ...data,
              _source: 'trending',
              createdAt,
              updatedAt: data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : new Date())
            });
          });

          if (visibleItems.length > 0) {
            countersManager.hydrateFromCache({
              items: visibleItems,
              collection: 'posts',
              fields: ['likes', 'comments', 'shares', 'saves', 'views'],
              scope: 'stats',
            });

            const now = Date.now();
            visibleItems.forEach((p) => {
              const s = p.stats || {};
              const likes = s.likes ?? 0;
              const comments = s.comments ?? 0;
              const shares = s.shares ?? 0;
              const saves = s.saves ?? 0;
              const views = s.views ?? 0;
              const ageHours = Math.max(0, (now - new Date(p.createdAt).getTime()) / (1000 * 60 * 60));
              const engagement = (saves * 3) + (shares * 2.5) + (comments * 2) + likes + (Math.log1p(Math.max(0, views)) * 0.5) + 1;
              const computedTrend = engagement / Math.pow(ageHours + 2, 1.35);
              const persistedTrend = Number(p.trendingScore);
              const baseTrend = Number.isFinite(persistedTrend) && persistedTrend > 0 ? persistedTrend : computedTrend;
              p.trendingScore = Math.max(computedTrend, baseTrend);
              p._score = Math.min(1.0, Math.max(0.15, Math.log1p(p.trendingScore) / 6));
            });
          }

          const rawHasMore = !usedUnorderedFallback && rawCount >= fetchLimit;
          const meta = this._attachChronologicalCursor([], scanned, rawHasMore);
          return {
            visibleItems,
            rawCount,
            rawHasMore,
            boundaryCursor: meta._rawCursor || null,
          };
        },
        sortPool: (pool) => [...pool].sort((a, b) => (b.trendingScore || 0) - (a.trendingScore || 0)),
      });

      if (page.length === 0 && !lastDoc) {
        return this._getFallbackSimpleFeed(userId, options, 'trending');
      }
      return page;
    } catch (error) {
      if (lastDoc) {
        logger.warn('Trending paginated feed source failed', { userId, error: error?.message });
        throw error;
      }
      return this._getFallbackSimpleFeed(userId, options, 'trending');
    }
  }

  async _getDiscoverFeedPaginated(userId, preferences, options) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc } = options;
    const bufferKey = `discover:${userId}`;
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const fetchLimit = Math.max(limit * 2, 30);

      const page = await this._fetchWithBuffer({
        bufferKey,
        limit,
        lastDoc,
        fetcher: async (cursor) => {
          const cursorTs = this._parseCursorTimestamp(cursor);
          const excludedIds = this._parseCursorExcludedIds(cursor);
          const [hiddenAuthors, { snapshot, usedUnorderedFallback }] = await Promise.all([
            hiddenAuthorsPromise,
            this._queryPostsWithSparkFallback({
              filters: this._publicPostFilters(),
              cursorTs,
              fetchLimit,
              hintKey: 'feed_public_order',
            }),
          ]);

          const visibleItems = [];
          const scanned = [];
          let rawCount = 0;
          snapshot.forEach(doc => {
            rawCount += 1;
            const data = doc.data();
            const createdAt = data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date());
            scanned.push({ id: doc.id, createdAt });
            if (excludedIds.has(doc.id)) return;
            if (!this._isPostVisibleForViewer(data, userId, hiddenAuthors)) return;
            visibleItems.push({
              id: doc.id,
              ...data,
              _source: 'discover',
              _score: data.personalizationScore ?? 0,
              createdAt,
              updatedAt: data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : new Date())
            });
          });
          if (usedUnorderedFallback && visibleItems.length > 1) {
            visibleItems.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
          }

          const rawHasMore = !usedUnorderedFallback && rawCount >= fetchLimit;
          const meta = this._attachChronologicalCursor([], scanned, rawHasMore);
          return {
            visibleItems,
            rawCount,
            rawHasMore,
            boundaryCursor: meta._rawCursor || null,
          };
        },
      });

      if (page.length === 0 && !lastDoc) return this._getFallbackSimpleFeed(userId, options, 'discover');
      return page;
    } catch (error) {
      if (lastDoc) {
        logger.warn('Discover paginated feed source failed', { userId, error: error?.message });
        throw error;
      }
      return this._getFallbackSimpleFeed(userId, options, 'discover');
    }
  }

  async _getVideoFeedPaginated(userId, options) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc } = options;
    const bufferKey = `videos:${userId}`;
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const { where } = this.firestoreMethods;
      const fetchLimit = limit * 2;

      return await this._fetchWithBuffer({
        bufferKey,
        limit,
        lastDoc,
        fetcher: async (cursor) => {
          const cursorTs = this._parseCursorTimestamp(cursor);
          const excludedIds = this._parseCursorExcludedIds(cursor);
          const [hiddenAuthors, { snapshot, usedUnorderedFallback }] = await Promise.all([
            hiddenAuthorsPromise,
            this._queryPostsWithSparkFallback({
              filters: [...this._publicPostFilters(), where('type', '==', 'video')],
              cursorTs,
              fetchLimit,
              hintKey: 'feed_video_order',
            }),
          ]);

          const visibleItems = [];
          const scanned = [];
          let rawCount = 0;
          snapshot.forEach(doc => {
            rawCount += 1;
            const data = doc.data();
            const createdAt = data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date());
            scanned.push({ id: doc.id, createdAt });
            if (excludedIds.has(doc.id)) return;
            if (!this._isPostVisibleForViewer(data, userId, hiddenAuthors)) return;
            const isVideo = data.type === 'video' || data.muxPlaybackId || data.videoUrl || data.mediaType === 'video' || data.media?.some?.(m => m.type === 'video');
            if (isVideo) {
              visibleItems.push({
                id: doc.id,
                ...data,
                _source: 'videos',
                _score: (typeof data.personalizationScore === 'number' && data.personalizationScore > 0)
                  ? data.personalizationScore
                  : undefined,
                createdAt,
                updatedAt: data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : new Date())
              });
            }
          });
          if (usedUnorderedFallback && visibleItems.length > 1) {
            visibleItems.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
          }

          const rawHasMore = !usedUnorderedFallback && rawCount >= fetchLimit;
          const meta = this._attachChronologicalCursor([], scanned, rawHasMore);
          return {
            visibleItems,
            rawCount,
            rawHasMore,
            boundaryCursor: meta._rawCursor || null,
          };
        },
      });
    } catch (error) {
      logger.warn('Sparks video feed source failed', { userId, error: error?.message });
      return [];
    }
  }

  async _getSponsoredPosts(userId, options) {
    if (this.offlineMode) return [];
    try {
      const now = Date.now();
      const hiddenAuthors = await this._getHiddenAuthorsCached(userId);
      const visibleForViewer = (list) => list.filter(
        (post) => post?.isDeleted !== true
          && !hiddenAuthors.has(post?.authorId || post?.userId)
          && !hiddenAuthors.has(post?.sourceAuthorId)
      );
      if (this.sponsoredCache.posts.length && now - this.sponsoredCache.timestamp < FEED_CONFIG.SPONSORED.CACHE_TTL) {
        return visibleForViewer(this.sponsoredCache.posts).slice(0, options.limit);
      }
      const { collection, query, where, orderBy, limit, getDocs } = this.firestoreMethods;
      const sponsoredRef = collection(this.firestore, FEED_CONFIG.SPONSORED.COLLECTION);
      const hintKey = 'feed_sponsored_order';
      const nowDate = new Date();
      let snapshot;
      let usedSimple = false;
      const runSimple = async () => {
        usedSimple = true;
        return getDocs(query(
          sponsoredRef,
          where('active', '==', true),
          limit(FEED_CONFIG.SPONSORED.AUCTION_QUERY_LIMIT * 2)
        ));
      };
      if (hasSparkIndexHint(hintKey)) {
        snapshot = await runSimple();
      } else {
        try {
          snapshot = await getDocs(query(
            sponsoredRef,
            where('active', '==', true),
            where('startDate', '<=', nowDate),
            where('endDate', '>=', nowDate),
            orderBy('priority', 'desc'),
            limit(FEED_CONFIG.SPONSORED.AUCTION_QUERY_LIMIT)
          ));
        } catch (idxErr) {
          if (!isMissingIndexError(idxErr)) throw idxErr;
          markSparkIndexMissing(hintKey);
          snapshot = await runSimple();
        }
      }
      const toMs = (v) => v?.toMillis?.() ?? (v ? new Date(v).getTime() : NaN);
      let posts = snapshot.docs
        .map(doc => ({
          id: doc.id,
          ...doc.data(),
          _source: 'sponsored',
          _score: 0.8,
          isSponsored: true,
        }))
        .filter((p) => {
          if (!usedSimple) return true;
          const startMs = toMs(p.startDate);
          const endMs = toMs(p.endDate);
          if (Number.isFinite(startMs) && startMs > now) return false;
          if (Number.isFinite(endMs) && endMs < now) return false;
          return true;
        });
      if (usedSimple) {
        posts.sort((a, b) => (b.priority || 0) - (a.priority || 0));
      }
      if (FEED_CONFIG.MONETISATION.SPONSORED_AUCTION_ENABLED) {
        posts = posts.sort((a, b) => (b.bidAmount || 0) - (a.bidAmount || 0));
      }
      posts = posts.slice(0, FEED_CONFIG.SPONSORED.AUCTION_QUERY_LIMIT);
      this.sponsoredCache = { posts, timestamp: now };
      return visibleForViewer(posts).slice(0, options.limit);
    } catch (error) {
      logger.warn('Sponsored posts source failed', { userId, error: error?.message });
      return [];
    }
  }

  async _getMediaFeedPaginated(userId, options) {
    if (this.offlineMode) return [];
    const { limit = 20, lastDoc, throwOnError = false } = options || {};
    const bufferKey = `media:${userId}`;
    try {
      const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
      const fetchLimit = limit * 4;

      return await this._fetchWithBuffer({
        bufferKey,
        limit,
        lastDoc,
        fetcher: async (cursor) => {
          const cursorTs = this._parseCursorTimestamp(cursor);
          const excludedIds = this._parseCursorExcludedIds(cursor);
          const [hiddenAuthors, { snapshot, usedUnorderedFallback }] = await Promise.all([
            hiddenAuthorsPromise,
            this._queryPostsWithSparkFallback({
              filters: this._publicPostFilters(),
              cursorTs,
              fetchLimit,
              hintKey: 'feed_public_order',
            }),
          ]);

          const visibleItems = [];
          const scanned = [];
          let rawCount = 0;
          snapshot.forEach((doc) => {
            rawCount += 1;
            const data = doc.data();
            const createdAt = data.createdAt?.toDate?.() || (data.createdAt ? new Date(data.createdAt) : new Date());
            scanned.push({ id: doc.id, createdAt });
            if (excludedIds.has(doc.id)) return;
            if (!this._isPostVisibleForViewer(data, userId, hiddenAuthors)) return;
            const hasMedia =
              (Array.isArray(data.media) && data.media.length > 0) ||
              Boolean(data.imageUrl || data.videoUrl || data.muxPlaybackId || data.audioUrl) ||
              ['image', 'video', 'media', 'carousel', 'audio'].includes(data.type);
            if (hasMedia) {
              visibleItems.push({
                id: doc.id,
                ...data,
                _source: 'media',
                _score: (typeof data.personalizationScore === 'number' && data.personalizationScore > 0)
                  ? data.personalizationScore
                  : undefined,
                createdAt,
                updatedAt: data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : new Date()),
              });
            }
          });
          if (usedUnorderedFallback && visibleItems.length > 1) {
            visibleItems.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
          }

          const rawHasMore = !usedUnorderedFallback && rawCount >= fetchLimit;
          const meta = this._attachChronologicalCursor([], scanned, rawHasMore);
          return {
            visibleItems,
            rawCount,
            rawHasMore,
            boundaryCursor: meta._rawCursor || null,
          };
        },
      });
    } catch (error) {
      logger.warn('Media feed source failed', { userId, error: error?.message });
      if (throwOnError) throw error;
      return [];
    }
  }

  /**
   * Active paid promotions (`boostPost` writes `boosted_posts/{postId}` after
   * debiting coins). Bounded, index-backed (composite `expiresAt` + `__name__`),
   * and best-effort: a denied read (private/blocked author) is simply dropped so
   * one bad row cannot fail the whole feed. Each returned post is tagged
   * `isBoosted` for the ranking multiplier in `_scoreAndRankPostsOptimized`.
   */
  async _getBoostedPosts(userId, options) {
    if (options?.prefetchedPromise) return options.prefetchedPromise;
    if (this.offlineMode) return [];
    const limit = options?.limit || FEED_CONFIG.MONETISATION.BOOST_FETCH_LIMIT;
    try {
      const { collection, query, where, orderBy, limit: fLimit, getDocs, getDoc, doc, getAll } = this.firestoreMethods;
      const snap = await getDocs(query(
        collection(this.firestore, FEED_CONFIG.MONETISATION.BOOSTED_COLLECTION),
        where('expiresAt', '>', Date.now()),
        orderBy('expiresAt', 'asc'),
        fLimit(Math.min(limit, FEED_CONFIG.MONETISATION.BOOST_FETCH_LIMIT)),
      ));
      if (snap.empty) return [];

      const hiddenAuthors = await this._getHiddenAuthorsCached(userId);
      const boostByPostId = new Map();
      for (const boostDoc of snap.docs) {
        const boost = boostDoc.data();
        if (!boost.postId || hiddenAuthors.has(boost.userId)) continue;
        boostByPostId.set(boost.postId, boost);
      }
      if (boostByPostId.size === 0) return [];

      // One batched read for the whole promotion page, not one `get` per boost.
      const refs = [...boostByPostId.keys()].map((postId) => doc(this.firestore, 'posts', postId));
      const postSnaps = typeof getAll === 'function'
        ? await getAll(...refs)
        : await Promise.all(refs.map((ref) => getDoc(ref).catch(() => null)));
      const posts = [];
      for (const postSnap of postSnaps) {
        if (!postSnap || !postSnap.exists()) continue;
        const data = postSnap.data();
        if (data.isDeleted === true) continue;
        if (isPostExpired(data)) continue;
        if (data.status && data.status !== 'published') continue;
        if (data.authorIsPrivate !== false) continue;
        if (data.visibility && data.visibility !== 'public') continue;
        if (hiddenAuthors.has(data.authorId || data.userId)) continue;
        const boost = boostByPostId.get(postSnap.id);
        posts.push({
          id: postSnap.id,
          ...data,
          _source: 'boosted',
          _score: 0.5,
          isBoosted: true,
          boostExpiresAt: boost?.expiresAt,
          createdAt: data.createdAt?.toDate?.() || new Date(),
        });
      }
      return posts;
    } catch (error) {
      logger.warn('Boosted posts source failed', { userId, error: error?.message });
      return [];
    }
  }

  async _getLatestFeed(userId, options) {
    if (this.offlineMode) {
      return { success: false, feed: [], nextCursor: null, hasMore: false, error: 'FEED_OFFLINE' };
    }
    await this._ensureInitialized();
    if (this.offlineMode) {
      return { success: false, feed: [], nextCursor: null, hasMore: false, error: 'FEED_OFFLINE' };
    }
    return trackLoadSpan(
      {
        category: 'feed',
        label: 'Feed: latest',
        detail: options?.lastDoc ? 'next page' : 'initial page',
        signal: options?.signal,
      },
      async (span) => {
        try {
          const { limit = 20, lastDoc, forceRefresh, signal } = options;
          if (signal?.aborted) {
            const aborted = new Error('Feed request aborted');
            aborted.name = 'AbortError';
            throw aborted;
          }
          const cacheKey = `latest_${userId}_${limit}_${this._serializeCursorKey(lastDoc)}`;
          if (!forceRefresh) {
            const cached = this.cache.get(cacheKey);
            if (cached && Date.now() - cached.timestamp < FEED_CONFIG.PERFORMANCE.PAGE_CACHE_TTL) {
              span?.setOutcome?.('hit');
              const liveFeed = Array.isArray(cached.data?.feed)
                ? cached.data.feed.filter((post) => post?.isAd || !isPostExpired(post))
                : cached.data?.feed;
              return { ...cached.data, feed: liveFeed, cached: true };
            }
          }
          const hiddenAuthorsPromise = this._getHiddenAuthorsCached(userId);
          const excludedIds = this._parseCursorExcludedIds(lastDoc);
          const postsRef = this.firestoreMethods.collection(this.firestore, 'posts');
          const hintKey = 'feed_public_order';

          const buildLatestQuery = async () => {
            let q = this.firestoreMethods.query(
              postsRef,
              ...this._publicPostFilters(),
              this.firestoreMethods.orderBy('createdAt', 'desc'),
              this.firestoreMethods.limit(limit)
            );
            if (lastDoc && lastDoc.postId) {
              const lastDocSnap = await this.firestoreMethods.getDoc(this.firestoreMethods.doc(this.firestore, 'posts', lastDoc.postId));
              if (lastDocSnap.exists()) {
                q = this.firestoreMethods.query(q, this.firestoreMethods.startAfter(lastDocSnap));
              } else {
                const fallbackTs = this._parseCursorTimestamp(lastDoc);
                if (fallbackTs) {
                  q = this.firestoreMethods.query(
                    postsRef,
                    ...this._publicPostFilters(),
                    this.firestoreMethods.where('createdAt', '<', fallbackTs),
                    this.firestoreMethods.orderBy('createdAt', 'desc'),
                    this.firestoreMethods.limit(limit)
                  );
                }
              }
            }
            return q;
          };

          const queryPosts = async () => {
            if (hasSparkIndexHint(hintKey)) {
              if (lastDoc) return { earlyEmpty: true };
              const snap = await this.firestoreMethods.getDocs(
                this.firestoreMethods.query(postsRef, ...this._publicPostFilters(), this.firestoreMethods.limit(Math.max(limit * 2, 30)))
              );
              return { snapshot: snap, usedUnorderedFallback: true };
            }
            try {
              // buildLatestQuery() already applies `limit`, but the cost guard
              // cannot see inside a builder function. Re-assert the bound at the
              // call site so the read is provably bounded (a redundant limit on
              // the same value is a no-op for Firestore).
              const snap = await this.firestoreMethods.getDocs(
                this.firestoreMethods.query(await buildLatestQuery(), this.firestoreMethods.limit(limit))
              );
              return { snapshot: snap, usedUnorderedFallback: false };
            } catch (idxErr) {
              if (!isMissingIndexError(idxErr)) throw idxErr;
              markSparkIndexMissing(hintKey);
              if (lastDoc) return { earlyEmpty: true };
              const snap = await this.firestoreMethods.getDocs(
                this.firestoreMethods.query(postsRef, ...this._publicPostFilters(), this.firestoreMethods.limit(Math.max(limit * 2, 30)))
              );
              return { snapshot: snap, usedUnorderedFallback: true };
            }
          };

          const [hiddenAuthors, queryOutcome] = await Promise.all([
            hiddenAuthorsPromise,
            queryPosts(),
          ]);
          if (queryOutcome.earlyEmpty) {
            return { success: true, feed: [], nextCursor: null, hasMore: false };
          }
          const { snapshot, usedUnorderedFallback } = queryOutcome;

      const posts = [];
      const seenIds = new Set();
      snapshot.forEach(doc => {
        if (excludedIds.has(doc.id) || seenIds.has(doc.id)) return;
        const data = doc.data();
        if (!this._isPostVisibleForViewer(data, userId, hiddenAuthors)) return;
        seenIds.add(doc.id);
        posts.push({
          id: doc.id,
          ...data,
          _source: 'latest',
          createdAt: data.createdAt?.toDate?.() || new Date(),
          updatedAt: data.updatedAt?.toDate?.() || new Date()
        });
      });
      if (usedUnorderedFallback && posts.length > 1) {
        posts.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
      }
      const page = usedUnorderedFallback ? posts.slice(0, limit) : posts;
      const snapDocs = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
      const snapCount = snapDocs.length || snapshot?.size || page.length;
      const lastSnapDoc = snapDocs.length > 0 ? snapDocs[snapDocs.length - 1] : null;
      const hasMore = !usedUnorderedFallback && snapCount >= limit && Boolean(lastSnapDoc || page.length > 0);
      const nextCursor = hasMore
        ? {
            postId: lastSnapDoc?.id || posts[posts.length - 1]?.id,
            c: (
              lastSnapDoc?.data?.()?.createdAt?.toDate?.() ||
              posts[posts.length - 1]?.createdAt ||
              new Date()
            ).toISOString(),
          }
        : null;
      // `posts/{id}.stats.*` is seeded 0 and never written (every mutation
      // increments a sharded `counter_shards` doc), so overlay the sums before
      // returning — otherwise the latest tab renders fabricated zeros (N444).
      await this._overlayFeedCounters({ latest: posts });
      const result = { success: true, feed: posts, nextCursor, hasMore };
      this.cache.set(cacheKey, { data: result, timestamp: Date.now() });
      return result;
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          logger.error('Latest feed error:', error);
          // Fail closed: an empty page that claims success would be cached as
          // "no posts" and stop pagination. Surface the failure instead.
          return { success: false, feed: [], nextCursor: null, hasMore: false, error: error?.message || 'latest-feed-failed' };
        }
      }
    );
  }

  async _getMLPersonalizedFeed(userId, options) {
    if (this.offlineMode) return null;
    const lastPostId = typeof options.lastDoc === 'string'
      ? options.lastDoc
      : (options.lastDoc?.p || options.lastDoc?.postId || null);
    const cacheKey = `ml_${userId}_${options.limit}_${this._serializeCursorKey(lastPostId)}`;
    const cached = this.mlCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < FEED_CONFIG.ALGORITHM.ML_CACHE_TTL) {
      const liveFeed = Array.isArray(cached.data?.feed)
        ? cached.data.feed.filter((post) => post?.isAd || !isPostExpired(post))
        : cached.data?.feed;
      return { ...cached.data, feed: liveFeed };
    }
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const data = await callFunction(FUNCTIONS.GET_PERSONALIZED_FEED_ML, {
        userId, limit: options.limit, lastPostId,
      });
      if (data && data.feed) {
        const hiddenAuthors = await this._getHiddenAuthorsCached(userId);
        const feed = data.feed
          .filter((post) => this._isPostVisibleForViewer(post, userId, hiddenAuthors))
          .map(post => ({ ...post, _source: 'ml' }));
        const payload = { feed, nextCursor: data.nextCursor, hasMore: data.hasMore ?? Boolean(data.nextCursor) };
        this._setBoundedMap(this.mlCache, cacheKey, { data: payload, timestamp: Date.now() }, 30);
        return payload;
      }
    } catch (error) {
      logger.warn('ML feed source unavailable; falling back to local ranking', { userId, error: error?.message });
    }
    return null;
  }

  async getSmartFeed(userId, options = {}) {
    const startTime = Date.now();
    const operationId = `feed_${Date.now()}_${Math.random().toString(36).substr(2,9)}`;
    const limit = options.limit || FEED_CONFIG.ALGORITHM.DEFAULT_PAGE_LIMIT;
    const lastDoc = options.lastDoc || null;
    const feedType = options.feedType || 'for_you';
    const forceRefresh = options.forceRefresh || false;
    const signal = options.signal || null;

    if (feedType === 'latest') {
      return this._getLatestFeed(userId, { limit, lastDoc, forceRefresh, signal });
    }

    return trackLoadSpan(
      {
        category: 'feed',
        label: `Feed: ${feedType}`,
        detail: lastDoc ? 'next page' : 'initial page',
        signal,
      },
      async (span) => {
        try {
          rateLimiter.checkAndHit(`feed:req:${userId}`, { max: 60, windowMs: 60000 });

          const result = await raceWithTimeout(
            this._generateFeed(userId, options, startTime, operationId, limit, lastDoc, forceRefresh, feedType),
            15000,
            { timeoutError: 'Timeout' }
          );
          if (result?.cached) span?.setOutcome?.('hit');

          const auditRl = rateLimiter.checkAndHit(`feed:audit:${userId}`, { max: 1, windowMs: 60000 });
          if (auditRl.allowed) {
            auditLogger.log('feed.generated', { userId, meta: { feedType, limit, operationId } });
          }
          return result;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      logger.error('Feed generation failed', { error: error.message, userId, feedType });
      if (error?.hiddenAuthorsUnavailable || error?.code === 'hidden-authors-unavailable') {
        // Serving the fallback here would bypass the safety filter that just
        // failed. Withhold the page and surface a retryable error instead.
        return {
          success: false,
          feed: [],
          nextCursor: null,
          hasMore: false,
          error: 'Safety filters are unavailable. Please retry.',
          metadata: { isFallback: false, error: 'hidden-authors-unavailable' },
          operationId,
          duration: Date.now() - startTime
        };
      }
      const isScopedTab = feedType === 'following' || feedType === 'friends' || feedType === 'media';
      if (lastDoc) {
        const decodedFallback = this._decodeCursor(lastDoc);
        const fallbackSourceCursor =
          decodedFallback?.s?.for_you ||
          decodedFallback?.s?.discover ||
          decodedFallback?.s?.trending ||
          decodedFallback?.s?.following ||
          (decodedFallback?.c || decodedFallback?.p ? { t: decodedFallback.c, i: decodedFallback.p } : null);
        const fallback = (!isScopedTab && fallbackSourceCursor)
          ? await this._getFallbackSimpleFeed(userId, { limit, lastDoc: fallbackSourceCursor }, 'for_you')
          : [];
        const posts = fallback.slice(0, limit);
        if (posts.length > 0) {
          const fallbackCursorObj = this._buildCursorObject(posts, { for_you: fallback });
          const fallbackCursorStr = this._encodeCursor(fallbackCursorObj);
          const fallbackHasMore = Boolean(fallback._hasMore && fallbackCursorStr);
          return {
            success: true,
            feed: posts,
            nextCursor: fallbackCursorStr || lastDoc,
            hasMore: fallbackHasMore,
            metadata: { isFallback: true, resumedPagination: true, error: error.message },
            operationId,
            duration: Date.now() - startTime
          };
        }
        // Preserve cursor and continuity so transient scroll errors offer retry
        // instead of prematurely claiming the feed has reached the end.
        return {
          success: false,
          feed: [],
          nextCursor: lastDoc,
          hasMore: true,
          error: error.message || 'Could not load more posts',
          metadata: { isFallback: true, resumedPagination: false, error: error.message },
          operationId,
          duration: Date.now() - startTime
        };
      }
      // Scoped tabs (following, friends, media) must never be backfilled with
      // arbitrary public posts on error — report the error cleanly so Retry renders.
      if (isScopedTab) {
        return {
          success: false,
          feed: [],
          nextCursor: null,
          hasMore: false,
          error: error.message || 'Could not load feed',
          metadata: { isFallback: false, error: error.message },
          operationId,
          duration: Date.now() - startTime
        };
      }
      const fallback = await this._getFallbackFeed(userId, { limit });
      const posts = fallback.slice(0, limit);
      const fallbackCursorObj = posts.length > 0 ? this._buildCursorObject(posts, { for_you: fallback }) : null;
      const fallbackCursorStr = this._encodeCursor(fallbackCursorObj);
      const fallbackHasMore = Boolean(posts.length > 0 && fallback._hasMore && fallbackCursorStr);
      // A degraded source may still yield a fallback feed — serve it, but mark
      // it. When the fallback is also empty the generation genuinely failed and
      // must be reported as such: `success: true` + `feed: []` would render the
      // "no posts yet" empty state instead of an error with retry.
        return {
          success: posts.length > 0,
          feed: posts,
          nextCursor: fallbackCursorStr,
          hasMore: fallbackHasMore,
          error: error.message,
          metadata: { isFallback: true, error: error.message },
          operationId,
          duration: Date.now() - startTime
        };
      }
    });
  }

  async _generateFeed(userId, options, startTime, operationId, limit, lastDoc, forceRefresh, feedType) {
    const signal = options?.signal || null;
    const assertActive = () => {
      if (!signal?.aborted) return;
      const aborted = new Error('Feed request aborted');
      aborted.name = 'AbortError';
      throw aborted;
    };
    assertActive();
    if (this.offlineMode) {
      const recovered = await this._retryOfflineInit();
      if (!recovered) {
        // An outage must never look like an empty platform. The screen has a
        // real error/retry state for this; `success: true, feed: []` did not.
        return {
          success: false,
          feed: [],
          nextCursor: null,
          hasMore: false,
          error: 'FEED_OFFLINE',
          metadata: { isFallback: false, error: 'FEED_OFFLINE' },
          operationId,
          duration: Date.now() - startTime
        };
      }
    }

    if (!forceRefresh && !this._canMakeRequest(userId, 'getSmartFeed')) {
      const cached = this._getPageFromCache(userId, limit, lastDoc, feedType);
      if (cached) return { ...cached, rateLimited: true, cached: true, operationId, duration: Date.now() - startTime };
    }

    await this._ensureInitialized();
    assertActive();

    if (!forceRefresh) {
      const cached = this._getPageFromCache(userId, limit, lastDoc, feedType);
      if (cached) return { ...cached, cached: true, operationId, duration: Date.now() - startTime };
    }

    if (!lastDoc || forceRefresh) {
      for (const bufKey of Array.from(this._sourceBuffers.keys())) {
        if (bufKey.endsWith(`:${userId}`)) this._sourceBuffers.delete(bufKey);
      }
    }

    const expGroup = this._getUserExperimentGroup(userId);
    const decodedCursor = lastDoc ? this._decodeCursor(lastDoc) : null;
    const sourceCursors = decodedCursor ? (decodedCursor.s || decodedCursor.sources || null) : null;
    const pageLimit = Math.min(limit || 20, FEED_CONFIG.ALGORITHM.MAX_POSTS_PER_SOURCE);
    const cursorFor = (name) => sourceCursors?.[name] || sourceCursors?.sources?.[name] || null;
    const isForYouTab = feedType === 'for_you' || feedType === 'foryou';
    const isMlPath = expGroup === 'ml_personalized' && featureFlagService.isEnabled('feed.ml_ranking');

    // Start primary source queries concurrently with session/prefs/interest metadata
    // instead of serializing a full Firestore RTT before querying posts.
    const prefetchedSources = {};
    if (!isMlPath) {
      const prefetchOpts = {
        ...options,
        limit: pageLimit,
        isFirstPage: !lastDoc,
        feedType,
      };
      const exhaustedSource = () => Object.assign([], { _hasMore: false, _rawHasMore: false });
      if (feedType === 'following') {
        const fc = cursorFor('following');
        prefetchedSources.following = fc?.done ? Promise.resolve(exhaustedSource()) : this._getFollowingFeedEfficient(userId, { ...prefetchOpts, throwOnError: true, lastDoc: fc?.o || fc });
      } else if (feedType === 'friends') {
        const frc = cursorFor('friends');
        prefetchedSources.friends = frc?.done ? Promise.resolve(exhaustedSource()) : this._getFriendsFeedEfficient(userId, { ...prefetchOpts, throwOnError: true, lastDoc: frc });
      } else if (feedType === 'trending') {
        const tc = cursorFor('trending');
        prefetchedSources.trending = tc?.done ? Promise.resolve(exhaustedSource()) : this._getTrendingFeedPaginated(userId, { ...prefetchOpts, lastDoc: tc });
      } else if (feedType === 'discover') {
        const dc = cursorFor('discover');
        prefetchedSources.discover = dc?.done ? Promise.resolve(exhaustedSource()) : this._getDiscoverFeedPaginated(userId, {}, { ...prefetchOpts, lastDoc: dc });
      } else if (feedType === 'media') {
        const mc = cursorFor('media');
        const vc = cursorFor('videos');
        prefetchedSources.media = mc?.done ? Promise.resolve(exhaustedSource()) : this._getMediaFeedPaginated(userId, { ...prefetchOpts, throwOnError: true, lastDoc: mc });
        prefetchedSources.videos = vc?.done ? Promise.resolve(exhaustedSource()) : this._getVideoFeedPaginated(userId, { ...prefetchOpts, lastDoc: vc });
      } else if (feedType === 'videos' || feedType === 'sparks') {
        const vc = cursorFor('videos');
        prefetchedSources.videos = vc?.done ? Promise.resolve(exhaustedSource()) : this._getVideoFeedPaginated(userId, { ...prefetchOpts, lastDoc: vc });
      } else if (isForYouTab) {
        const earlyWeights = this.configCache.weights || FEED_CONFIG.ALGORITHM.BASE_WEIGHTS;
        if (earlyWeights.following > 0.1 && !cursorFor('following')?.done) {
          prefetchedSources.following = this._getFollowingFeedEfficient(userId, {
            ...prefetchOpts,
            followingLimit: 100,
            lastDoc: cursorFor('following')?.o || cursorFor('following'),
          });
        } else if (earlyWeights.following > 0.1 && cursorFor('following')?.done) {
          prefetchedSources.following = Promise.resolve(exhaustedSource());
        }
        if (earlyWeights.for_you > 0.1 && !cursorFor('for_you')?.done) {
          prefetchedSources.for_you = this._getForYouFeedFromServer(userId, { ...prefetchOpts, lastDoc: cursorFor('for_you') });
        } else if (earlyWeights.for_you > 0.1 && cursorFor('for_you')?.done) {
          prefetchedSources.for_you = Promise.resolve(exhaustedSource());
        }
        if (earlyWeights.videos >= 0.03 && !cursorFor('videos')?.done) {
          prefetchedSources.videos = this._getVideoFeedPaginated(userId, { ...prefetchOpts, lastDoc: cursorFor('videos') });
        } else if (earlyWeights.videos >= 0.03 && cursorFor('videos')?.done) {
          prefetchedSources.videos = Promise.resolve(exhaustedSource());
        }
        if (!lastDoc) {
          prefetchedSources.boosted = this._getBoostedPosts(userId, { limit: pageLimit });
        }
      }
    }

    const needFollowingAffinity = isForYouTab && !prefetchedSources.following;
    const [sessionRes, weightsRes, userWeightsRes, userPrefsRes, , interestVectorRes, followingEdgesRes] = await Promise.allSettled([
      this._loadSessionState(userId),
      this._loadWeightsFromConfig(),
      this._getUserFeedWeights(userId),
      this._getUserPreferencesCached(userId),
      this._getHiddenAuthorsCached(userId),
      this.getUserInterestVector(userId),
      needFollowingAffinity
        ? import('./socialGraphService.js')
            .then(({ getSocialGraphService }) => getSocialGraphService().listEdges(userId, 'following', { limit: 120 }))
            .catch(() => ({ ids: [] }))
        : Promise.resolve({ ids: [] }),
    ]);

    const interestVector = interestVectorRes.status === 'fulfilled' && interestVectorRes.value
      ? interestVectorRes.value
      : {};
    const followingSet = new Set(
      followingEdgesRes.status === 'fulfilled' && Array.isArray(followingEdgesRes.value?.ids)
        ? followingEdgesRes.value.ids
        : []
    );

    const baseSessionState = sessionRes.status === 'fulfilled' && sessionRes.value
      ? sessionRes.value
      : { sessionSeed: Math.random(), lastAuthor: null, seenPosts: [], hiddenPosts: [], notInterested: [], topicStreaks: {} };
    const persistentFeedback = await this._loadPersistentFeedback(userId);
    const sessionState = this._mergePersistentFeedback(baseSessionState, persistentFeedback);
    let sessionSeed = sessionState.sessionSeed;
    let hiddenPosts = new Set(sessionState.hiddenPosts || []);
    let notInterestedPosts = new Set(sessionState.notInterested || []);
    let topicStreaks = sessionState.topicStreaks || {};
    const seenKey = `${userId}:${feedType}`;
    if (isForYouTab) {
      this._mergeSeenPosts(seenKey, sessionState.seenPosts);
    }
    this.notInterestedPosts.set(userId, notInterestedPosts);
    const seenPostIds = this._getSeenSet(seenKey);
    let scrollSeenIds = this._activeScrollSeen.get(seenKey);
    if (!lastDoc || !scrollSeenIds) {
      scrollSeenIds = new Set();
      this._activeScrollSeen.set(seenKey, scrollSeenIds);
    }
    let dynamicWeights = weightsRes.status === 'fulfilled' && weightsRes.value
      ? { ...weightsRes.value }
      : { ...FEED_CONFIG.ALGORITHM.BASE_WEIGHTS };

    if (expGroup === 'weight_tuning') {
      dynamicWeights = { ...dynamicWeights, following: Math.min(0.6, dynamicWeights.following + 0.05) };
      const total = Object.values(dynamicWeights).reduce((s, w) => s + w, 0);
      Object.keys(dynamicWeights).forEach(k => dynamicWeights[k] /= total);
    } else if (isMlPath) {
      const mlFeed = await this._getMLPersonalizedFeed(userId, { limit, lastDoc });
      if (mlFeed && mlFeed.feed && mlFeed.feed.length > 0) {
        const excludeOnPage = lastDoc ? scrollSeenIds : new Set();
        const hidden = await this._getHiddenAuthorsCached(userId);
        const boosted = lastDoc ? [] : await this._getBoostedPosts(userId, { limit: pageLimit }).catch(() => []);
        const seenOnPage = new Set();
        const newPosts = [...mlFeed.feed, ...boosted]
          .filter((p) => {
            if (!p?.id || excludeOnPage.has(p.id) || seenOnPage.has(p.id)) return false;
            if (!this._isPostVisibleForViewer(p, userId, hidden)) return false;
            if (hiddenPosts.has(p.id) || notInterestedPosts.has(p.id)) return false;
            seenOnPage.add(p.id);
            return true;
          })
          .map((p) => {
            if (!seenPostIds.has(p.id)) return p;
            const score = Number(p.personalizationScore);
            // A missing score is not a neutral 1.0: inventing one re-ranks an
            // unseen post as if the model had scored it.
            return { ...p, personalizationScore: (Number.isFinite(score) ? score : 0) * 0.38 };
          });
        if (newPosts.length > 0) {
          // The ML rail must pass through the same diversity, monetization and
          // paid-boost pipeline as every other feed. Returning the raw ML page
          // made experiment users the only cohort with no ads or boost signal.
          let ranked = this._applySessionBoosts(userId, newPosts);
          if (featureFlagService.isEnabled('feed.diversity_rerank')) {
            ranked = this._applyDiversityOptimized(ranked, userId, limit, sessionSeed, topicStreaks);
          }
          ranked = await this._insertMonetizationOptimized(ranked, userId, options);
          const finalFeed = this._finalizeFeedOptimized(ranked, userId, options);
          await this._overlayFeedCounters({ ml: finalFeed });
          finalFeed.forEach((p) => { if (p?.id && !p.isAd) scrollSeenIds.add(p.id); });
          const nextCursor = mlFeed.nextCursor || this._encodeCursorFromFeed(finalFeed);
          const mlHasMore = Boolean((mlFeed.hasMore ?? Boolean(mlFeed.nextCursor)) && nextCursor);
          this._recordSeenPosts(seenKey, finalFeed);
          this._saveSessionState(userId, {
            sessionSeed,
            lastAuthor: this._getLastAuthor(userId),
            seenPosts: (this.feedHistory.get(seenKey)?.posts || []).map(p => p.id),
            hiddenPosts: Array.from(hiddenPosts),
            notInterested: Array.from(notInterestedPosts),
            topicStreaks,
          });
          this._cachePage(userId, limit, lastDoc, { feed: finalFeed, nextCursor, hasMore: mlHasMore }, feedType);
          setTimeout(() => this._prefetchAds(userId), FEED_CONFIG.MONETISATION.AD_PREFETCH_DELAY);
          return {
            success: true,
            feed: finalFeed,
            nextCursor,
            hasMore: mlHasMore,
            metadata: { operationId, experimentGroup: expGroup, mlRanked: true },
            operationId,
            duration: Date.now() - startTime
          };
        }
      }
    }

    const userWeights = userWeightsRes.status === 'fulfilled' ? userWeightsRes.value : null;
    if (userWeights) {
      dynamicWeights = { ...dynamicWeights, ...userWeights };
      const total = Object.values(dynamicWeights).reduce((s, w) => s + w, 0);
      if (Math.abs(total - 1) > 0.01) Object.keys(dynamicWeights).forEach(k => dynamicWeights[k] /= total);
    }

    const userPreferences = userPrefsRes.status === 'fulfilled' && userPrefsRes.value ? userPrefsRes.value : {};

    let workingCursor = lastDoc;
    let workingSourceCursors = sourceCursors;
    let feedSources = null;
    let explainedFeed = [];
    let nextCursorObj = null;
    let nextCursorString = null;
    let anySourceHasMore = false;

    for (let skipHop = 0; skipHop < 2; skipHop++) {
      feedSources = await this._fetchOptimizedSources(userId, userPreferences, dynamicWeights, {
        ...options,
        limit,
        lastDoc: workingSourceCursors,
        isFirstPage: !workingCursor,
        feedType,
        _prefetched: skipHop === 0 ? prefetchedSources : {},
      });
      // Firestore reads are not cancellable. Stop before ranking, bucketing and
      // cache writes once the caller has superseded this page, otherwise a
      // cancelled route transition still burns CPU and can publish a stale page.
      assertActive();

      if (followingSet.size === 0 && Array.isArray(feedSources.following)) {
        feedSources.following.forEach((p) => { if (p?.authorId) followingSet.add(p.authorId); });
      }

      let scoredPosts = this._scoreAndRankPostsOptimized(feedSources, userId, dynamicWeights, sessionSeed, hiddenPosts, seenPostIds, {
        allowSeenFallback: true,
        targetLimit: limit,
        interestVector,
        followingSet,
        notInterestedPosts,
        excludeIds: workingCursor ? scrollSeenIds : null,
      });
      scoredPosts = this._applySessionBoosts(userId, scoredPosts);
      scoredPosts = scoredPosts.filter(p => !notInterestedPosts.has(p.id));
      let diversified = featureFlagService.isEnabled('feed.diversity_rerank')
        ? this._applyDiversityOptimized(scoredPosts, userId, limit, sessionSeed, topicStreaks)
        : scoredPosts;
      if (isForYouTab) {
        const discoveryPool = [
          ...(Array.isArray(feedSources.for_you) ? feedSources.for_you : []),
          ...(Array.isArray(feedSources.discover) ? feedSources.discover : []),
        ];
        diversified = this._ensureGlobalDiscovery(diversified, discoveryPool, userId, {
          limit,
          followingSet,
          hiddenPosts,
          excludeIds: workingCursor ? scrollSeenIds : null,
        });
      }
      const monetisedFeed = await this._insertMonetizationOptimized(diversified, userId, options);
      const finalFeed = this._finalizeFeedOptimized(monetisedFeed, userId, options);
      // Ranking reads the server-mirrored `stats`; only the page that ships is
      // overlaid from shards, so discarded candidates cost no counter reads.
      await this._overlayFeedCounters({ final: finalFeed });
      finalFeed.forEach((p) => { if (p?.id && !p.isAd) scrollSeenIds.add(p.id); });

      explainedFeed = finalFeed.map(p => ({
        ...p,
        _rankingReason: this._generateRankingReason(p, feedSources)
      }));

      nextCursorObj = this._buildCursorObject(explainedFeed, feedSources);
      nextCursorString = this._encodeCursor(nextCursorObj);
      anySourceHasMore = Object.entries(feedSources).some(
        ([k, list]) => k !== 'sponsored' && k !== 'boosted' && Array.isArray(list) && (list._hasMore === true || list._rawHasMore === true)
      );

      const organicCount = explainedFeed.filter((p) => !p?.isAd).length;
      if (organicCount > 0 || !anySourceHasMore || !nextCursorObj?.s) {
        break;
      }
      workingCursor = nextCursorString;
      workingSourceCursors = nextCursorObj.s;
    }

    if (nextCursorObj) {
      this.cursorStore.set(userId, nextCursorObj);
    }
    const hasMore = (nextCursorString != null) && anySourceHasMore;

    this._recordSeenPosts(seenKey, explainedFeed);
    this._saveSessionState(userId, {
      sessionSeed,
      lastAuthor: this._getLastAuthor(userId),
      seenPosts: (this.feedHistory.get(seenKey)?.posts || []).map(p => p.id),
      hiddenPosts: Array.from(hiddenPosts),
      notInterested: Array.from(notInterestedPosts),
      topicStreaks,
    });
    this._cachePage(userId, limit, lastDoc, {
      feed: explainedFeed,
      nextCursor: nextCursorString,
      hasMore,
      metadata: {
        generatedAt: new Date().toISOString(),
        sourceCounts: this._countSources(feedSources),
        weights: dynamicWeights,
        algorithmVersion: this.algorithmVersion,
        experimentGroup: expGroup,
        page: lastDoc ? 'next' : 'first',
        sessionSeed,
      }
    }, feedType);

    setTimeout(() => this._prefetchAds(userId), FEED_CONFIG.MONETISATION.AD_PREFETCH_DELAY);
    return {
      success: true,
      feed: explainedFeed,
      nextCursor: nextCursorString,
      hasMore,
      metadata: { operationId, experimentGroup: expGroup },
      operationId,
      duration: Date.now() - startTime
    };
  }

  _generateRankingReason(post, _sources) {
    if (post.isSponsored) return 'Sponsored content';
    if (post._source === 'following') return 'You follow this creator';
    if (post._source === 'trending') return 'Trending in your region';
    if (post._source === 'for_you') return 'Based on your interests';
    if (post._source === 'discover') return 'Discover something new';
    if (post._source === 'media') return 'Media highlight';
    return 'Appears in your feed';
  }

  async _fetchOptimizedSources(userId, preferences, weights, options) {
    const sources = {};
    const sourceErrors = {};
    const { limit, lastDoc, feedType, isFirstPage, _prefetched = {} } = options;
    const pageLimit = Math.min(limit || 20, FEED_CONFIG.ALGORITHM.MAX_POSTS_PER_SOURCE);
    const sourcePromises = [];
    const cursorFor = (name) => lastDoc?.[name] || lastDoc?.sources?.[name] || null;
    const SECONDARY_SOURCES = new Set(['videos', 'sponsored', 'boosted']);
    const PRIMARY_TIMEOUT = adaptiveTimeoutMs(FEED_CONFIG.PERFORMANCE.REQUEST_TIMEOUT);
    const SECONDARY_TIMEOUT = Math.min(adaptiveTimeoutMs(2200), PRIMARY_TIMEOUT);

    const addSource = (sourceName, promise) => {
      sourcePromises.push({
        sourceName,
        secondary: SECONDARY_SOURCES.has(sourceName),
        promise: Promise.resolve(promise)
          .then((posts) => { sources[sourceName] = posts; })
          .catch((err) => { sourceErrors[sourceName] = err || new Error(`${sourceName} failed`); }),
      });
    };

    const exhaustedSource = () => Object.assign([], { _hasMore: false, _rawHasMore: false });
    const addSourceIfActive = (sourceName, factory) => {
      if (_prefetched[sourceName]) {
        addSource(sourceName, _prefetched[sourceName]);
        return;
      }
      if (cursorFor(sourceName)?.done) {
        sources[sourceName] = exhaustedSource();
        return;
      }
      addSource(sourceName, factory());
    };

    if (feedType === 'following') {
      addSourceIfActive('following', () => this._getFollowingFeedEfficient(userId, { ...options, throwOnError: true, limit: pageLimit, lastDoc: cursorFor('following')?.o || cursorFor('following') }));
    } else if (feedType === 'friends') {
      addSourceIfActive('friends', () => this._getFriendsFeedEfficient(userId, { ...options, throwOnError: true, limit: pageLimit, lastDoc: cursorFor('friends') }));
    } else if (feedType === 'trending') {
      addSourceIfActive('trending', () => this._getTrendingFeedPaginated(userId, { ...options, limit: pageLimit, lastDoc: cursorFor('trending') }));
    } else if (feedType === 'discover') {
      addSourceIfActive('discover', () => this._getDiscoverFeedPaginated(userId, preferences, { ...options, limit: pageLimit, lastDoc: cursorFor('discover') }));
    } else if (feedType === 'media') {
      addSourceIfActive('media', () => this._getMediaFeedPaginated(userId, { ...options, throwOnError: true, limit: pageLimit, lastDoc: cursorFor('media') }));
      addSourceIfActive('videos', () => this._getVideoFeedPaginated(userId, { ...options, limit: pageLimit, lastDoc: cursorFor('videos') }));
    } else if (feedType === 'videos' || feedType === 'sparks') {
      addSourceIfActive('videos', () => this._getVideoFeedPaginated(userId, { ...options, limit: pageLimit, lastDoc: cursorFor('videos') }));
    } else {
      if (weights.following > 0.1) {
        addSourceIfActive('following', () => this._getFollowingFeedEfficient(userId, {
          ...options,
          limit: pageLimit,
          followingLimit: 100,
          lastDoc: cursorFor('following')?.o || cursorFor('following'),
        }));
      }
      // for_you/trending/discover all run the SAME
      // "newest public posts" query and differ only in client-side scoring.
      // `_scoreAndRankPostsOptimized` keeps the highest-weight source per post,
      // so when for_you is primary the others can never win a post — running
      // them costs 2 extra queries per page (120 reads) and changes nothing.
      const forYouPrimary = weights.for_you > 0.1
        && weights.for_you >= weights.trending
        && weights.for_you >= weights.discover;
      if (weights.for_you > 0.1) {
        addSourceIfActive('for_you', () => this._getForYouFeedFromServer(userId, { ...options, limit: pageLimit, lastDoc: cursorFor('for_you') }));
      }
      if (weights.trending > 0.05 && !forYouPrimary) {
        addSourceIfActive('trending', () => this._getTrendingFeedPaginated(userId, { ...options, limit: pageLimit, lastDoc: cursorFor('trending') }));
      }
      if (weights.discover > 0.03 && !forYouPrimary) {
        addSourceIfActive('discover', () => this._getDiscoverFeedPaginated(userId, preferences, { ...options, limit: pageLimit, lastDoc: cursorFor('discover') }));
      }
      // `>=`, not `>`: the default weight IS 0.03, so the strict compare made
      // this source unreachable for every default viewer. The `postTypes`
      // gate was removed with it — no writer ever populates that field.
      if (weights.videos >= 0.03) {
        addSourceIfActive('videos', () => this._getVideoFeedPaginated(userId, { ...options, limit: pageLimit, lastDoc: cursorFor('videos') }));
      }
      if (weights.sponsored > 0.02 && isFirstPage) {
        addSource('sponsored', this._getSponsoredPosts(userId, { limit: Math.min(2, pageLimit) }));
      }
    }

    // Paid promotions must actually reach viewers: read the active boosts and
    // splice those posts into the ranking pool (best-effort; a denied read for
    // a private/blocked author is dropped inside the helper). Only inject on the
    // first page so pagination does not repeat the same boosted pool.
    if (isFirstPage && feedType !== 'following' && feedType !== 'friends') {
      addSource('boosted', this._getBoostedPosts(userId, { limit: pageLimit, prefetchedPromise: _prefetched.boosted }));
    }

    const timedPromises = sourcePromises.map((entry) => {
      const timeoutMs = entry.secondary ? SECONDARY_TIMEOUT : PRIMARY_TIMEOUT;
      return raceWithTimeout(entry.promise, timeoutMs, { fallback: undefined });
    });
    await Promise.allSettled(timedPromises);

    if (feedType === 'following' && sourceErrors.following && !Array.isArray(sources.following)) {
      throw sourceErrors.following;
    }
    if (feedType === 'friends' && sourceErrors.friends && !Array.isArray(sources.friends)) {
      throw sourceErrors.friends;
    }
    if (feedType === 'media' && sourceErrors.media && !Array.isArray(sources.media) && !Array.isArray(sources.videos)) {
      throw sourceErrors.media;
    }

    const hasPrimaryPosts = Object.entries(sources).some(
      ([k, list]) => k !== 'sponsored' && Array.isArray(list) && list.length > 0
    );
    if (!hasPrimaryPosts && !isFirstPage) {
      const primaryError = Object.entries(sourceErrors)
        .find(([name]) => !SECONDARY_SOURCES.has(name))?.[1];
      if (primaryError) throw primaryError;
    }
    if (!hasPrimaryPosts && isFirstPage && feedType !== 'following' && feedType !== 'friends' && feedType !== 'media') {
      try {
        sources.fallback = await this._getFallbackSimpleFeed(userId, { limit: pageLimit }, feedType || 'for_you');
      } catch (error) { logIgnored('src/services/feedService.js:2240')(error);
        // fallback best-effort
      }
    }

    return sources;
  }

  /**
   * Overlay the sharded post counters onto every fetched feed post *before*
   * scoring. `posts/{id}.stats.{likes,comments,shares,saves,views}` are seeded
   * `0` at create and never written — every mutation routes its increment to a
   * sharded `counter_shards` document (`CountersManager`, inside
   * `firestoreService.toggleLike`/`toggleSave`/`sharePost` and
   * `commentService.createComment`). Without this overlay the fallback ranker
   * read a constant 0 (every post scored identically, so the feed collapsed to
   * pure recency) and the card rendered fabricated zeros. The sponsored/boosted
   * sources already overlay themselves; this covers the rest in one batched
   * `getAll` per chunk. Best-effort: a shard read failure leaves the raw value.
   */
  async _overlayFeedCounters(sources) {
    const allRefs = [];
    const uniqueById = new Map();
    Object.values(sources).forEach((posts) => {
      if (Array.isArray(posts)) {
        posts.forEach((p) => {
          if (p && p.id && !p.isAd) {
            allRefs.push(p);
            if (!uniqueById.has(p.id)) uniqueById.set(p.id, p);
          }
        });
      }
    });
    if (uniqueById.size === 0) return;
    try {
      await countersManager.applyAll({
        items: Array.from(uniqueById.values()),
        collection: 'posts',
        fields: ['likes', 'comments', 'shares', 'saves', 'gifts', 'giftValue', 'views'],
        scope: 'stats',
        maxSyncItems: 10,
        syncTimeoutMs: 2000,
        skipDeferred: true,
      });
      allRefs.forEach((p) => {
        const canonical = uniqueById.get(p.id);
        if (canonical && canonical !== p && canonical.stats) {
          p.stats = canonical.stats;
        }
      });
    } catch (error) {
      logger.warn('Feed counter overlay failed; ranking may be stale', { error: error?.message });
    }
  }

  _scoreAndRankPostsOptimized(
    sources,
    userId,
    dynamicWeights,
    sessionSeed,
    hiddenPosts,
    seenPostIds,
    {
      allowSeenFallback = false,
      targetLimit = 10,
      interestVector = null,
      followingSet = null,
      notInterestedPosts = null,
      excludeIds = null,
    } = {}
  ) {
    const rawPostsMap = new Map();
    const unseenPosts = [];

    Object.entries(sources).forEach(([source, posts]) => {
      if (posts?.length) {
        // `??`, not `||`: BASE_WEIGHTS.latest is deliberately 0.0 (ranked out of
      // the feed), and an experiment weight of 0 must mean 0.
      const weight = dynamicWeights[source] ?? 0.1;
        posts.forEach(p => {
          if (!p || !p.id || hiddenPosts.has(p.id) || excludeIds?.has?.(p.id) || !isSafeFeedItem(p)) return;
          if (!p.isAd && isPostExpired(p)) return;
          const existing = rawPostsMap.get(p.id);
          if (existing) {
            // Deterministic: the strongest source wins regardless of which
            // promise resolved first. Keying the weight on delivery order made
            // the same post rank 7x higher or lower between two refreshes.
            if (weight > existing.weight) {
              existing.weight = weight;
              existing.source = source;
            }
            return;
          }
          const entry = { post: p, source, weight, seen: seenPostIds.has(p.id) };
          rawPostsMap.set(p.id, entry);
          if (!entry.seen) unseenPosts.push(entry);
        });
      }
    });

    const rawPosts = Array.from(rawPostsMap.values());
    let pool = unseenPosts.length > 0 ? [...unseenPosts] : (allowSeenFallback ? [...rawPosts] : []);
    if (allowSeenFallback && unseenPosts.length > 0 && pool.length < targetLimit && rawPosts.length > pool.length) {
      const seenFallback = rawPosts.filter(item => item.seen);
      pool = [...pool, ...seenFallback];
    }
    const allPosts = [];
    const vec = interestVector && typeof interestVector === 'object' ? interestVector : {};
    const hasVector = Object.keys(vec).length > 0;

    pool.forEach(({ post: p, source, weight, seen }) => {
      let baseScore = Number.isFinite(p._score) ? p._score : 1.0;
      if (source !== 'sponsored' && !Number.isFinite(p._score)) {
        baseScore = this._calculateFallbackScore(p);
      } else if (source !== 'sponsored' && baseScore <= 0 && (source === 'for_you' || source === 'discover')) {
        // Ordinary posts carry no `personalizationScore`, so `data.personalizationScore ?? 0`
        // would leave For You and Discover ranked strictly by createdAt if left at 0.
        baseScore = this._calculateFallbackScore(p);
      }

      let finalScore = baseScore * weight;

      if (hasVector && source !== 'sponsored') {
        const tokens = this._extractSignalTokens(p);
        let affinitySum = 0;
        let matches = 0;
        let negCount = 0;
        for (const token of tokens) {
          const v = vec[token];
          if (typeof v === 'number' && Number.isFinite(v)) {
            const signalBoost = token.startsWith('creator:') ? 1.45 : (token.startsWith('type:') ? 1.18 : 1.08);
            affinitySum += v * signalBoost;
            matches += 1;
            if (v < 0) negCount += 1;
          }
        }
        if (matches > 0) {
          const avgSignal = affinitySum / matches;
          const blendedSignal = (affinitySum * 0.45) + (avgSignal * 0.55);
          const affinityMultiplier = Math.max(0.35, Math.min(2.4, 1 + Math.tanh(blendedSignal / 2.8) * 1.05));
          finalScore *= affinityMultiplier;
          if (negCount > 0 && affinitySum < 0) finalScore *= 0.85;
        }
      }

      if (followingSet && followingSet.has(p.authorId) && source !== 'following') {
        finalScore *= 1.32;
      }

      if (notInterestedPosts && notInterestedPosts.size > 0) {
        const topics = Array.isArray(p.topics) ? p.topics : [];
        const tags = Array.isArray(p.hashtags) ? p.hashtags : [];
        if (
          topics.some((t) => notInterestedPosts.has(`topic_${t}`)) ||
          tags.some((t) => notInterestedPosts.has(`tag_${String(t).replace(/^#/, '').toLowerCase()}`)) ||
          (p.authorId && notInterestedPosts.has(`creator_${p.authorId}`))
        ) {
          finalScore *= 0.22;
        }
      }

      // Rich-media quality & creator freshness signal boost
      if (Array.isArray(p.media) && p.media.length > 0 && (p.type === 'video' || p.type === 'image' || p.type === 'carousel')) {
        finalScore *= 1.08;
      }

      if (seen) finalScore *= 0.34;

      if (p.toxicityScore !== undefined) finalScore *= (1 - (p.toxicityScore || 0));
      // A paid, still-active promotion raises the post's rank for every viewer.
      if (p.isBoosted) finalScore *= FEED_CONFIG.MONETISATION.BOOST_RANKING_FACTOR;

      const randomBoost = (this._hashString(p.id + sessionSeed) % 100) / 100;
      if (randomBoost < FEED_CONFIG.RANDOMNESS.EXPLORATION_BOOST) {
        finalScore *= (1 + randomBoost);
      }

      if (isNaN(finalScore)) finalScore = 0;
      p._finalScore = finalScore;
      allPosts.push(p);
    });

    allPosts.sort((a, b) => b._finalScore - a._finalScore);
    return allPosts.slice(0, FEED_CONFIG.ALGORITHM.MAX_TOTAL_FETCH);
  }

  /** Millisecond timestamp from a Date, a Firestore Timestamp, an ISO string or a
   *  `{seconds}` shape. `new Date(timestamp)` alone yields Invalid Date, which
   *  turned the whole score into NaN and ranked a real post last. */
  _toMillis(value) {
    if (!value) return null;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.toDate === 'function') {
      const date = value.toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date.getTime() : null;
    }
    const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  _calculateFallbackScore(post) {
    const w = FEED_CONFIG.ALGORITHM.FALLBACK_SCORE_WEIGHTS;
    const likes = post.stats?.likes ?? post.likeCount ?? post.likes ?? 0;
    const comments = post.stats?.comments ?? post.commentCount ?? post.comments ?? 0;
    const shares = post.stats?.shares ?? post.shareCount ?? post.shares ?? 0;
    const saves = post.stats?.saves ?? post.saveCount ?? post.saves ?? 0;
    const gifts = post.stats?.gifts ?? post.gifts ?? 0;
    const views = post.stats?.views ?? post.viewCount ?? post.views ?? 0;
    const createdMs = this._toMillis(post.createdAt);
    const ageHours = createdMs == null ? 24 : Math.max(0, (Date.now() - createdMs) / (1000 * 60 * 60));
    const recencyScore = Math.exp(-ageHours / 20);
    // Cold-start exploration boost for very fresh posts (< 4h) so new voices
    // get early signal testing instead of being buried under older posts.
    const freshBoost = ageHours < 4 ? (0.14 * (1 - ageHours / 4)) : 0;
    const weightedEngagement =
      (likes * w.likes) +
      (comments * (w.comments * 1.1)) +
      (shares * (w.shares * 1.15)) +
      (saves * (w.saves * 1.25)) +
      (gifts * 3.5) +
      (Math.log1p(Math.max(0, views)) * w.views);
    const engagementScore = Math.min(1.0, Math.log1p(Math.max(0, weightedEngagement)) / Math.log1p(120));
    const interactions = Math.max(0, likes) + Math.max(0, comments) + Math.max(0, shares) + Math.max(0, saves) + Math.max(0, gifts);
    const audience = Math.max(views, interactions, 1);
    const qualityScore = Math.min(1.0, (interactions / audience) / Math.max(0.01, w.qualityTargetRate));
    const final =
      (engagementScore * w.engagementBlend) +
      (qualityScore * w.qualityBlend) +
      (recencyScore * Math.max(0.25, w.recency) * w.recencyBlend) +
      freshBoost;
    if (!Number.isFinite(final)) return 0.1;
    return Math.min(1.0, Math.max(0.1, final));
  }

  _hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash = hash & hash;
    }
    return Math.abs(hash);
  }

  _getSeenSet(userId) {
    const history = this.feedHistory.get(userId);
    if (!history) return new Set();
    return new Set(history.posts.map(p => p.id));
  }

  _recordSeenPosts(userId, posts) {
    let history = this.feedHistory.get(userId);
    if (!history) {
      history = { posts: [], timestamp: Date.now() };
      this._setBoundedMap(this.feedHistory, userId, history, 20);
    }
    history.posts.unshift(...posts);
    if (history.posts.length > 500) history.posts = history.posts.slice(0, 500);
    history.timestamp = Date.now();
  }

  _applyDiversityOptimized(posts, userId, targetLimit, sessionSeed, topicStreaks) {
    const diversified = [];
    const seenPosts = new Set();
    let lastAuthor = this._getLastAuthor(userId);
    let typeStreak = 0, lastType = null;
    let categoryStreak = 0, lastCategory = null;
    const topicStreakCounts = { ...topicStreaks };
    const remaining = [...posts];
    const authorCounts = new Map();
    const authorCap = FEED_CONFIG.DIVERSITY.MAX_SAME_AUTHOR_PER_PAGE || 2;

    let madeProgress = true;
    while (diversified.length < targetLimit && madeProgress) {
      madeProgress = false;
      for (const post of remaining) {
        if (diversified.length >= targetLimit) break;
        if (seenPosts.has(post.id)) continue;
        if (post.authorId === lastAuthor) continue;
        // Page-level cap: without it one account can take every other slot of a
        // 20-item page (the consecutive rule alone only forbids adjacency).
        if ((authorCounts.get(post.authorId) || 0) >= authorCap) continue;

        const postType = post.type || 'unknown';
        const nextTypeStreak = postType === lastType ? typeStreak + 1 : 0;
        if (nextTypeStreak >= FEED_CONFIG.DIVERSITY.MAX_SAME_TYPE) continue;

        const postCategory = post.category || postType;
        const nextCategoryStreak = postCategory === lastCategory ? categoryStreak + 1 : 0;
        if (nextCategoryStreak >= FEED_CONFIG.ALGORITHM.DIVERSITY.MAX_SAME_CATEGORY) continue;

        const postTopics = post.topics || [];
        let topicViolation = false;
        for (const topic of postTopics) {
          if ((topicStreakCounts[topic] || 0) >= FEED_CONFIG.DIVERSITY.MAX_SAME_TOPIC) {
            topicViolation = true;
            break;
          }
        }
        if (topicViolation) continue;

        diversified.push(post);
        seenPosts.add(post.id);
        authorCounts.set(post.authorId, (authorCounts.get(post.authorId) || 0) + 1);
        lastAuthor = post.authorId;
        typeStreak = nextTypeStreak;
        lastType = postType;
        categoryStreak = nextCategoryStreak;
        lastCategory = postCategory;
        for (const topic of postTopics) topicStreakCounts[topic] = (topicStreakCounts[topic] || 0) + 1;
        madeProgress = true;
      }
    }

    const randomNeeded = Math.min(FEED_CONFIG.RANDOMNESS.MAX_RANDOM_POSTS_PER_PAGE, targetLimit - diversified.length);
    if (randomNeeded > 0) {
      const candidates = remaining.filter(p => !seenPosts.has(p.id) && p.authorId !== lastAuthor);
      const shuffled = this._shuffleArray(candidates, sessionSeed);
      for (let i = 0; i < Math.min(randomNeeded, shuffled.length); i++) {
        const post = shuffled[i];
        if (post.authorId === lastAuthor) continue;
        diversified.push(post);
        seenPosts.add(post.id);
        lastAuthor = post.authorId;
        for (const topic of (post.topics || [])) topicStreakCounts[topic] = (topicStreakCounts[topic] || 0) + 1;
      }
    }

    // Backfill while still interleaving distinct authors before falling back to same-author posts.
    let backfillProgress = true;
    while (diversified.length < Math.min(targetLimit, remaining.length) && backfillProgress) {
      backfillProgress = false;
      for (const post of remaining) {
        if (diversified.length >= targetLimit) break;
        if (seenPosts.has(post.id) || post.authorId === lastAuthor) continue;
        diversified.push(post);
        seenPosts.add(post.id);
        lastAuthor = post.authorId;
        backfillProgress = true;
      }
    }

    if (diversified.length < Math.min(targetLimit, remaining.length)) {
      for (const post of remaining) {
        if (diversified.length >= targetLimit) break;
        if (!seenPosts.has(post.id)) {
          diversified.push(post);
          seenPosts.add(post.id);
          lastAuthor = post.authorId;
        }
      }
    }

    this._setLastAuthor(userId, lastAuthor);
    const state = this.userFeedState.get(userId) || {};
    state.topicStreaks = topicStreakCounts;
    this._setBoundedMap(this.userFeedState, userId, state, 20);

    return diversified;
  }

  _shuffleArray(arr, seed) {
    const a = [...arr];
    let r = seed || 0.5;
    for (let i = a.length - 1; i > 0; i--) {
      r = (r * 9301 + 49297) % 233280;
      const j = Math.floor(r / 233280 * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  async _insertMonetizationOptimized(posts, userId, options) {
    if (options.ads === false || !featureFlagService.isEnabled('feed.ads')) return posts;
    let adInterval = options.adInterval || FEED_CONFIG.MONETISATION.AD_INTERVAL;
    const range = FEED_CONFIG.RANDOMNESS.AD_INTERVAL_RANDOM_RANGE || 0;
    if (range > 0) {
      const variation = Math.floor(Math.random() * (range * 2 + 1)) - range;
      adInterval = Math.max(1, adInterval + variation);
    }
    const adPositions = [];
    for (let i = adInterval; i <= posts.length; i += adInterval) adPositions.push(i);
    if (adPositions.length === 0) return posts;

    // Fetch eligible feed ads in parallel (with 60s negative cache when empty)
    // and cap total ad wait at 350ms so ad lookups never stall feed paint.
    let validAds = [];
    const now = Date.now();
    if (now - (this._emptyAdCheckAt || 0) >= 60 * 1000) {
      const slotAds = await raceWithTimeout(
        Promise.all(adPositions.map((_, idx) => this._getCachedOrFreshAd(userId, idx))),
        350,
        { fallback: [] }
      );
      validAds = Array.isArray(slotAds) ? slotAds.filter((ad) => ad !== null) : [];
      if (validAds.length === 0) {
        this._emptyAdCheckAt = now;
      }
    }
    if (validAds.length === 0) return posts;

    const uniqueAds = this._dedupeFeedAds(posts, validAds);
    if (uniqueAds.length === 0) return posts;

    const monetised = [];
    let adIndex = 0;
    for (let i = 0; i < posts.length; i++) {
      monetised.push(posts[i]);
      if (adPositions.includes(i + 1) && adIndex < uniqueAds.length) {
        monetised.push(uniqueAds[adIndex]);
        adIndex++;
      }
    }
    return monetised;
  }

  /** Ad selection runs once per slot and can return the same creative for every
   *  slot. A page with one ad three times reads as broken, so keep one instance
   *  per id and never duplicate an organic/boosted post already on the page. */
  _dedupeFeedAds(posts, ads) {
    const seen = new Set((posts || []).map((post) => post?.id).filter(Boolean));
    const unique = [];
    for (const ad of ads || []) {
      const id = ad?.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(ad);
    }
    return unique;
  }

  async _getCachedOrFreshAd(userId, adIndex) {
    let ad = await this._getCachedAd(userId, adIndex);
    if (!ad) {
      ad = await this._getAdOptimized(userId, adIndex);
      if (ad) this._cacheAd(ad, userId, adIndex);
    }
    return ad;
  }

  async _getAdOptimized(userId, adIndex) {
    const fastTimeout = (promise, ms = 450) => raceWithTimeout(promise, ms, { fallback: null });

    const advPromise = (async () => {
      try {
        const { selectAdForPlacement } = await import('./adDecisionEngine.js');
        const picked = await fastTimeout(
          selectAdForPlacement({
            placement: 'home',
            userId,
            position: adIndex,
            limit: 5,
            allowLegacyFallback: false,
          }).catch(() => null),
          450
        );
        if (picked) {
          const snapshot = picked.sourcePostSnapshot || {};
          return {
            id: picked.sourcePostId || picked.id || `ad_${userId}_${adIndex}`,
            // House inventory and Google Ads have no paid campaign document;
            // stamping their id as campaignId made the card treat them as billed campaigns.
            campaignId: picked.isHouseAd || picked.isGoogleAd ? null : (picked.campaignId || picked.id),
            adCampaignId: picked.isHouseAd || picked.isGoogleAd ? null : (picked.campaignId || picked.id),
            isHouseAd: Boolean(picked.isHouseAd),
            isGoogleAd: Boolean(picked.isGoogleAd),
            network: picked.network || null,
            adClientId: picked.adClientId || null,
            adSlotId: picked.adSlotId || null,
            adUnitId: picked.adUnitId || null,
            tag: picked.tag || null,
            type: 'ad',
            adType: picked.promotionKind || 'post',
            title: picked.headline || picked.title || 'Sponsored',
            content: picked.description || picked.body || snapshot.contentPreview || snapshot.content || picked.title || '',
            imageUrl: picked.mediaUrl || picked.thumbnailUrl || snapshot.thumbnailUrl || snapshot.mediaUrl || null,
            link: picked.destinationUrl || picked.clickUrl || (picked.sourcePostId ? `/post/${picked.sourcePostId}` : null),
            advertiser: picked.advertiserName || picked.advertiserId || null,
            authorId: picked.partnerCreatorId || picked.advertiserId || null,
            sourcePostId: picked.sourcePostId || null,
            sourceAuthorId: snapshot.authorId || snapshot.userId || null,
            cta: picked.ctaLabel || picked.ctaText || 'Learn More',
            isAd: true,
            isSponsored: true,
            _source: picked.isGoogleAd ? 'google_ads' : 'advertising_center',
          };
        }
      } catch (advErr) {
        logger.warn('Advertising Center feed ad lookup failed', { userId, error: advErr?.message });
      }
      return null;
    })();

    const monPromise = (async () => {
      try {
        const mon = await _getMonetization();
        const ad = await fastTimeout(
          mon.getAd(FEED_CONFIG.MONETISATION.AD_PLACEMENT, userId, { feedPosition: adIndex }),
          450
        );
        if (!ad) return null;
        const mediaUrl = ad.media?.url || ad.imageUrl || ad.image || ad.mediaUrl || null;
        const link = ad.link || ad.targetUrl || ad.url || null;
        return {
          id: ad.id || `ad_${userId}_${adIndex}`,
          type: 'ad',
          adType: ad.type || 'display',
          title: ad.title || null,
          content: ad.description || ad.content || ad.title || '',
          imageUrl: mediaUrl || '/assets/ad-fallback.png',
          link,
          advertiser: ad.advertiser || ad.advertiserId || null,
          cta: ad.cta || 'Learn More',
          isAd: true,
          _source: 'monetisation',
        };
      } catch (error) {
        logger.warn('Feed ad lookup failed', { userId, error: error?.message });
        return null;
      }
    })();

    const [advAd, monAd] = await Promise.all([advPromise, monPromise]);
    return advAd || monAd || null;
  }

  async demotePost(userId, postId, reason = 'user_dislike') {
    if (this.offlineMode) return { success: true };
    await this._ensureInitialized();
    const sessionState = await this._loadSessionState(userId);
    const hiddenPosts = new Set(sessionState.hiddenPosts || []);
    hiddenPosts.add(postId);
    sessionState.hiddenPosts = Array.from(hiddenPosts);
    await this._saveSessionState(userId, sessionState, true);

    const postDetails = await this._getPostDetails(postId);
    if (postDetails) {
      if (Array.isArray(postDetails.topics) && postDetails.topics.length) {
        const notInterestedSet = new Set(sessionState.notInterested || []);
        for (const topic of postDetails.topics) {
          notInterestedSet.add(`topic_${topic}`);
        }
        sessionState.notInterested = Array.from(notInterestedSet);
        await this._saveSessionState(userId, sessionState, true);
      }
      await this.updateUserInterestVector(userId, postDetails, 'not_interested').catch(logIgnored('src/services/feedService.js:2209'));
    }

    const { collection, addDoc, serverTimestamp } = this.firestoreMethods;
    const feedbackRef = collection(this.firestore, 'user_feedback');
    const signals = {
      topics: Array.isArray(postDetails?.topics) ? postDetails.topics.slice(0, 20) : [],
      tags: Array.isArray(postDetails?.hashtags) ? postDetails.hashtags.slice(0, 20) : [],
      authorId: postDetails?.authorId || postDetails?.userId || null,
    };
    await addDoc(feedbackRef, {
      userId,
      postId,
      type: 'demote',
      reason,
      ...signals,
      createdAt: serverTimestamp(),
    });
    this.feedbackCache.delete(userId);
    this.clearUserCache(userId);
    return { success: true };
  }

  invalidateBlockCache(userId) {
    // Kept as the historical entry point; delegate so the block path can never
    // clear less than a follow/unfollow does.
    this.invalidateViewerFeed(userId);
  }

  /** Drop this viewer's cached pages and affinity, keeping seen-history. */
  invalidateViewerFeed(userId) {
    if (!userId) return;
    this.blockCache.delete(`hidden_${userId}`);
    this._dropUserPages(userId);
    this._dropSourceBuffers(userId);
    this.interestVectorCache.delete(userId);
    for (const key of [...this.mlCache.keys()]) {
      if (key.startsWith(`ml_${userId}_`)) this.mlCache.delete(key);
    }
  }

  /** Buffered leftovers were already filtered with the old hidden set. */
  _dropSourceBuffers(userId) {
    for (const key of this._sourceBuffers.keys()) {
      if (key.endsWith(`:${userId}`)) this._sourceBuffers.delete(key);
    }
  }

  _dropUserPages(userId) {
    for (const [key] of this.cache.entries()) if (key.includes(`_${userId}_`)) this.cache.delete(key);
  }

  _getLastAuthor(userId) {
    const state = this.userFeedState.get(userId);
    return state?.lastAuthor || null;
  }

  _setLastAuthor(userId, authorId) {
    const state = this.userFeedState.get(userId) || {};
    state.lastAuthor = authorId;
    this._setBoundedMap(this.userFeedState, userId, state, 20);
  }

  async _getUserPreferencesCached(userId) {
    if (this.offlineMode) return {};
    const cacheKey = `user_prefs_${userId}`;
    const cached = this.userPreferences.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < FEED_CONFIG.PERFORMANCE.PREF_CACHE_TTL) return cached.data;
    return this._dedupePromise(cacheKey, async () => {
      try {
        const { doc, getDoc } = this.firestoreMethods;
        const prefsRef = doc(this.firestore, 'user_preferences', userId);
        const prefsSnap = await getDoc(prefsRef);
        if (prefsSnap.exists()) {
          this._setBoundedMap(this.userPreferences, cacheKey, { data: prefsSnap.data(), timestamp: Date.now() }, 20);
          return prefsSnap.data();
        }
        // Cache confirmed absence so missing user_preferences/{uid} does not re-query every page
        this._setBoundedMap(this.userPreferences, cacheKey, { data: {}, timestamp: Date.now() }, 20);
        return {};
      } catch (e) {
        logger.warn('Feed user_preferences read failed', { userId, error: e?.message });
      }
      return {};
    });
  }

  async _getUserFeedWeights(userId) {
    if (this.offlineMode) return null;
    const cacheKey = `feed_weights_user_${userId}`;
    const cached = this.userPreferences.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < FEED_CONFIG.PERFORMANCE.PREF_CACHE_TTL) return cached.data;
    return this._dedupePromise(cacheKey, async () => {
      try {
        await this._ensureInitialized();
        // No surface writes `user_feed_preferences`, so this was one read per
        // page for a document that can never exist. Weights come from the
        // learned preference model below instead.
        if (this.userPreferences.has(cacheKey)) return this.userPreferences.get(cacheKey).data;
      } catch (e) {
        logger.warn('Feed weight preferences read failed', { userId, error: e?.message });
      }
      return null;
    });
  }

  _buildCursorObject(feed, sources) {
    const safeFeed = Array.isArray(feed) ? feed : [];
    const sourceMap = {};
    let fallbackTime = null;
    let fallbackId = null;

    Object.entries(sources || {}).forEach(([key, posts]) => {
      if (!Array.isArray(posts)) return;
      if (posts._hasMore === false && posts._rawHasMore !== true) {
        sourceMap[key] = { done: true };
        return;
      }
      if (posts._rawCursor) {
        sourceMap[key] = { ...posts._rawCursor };
        if (!fallbackTime && posts._rawCursor.t) fallbackTime = posts._rawCursor.t;
        if (!fallbackId && posts._rawCursor.i) fallbackId = posts._rawCursor.i;
        return;
      }
      if (posts.length > 0) {
        const last = posts[posts.length - 1];
        const iso = last.createdAt instanceof Date ? last.createdAt.toISOString() : last.createdAt;
        const src = { i: last.id, t: iso };
        if (key === 'following' && posts._nextCursor) src.o = posts._nextCursor;
        if (key === 'for_you' && last.personalizationScore !== undefined) src.sc = last.personalizationScore;
        if (key === 'trending' && last.trendingScore !== undefined) src.sc = last.trendingScore;
        sourceMap[key] = src;
        if (!fallbackTime && iso) fallbackTime = iso;
        if (!fallbackId && last.id) fallbackId = last.id;
      } else {
        sourceMap[key] = { done: true };
      }
    });

    if (safeFeed.length === 0 && Object.keys(sourceMap).length === 0) return null;
    const lastPost = safeFeed.length > 0 ? safeFeed[safeFeed.length - 1] : null;
    return {
      c: lastPost ? (lastPost.createdAt instanceof Date ? lastPost.createdAt.toISOString() : lastPost.createdAt) : (fallbackTime || new Date().toISOString()),
      p: lastPost ? lastPost.id : (fallbackId || 'cursor'),
      s: sourceMap
    };
  }

  _encodeCursor(cursorObj) {
    if (!cursorObj) return null;
    const json = JSON.stringify(cursorObj);
    return btoa(encodeURIComponent(json).replace(/%([0-9A-F]{2})/g, (_, p1) => String.fromCharCode('0x' + p1)));
  }

  _encodeCursorFromFeed(feed) {
    if (!feed || feed.length === 0) return null;
    const lastPost = feed[feed.length - 1];
    const cursorObj = { c: lastPost.createdAt.toISOString(), p: lastPost.id, s: {} };
    return this._encodeCursor(cursorObj);
  }

  _decodeCursor(cursorString) {
    if (!cursorString) return null;
    try {
      const binary = atob(cursorString);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch { return null; }
  }

  _getPageFromCache(userId, limit, cursor, feedType = 'for_you') {
    const cursorKey = this._serializeCursorKey(cursor);
    const key = `feed_page_${userId}_${feedType}_${limit}_${cursorKey}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.timestamp < FEED_CONFIG.PERFORMANCE.PAGE_CACHE_TTL) {
      const liveFeed = Array.isArray(cached.data?.feed)
        ? cached.data.feed.filter((post) => post?.isAd || !isPostExpired(post))
        : cached.data?.feed;
      if (Array.isArray(liveFeed)) {
        countersManager.hydrateFromCache({
          items: liveFeed,
          collection: 'posts',
          fields: ['likes', 'comments', 'shares', 'saves', 'gifts', 'giftValue', 'views'],
          scope: 'stats',
        });
      }
      return liveFeed === cached.data?.feed ? cached.data : { ...cached.data, feed: liveFeed };
    }
    return null;
  }

  _cachePage(userId, limit, cursor, data, feedType = 'for_you') {
    const cursorKey = this._serializeCursorKey(cursor);
    const key = `feed_page_${userId}_${feedType}_${limit}_${cursorKey}`;
    this.cache.set(key, { data, timestamp: Date.now() });
    if (this.cache.size > FEED_CONFIG.PERFORMANCE.MAX_CACHE_SIZE) cacheManager.purgeExpired();
  }

  _countSources(sources) {
    return Object.keys(sources).reduce((acc, key) => { acc[key] = sources[key]?.length || 0; return acc; }, {});
  }

  /**
   * Guarantee that a For You page contains public posts from outside the
   * viewer's follow graph. Ranking alone can fill the page with followed
   * authors, which made a cross-region creator invisible even though their
   * public post was in the same query result. This only reorders the page that
   * was already fetched; it never fabricates a post or a second read.
   */
  _ensureGlobalDiscovery(posts, discoveryPool, userId, options = {}) {
    const {
      limit = FEED_CONFIG.ALGORITHM.DEFAULT_PAGE_LIMIT,
      followingSet = new Set(),
      hiddenPosts = new Set(),
      excludeIds = null,
    } = options;
    if (!Array.isArray(posts) || !Array.isArray(discoveryPool) || discoveryPool.length === 0) {
      return posts;
    }
    const present = new Set(posts.map((p) => p?.id).filter(Boolean));
    const isStranger = (p) => p?.authorId && p.authorId !== userId && !followingSet.has(p.authorId);
    const strangerCount = posts.filter((p) => !p?.isAd && isStranger(p)).length;
    const target = Math.min(4, Math.max(2, Math.round(limit * 0.15)));
    const needed = Math.max(0, target - strangerCount);
    if (needed === 0) return posts;

    const candidates = discoveryPool.filter((p) => {
      if (!p?.id || p.isAd || present.has(p.id)) return false;
      if (hiddenPosts.has(p.id) || excludeIds?.has?.(p.id)) return false;
      if (!isSafeFeedItem(p) || !isStranger(p)) return false;
      return true;
    }).slice(0, needed);
    if (candidates.length === 0) return posts;

    const result = [...posts];
    candidates.forEach((candidate, index) => {
      const insertAt = Math.min(
        result.length,
        Math.max(1, Math.round(((index + 1) * result.length) / (candidates.length + 1)))
      );
      result.splice(insertAt, 0, {
        ...candidate,
        _source: candidate._source || 'discover',
        _globalDiscovery: true,
      });
    });
    return result;
  }

  _finalizeFeedOptimized(posts, userId, options) {
    const seen = new Set();
    const safePosts = posts.filter((p) => {
      if (!isSafeFeedItem(p) || !p.id || seen.has(p.id)) return false;
      if (!p.isAd && isPostExpired(p)) return false;
      seen.add(p.id);
      return true;
    });
    // Ads are inserted *after* the ranked page is selected, so slicing the whole
    // array to `limit` discarded the last real posts on every page. The limit
    // applies to organic posts; sponsored entries ride alongside them.
    const limit = options.limit || FEED_CONFIG.ALGORITHM.DEFAULT_PAGE_LIMIT;
    const limited = [];
    let organic = 0;
    for (const p of safePosts) {
      if (p.isAd) { limited.push(p); continue; }
      if (organic >= limit) break;
      organic += 1;
      limited.push(p);
    }
    return limited.map((p, i) => ({
      ...p,
      location: p.location?.displayName || (p.location?.lat && p.location?.lon ? `${p.location.lat},${p.location.lon}` : p.location),
      _feedPosition: i + 1,
      _metadata: {
        source: p._source,
        score: p._finalScore || p._score,
        algorithmVersion: this.algorithmVersion
      }
    }));
  }

  async getFollowSuggestions(userId, limit = 20) {
    if (this.offlineMode) return { success: true, suggestions: [] };
    await this._ensureInitialized();
    const cacheKey = `follow_suggestions_${userId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 15 * 60 * 1000) return cached.data;
    try {
      // Delegate to the canonical, safety-filtered implementation. The former
      // local friends-of-friends + popular-creator scan had no block/mute
      // filter, so a blocked or muted creator could be suggested.
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const suggestions = await getSocialGraphService().getSuggestions(userId, { limit });
      const result = { success: true, suggestions };
      this.cache.set(cacheKey, { data: result, timestamp: Date.now() });
      return result;
    } catch (error) {
      logger.error('Follow suggestions error:', error);
      // Fail closed: an empty suggestion list reported as success would render
      // as "nobody to follow" instead of an error state.
      return { success: false, suggestions: [], error: error?.message || 'suggestions-failed' };
    }
  }

  subscribeToFeedUpdates(userId, callback, options = {}) {
    const subscriptionId = `sub_${userId}_${Date.now()}`;
    let cancelled = false;
    let activeUnsub = null;
    let refreshTimer = null;
    let refreshInFlight = false;

    const setup = async () => {
      try {
        await this._ensureInitialized();
        if (cancelled) return () => {};
        const { collection, query, orderBy, limit, onSnapshot } = this.firestoreMethods;
        const feedRef = collection(this.firestore, 'users', userId, 'feeds');
        let initialDelivered = false;
        let knownHeadId = null;
        const unsub = onSnapshot(query(feedRef, orderBy('createdAt', 'desc'), limit(1)), (snap) => {
          if (cancelled) return;
          const headId = snap.docs?.[0]?.id || null;
          if (!initialDelivered) {
            initialDelivered = true;
            knownHeadId = headId;
            return;
          }
          if (!snap.empty && headId !== knownHeadId) {
            knownHeadId = headId;
            // A burst of fan-out writes must produce one refresh, not one full
            // page regeneration per document.
            if (refreshTimer || refreshInFlight) return;
            refreshTimer = setTimeout(async () => {
              refreshTimer = null;
              if (cancelled) return;
              refreshInFlight = true;
              try {
                const feed = await this.getSmartFeed(userId, { ...options, forceRefresh: true, limit: 10 });
                if (!cancelled && feed?.feed?.length) {
                  callback({ type: 'feed_updated', feed: feed.feed, metadata: feed.metadata, subscriptionId });
                }
              } catch (err) {
                if (!cancelled) callback({ type: 'error', error: err?.message, subscriptionId });
              } finally {
                refreshInFlight = false;
              }
            }, 1500);
          }
        }, (err) => {
          if (!cancelled) {
            callback({ type: 'error', error: err.message, subscriptionId });
          }
        });
        if (cancelled) {
          if (typeof unsub === 'function') unsub();
          return () => {};
        }
        activeUnsub = unsub;
        this.realtimeSubscriptions.set(subscriptionId, unsub);
        return unsub;
      } catch (err) {
        if (!cancelled) {
          callback({ type: 'error', error: err.message, subscriptionId });
        }
        return () => {};
      }
    };

    const unsubPromise = setup();
    return () => {
      cancelled = true;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (typeof activeUnsub === 'function') {
        activeUnsub();
        activeUnsub = null;
      } else {
        unsubPromise.then((unsub) => {
          if (typeof unsub === 'function') unsub();
        });
      }
      this.realtimeSubscriptions.delete(subscriptionId);
    };
  }

  unsubscribeFromFeed(subscriptionId) {
    const unsub = this.realtimeSubscriptions.get(subscriptionId);
    if (unsub) { unsub(); this.realtimeSubscriptions.delete(subscriptionId); }
  }

  getStats() {
    return {
      cacheSize: this.cache.size,
      subscriptions: this.realtimeSubscriptions.size,
      algorithmVersion: this.algorithmVersion,
      initialized: this.initialized,
      mlCacheSize: this.mlCache.size,
    };
  }

  patchCachedPost(postId, patchOrUpdater) {
    if (!postId || !patchOrUpdater) return;
    for (const [key, entry] of this.cache.entries()) {
      const feedArr = entry?.data?.feed;
      if (!Array.isArray(feedArr)) continue;
      let changed = false;
      const nextFeed = feedArr.map((p) => {
        if (!p || p.id !== postId) return p;
        changed = true;
        return typeof patchOrUpdater === 'function' ? patchOrUpdater(p) : { ...p, ...patchOrUpdater };
      });
      if (changed) {
        this.cache.set(key, { ...entry, data: { ...entry.data, feed: nextFeed } });
      }
    }
  }

  removeCachedPost(postId, authorId = null) {
    if (!postId && !authorId) return;
    for (const [key, entry] of this.cache.entries()) {
      const feedArr = entry?.data?.feed;
      if (!Array.isArray(feedArr)) continue;
      const nextFeed = feedArr.filter((p) => {
        if (!p) return false;
        if (postId && p.id === postId) return false;
        if (authorId && (p.authorId === authorId || p.userId === authorId || p.ownerId === authorId)) return false;
        return true;
      });
      if (nextFeed.length !== feedArr.length) {
        this.cache.set(key, { ...entry, data: { ...entry.data, feed: nextFeed } });
      }
    }
  }

  clearUserCache(userId) {
    for (const [key] of this.cache.entries()) if (key.includes(`_${userId}_`)) this.cache.delete(key);
    for (const key of this._activeScrollSeen.keys()) if (key.startsWith(`${userId}:`)) this._activeScrollSeen.delete(key);
    for (const key of this._sourceBuffers.keys()) if (key.endsWith(`:${userId}`)) this._sourceBuffers.delete(key);
    this.sessionStateCache.delete(userId);
    this.feedbackCache.delete(userId);
    // Preference entries are namespaced (`user_prefs_<uid>`,
    // `feed_weights_user_<uid>`); deleting the bare uid left the previous
    // account's feed weights alive for the next session on a shared device.
    for (const key of this.userPreferences.keys()) {
      if (key.includes(`_${userId}`)) this.userPreferences.delete(key);
    }
    this.userFeedState.delete(userId);
    this.feedHistory.delete(userId);
    this.blockCache.delete(`hidden_${userId}`);
    cacheManager.invalidateUser(userId);
    this.sessionBoosts.delete(userId);
    this.lastBoostTimes.delete(userId);
    this.boostCounters.delete(userId);
    for (const key of [...this.mlCache.keys()]) {
      if (key.startsWith(`ml_${userId}_`)) this.mlCache.delete(key);
    }
    this.interestVectorCache.delete(userId);
    const syncMeta = this._sessionSyncMeta?.get(userId);
    if (syncMeta?.timer) clearTimeout(syncMeta.timer);
    this._sessionSyncMeta?.delete(userId);
  }

  clearCache() {
    this.cache.clear();
    this._activeScrollSeen.clear();
    this._sourceBuffers.clear();
    this.sessionStateCache.clear();
    if (this._sessionSyncMeta) {
      for (const meta of this._sessionSyncMeta.values()) {
        if (meta?.timer) clearTimeout(meta.timer);
      }
      this._sessionSyncMeta.clear();
    }
    this._emptyAdCheckAt = 0;
    this.userPreferences.clear();
    this.userFeedState.clear();
    this.feedHistory.clear();
    this.blockCache.clear();
    this.adCache.clear();
    this.sponsoredCache = { posts: [], timestamp: 0 };
    this.sessionBoosts.clear();
    this.lastBoostTimes.clear();
    this.boostCounters.clear();
    this.mlCache.clear();
    this.interestVectorCache.clear();
    this.feedbackCache.clear();
  }

  destroy() {
    for (const unsub of this.realtimeSubscriptions.values()) unsub();
    this.realtimeSubscriptions.clear();
    this.clearCache();
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
    this.initialized = false;
    this.firestore = null;
  }

  _enhanceError(error) {
    const err = new Error(error.message || 'Feed service error');
    err.code = error.code || 'unknown';
    return err;
  }

  async boostSimilarContent(userId, postId, action = 'like', topics = null, watchTimeSeconds = 0) {
    const now = Date.now();
    const lastBoost = this.lastBoostTimes.get(userId) || 0;
    if (now - lastBoost < FEED_CONFIG.ALGORITHM.BOOST_COOLDOWN_MS) return;
    this.lastBoostTimes.set(userId, now);

    let counter = this.boostCounters.get(userId);
    if (!counter || now - counter.windowStart > 60000) {
      counter = { count: 0, windowStart: now };
      this.boostCounters.set(userId, counter);
    }
    if (counter.count >= FEED_CONFIG.ALGORITHM.MAX_BOOSTS_PER_MINUTE) return;
    counter.count++;

    let finalTopics = topics;
    if (!finalTopics) {
      const post = await this._getPostDetails(postId);
      if (!post || !post.topics) return;
      finalTopics = post.topics;
    }

    const boosts = this.sessionBoosts.get(userId) || new Map();
    const expiresAt = now + FEED_CONFIG.ALGORITHM.SESSION_BOOST_TTL_MS;

    let boostBase = 1.2;
    if (action === 'watch' && watchTimeSeconds > 0) {
      const watchBoost = Math.min(1.0, watchTimeSeconds / 60);
      boostBase += watchBoost * 0.5;
    }
    const newBoostFactor = Math.min(FEED_CONFIG.ALGORITHM.MAX_BOOST_FACTOR, boostBase);

    for (const topic of finalTopics) {
      const key = `topic_${topic}`;
      const current = boosts.get(key) || { boostFactor: 1.0, expiresAt: 0 };
      boosts.set(key, { boostFactor: newBoostFactor, expiresAt: Math.max(current.expiresAt, expiresAt) });
    }
    this.sessionBoosts.set(userId, boosts);
  }

  _applySessionBoosts(userId, posts) {
    const boosts = this.sessionBoosts.get(userId);
    if (!boosts) return posts;
    const now = Date.now();
    const activeBoosts = new Map();
    for (const [key, { boostFactor, expiresAt }] of boosts.entries()) {
      if (expiresAt > now) activeBoosts.set(key, boostFactor);
    }
    if (activeBoosts.size === 0) return posts;

    return posts.map(post => {
      let boost = 1.0;
      if (post.topics) {
        for (const topic of post.topics) {
          const factor = activeBoosts.get(`topic_${topic}`);
          if (factor && factor > boost) boost = factor;
        }
      }
      const baseScore = Number(post._finalScore ?? post._score);
      if (!Number.isFinite(baseScore)) return post;
      post._finalScore = baseScore * boost;
      return post;
    });
  }

  async _getPostDetails(postId) {
    if (this.offlineMode) return null;
    try {
      await this._ensureInitialized();
      const { doc, getDoc } = this.firestoreMethods;
      const postRef = doc(this.firestore, 'posts', postId);
      const snap = await getDoc(postRef);
      if (snap.exists()) return { id: snap.id, ...snap.data() };
    } catch (e) {
      logger.warn('Feed single-post read failed', { postId, error: e?.message });
    }
    return null;
  }

  async _getCachedAd(userId, adIndex) {
    const cacheKey = `ad_${userId}_${adIndex}`;
    const cached = this.adCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < FEED_CONFIG.MONETISATION.AD_CACHE_TTL) {
      return cached.ad;
    }
    return null;
  }

  _cacheAd(ad, userId, adIndex) {
    if (!ad) return;
    const cacheKey = `ad_${userId}_${adIndex}`;
    this._setBoundedMap(this.adCache, cacheKey, { ad, timestamp: Date.now() }, 50);
  }

  async _prefetchAds(userId, count = FEED_CONFIG.MONETISATION.AD_PREFETCH_BATCH) {
    try {
      const mon = await _getMonetization();
      const ads = await Promise.all(
        Array(count).fill().map((_, i) =>
          mon.getAd(FEED_CONFIG.MONETISATION.AD_PLACEMENT, userId, { feedPosition: i })
        )
      );
      ads.forEach((ad, idx) => { if (ad) this._cacheAd(ad, userId, idx); });
    } catch (error) {
      logger.warn('Ad prefetch failed', { userId, error: error?.message });
    }
  }

  _canMakeRequest(userId, operation) {
    const key = `${userId}_${operation}`;
    const now = Date.now();
    const last = this.lastRequestTime.get(key) || 0;
    if (now - last < 1000) return false;
    this._setBoundedMap(this.lastRequestTime, key, now, 100);
    return true;
  }

}

let instance = null;
const getFeedService = () => instance || (instance = new UltimateFeedService());

const feedService = {
  getSmartFeed: (userId, options) => getFeedService().getSmartFeed(userId, options),
  subscribeToFeedUpdates: (userId, callback, options) => getFeedService().subscribeToFeedUpdates(userId, callback, options),
  unsubscribeFromFeed: (subId) => getFeedService().unsubscribeFromFeed(subId),
  getUserInterestVector: (userId) => getFeedService().getUserInterestVector(userId),
  updateUserInterestVector: (userId, topics, action) => getFeedService().updateUserInterestVector(userId, topics, action),
  getFollowSuggestions: (userId, limit) => getFeedService().getFollowSuggestions(userId, limit),
  demotePost: (userId, postId, reason) => getFeedService().demotePost(userId, postId, reason),
  boostSimilarContent: (...args) => getFeedService().boostSimilarContent(...args),
  getStats: () => getFeedService().getStats(),
  clearUserCache: (userId) => getFeedService().clearUserCache(userId),
  invalidateViewerFeed: (userId) => getFeedService().invalidateViewerFeed(userId),
  patchCachedPost: (postId, patchOrUpdater) => getFeedService().patchCachedPost(postId, patchOrUpdater),
  removeCachedPost: (postId, authorId) => getFeedService().removeCachedPost(postId, authorId),
  clearCache: () => getFeedService().clearCache(),
  destroy: () => getFeedService().destroy(),
  ensureInitialized: () => getFeedService()._ensureInitialized(),
  invalidateBlockCache: (userId) => getFeedService().invalidateBlockCache(userId),
  likePost: (pid, uid) => firestoreService.likePost(pid, uid),
  unlikePost: (pid, uid) => firestoreService.unlikePost(pid, uid),
  savePost: (pid, uid) => firestoreService.savePost(pid, uid),
  unsavePost: (pid, uid) => firestoreService.unsavePost(pid, uid),
  bookmarkPost: (pid, uid) => firestoreService.savePost(pid, uid),
  sharePost: (pid, uid) => firestoreService.sharePost(pid, uid),
  addReaction: (pid, uid, reaction) => firestoreService.addReaction(pid, uid, reaction),
  removeReaction: (pid, uid) => firestoreService.removeReaction(pid, uid),
  recordPostView: (pid, uid) => firestoreService.recordPostView(pid, uid),
  createPost: (data) => firestoreService.createPost(data),
  getPost: (id, opts) => firestoreService.getPost(id, opts)
};

export default feedService;
export { feedService, getFeedService };