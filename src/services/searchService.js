// src/services/searchService.js
//
// Fully optimized search routing, real Algolia index querying, and structured lexical token-overlap indexing fallback.

import { logIgnored } from '../utils/logIgnored.js';
import { getMonetizationService } from './monetizationService.js';
import { featureFlagService } from './featureFlagService.js';
import { isSafeFeedItem } from '../utils/contentSafety.js';
import { isPostExpired } from '../utils/postLifecycle.js';
import { countersManager } from '../utils/CountersManager.js';
import { IDENTITY_INFO_FIELDS, CREATOR_INFO_FIELDS, pickDisplayName } from './profileReadModel.js';
import { removeWarmSearch } from '../utils/localContentCache.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { collection, doc, getDoc, query as firestoreQuery, where, orderBy, limit as firestoreLimit, getDocs, startAfter, documentId } from "firebase/firestore";

function enhanceError(error, defaultMessage) {
  const code = error?.code || 'unknown';
  const message = {
    'permission-denied': 'You do not have permission.',
    'unauthenticated': 'Please sign in.',
    'not-found': 'Resource not found.',
    'already-exists': 'Already exists.',
    'resource-exhausted': 'Rate limit exceeded.',
    'unavailable': 'Service unavailable.',
    'algolia/timeout': 'Search timed out. Please try again.',
    'algolia/network': 'Network error. Check your connection.',
    'algolia/authentication': 'Search authentication failed.',
    'algolia/valid': 'Invalid search query.',
    'aborted': 'Search was cancelled.',
  }[code] || defaultMessage || 'Search operation failed';
  const err = new Error(message);
  err.code = code;
  err.original = error;
  err.timestamp = new Date().toISOString();
  return err;
}

const SEARCH_CONFIG = {
  ALGOLIA_APP_ID: import.meta.env?.VITE_ALGOLIA_APP_ID,
  ALGOLIA_SEARCH_KEY: import.meta.env?.VITE_ALGOLIA_SEARCH_KEY,

  VECTOR_ENABLED: import.meta.env?.VITE_VECTOR_SEARCH_ENABLED === 'true',
  VECTOR_API_KEY: import.meta.env?.VITE_VECTOR_API_KEY,
  VECTOR_INDEX: 'arvdoul_embeddings',

  BASE_INDICES: {
    USERS: 'users',
    POSTS: 'posts',
    VIDEOS: 'videos',
  },

  TYPE_MAP: {
    users: 'user',
    posts: 'post',
    videos: 'video',
    images: 'image',
    communities: 'community',
    live: 'live',
    events: 'event',
    polls: 'poll',
    questions: 'question',
    audio: 'audio',
    places: 'place',
  },

  SORT_REPLICAS: {
    users: {
      relevance: 'users',
      newest: 'users_date_desc',
      followers_desc: 'users_followers_desc',
      coins_desc: 'users_coins_desc',
      position_rank: 'users_position_rank',
    },
    posts: {
      relevance: 'posts',
      newest: 'posts_date_desc',
      popular: 'posts_likes_desc',
    },
    videos: {
      relevance: 'videos',
      newest: 'videos_date_desc',
      most_viewed: 'videos_views_desc',
    },
  },

  DEFAULT_PAGE: 0,
  DEFAULT_HITS_PER_PAGE: 20,
  MAX_HITS_PER_PAGE: 100,

  // The provider (Algolia / Firestore) is asked for the first
  // PAGINATION.FETCH_PAGES pages in ONE query; the page the user asked for is
  // then a slice of that window. Asking the provider for only page N and then
  // slicing `finalHits[page*hitsPerPage …]` returned an EMPTY page for N > 0,
  // because the fusion list only ever held one page of hits.
  PAGINATION: {
    FETCH_PAGES: 2,
  },

  TYPO_TOLERANCE: 'min',
  HIGHLIGHT_PRE_TAG: '<em class="search-highlight">',
  HIGHLIGHT_POST_TAG: '</em>',

  FACETS: {
    users: ['isVerified', 'isCreator', 'location', 'positionTitle', 'popularityTitle'],
    posts: ['type', 'hashtags', 'visibility', 'createdAt'],
    videos: ['category', 'duration', 'resolution', 'visibility'],
  },

  CACHE_TTL: 5 * 60 * 1000,
  CACHE_MAX_SIZE: 50,

  SPONSORED: {
    ENABLED: true,
    MAX_SPONSORED_PER_PAGE: 1,
    DEFAULT_POSITION: 2,
  },

  ANALYTICS: {
    ENABLED: true,
    BATCH_INTERVAL_MS: 5000,
    MAX_BATCH_SIZE: 20,
    RETRY_ATTEMPTS: 3,
    RETRY_BACKOFF_MS: 1000,
  },

  NORMALIZE: {
    TRIM: true,
    LOWERCASE: true,
    REMOVE_MULTIPLE_SPACES: true,
  },

  INTENT_SCORING: {
    USER: 1.5,
    VIDEO: 1.4,
    POST: 1.2,
    DEFAULT: 1.0,
  },

  FIRESTORE_FALLBACK: {
    ENABLED: true,
    USE_TOKENIZED_SEARCH: true,
    MAX_RESULTS: 35,
    MAX_TOKENS: 10,
    DIRECTORY_SCAN_PAGE: 30,
    DIRECTORY_SCAN_CACHE_TTL: 60 * 1000,
    DIRECTORY_SCAN_CACHE_MAX: 16,
    DIRECTORY_SCAN_MAX_PAGES: 2,
  },

  PERSONALIZATION: {
    ENABLED: true,
    TYPE_BOOST: { users: 1.0, posts: 1.2, videos: 1.5, communities: 1.2, events: 1.2, live: 1.4, polls: 1.15, questions: 1.15, images: 1.2, audio: 1.15, places: 1.1 },
    FRESHNESS_DAYS: 7,
    FRESHNESS_BOOST: 1.3,
    ENGAGEMENT_BOOST_CAP: 2.0,
  },

  RANKING_FUSION: {
    ENABLED: true,
    TYPE_WEIGHTS: { users: 0.3, posts: 0.4, videos: 0.3, communities: 0.35, events: 0.35, live: 0.4, polls: 0.35, questions: 0.35, images: 0.35, audio: 0.3, places: 0.3 },
    DIVERSITY_FACTOR: 0.15,
    TRENDING_BOOST: 0.2,
    MAX_FUSED_HITS: 1000,
  },

  LOCAL_TTL_CACHE: {
    ENABLED: true,
    PREFIX: 'arvdoul_search:',
    TTL: 300,
  },

  DEBOUNCE_MS: 180,

  // Blocked-pair filtering: a blocked user's content must never surface in
  // search (moderation enforcement, AGENTS.md §7.17). The block set is read
  // through the social-graph spine and cached briefly.
  BLOCK_FILTER: {
    TTL: 60 * 1000,
    MAX_BLOCKED: 500,
  },
};

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

class LocalTTLCache {
  constructor(maxSize = SEARCH_CONFIG.CACHE_MAX_SIZE || 50) {
    this.store = new Map();
    this.maxSize = Math.max(1, Number(maxSize) || 50);
  }
  async get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    // Refresh LRU order on cache hit
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }
  async set(key, value, ttlSeconds) {
    const now = Date.now();
    const expiresAt = now + ttlSeconds * 1000;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      for (const [k, v] of this.store.entries()) {
        if (!v || now > v.expiresAt) this.store.delete(k);
      }
      while (this.store.size >= this.maxSize) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt });
  }
  async del(key) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
  /** Delete every entry whose key starts with `prefix`; returns the count. */
  delByPrefix(prefix) {
    let removed = 0;
    for (const key of [...this.store.keys()]) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function fastHash(obj) {
  const str = stableStringify(obj);
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

function normalizeQuery(rawQuery) {
  let q = rawQuery || '';
  if (SEARCH_CONFIG.NORMALIZE.TRIM) q = q.trim();
  if (SEARCH_CONFIG.NORMALIZE.LOWERCASE) q = q.toLowerCase();
  if (SEARCH_CONFIG.NORMALIZE.REMOVE_MULTIPLE_SPACES) q = q.replace(/\s+/g, ' ');
  return q;
}

import { cacheManager } from '../utils/CacheManager.js';
import { offlineQueue } from '../utils/OfflineQueue.js';
import { logger } from '../utils/Logger.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';

class AnalyticsBuffer {
  constructor(service) {
    this.service = service;
    this.buffer = [];
    this.timer = null;
    this.scheduled = false;
    if (isBrowser) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
      window.addEventListener('beforeunload', () => this.flush());
    }
  }

  add(event) {
    if (!SEARCH_CONFIG.ANALYTICS.ENABLED) return;
    this.buffer.push(event);
    if (this.buffer.length >= SEARCH_CONFIG.ANALYTICS.MAX_BATCH_SIZE) {
      this.flush();
    } else if (!this.scheduled) {
      this.scheduled = true;
      this.timer = setTimeout(() => this.flush(), SEARCH_CONFIG.ANALYTICS.BATCH_INTERVAL_MS);
    }
  }

  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.scheduled = false;
    if (this.buffer.length === 0) return;
    const events = [...this.buffer];
    this.buffer = [];
    for (const ev of events) {
      await this._sendWithRetry(ev);
    }
  }

  async _sendWithRetry(event) {
    let attempt = 1;
    while (attempt <= SEARCH_CONFIG.ANALYTICS.RETRY_ATTEMPTS) {
      try {
        await this.service._sendAnalyticsEvent(event);
        return;
      } catch (err) {
        if (attempt < SEARCH_CONFIG.ANALYTICS.RETRY_ATTEMPTS) {
          await new Promise(r => setTimeout(r, SEARCH_CONFIG.ANALYTICS.RETRY_BACKOFF_MS * attempt));
        }
        attempt++;
      }
    }
    await offlineQueue.enqueue({ type: 'search.analytics', payload: event }).catch((e) => {
      logger.debug('Search analytics enqueue failed', { error: e?.message });
    });
  }
}

// Search results cross into localStorage and every result card. A raw hit can
// carry a whole community `members` map or an event `attendees` map, so only
// display/authorization fields leave the service.
const SEARCH_RAW_FIELDS = new Set([
  'objectID', 'id', 'uid', 'type', 'authorId', 'authorName', 'authorPhoto', 'authorIsPrivate',
  'userId', 'creatorId', 'createdBy', 'organizerId', 'displayName', 'name', 'username',
  'handle', 'photoURL', 'title', 'text', 'content', 'caption', 'description', 'bio', 'tagline',
  'website', 'profession', 'creatorCategory', 'isPrivate',
  'mediaURL', 'mediaUrl', 'thumbnailUrl', 'image', 'images', 'videoUrl', 'audioUrl',
  'createdAt', 'updatedAt', 'startDate', 'endDate', 'location', 'country', 'state', 'city', 'event', 'hashtags',
  'tags', 'category', 'communityId', 'memberCount', 'membersCount', 'followerCount',
  'followers', 'followingCount', 'likeCount', 'commentCount', 'shareCount', 'viewCount',
  'likes', 'comments', 'shares', 'views',
  'isVerified', 'isCreator', 'status', 'visibility', 'price', 'currency', 'url',
  'slug', 'coverImage', 'score', '_score', '_isSponsored', 'sponsored',
  '_highlightResult', 'highlight', 'reason',
]);

function sanitizeSearchRaw(rawHit, type) {
  const raw = rawHit && typeof rawHit === 'object' ? rawHit : {};
  const safe = {};
  for (const key of SEARCH_RAW_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) safe[key] = raw[key];
  }
  if (!safe.id && safe.objectID) safe.id = safe.objectID;
  if (!safe.type) safe.type = type;
  return safe;
}

class SearchResultItem {
  constructor(rawHit, type, source, score = 0) {
    this.id = rawHit.objectID || rawHit.id;
    this.type = type;
    this.source = source;
    this.raw = sanitizeSearchRaw(rawHit, type);
    this.score = score;
    this.metadata = {
      authorId: rawHit.authorId,
      createdAt: rawHit.createdAt,
      likes: rawHit.likeCount || rawHit.likes,
      comments: rawHit.commentCount || rawHit.comments,
      shares: rawHit.shareCount || rawHit.shares,
      views: rawHit.viewCount || rawHit.views,
      positionTitle: rawHit.positionTitle,
      popularityTitle: rawHit.popularityTitle,
      trendingScore: rawHit.trendingScore || 0,
      isSponsored: rawHit._isSponsored || false,
      highlight: rawHit._highlightResult,
    };
  }
}

class UltimateSearchService {
  constructor() {
    this.client = null;
    this.indices = {};
    this.firestore = null;
    this.initialized = false;
    this.initPromise = null;
    this.localCache = cacheManager.namespace('search', SEARCH_CONFIG.CACHE_TTL);
    this.ttlCache = SEARCH_CONFIG.LOCAL_TTL_CACHE.ENABLED ? new LocalTTLCache() : null;
    this.monetizationService = null;
    this.analyticsBuffer = new AnalyticsBuffer(this);
    this.indexNameCache = new Map();
    this.userProfileCache = new Map();
    this.searchHistory = [];
    this.currentRequestId = 0;
    this.debounceTimer = null;
    this.pendingSearchPromise = null;
    this.pendingSearchResolve = null;
    this.lastSearchKey = null;
    this.insightsClient = null;
    this.blockCache = new Map();
    // Firestore fallback cursors are DocumentSnapshot objects, not strings.
    // Keep a bounded token->cursor map so page 2 can resume instead of
    // re-running page 1.
    this.fallbackCursorCache = new Map();
    this.fallbackCursorSeq = 0;
    this.directoryScanCache = new Map();
    this.profileInfoCache = new Map();
    this._globalUserCallableCooldownUntil = 0;
    this._inflightBackgroundSearches = new Map();
    this._inflightFacetRequests = new Map();
    this._facetCache = new Map();
    this._suggestionCache = new Map();
    this._sparkIndexHints = null;
  }

  _isMissingIndexError(err) {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    return code.includes('failed-precondition') || msg.includes('requires an index');
  }

  _loadSparkIndexHints() {
    if (this._sparkIndexHints) return this._sparkIndexHints;
    const hints = {};
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('arvdoul_spark_idx_hints');
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object') {
          const now = Date.now();
          for (const [k, ts] of Object.entries(parsed)) {
            if (typeof ts === 'number' && ts > now) hints[k] = ts;
          }
        }
      }
    } catch (err) { logIgnored('src/services/searchService.js:sparkIndexHintStorage')(err); }
    this._sparkIndexHints = hints;
    return hints;
  }

  _hasSparkIndexMiss(key) {
    const hints = this._loadSparkIndexHints();
    const until = hints[key];
    if (!until) return false;
    if (Date.now() > until) {
      delete hints[key];
      return false;
    }
    return true;
  }

  _markSparkIndexMiss(key) {
    const hints = this._loadSparkIndexHints();
    hints[key] = Date.now() + 24 * 60 * 60 * 1000;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem('arvdoul_spark_idx_hints', JSON.stringify(hints));
      }
    } catch (err) { logIgnored('src/services/searchService.js:sparkIndexHintStorage')(err); }
  }

  /**
   * The set of user ids the viewer cannot see in results: everyone they block,
   * who blocks them, or they muted. Read once through the graph spine and
   * cached for `BLOCK_FILTER.TTL`. A graph failure propagates so search is
   * withheld rather than showing a hidden author.
   */
  async _getBlockedUserIds(viewerId) {
    if (!viewerId) return new Set();
    const cached = this.blockCache.get(viewerId);
    if (cached && Date.now() - cached.ts < SEARCH_CONFIG.BLOCK_FILTER.TTL) return cached.ids;
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    // The discovery surfaces share one hidden-author definition: blocks in
    // BOTH directions plus mutes. Reading only the two block directions let a
    // muted author keep appearing in search results. A failure propagates so
    // search is withheld instead of showing a hidden author.
    const ids = await graph.getHiddenAuthorIds(viewerId);
    this.blockCache.set(viewerId, { ids, ts: Date.now() });
    return ids;
  }

  /** Resolve the author of a hit (users use their own id). `type` may be the
   * base-index name (`users`) or the singular result type (`user`). */
  static _hitAuthorId(hit, type) {
    if (type === 'users' || type === 'user') return hit.objectID || hit.id;
    return hit.authorId || hit.ownerId || hit.userId || hit.creatorId || hit.uid
      || hit.createdBy || hit.organizerId || null;
  }

  /**
   * Drop post/video hits that belong to a private account. The index refuses to
   * store new private posts, but a record written before that gate (or a stale
   * one from a privacy flip) must not stay searchable.
   */
  _filterPrivateAuthors(resultsByType) {
    const out = {};
    const postBacked = new Set(['posts', 'videos', 'images', 'polls', 'questions', 'audio', 'places']);
    const viewerId = this._activeViewerId || this._resolveViewerId();
    for (const [type, hits] of Object.entries(resultsByType)) {
      if (!postBacked.has(type) || !Array.isArray(hits)) {
        out[type] = hits;
        continue;
      }
      out[type] = hits.filter((hit) => (
        hit
        && !isPostExpired(hit)
        && (
          hit.authorIsPrivate === false
          || (viewerId && UltimateSearchService._hitAuthorId(hit, type) === viewerId)
        )
      ));
    }
    return out;
  }

  /** Drop hits authored by a blocked pair (either direction). */
  _filterBlockedHits(resultsByType, blocked) {
    if (!blocked || blocked.size === 0) return resultsByType;
    const out = {};
    for (const [type, hits] of Object.entries(resultsByType)) {
      if (type.startsWith('_') || !Array.isArray(hits)) {
        out[type] = hits;
        continue;
      }
      out[type] = hits.filter((hit) => {
        const authorId = UltimateSearchService._hitAuthorId(hit, type);
        return !authorId || !blocked.has(authorId);
      });
    }
    return out;
  }

  /**
   * Apply the cached-page gates: blocked authors plus the post-only
   * private-author check. A user result has no `authorIsPrivate`; applying the
   * post gate to it dropped every cached user.
   */
  _filterCachedItems(items, blocked, viewerId) {
    const postBackedTypes = new Set(['post', 'video', 'image', 'poll', 'question', 'audio', 'place']);
    return this._filterBlockedItems(items, blocked)
      .filter((item) => {
        if (!postBackedTypes.has(item?.type)) return true;
        if (isPostExpired(item?.raw)) return false;
        return item?.raw?.authorIsPrivate === false
          || (viewerId && UltimateSearchService._hitAuthorId(item.raw || {}, item.type) === viewerId);
      });
  }

  /**
   * Drop `SearchResultItem`s authored by a blocked pair. Applied to the built
   * result list (cache-hit and fresh alike) so a cached page cannot leak a
   * newly-blocked user.
   */
  _filterBlockedItems(items, blocked) {
    if (!blocked || blocked.size === 0 || !Array.isArray(items)) return items;
    return items.filter((item) => {
      const raw = item.raw || {};
      const authorId = UltimateSearchService._hitAuthorId({ ...raw, id: raw.id || item.id }, item.type);
      return !authorId || !blocked.has(authorId);
    });
  }

  /** The viewer whose blocks should be applied: explicit option, else session. */
  _resolveViewerId(options = {}) {
    if (options.userId) return options.userId;
    return (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid) || null;
  }

  async ensureInitialized() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const firebase = await import('../firebase/firebase.js');
        this.firestore = await firebase.getFirestoreInstance();
        this.monetizationService = getMonetizationService();

        // Check if Algolia is configured in current environment
        if (SEARCH_CONFIG.ALGOLIA_APP_ID && SEARCH_CONFIG.ALGOLIA_SEARCH_KEY) {
          const algoliasearchModule = await import('algoliasearch/lite');
          const algoliasearch = algoliasearchModule.default || algoliasearchModule;
          this.client = algoliasearch(SEARCH_CONFIG.ALGOLIA_APP_ID, SEARCH_CONFIG.ALGOLIA_SEARCH_KEY);
        } else {
          logger.info('[Search] Algolia credentials missing. Running strictly in robust Firestore Overlap fallback mode.');
        }

        if (SEARCH_CONFIG.VECTOR_ENABLED && !SEARCH_CONFIG.VECTOR_API_KEY) {
          SEARCH_CONFIG.VECTOR_ENABLED = false;
        }
        this.initialized = true;
      } catch (err) {
        logger.error('[Search] Init failed', err);
        this.initPromise = null;
        throw enhanceError(err, 'Failed to initialize search service');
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

  // PUBLIC SEARCH (debounced + versioned)
  async search(searchQuery, options = {}) {
    await this.ensureInitialized();

    const normalizedQuery = normalizeQuery(searchQuery);
    const hasCursor = options.cursor !== undefined && options.cursor !== null;
    const numericCursor = hasCursor ? Number(options.cursor) : NaN;
    const resolvedPage = Number.isFinite(numericCursor)
      ? numericCursor
      : (options.page || SEARCH_CONFIG.DEFAULT_PAGE);
    const isBackground = Boolean(options.background);
    const isImmediate = Boolean(options.immediate || isBackground || hasCursor);
    const cacheKeyObj = {
      q: normalizedQuery,
      i: (options.indices || Object.values(SEARCH_CONFIG.BASE_INDICES)).slice().sort(),
      p: resolvedPage,
      // A Firestore fallback cursor (`fc_*`) is opaque, not a page number. It
      // must be part of the key or page 2 of a fallback search replays page 1.
      c: hasCursor ? String(options.cursor) : '',
      h: options.hitsPerPage || SEARCH_CONFIG.DEFAULT_HITS_PER_PAGE,
      f: options.filters || '',
      ff: this._normalizeFacetFilters(options.facetFilters),
      s: options.sortBy || '',
      // Per-viewer cache: results are block-filtered for the viewer, so two
      // viewers must not share a cached page.
      v: this._resolveViewerId(options) || '',
    };
    const cacheKey = fastHash(cacheKeyObj);

    if (!isBackground && this.pendingSearchPromise && this.lastSearchKey === cacheKey) {
      return this.pendingSearchPromise;
    }

    const requestId = isBackground ? this.currentRequestId : ++this.currentRequestId;

    const execute = async () => {
      try {
        const result = await this._executeSearch(normalizedQuery, { ...options, page: resolvedPage, isBackground }, cacheKey, requestId);
        return result;
      } finally {
        if (!isBackground && this.pendingSearchPromise && this.lastSearchKey === cacheKey) {
          this.pendingSearchPromise = null;
          this.pendingSearchResolve = null;
          this.lastSearchKey = null;
        }
      }
    };

    if (isBackground) {
      const existingBg = this._inflightBackgroundSearches.get(cacheKey);
      if (existingBg) return existingBg;
      const bgPromise = execute().finally(() => {
        if (this._inflightBackgroundSearches.get(cacheKey) === bgPromise) {
          this._inflightBackgroundSearches.delete(cacheKey);
        }
      });
      this._inflightBackgroundSearches.set(cacheKey, bgPromise);
      return bgPromise;
    }

    if (SEARCH_CONFIG.DEBOUNCE_MS > 0 && !isImmediate) {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (this.pendingSearchResolve) {
        this.pendingSearchResolve({ success: false, aborted: true, items: [] });
        this.pendingSearchResolve = null;
      }
      this.pendingSearchPromise = new Promise((resolve, reject) => {
        this.pendingSearchResolve = resolve;
        this.debounceTimer = setTimeout(async () => {
          this.debounceTimer = null;
          this.pendingSearchResolve = null;
          try {
            const res = await execute();
            resolve(res);
          } catch (err) {
            reject(err);
          }
        }, SEARCH_CONFIG.DEBOUNCE_MS);
      });
      this.lastSearchKey = cacheKey;
      return this.pendingSearchPromise;
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pendingSearchResolve) {
      this.pendingSearchResolve({ success: false, aborted: true, items: [] });
      this.pendingSearchResolve = null;
    }
    this.pendingSearchPromise = execute();
    this.lastSearchKey = cacheKey;
    return this.pendingSearchPromise;
  }

  async _executeSearch(query, options, cacheKey, requestId) {
    const {
      indices = Object.values(SEARCH_CONFIG.BASE_INDICES),
      page = SEARCH_CONFIG.DEFAULT_PAGE,
      hitsPerPage = SEARCH_CONFIG.DEFAULT_HITS_PER_PAGE,
      filters,
      facetFilters,
      sortBy,
      cache = true,
      userId = null,
      cursorByIndex = null,
      isBackground = false,
    } = options;

    const isStale = () => !isBackground && this.currentRequestId !== requestId;

    return trackLoadSpan(
      {
        category: 'firestore',
        label: query ? `Search "${String(query).slice(0, 24)}"` : 'Browse discovery',
        detail: indices.join(','),
      },
      async (span) => {
    if (cache) {
      let cached = null;
      if (this.ttlCache) {
        cached = await this.ttlCache.get(`${SEARCH_CONFIG.LOCAL_TTL_CACHE.PREFIX}${cacheKey}`);
      }
      if (!cached) cached = this.localCache.get(cacheKey);
      if (cached) {
        if (isStale()) return { success: false, aborted: true, items: [] };
        const viewerId = this._resolveViewerId(options);
        const blocked = await this._getBlockedUserIds(viewerId);
        const filteredItems = this._filterCachedItems(cached.items, blocked, viewerId);
        span?.markCacheHit?.();
        return { ...cached, items: filteredItems, cached: true };
      }
    }

    const intentScore = this._computeIntentScore(query);
    const resolvedIndexMap = new Map();
    for (const base of indices) {
      resolvedIndexMap.set(base, this._resolveIndexName(base, sortBy));
    }

    let resultsByType = {};
    let source = 'algolia';
    let nextCursorByIndex = null;
    let sponsoredItem = null;

    // Fetch a window of pages in one provider query, then slice the requested
    // page out of the fused window. Without this, asking the provider for page
    // N and then slicing `finalHits[page*hitsPerPage …]` returned an empty page
    // for N > 0 (the fusion list only held the single fetched page).
    const windowPages = Math.max(1, SEARCH_CONFIG.PAGINATION.FETCH_PAGES);
    const windowSize = Math.min(hitsPerPage * windowPages, SEARCH_CONFIG.MAX_HITS_PER_PAGE * windowPages);
    const windowPage = Math.floor((page * hitsPerPage) / windowSize);
    const firestoreWindowPages = page === 0 ? 1 : Math.min(windowPages, Math.max(2, page + 1));
    const firestoreWindowSize = Math.min(hitsPerPage * firestoreWindowPages, SEARCH_CONFIG.MAX_HITS_PER_PAGE * windowPages);

    try {
      // The users directory is Firestore-authoritative. Algolia is only an
      // optional ranking layer for posts/videos: a Spark deployment has no
      // Functions indexer, so a users index can be stale or partial and would
      // hide real accounts (and their content) outside the indexed region.
      const resolvedViewerId = this._resolveViewerId(options);
      this._activeViewerId = resolvedViewerId;
      const blockedIdsPromise = this._getBlockedUserIds(resolvedViewerId).then(
        (ids) => ({ ok: true, ids }),
        (err) => ({ ok: false, err })
      );
      const supportsSponsoredPost = indices.includes('posts') || indices.includes('all');
      const sponsoredFlagActive = featureFlagService.isEnabled('search.sponsored_ads') && featureFlagService.isEnabled('ads.campaign_delivery');
      const shouldFetchSponsored = Boolean(
        SEARCH_CONFIG.SPONSORED.ENABLED
        && sponsoredFlagActive
        && resolvedViewerId
        && !isBackground
        && supportsSponsoredPost
        && page === 0
      );
      const sponsoredPromise = shouldFetchSponsored
        ? raceWithTimeout(
            this._getSponsoredResult(query, resolvedViewerId).catch(() => null),
            400,
            { fallback: null, adaptive: false },
          )
        : Promise.resolve(null);

      const hasFallbackCursor = Boolean(cursorByIndex && Object.keys(cursorByIndex).length > 0);
      const algoliaSupported = indices.length > 0 && indices.every((idx) => ['posts', 'videos'].includes(idx));
      if (this.client && algoliaSupported && !hasFallbackCursor) {
        try {
          resultsByType = await this._algoliaSearch(query, indices, windowPage, windowSize, filters, facetFilters, sortBy, userId, resolvedIndexMap);
          if (isStale()) return { success: false, aborted: true, items: [] };
          source = 'algolia';

          // An empty Algolia index is not proof that nothing matches. Fill each
          // empty index from Firestore so a stale index cannot make real posts
          // or videos disappear from search.
          const emptyIndices = indices.filter((idx) => !Array.isArray(resultsByType[idx]) || resultsByType[idx].length === 0);
          if (emptyIndices.length > 0 && SEARCH_CONFIG.FIRESTORE_FALLBACK.ENABLED) {
            const supplement = await this._firestoreFallbackSearch(query, emptyIndices, {
              hitsPerPage: firestoreWindowSize,
              cursorByIndex,
              filters,
              facetFilters,
              sortBy,
              viewerId: resolvedViewerId,
              skipDirectoryScan: Boolean(options.skipDirectoryScan),
            });
            if (isStale()) return { success: false, aborted: true, items: [] };
            for (const idx of emptyIndices) {
              resultsByType[idx] = supplement.resultsByType[idx] || [];
              const metaKey = `_${idx}_metadata`;
              if (supplement.resultsByType[metaKey]) resultsByType[metaKey] = supplement.resultsByType[metaKey];
            }
            nextCursorByIndex = { ...(nextCursorByIndex || {}), ...(supplement.nextCursorByIndex || {}) };
            source = 'firestore';
          }
        } catch (algoliaError) {
          if (isStale()) return { success: false, aborted: true, items: [] };
          if (SEARCH_CONFIG.FIRESTORE_FALLBACK.ENABLED) {
            const fallbackResult = await this._firestoreFallbackSearch(query, indices, { hitsPerPage: firestoreWindowSize, cursorByIndex, filters, facetFilters, sortBy, viewerId: resolvedViewerId, skipDirectoryScan: Boolean(options.skipDirectoryScan) });
            if (isStale()) return { success: false, aborted: true, items: [] };
            resultsByType = fallbackResult.resultsByType;
            nextCursorByIndex = fallbackResult.nextCursorByIndex;
            source = 'firestore';
          } else {
            throw algoliaError;
          }
        }
      } else {
        // Strict fallback when credentials aren't defined or category is Firestore-native
        const fallbackResult = await this._firestoreFallbackSearch(query, indices, { hitsPerPage: firestoreWindowSize, cursorByIndex, filters, facetFilters, sortBy, viewerId: resolvedViewerId, skipDirectoryScan: Boolean(options.skipDirectoryScan) });
        if (isStale()) return { success: false, aborted: true, items: [] };
        resultsByType = fallbackResult.resultsByType;
        nextCursorByIndex = fallbackResult.nextCursorByIndex;
        source = 'firestore';
      }

      if (SEARCH_CONFIG.VECTOR_ENABLED && featureFlagService.isEnabled('search.vector') && query) {
        const vectorResults = await this._vectorSearch(query, userId);
        if (isStale()) return { success: false, aborted: true, items: [] };
        resultsByType = this._mergeVectorResults(resultsByType, vectorResults);
      }

      // Moderation enforcement: a blocked pair (either direction) must not
      // surface in results. Applied before fusion so ranking sees the real set.
      const viewerId = this._resolveViewerId(options);
      this._activeViewerId = viewerId;
      let blockedIds;
      if (viewerId === resolvedViewerId) {
        const blockedOutcome = await blockedIdsPromise;
        if (!blockedOutcome.ok) throw blockedOutcome.err;
        blockedIds = blockedOutcome.ids;
      } else {
        blockedIds = await this._getBlockedUserIds(viewerId);
      }
      resultsByType = this._filterBlockedHits(resultsByType, blockedIds);
      resultsByType = this._filterPrivateAuthors(resultsByType);

      let userProfile = null;
      if (viewerId && !isBackground && SEARCH_CONFIG.PERSONALIZATION.ENABLED && source === 'algolia') {
        userProfile = await this._getUserProfile(viewerId);
        if (isStale()) return { success: false, aborted: true, items: [] };
        resultsByType = await this._applyPersonalizationBoost(resultsByType, userProfile, query);
      }

      let fusedHits = await this._fuseResults(resultsByType, query, userProfile, intentScore);
      if (isStale()) return { success: false, aborted: true, items: [] };
      fusedHits = fusedHits.slice(0, SEARCH_CONFIG.RANKING_FUSION.MAX_FUSED_HITS);

      let finalHits = [...fusedHits];
      if (shouldFetchSponsored) {
        sponsoredItem = await sponsoredPromise;
        if (sponsoredItem) {
          const sponsoredAuthor = UltimateSearchService._hitAuthorId(sponsoredItem.raw || {}, sponsoredItem.type);
          if (sponsoredAuthor && blockedIds.has(sponsoredAuthor)) {
            sponsoredItem = null;
          }
        }
        if (sponsoredItem && isSafeFeedItem(sponsoredItem.raw || sponsoredItem)) {
          const pos = Math.min(SEARCH_CONFIG.SPONSORED.DEFAULT_POSITION, finalHits.length);
          finalHits.splice(pos, 0, sponsoredItem);
        }
      }

      finalHits = finalHits.filter((item) => isSafeFeedItem(item.raw || item));
      const effectiveWindowStartPage = Number.isFinite(options.windowStartPage)
        ? options.windowStartPage
        : windowPage * windowPages;
      // `finalHits` holds the window starting at `effectiveWindowStartPage`, not at 0.
      const sliceOffset = Math.max(0, (page - effectiveWindowStartPage) * hitsPerPage);
      const paginated = finalHits.slice(sliceOffset, sliceOffset + hitsPerPage);
      // The fused window holds up to `windowSize` ranked hits. The provider's
      // own hit count (`nbHits`) is the real total when Algolia answered;
      // otherwise report what the window can prove (never a fabricated total).
      const windowTotal = finalHits.length;
      const providerNbHits = indices.reduce((sum, idx) => {
        const nb = resultsByType[`_${idx}_metadata`]?.nbHits;
        return Number.isFinite(nb) ? sum + nb : sum;
      }, 0);
      const total = source === 'algolia' && providerNbHits > 0 ? providerNbHits : windowTotal;
      const hasRemainingInWindow = finalHits.length > sliceOffset + paginated.length;
      const providerHasMore = indices.some((idx) => Boolean(resultsByType[`_${idx}_metadata`]?.hasMore));
      const hasMore = (
        hasRemainingInWindow
        || (source === 'algolia' && providerNbHits > (windowPage + 1) * windowSize)
        || (source === 'firestore' && providerHasMore && Boolean(nextCursorByIndex && Object.keys(nextCursorByIndex).length > 0))
      );
      const totalPages = hitsPerPage > 0 ? Math.ceil(total / hitsPerPage) : 1;

      let nextCursor = null;
      if (hasMore) {
        if (source === 'firestore') {
          if (hasRemainingInWindow) {
            const token = `fc_${++this.fallbackCursorSeq}`;
            this.fallbackCursorCache.set(token, {
              cursorByIndex: cursorByIndex || null,
              windowStartPage: effectiveWindowStartPage,
              nextPage: page + 1,
            });
            while (this.fallbackCursorCache.size > 50) {
              const oldest = this.fallbackCursorCache.keys().next().value;
              this.fallbackCursorCache.delete(oldest);
            }
            nextCursor = token;
          } else if (nextCursorByIndex && Object.keys(nextCursorByIndex).length > 0) {
            const token = `fc_${++this.fallbackCursorSeq}`;
            this.fallbackCursorCache.set(token, {
              cursorByIndex: nextCursorByIndex,
              windowStartPage: page + 1,
              nextPage: page + 1,
            });
            while (this.fallbackCursorCache.size > 50) {
              const oldest = this.fallbackCursorCache.keys().next().value;
              this.fallbackCursorCache.delete(oldest);
            }
            nextCursor = token;
          }
        } else {
          nextCursor = String(page + 1);
        }
      }
      const response = {
        success: true,
        items: paginated.map(item => new SearchResultItem(item.raw || item, item.type, item.source || source, item.score || 0)),
        total,
        page,
        totalPages,
        hitsPerPage,
        source,
        sponsored: sponsoredItem ? new SearchResultItem(sponsoredItem.raw || sponsoredItem, sponsoredItem.type, 'sponsored', 0) : null,
        query,
        nextCursorByIndex,
        nextCursor,
        hasMore,
      };

      if (userId) {
        const auditRl = rateLimiter.checkAndHit(`search:audit:${userId}`, { max: 1, windowMs: 60000 });
        if (auditRl.allowed) {
          auditLogger.log('search.query', { userId, meta: { queryHash: fastHash(query), page, resultCount: paginated.length } });
        }
      }

      if (cache) {
        const cacheValue = { ...response, cached: false };
        this.localCache.set(cacheKey, cacheValue);
        if (this.ttlCache) {
          await this.ttlCache.set(`${SEARCH_CONFIG.LOCAL_TTL_CACHE.PREFIX}${cacheKey}`, cacheValue, SEARCH_CONFIG.LOCAL_TTL_CACHE.TTL);
        }
      }
      return response;
    } catch (err) {
      throw enhanceError(err, 'Search failed');
    }
      }
    );
  }

  // ALGOLIA SEARCH
  async _algoliaSearch(query, indices, page, hitsPerPage, filters, facetFilters, sortBy, userId, resolvedIndexMap) {
    const requests = indices.map(baseIndex => ({
      indexName: resolvedIndexMap.get(baseIndex),
      params: {
        query: query || '',
        page,
        hitsPerPage: Math.min(hitsPerPage, SEARCH_CONFIG.MAX_HITS_PER_PAGE),
        ...(typeof filters === 'string' && filters && { filters }),
        ...(facetFilters && { facetFilters: this._normalizeFacetFilters(facetFilters) }),
        highlightPreTag: SEARCH_CONFIG.HIGHLIGHT_PRE_TAG,
        highlightPostTag: SEARCH_CONFIG.HIGHLIGHT_POST_TAG,
        typoTolerance: SEARCH_CONFIG.TYPO_TOLERANCE,
        ...(SEARCH_CONFIG.ANALYTICS.ENABLED && userId && { userToken: this._stableUserToken(userId) }),
      },
    }));

    const { results } = await this.client.multipleQueries(requests);
    const resultsByType = {};
    results.forEach((res, idx) => {
      const baseIndex = indices[idx];
      const type = SEARCH_CONFIG.TYPE_MAP[baseIndex] || baseIndex.slice(0, -1);
      const maxScore = Math.max(...(res.hits.map(h => h._rankingScore || 0.5).concat(0.5)));
      resultsByType[baseIndex] = res.hits.map(hit => ({
        ...hit,
        type,
        source: 'algolia',
        raw: hit,
        score: hit._rankingScore || hit.personalizationScore || 0.5,
        normalizedScore: (hit._rankingScore || 0.5) / maxScore,
      }));
      resultsByType[`_${baseIndex}_metadata`] = { nbHits: res.nbHits, maxScore };
    });
    return resultsByType;
  }

  _resolveDateCutoffMs(filters) {
    const dateFilter = typeof filters === 'object' ? filters?.date : null;
    if (!dateFilter || dateFilter === 'any') return null;
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    if (dateFilter === 'today') return now - day;
    if (dateFilter === 'week') return now - 7 * day;
    if (dateFilter === 'month') return now - 30 * day;
    if (dateFilter === 'year') return now - 365 * day;
    return null;
  }

  _itemTimestampMs(item) {
    const raw = item?.createdAt ?? item?.startTime ?? item?.startDate ?? item?.updatedAt;
    if (!raw) return 0;
    if (typeof raw?.toMillis === 'function') return raw.toMillis();
    if (typeof raw?.toDate === 'function') return raw.toDate().getTime();
    if (typeof raw === 'number') return raw;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  _applySortAndFilters(hits, { filters, facetFilters, sortBy } = {}) {
    let list = Array.isArray(hits) ? [...hits] : [];
    const verifiedOnly = Array.isArray(facetFilters) && facetFilters.includes('isVerified:true');
    if (verifiedOnly) {
      list = list.filter((h) => h.isVerified === true);
    }
    const cutoffMs = this._resolveDateCutoffMs(filters);
    if (cutoffMs) {
      list = list.filter((h) => {
        const ts = this._itemTimestampMs(h);
        return !ts || ts >= cutoffMs;
      });
    }
    const effectiveSort = (typeof filters === 'object' && filters?.sortBy) || sortBy || 'relevance';
    if (effectiveSort === 'newest') {
      list.sort((a, b) => this._itemTimestampMs(b) - this._itemTimestampMs(a));
    } else if (effectiveSort === 'oldest') {
      list.sort((a, b) => this._itemTimestampMs(a) - this._itemTimestampMs(b));
    } else if (effectiveSort === 'popular' || effectiveSort === 'followers_desc') {
      list.sort((a, b) => {
        const engA = (a.followerCount ?? a.stats?.likes ?? a.likeCount ?? a.stats?.memberCount ?? 0);
        const engB = (b.followerCount ?? b.stats?.likes ?? b.likeCount ?? b.stats?.memberCount ?? 0);
        return engB - engA;
      });
    } else if (effectiveSort === 'viewed' || effectiveSort === 'most_viewed') {
      list.sort((a, b) => (b.stats?.views ?? b.viewCount ?? b.views ?? 0) - (a.stats?.views ?? a.viewCount ?? a.views ?? 0));
    } else if (effectiveSort === 'commented') {
      list.sort((a, b) => (b.stats?.comments ?? b.commentCount ?? b.comments ?? 0) - (a.stats?.comments ?? a.commentCount ?? a.comments ?? 0));
    }
    return list;
  }

  // FIRESTORE FALLBACK
  async _firestoreFallbackSearch(query, indices, { hitsPerPage, cursorByIndex, filters, facetFilters, sortBy, viewerId = null, skipDirectoryScan = false } = {}) {
    const limitCount = Math.min(hitsPerPage, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_RESULTS);
    const resultsByType = {};
    const nextCursorByIndex = {};
    const effectiveViewerId = viewerId || this._activeViewerId || this._resolveViewerId();
    const filterOpts = { filters, facetFilters, sortBy, viewerId: effectiveViewerId, skipDirectoryScan };

    const indexTasks = indices.map(async (baseIndex) => {
      let hits = [];
      let lastSnapshot = null;
      let hasMoreOverride = null;
      const indexCursor = cursorByIndex?.[baseIndex] || null;

      switch (baseIndex) {
        case SEARCH_CONFIG.BASE_INDICES.USERS:
        case 'people': {
          const userRes = await this._firestoreSearchUsers(query, limitCount, indexCursor, filterOpts);
          hits = userRes.hits;
          lastSnapshot = userRes.lastSnapshot;
          if (typeof userRes.hasMore === 'boolean') hasMoreOverride = userRes.hasMore;
          break;
        }
        case SEARCH_CONFIG.BASE_INDICES.POSTS:
          ({ hits, lastSnapshot } = await this._firestoreSearchPosts(query, limitCount, indexCursor, filterOpts));
          break;
        case SEARCH_CONFIG.BASE_INDICES.VIDEOS:
          ({ hits, lastSnapshot } = await this._firestoreSearchVideos(query, limitCount, indexCursor, filterOpts));
          break;
        case 'images':
          ({ hits, lastSnapshot } = await this._firestoreSearchPosts(query, limitCount, indexCursor, { ...filterOpts, typeFilter: 'image' }));
          break;
        case 'polls':
          ({ hits, lastSnapshot } = await this._firestoreSearchPosts(query, limitCount, indexCursor, { ...filterOpts, typeFilter: 'poll' }));
          break;
        case 'questions':
          ({ hits, lastSnapshot } = await this._firestoreSearchPosts(query, limitCount, indexCursor, { ...filterOpts, typeFilter: 'question' }));
          break;
        case 'audio':
          ({ hits, lastSnapshot } = await this._firestoreSearchPosts(query, limitCount, indexCursor, { ...filterOpts, typeFilter: 'audio' }));
          break;
        case 'communities':
          ({ hits, lastSnapshot } = await this._firestoreSearchCommunities(query, limitCount, indexCursor, filterOpts));
          break;
        case 'events':
          ({ hits, lastSnapshot } = await this._firestoreSearchEvents(query, limitCount, indexCursor, filterOpts));
          break;
        case 'live':
          ({ hits, lastSnapshot } = await this._firestoreSearchLive(query, limitCount, indexCursor, filterOpts));
          break;
        case 'places':
          ({ hits, lastSnapshot } = await this._firestoreSearchPlaces(query, limitCount, indexCursor, filterOpts));
          break;
        default:
          hits = [];
      }
      const rawCount = hits.length;
      hits = this._applySortAndFilters(hits, filterOpts);
      return { baseIndex, hits, lastSnapshot, rawCount, hasMoreOverride };
    });

    const settled = await Promise.allSettled(indexTasks);
    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled' || !outcome.value) continue;
      const { baseIndex, hits, lastSnapshot, rawCount, hasMoreOverride } = outcome.value;
      const type = SEARCH_CONFIG.TYPE_MAP[baseIndex] || (baseIndex === 'people' ? 'user' : baseIndex.slice(0, -1));
      const maxScore = Math.max(...(hits.map(h => h._score || 0.1).concat(0.1)));
      resultsByType[baseIndex] = hits.map(hit => ({
        ...hit,
        type,
        source: 'firestore',
        raw: hit,
        score: hit._score || 0.1,
        normalizedScore: (hit._score || 0.1) / maxScore,
      }));
      if (lastSnapshot) nextCursorByIndex[baseIndex] = lastSnapshot;
      // Pagination is driven by what Firestore returned, not by client-side
      // facet/visibility filtering; otherwise a page whose filtered hits are
      // few reports hasMore:false and the remaining results are unreachable.
      resultsByType[`_${baseIndex}_metadata`] = {
        nbHits: null,
        maxScore,
        hasMore: typeof hasMoreOverride === 'boolean' ? hasMoreOverride : rawCount === limitCount,
      };
    }
    return { resultsByType, nextCursorByIndex };
  }

  async _firestoreSearchUsers(queryStr, limitCount, cursorSnapshot, { facetFilters, sortBy, viewerId: explicitViewerId, skipDirectoryScan = false } = {}) {
    const usersRef = collection(this.firestore, 'users');
    const cleanQ = String(queryStr || '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
    const tokens = cleanQ.split(/\s+/).filter(t => t.length > 0).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    const verifiedOnly = Array.isArray(facetFilters) && facetFilters.includes('isVerified:true');
    const isStringScanCursor = typeof cursorSnapshot === 'string' && cursorSnapshot.length > 0;
    // The indexed user queries sort on different fields (`followerCount`,
    // `usernameLower`, `displayNameLower`, `username`, `displayName`), so one
    // shared DocumentSnapshot is not a valid cursor for all of them. Keep one
    // cursor per query label; a legacy single snapshot is still accepted.
    const queryCursorMap = cursorSnapshot && typeof cursorSnapshot === 'object'
      && cursorSnapshot.__userQueryCursors && typeof cursorSnapshot.__userQueryCursors === 'object'
      ? cursorSnapshot.__userQueryCursors
      : null;
    const firestoreDocCursor = isStringScanCursor || queryCursorMap ? null : cursorSnapshot;
    const queryCursors = {};
    const cursorForQuery = (label) => queryCursorMap ? (queryCursorMap[label] || null) : firestoreDocCursor;
    const viewerId = explicitViewerId || this._resolveViewerId();

    const docMap = new Map();
    const snapshotById = new Map();
    const callableHitMap = new Map();
    const addDocs = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const d of arr) {
        if (d && !docMap.has(d.id)) docMap.set(d.id, d);
        if (d?.id) snapshotById.set(d.id, d);
      }
    };
    let lastSnapshot = null;
    let globalNextCursor = null;
    let globalHasMore = null;

    // Server-side global user directory search reaches every user on Arvdoul
    // regardless of distance, scan cap, or legacy missing searchTokens.
    const canCallGlobalUsers = Boolean(viewerId) && Date.now() >= (this._globalUserCallableCooldownUntil || 0);
    const callableTask = canCallGlobalUsers
      ? import('./callableService.js')
          .then(({ callFunction, FUNCTIONS }) =>
            callFunction(FUNCTIONS.SEARCH_GLOBAL_USERS, {
              query: queryStr || '',
              limit: limitCount,
              verifiedOnly,
              sortBy: sortBy || 'relevance',
              scanCursor: isStringScanCursor ? cursorSnapshot : null,
            })
          )
          .catch((err) => {
            this._globalUserCallableCooldownUntil = Date.now() + 5 * 60 * 1000;
            logger.debug('[Search] global user callable unavailable; using client Firestore index queries', { error: err?.message });
            return null;
          })
      : Promise.resolve(null);

    // A bounded directory sweep over `users` ordered by document id. This is the
    // Spark-safe replacement for the server callable: it reaches accounts whose
    // legacy documents never received `searchTokens`/`displayNameLower`, and it
    // paginates with the same cursor the caller stores in `nextCursorByIndex`.
    const scanPageSize = Math.min(
      Math.max(limitCount, SEARCH_CONFIG.FIRESTORE_FALLBACK.DIRECTORY_SCAN_PAGE),
      100
    );
    const scanDirectoryPage = async (afterId = null) => {
      const cacheKey = `${viewerId || 'anon'}:${afterId || 'start'}`;
      const cached = this.directoryScanCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < SEARCH_CONFIG.FIRESTORE_FALLBACK.DIRECTORY_SCAN_CACHE_TTL) {
        return cached.page;
      }
      try {
        const constraints = [orderBy(documentId())];
        if (afterId) constraints.push(startAfter(afterId));
        constraints.push(firestoreLimit(scanPageSize));
        const snap = await getDocs(firestoreQuery(usersRef, ...constraints));
        const lastId = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1].id : null;
        const page = { docs: snap.docs, size: snap.docs.length, lastId };
        this.directoryScanCache.set(cacheKey, { page, ts: Date.now() });
        while (this.directoryScanCache.size > SEARCH_CONFIG.FIRESTORE_FALLBACK.DIRECTORY_SCAN_CACHE_MAX) {
          this.directoryScanCache.delete(this.directoryScanCache.keys().next().value);
        }
        return page;
      } catch (err) {
        logger.debug('[Search] global user directory scan failed', { error: err?.message });
        // `-1` means "unknown": do not let a failed sweep claim the directory
        // is exhausted and cut off the indexed-query pages.
        return { docs: [], size: -1, lastId: null };
      }
    };

    const scanDirectoryPages = async (afterId = null, maxPages = SEARCH_CONFIG.FIRESTORE_FALLBACK.DIRECTORY_SCAN_MAX_PAGES) => {
      const docs = [];
      let cursor = afterId;
      let lastPage = null;
      for (let page = 0; page < maxPages; page += 1) {
        lastPage = await scanDirectoryPage(cursor);
        if (!lastPage || lastPage.size <= 0) break;
        docs.push(...lastPage.docs);
        cursor = lastPage.lastId;
        if (lastPage.size < scanPageSize) break;
      }
      return {
        docs,
        size: lastPage?.size || 0,
        lastId: lastPage?.lastId || cursor || null,
        scanned: docs.length,
      };
    };

    const applyScanResult = (scan) => {
      if (!scan) return;
      addDocs(scan.docs);
      if (scan.size > 0) {
        globalNextCursor = scan.size === scanPageSize ? scan.lastId : null;
        globalHasMore = Boolean(globalNextCursor);
      } else if (scan.size === 0 && !globalNextCursor) {
        globalHasMore = false;
      }
    };

    const applyCallableResult = (callableRes) => {
      if (!callableRes?.success || !Array.isArray(callableRes.users)) return;
      callableRes.users.forEach((u) => {
        const uidKey = u?.id || u?.uid || u?.objectID;
        if (uidKey) callableHitMap.set(uidKey, { ...u, objectID: uidKey, id: uidKey });
      });
      if (callableRes.nextCursor) globalNextCursor = callableRes.nextCursor;
      if (typeof callableRes.hasMore === 'boolean') globalHasMore = callableRes.hasMore;
    };

    if (isStringScanCursor) {
      // Page N: the callable may serve it, but the client sweep must run even
      // when Functions are not deployed. Previously this branch only awaited
      // the callable, so "load more" returned an empty page on Spark.
      const [callableRes, scan] = await Promise.all([
        callableTask,
        scanDirectoryPage(cursorSnapshot),
      ]);
      applyCallableResult(callableRes);
      applyScanResult(scan);
    } else {
      const userQueries = [];
      if (tokens.length === 0) {
        // Empty-query discovery must not be limited to the first 50 document
        // ids. Order the real directory by follower count so creators from any
        // region are reachable (single-field index is automatic).
        userQueries.push({
          label: 'global directory by followers',
          run: () => {
            const constraints = [orderBy('followerCount', 'desc')];
            const cursor = cursorForQuery('global directory by followers');
            if (cursor) constraints.push(startAfter(cursor));
            constraints.push(firestoreLimit(limitCount));
            return getDocs(firestoreQuery(usersRef, ...constraints));
          },
        });
      }
      if (tokens.length > 0) {
        const searchToken = tokens[0].replace(/[^a-z0-9]/g, '') || tokens[0];
        const secondToken = tokens.length > 1 ? (tokens[1].replace(/[^a-z0-9]/g, '') || tokens[1]) : '';
        const capPrefix = tokens[0].charAt(0).toUpperCase() + tokens[0].slice(1);
        if (searchToken.length >= 2) {
          userQueries.push({
            label: 'token',
            run: () => {
              const constraints = [where('searchTokens', 'array-contains', searchToken)];
              const cursor = cursorForQuery('token');
              if (cursor) constraints.push(startAfter(cursor));
              constraints.push(firestoreLimit(limitCount));
              return getDocs(firestoreQuery(usersRef, ...constraints));
            },
          });
        }
        if (secondToken.length >= 2 && secondToken !== searchToken) {
          userQueries.push({
            label: 'secondary token',
            run: () => {
              const constraints = [where('searchTokens', 'array-contains', secondToken)];
              const cursor = cursorForQuery('secondary token');
              if (cursor) constraints.push(startAfter(cursor));
              constraints.push(firestoreLimit(limitCount));
              return getDocs(firestoreQuery(usersRef, ...constraints));
            },
          });
        }
        userQueries.push(
          {
            label: 'usernameLower prefix',
            run: () => {
              const constraints = [where('usernameLower', '>=', tokens[0]), where('usernameLower', '<=', tokens[0] + '\uf8ff'), orderBy('usernameLower')];
              const cursor = cursorForQuery('usernameLower prefix');
              if (cursor) constraints.push(startAfter(cursor));
              constraints.push(firestoreLimit(limitCount));
              return getDocs(firestoreQuery(usersRef, ...constraints));
            },
          },
          {
            label: 'displayNameLower prefix',
            run: () => {
              const constraints = [where('displayNameLower', '>=', tokens[0]), where('displayNameLower', '<=', tokens[0] + '\uf8ff'), orderBy('displayNameLower')];
              const cursor = cursorForQuery('displayNameLower prefix');
              if (cursor) constraints.push(startAfter(cursor));
              constraints.push(firestoreLimit(limitCount));
              return getDocs(firestoreQuery(usersRef, ...constraints));
            },
          },
          {
            label: 'username prefix',
            run: () => {
              const constraints = [where('username', '>=', tokens[0]), where('username', '<=', tokens[0] + '\uf8ff'), orderBy('username')];
              const cursor = cursorForQuery('username prefix');
              if (cursor) constraints.push(startAfter(cursor));
              constraints.push(firestoreLimit(limitCount));
              return getDocs(firestoreQuery(usersRef, ...constraints));
            },
          },
          {
            label: 'displayName prefix',
            run: () => {
              const constraints = [where('displayName', '>=', tokens[0]), where('displayName', '<=', tokens[0] + '\uf8ff'), orderBy('displayName')];
              const cursor = cursorForQuery('displayName prefix');
              if (cursor) constraints.push(startAfter(cursor));
              constraints.push(firestoreLimit(limitCount));
              return getDocs(firestoreQuery(usersRef, ...constraints));
            },
          }
        );
        if (capPrefix !== tokens[0]) {
          userQueries.push(
            {
              label: 'capitalized username prefix',
              run: () => {
                const constraints = [where('username', '>=', capPrefix), where('username', '<=', capPrefix + '\uf8ff'), orderBy('username')];
                const cursor = cursorForQuery('capitalized username prefix');
                if (cursor) constraints.push(startAfter(cursor));
                constraints.push(firestoreLimit(limitCount));
                return getDocs(firestoreQuery(usersRef, ...constraints));
              },
            },
            {
              label: 'capitalized displayName prefix',
              run: () => {
                const constraints = [where('displayName', '>=', capPrefix), where('displayName', '<=', capPrefix + '\uf8ff'), orderBy('displayName')];
                const cursor = cursorForQuery('capitalized displayName prefix');
                if (cursor) constraints.push(startAfter(cursor));
                constraints.push(firestoreLimit(limitCount));
                return getDocs(firestoreQuery(usersRef, ...constraints));
              },
            }
          );
        }
      }

      // Indexed queries + global callable run first; the directory sweep only
      // runs if they did not already fill the requested page, avoiding 50
      // unnecessary document reads on every keystroke while keeping legacy and
      // un-tokenized accounts globally discoverable.
      const [callableRes, settled] = await Promise.all([
        callableTask,
        Promise.allSettled(userQueries.map((queryDef) => queryDef.run())),
      ]);
      applyCallableResult(callableRes);

      settled.forEach((outcome, index) => {
        if (outcome.status !== 'fulfilled' || !outcome.value) {
          if (outcome.status === 'rejected') {
            logger.debug(`[Search] user ${userQueries[index].label} query failed`, { error: outcome.reason?.message });
          }
          return;
        }
        const snap = outcome.value;
        if (snap.empty) return;
        addDocs(snap.docs);
        queryCursors[userQueries[index].label] = snap.docs[snap.docs.length - 1];
        if (!lastSnapshot) lastSnapshot = snap.docs[snap.docs.length - 1];
      });

      // Empty-query fallback for newer/legacy users missing `followerCount`
      if (tokens.length === 0 && docMap.size + callableHitMap.size < limitCount) {
        try {
          const recentConstraints = [orderBy('createdAt', 'desc')];
          const recentCursor = cursorForQuery('recent fallback');
          if (recentCursor) recentConstraints.push(startAfter(recentCursor));
          recentConstraints.push(firestoreLimit(limitCount));
          const recentSnap = await getDocs(firestoreQuery(usersRef, ...recentConstraints));
          if (!recentSnap.empty) {
            addDocs(recentSnap.docs);
            queryCursors['recent fallback'] = recentSnap.docs[recentSnap.docs.length - 1];
            if (!lastSnapshot) lastSnapshot = recentSnap.docs[recentSnap.docs.length - 1];
          }
        } catch (recentErr) {
          logger.debug('[Search] empty-query createdAt fallback skipped', { error: recentErr?.message });
        }
      }

      // Ensure signed-in users can always find their own profile even if
      // directory paging or missing searchTokens hasn't reached their UID yet.
      if (viewerId && !docMap.has(viewerId) && typeof getDoc === 'function') {
        try {
          const selfSnap = await getDoc(doc(this.firestore, 'users', viewerId));
          if (selfSnap?.exists?.()) {
            addDocs([selfSnap]);
          }
        } catch (selfErr) {
          logger.debug('[Search] self-profile lookup skipped', { error: selfErr?.message });
        }
      }

      const hydratedInfoById = new Map();
      const attemptedInfoIds = new Set();
      const hydrateMissingProfileInfo = async (targetDocs) => {
        if (skipDirectoryScan || tokens.length === 0 || typeof getDoc !== 'function' || !Array.isArray(targetDocs) || targetDocs.length === 0) return;
        const PROFILE_INFO_TTL_MS = 5 * 60 * 1000;
        const nowMs = Date.now();
        const uncachedInfoTargets = [];
        for (const d of targetDocs) {
          if (!d?.id || attemptedInfoIds.has(d.id) || callableHitMap.has(d.id) || hydratedInfoById.has(d.id)) continue;
          attemptedInfoIds.add(d.id);
          const raw = typeof d.data === 'function' ? d.data() : {};
          const scope = raw?.privacy?.profileInfo || 'EVERYONE';
          const isPublic = d.id === viewerId || ['everyone', 'public'].includes(String(scope).toLowerCase());
          const hasInline = Boolean(raw.location || raw.state || raw.city);
          if (!isPublic || hasInline) continue;
          const cachedInfo = this.profileInfoCache.get(d.id);
          if (cachedInfo && nowMs - cachedInfo.ts < PROFILE_INFO_TTL_MS) {
            if (cachedInfo.data) hydratedInfoById.set(d.id, cachedInfo.data);
            continue;
          }
          uncachedInfoTargets.push(d);
          if (uncachedInfoTargets.length >= 12) break;
        }
        if (uncachedInfoTargets.length === 0) return;
        await Promise.allSettled(uncachedInfoTargets.map(async (d) => {
          try {
            const infoSnap = await getDoc(doc(this.firestore, 'users', d.id, 'profile_info', 'details'));
            const infoPayload = infoSnap?.exists?.() ? (infoSnap.data() || {}) : null;
            this.profileInfoCache.set(d.id, { data: infoPayload, ts: Date.now() });
            while (this.profileInfoCache.size > 300) {
              this.profileInfoCache.delete(this.profileInfoCache.keys().next().value);
            }
            if (infoPayload) {
              hydratedInfoById.set(d.id, infoPayload);
            }
          } catch (error) { logIgnored('src/services/searchService.js:1376')(error);
            // Safe no-op in mocked environments
          }
        }));
      };

      const doesUserDocMatch = (docItem) => {
        if (!docItem) return false;
        const base = typeof docItem.data === 'function' ? docItem.data() : docItem;
        if (!base) return false;
        if (tokens.length === 0) return true;
        const infoData = hydratedInfoById.get(docItem.id) || {};
        const d = { ...infoData, ...base };
        const infoScope = d?.privacy?.profileInfo || 'EVERYONE';
        const infoPublic = docItem.id === viewerId || ['everyone', 'public'].includes(String(infoScope).toLowerCase());
        const creatorScope = d?.privacy?.creatorInfo || 'EVERYONE';
        const creatorPublic = docItem.id === viewerId || ['everyone', 'public'].includes(String(creatorScope).toLowerCase());
        const locPrivacy = String(d.locationPrivacy || 'public').toLowerCase();
        const hideLoc = locPrivacy === 'hidden' && docItem.id !== viewerId;
        const countryOnlyLoc = locPrivacy === 'country_only' && docItem.id !== viewerId;
        const text = [
          d.username, d.displayName, d.name,
          ...(creatorPublic ? [d.creatorCategory] : []),
          ...(infoPublic ? [
            d.firstName,
            d.lastName,
            d.bio,
            d.profession,
            ...(hideLoc ? [] : [d.country, ...(countryOnlyLoc ? [] : [d.location, d.state, d.city])]),
          ] : []),
        ].filter(Boolean).join(' ').toLowerCase();
        const indexedTokens = Array.isArray(d.searchTokens) ? d.searchTokens : [];
        return tokens.some((tok) => {
          const cleanTok = tok.replace(/[^a-z0-9]/g, '') || tok;
          return text.includes(tok)
            || (cleanTok && indexedTokens.includes(cleanTok))
            || (cleanTok.length >= 2 && indexedTokens.some((st) => typeof st === 'string' && (st === cleanTok || st.startsWith(cleanTok))));
        });
      };

      const countMatched = () => {
        let count = callableHitMap.size;
        for (const d of docMap.values()) {
          if (doesUserDocMatch(d)) count += 1;
        }
        return count;
      };

      // Skip expensive profile_info N+1 hydration when indexed/callable queries already found sufficient matches.
      const preHydrationMatches = countMatched();
      if (preHydrationMatches < Math.min(limitCount, 8)) {
        await hydrateMissingProfileInfo(Array.from(docMap.values()));
      }

      // Avoid full directory sweeps on every keystroke once Edge search or indexed queries found real matches.
      const shouldSweepDirectory = !skipDirectoryScan && (
        tokens.length === 0
          ? docMap.size + callableHitMap.size === 0
          : callableHitMap.size === 0 && countMatched() < Math.min(limitCount, 5)
      );

      let scan = null;
      if (shouldSweepDirectory) {
        scan = await scanDirectoryPage(globalNextCursor || null);
        if (scan?.docs?.length && countMatched() < Math.min(limitCount, 6)) {
          await hydrateMissingProfileInfo(scan.docs);
        }
      }

      let effectiveScan = scan;
      if (shouldSweepDirectory && tokens.length > 0 && scan?.size === scanPageSize) {
        const preMoreMatched = countMatched() + (scan.docs || []).filter((d) => !docMap.has(d?.id) && doesUserDocMatch(d)).length;
        if (preMoreMatched < Math.min(limitCount, 5)) {
          const more = await scanDirectoryPages(
            scan.lastId,
            Math.max(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.DIRECTORY_SCAN_MAX_PAGES - 1)
          );
          if (more?.docs?.length && preMoreMatched === 0) {
            await hydrateMissingProfileInfo(more.docs);
          }
          effectiveScan = {
            docs: [...(scan.docs || []), ...(more.docs || [])],
            size: more.size,
            lastId: more.lastId || scan.lastId,
            scanned: (scan.scanned || scan.size || 0) + (more.scanned || 0),
          };
        }
      }
      if (countMatched() < limitCount && effectiveScan) {
        applyScanResult(effectiveScan);
      } else {
        globalHasMore = true;
        if (scan?.size > 0) {
          globalNextCursor = scan.size === scanPageSize ? scan.lastId : null;
        }
      }

      const docs = Array.from(docMap.values());
      const mergedHitMap = new Map(callableHitMap);
      if (Object.keys(queryCursors).length > 0) {
        lastSnapshot = { __userQueryCursors: queryCursors };
      }
      return this._finalizeUserHits({
        docs,
        mergedHitMap,
        hydratedInfoById,
        snapshotById,
        viewerId,
        cleanQ,
        tokens,
        verifiedOnly,
        limitCount,
        globalNextCursor,
        globalHasMore,
        lastSnapshot,
      });
    }

    const docs = Array.from(docMap.values());
    const hydratedInfoById = new Map();
    if (tokens.length > 0 && typeof getDoc === 'function') {
      const PROFILE_INFO_TTL_MS = 5 * 60 * 1000;
      const nowMs = Date.now();
      const uncachedInfoTargets = [];
      for (const d of docs) {
        if (callableHitMap.has(d.id)) continue;
        const raw = typeof d.data === 'function' ? d.data() : {};
        const scope = raw?.privacy?.profileInfo || 'EVERYONE';
        const isPublic = d.id === viewerId || ['everyone', 'public'].includes(String(scope).toLowerCase());
        const hasInline = Boolean(raw.location || raw.state || raw.city);
        if (!isPublic || hasInline) continue;
        const cachedInfo = this.profileInfoCache.get(d.id);
        if (cachedInfo && nowMs - cachedInfo.ts < PROFILE_INFO_TTL_MS) {
          if (cachedInfo.data) hydratedInfoById.set(d.id, cachedInfo.data);
          continue;
        }
        uncachedInfoTargets.push(d);
        if (uncachedInfoTargets.length >= 12) break;
      }
      for (let i = 0; i < uncachedInfoTargets.length; i += 50) {
        const batch = uncachedInfoTargets.slice(i, i + 50);
        await Promise.allSettled(batch.map(async (d) => {
          try {
            const infoSnap = await getDoc(doc(this.firestore, 'users', d.id, 'profile_info', 'details'));
            const infoPayload = infoSnap?.exists?.() ? (infoSnap.data() || {}) : null;
            this.profileInfoCache.set(d.id, { data: infoPayload, ts: Date.now() });
            while (this.profileInfoCache.size > 300) {
              this.profileInfoCache.delete(this.profileInfoCache.keys().next().value);
            }
            if (infoPayload) {
              hydratedInfoById.set(d.id, infoPayload);
            }
          } catch (error) { logIgnored('src/services/searchService.js:1516')(error);
            // Safe no-op in mocked environments
          }
        }));
      }
    }

    const mergedHitMap = new Map(callableHitMap);
    return this._finalizeUserHits({
      docs,
      mergedHitMap,
      hydratedInfoById,
      snapshotById,
      viewerId,
      cleanQ,
      tokens,
      verifiedOnly,
      limitCount,
      globalNextCursor,
      globalHasMore,
      lastSnapshot,
    });
  }

  _finalizeUserHits({
    docs,
    mergedHitMap,
    hydratedInfoById,
    snapshotById,
    viewerId,
    cleanQ,
    tokens,
    verifiedOnly,
    limitCount,
    globalNextCursor,
    globalHasMore,
    lastSnapshot,
  }) {
    for (const docItem of docs) {
      const baseData = docItem.data() || {};
      const infoData = hydratedInfoById.get(docItem.id) || {};
      const data = { ...infoData, ...baseData };
      // Check `profileInfo` visibility before letting descriptive card text
      // participate in matching or output (N640).
      const infoScope = data?.privacy?.profileInfo || 'EVERYONE';
      const infoPublic = docItem.id === viewerId || ['everyone', 'public'].includes(String(infoScope).toLowerCase());
      const creatorScope = data?.privacy?.creatorInfo || 'EVERYONE';
      const creatorPublic = docItem.id === viewerId || ['everyone', 'public'].includes(String(creatorScope).toLowerCase());
      const locPrivacy = String(data.locationPrivacy || 'public').toLowerCase();
      const hideLoc = locPrivacy === 'hidden' && docItem.id !== viewerId;
      const countryOnlyLoc = locPrivacy === 'country_only' && docItem.id !== viewerId;

      let score = 0;
      const uName = String(data.username || '').toLowerCase();
      const dName = String(data.displayName || data.name || '').toLowerCase();
      const category = creatorPublic ? String(data.creatorCategory || '').toLowerCase() : '';
      const first = infoPublic ? String(data.firstName || '').toLowerCase() : '';
      const last = infoPublic ? String(data.lastName || '').toLowerCase() : '';
      const bio = infoPublic ? String(data.bio || '').toLowerCase() : '';
      const prof = infoPublic ? String(data.profession || '').toLowerCase() : '';
      const country = infoPublic && !hideLoc ? String(data.country || '').toLowerCase() : '';
      const state = infoPublic && !hideLoc && !countryOnlyLoc ? String(data.state || '').toLowerCase() : '';
      const city = infoPublic && !hideLoc && !countryOnlyLoc ? String(data.city || '').toLowerCase() : '';
      const rawLoc = infoPublic && !hideLoc
        ? (countryOnlyLoc ? String(data.country || (String(data.location || '').split(',').pop() || '')).trim() : String(data.location || ''))
        : '';
      const loc = rawLoc.toLowerCase();
      const text = `${uName} ${dName} ${category} ${first} ${last} ${bio} ${prof} ${loc} ${country} ${state} ${city}`;
      const indexedTokens = Array.isArray(data.searchTokens) ? data.searchTokens : [];

      if (cleanQ) {
        if (uName === cleanQ) score += 30;
        else if (uName.startsWith(cleanQ)) score += 20;
        else if (uName.includes(cleanQ)) score += 10;
        if (dName === cleanQ) score += 24;
        else if (dName.startsWith(cleanQ)) score += 16;
        else if (dName.includes(cleanQ)) score += 8;
      }
      let matchedTokenCount = 0;
      for (const token of tokens) {
        const cleanTok = token.replace(/[^a-z0-9]/g, '') || token;
        if (text.includes(token)) {
          matchedTokenCount += 1;
          score += 4;
        } else if (cleanTok && indexedTokens.includes(cleanTok)) {
          matchedTokenCount += 1;
          score += 3.5;
        } else if (
          cleanTok.length >= 2 &&
          indexedTokens.some((st) => typeof st === 'string' && (st === cleanTok || st.startsWith(cleanTok)))
        ) {
          matchedTokenCount += 1;
          score += 2;
        }
      }
      if (tokens.length > 1 && matchedTokenCount === tokens.length) {
        score += 6;
      }
      if (tokens.length === 0) score = 1 + Math.log10((data.followerCount || 0) + 1);

      const displayLoc = infoPublic && !hideLoc
        ? (rawLoc || [countryOnlyLoc ? '' : data.city, countryOnlyLoc ? '' : data.state, data.country].filter(Boolean).join(', '))
        : '';

      const localHit = {
        objectID: docItem.id,
        id: docItem.id,
        ...data,
        bio: infoPublic ? (data.bio || '') : '',
        location: displayLoc,
        country: infoPublic && !hideLoc ? (data.country || '') : '',
        state: infoPublic && !hideLoc && !countryOnlyLoc ? (data.state || '') : '',
        city: infoPublic && !hideLoc && !countryOnlyLoc ? (data.city || '') : '',
        website: infoPublic ? (data.website || '') : '',
        tagline: infoPublic ? (data.tagline || '') : '',
        links: infoPublic ? (data.links || []) : [],
        _score: score,
      };
      // `...data` can carry legacy identity/creator fields. Blank every gated
      // field, not just the ones rendered above, so a narrowed scope cannot
      // leak first/last name, birth date, business email, etc. through a hit.
      if (!infoPublic) {
        for (const field of IDENTITY_INFO_FIELDS) {
          if (field in localHit) localHit[field] = '';
        }
        if ('links' in localHit) localHit.links = [];
      }
      if (!creatorPublic) {
        for (const field of CREATOR_INFO_FIELDS) {
          if (field in localHit) localHit[field] = '';
        }
      }
      const existing = mergedHitMap.get(docItem.id);
      if (!existing || localHit._score > (existing._score || 0)) {
        mergedHitMap.set(docItem.id, existing ? { ...existing, ...localHit, _score: Math.max(localHit._score, existing._score || 0) } : localHit);
      }
    }

    const hits = Array.from(mergedHitMap.values());
    if (tokens.length > 0) {
      hits.sort((a, b) => (b._score || 0) - (a._score || 0) || (b.followerCount || 0) - (a.followerCount || 0));
    } else {
      hits.sort((a, b) => (b.followerCount || 0) - (a.followerCount || 0));
    }
    let matched = tokens.length > 0 ? hits.filter((h) => (h._score || 0) > 0) : hits;
    if (verifiedOnly) {
      matched = matched.filter((h) => h.isVerified === true);
    }
    const limited = matched.slice(0, limitCount);
    let nextSnap = lastSnapshot;
    const hasQueryCursorMap = Boolean(
      lastSnapshot && typeof lastSnapshot === 'object' && lastSnapshot.__userQueryCursors
    );
    if (globalNextCursor) {
      nextSnap = globalNextCursor;
    } else if (!hasQueryCursorMap && limited.length > 0) {
      const lastReturned = limited[limited.length - 1];
      nextSnap = snapshotById.get(lastReturned.id) || nextSnap;
    }
    return {
      hits: limited,
      lastSnapshot: nextSnap,
      ...(globalHasMore !== null ? { hasMore: Boolean(globalHasMore || globalNextCursor) } : {}),
    };
  }

  async _firestoreSearchPosts(queryStr, limitCount, cursorSnapshot, { typeFilter, filters, viewerId: explicitViewerId } = {}) {
    const postsRef = collection(this.firestore, 'posts');
    const rawQ = String(queryStr || '').trim();
    const isHashtagQuery = rawQ.startsWith('#');
    const cleanQ = rawQ.toLowerCase().replace(/^#/, '');
    const tokens = cleanQ.split(/\s+/).filter(t => t.length > 0).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    const resolvedType = typeFilter || (typeof filters === 'object' && filters?.contentType && filters.contentType !== 'all' ? filters.contentType.replace(/s$/, '') : null);
    const viewerId = explicitViewerId || this._resolveViewerId();
    const docMap = new Map();
    const snapshotById = new Map();
    const addDocs = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const d of arr) {
        if (d && !docMap.has(d.id)) docMap.set(d.id, d);
        if (d?.id) snapshotById.set(d.id, d);
      }
    };
    let lastSnapshot = null;

    const scorePostDoc = (docItem) => {
      const data = typeof docItem.data === 'function' ? (docItem.data() || {}) : docItem;
      let score = 0;
      const hashtagsText = (data.hashtags || []).map((t) => String(t || '').replace(/^#/, '')).join(' ');
      const questionText = typeof data.question === 'string'
        ? data.question
        : (data.question?.text || data.question?.title || '');
      const locObj = data.location && typeof data.location === 'object' ? data.location : null;
      const evLocObj = data.event?.locationData && typeof data.event.locationData === 'object' ? data.event.locationData : null;
      const extraText = [
        data.authorName,
        data.authorUsername,
        data.poll?.question,
        questionText,
        data.question?.body,
        data.event?.title,
        data.event?.location,
        evLocObj?.displayName,
        evLocObj?.city,
        evLocObj?.state,
        evLocObj?.country,
        data.audio?.title,
        data.audio?.artist,
        data.country,
        data.state,
        data.city,
        typeof data.location === 'string' ? data.location : '',
        locObj?.displayName,
        locObj?.name,
        locObj?.label,
        locObj?.city,
        locObj?.state,
        locObj?.country,
      ].filter(Boolean).join(' ');
      const text = `${data.title || ''} ${data.content || ''} ${data.description || ''} ${(data.tags || []).join(' ')} ${hashtagsText} ${extraText}`.toLowerCase();
      const indexedTokens = Array.isArray(data.searchTokens) ? data.searchTokens : [];
      if (cleanQ && (data.hashtags || []).some((t) => String(t || '').replace(/^#/, '').toLowerCase() === cleanQ)) score += 8;
      if (cleanQ && text.includes(cleanQ)) score += 5;
      for (const token of tokens) {
        const cleanTok = token.replace(/[^a-z0-9]/g, '') || token;
        if (text.includes(token)) {
          score += 1;
        } else if (cleanTok && indexedTokens.some((st) => typeof st === 'string' && (st === cleanTok || st.startsWith(cleanTok)))) {
          score += 0.75;
        }
      }
      if (tokens.length === 0) score = 1;
      const infoScope = data?.privacy?.profileInfo || 'EVERYONE';
      const infoPublic = data.authorId === viewerId || ['everyone', 'public'].includes(String(infoScope).toLowerCase());
      return {
        objectID: docItem.id,
        id: docItem.id,
        ...data,
        bio: infoPublic ? (data.bio || '') : '',
        location: infoPublic ? (data.location || '') : '',
        website: infoPublic ? (data.website || '') : '',
        tagline: infoPublic ? (data.tagline || '') : '',
        links: infoPublic ? (data.links || []) : [],
        _score: score,
      };
    };

    const countMatchedPosts = () => {
      let matchedCount = 0;
      for (const d of docMap.values()) {
        if (scorePostDoc(d)._score > 0) matchedCount += 1;
      }
      return matchedCount;
    };

    const fetchOwnPosts = async (ownLimit) => {
      if (!viewerId || cursorSnapshot) return [];
      try {
        if (!this._hasSparkIndexMiss('search_posts_own')) {
          try {
            const orderedOwn = await getDocs(firestoreQuery(
              postsRef,
              where('authorId', '==', viewerId),
              where('isDeleted', '==', false),
              where('status', '==', 'published'),
              orderBy('createdAt', 'desc'),
              firestoreLimit(ownLimit)
            ));
            return orderedOwn.docs;
          } catch (_orderedErr) {
            if (this._isMissingIndexError(_orderedErr)) this._markSparkIndexMiss('search_posts_own');
          }
        }
        const plainOwn = await getDocs(firestoreQuery(
          postsRef,
          where('authorId', '==', viewerId),
          where('isDeleted', '==', false),
          where('status', '==', 'published'),
          firestoreLimit(ownLimit)
        ));
        return plainOwn.docs;
      } catch (_ownErr) {
        logger.debug('[Search] author-scoped post read skipped', { error: _ownErr?.message });
        return [];
      }
    };

    if (tokens.length > 0) {
      const searchToken = tokens[0].replace(/[^a-z0-9]/g, '') || tokens[0];
      const baseConstraints = [
        where('authorIsPrivate', '==', false),
        where('visibility', '==', 'public'),
        where('status', '==', 'published'),
        where('isDeleted', '==', false),
        ...(resolvedType ? [where('type', '==', resolvedType)] : []),
      ];
      const primaryQueries = [];
      if (isHashtagQuery) {
        primaryQueries.push(
          getDocs(firestoreQuery(
            postsRef,
            ...baseConstraints,
            where('hashtags', 'array-contains', tokens[0]),
            ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
            firestoreLimit(limitCount)
          ))
        );
      }
      primaryQueries.push(
        getDocs(firestoreQuery(
          postsRef,
          ...baseConstraints,
          where('searchTokens', 'array-contains', searchToken),
          ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
          firestoreLimit(limitCount)
        ))
      );
      const [settled, ownDocs] = await Promise.all([
        Promise.allSettled(primaryQueries),
        fetchOwnPosts(Math.min(Math.max(limitCount, 20), 40)),
      ]);
      for (const entry of settled) {
        if (entry.status === 'fulfilled' && !entry.value.empty) {
          const filteredDocs = entry.value.docs.filter((d) => {
            const p = d.data() || {};
            return p.status === 'published' && p.isDeleted !== true && (!resolvedType || p.type === resolvedType);
          });
          addDocs(filteredDocs);
          if (!lastSnapshot && entry.value.docs.length > 0) {
            lastSnapshot = entry.value.docs[entry.value.docs.length - 1];
          }
        } else if (entry.status === 'rejected') {
          logger.debug('[Search] indexed post query note; falling back cleanly', { error: entry.reason?.message });
        }
      }
      if (ownDocs.length > 0) {
        addDocs(ownDocs.filter((d) => {
          const p = d.data() || {};
          return p.status === 'published' && p.isDeleted !== true && (!resolvedType || p.type === resolvedType);
        }));
      }
    } else if (viewerId && !cursorSnapshot) {
      const ownDocs = await fetchOwnPosts(Math.min(Math.max(limitCount, 15), 25));
      if (ownDocs.length > 0) {
        addDocs(ownDocs.filter((d) => {
          const p = d.data() || {};
          return p.status === 'published' && p.isDeleted !== true && (!resolvedType || p.type === resolvedType);
        }));
      }
    }

    // Always run the chronological public post scan when actual matching posts
    // are below `limitCount` — never let a viewer's unrelated own posts block
    // global discovery of other users' public posts.
    if (countMatchedPosts() < limitCount) {
      const scanLimit = tokens.length > 0 ? Math.min(Math.max(limitCount * 2, 35), 50) : limitCount;
      const runPlainPostScan = async () => {
        const fallbackConstraints = [
          where('authorIsPrivate', '==', false),
          where('visibility', '==', 'public'),
          where('status', '==', 'published'),
          where('isDeleted', '==', false),
          ...(resolvedType ? [where('type', '==', resolvedType)] : []),
          ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
          firestoreLimit(scanLimit),
        ];
        const snap = await getDocs(firestoreQuery(postsRef, ...fallbackConstraints));
        addDocs(snap.docs);
        if (!lastSnapshot && snap.docs.length === scanLimit) {
          lastSnapshot = snap.docs[snap.docs.length - 1];
        }
      };
      try {
        if (!this._hasSparkIndexMiss('search_posts_order')) {
          try {
            const orderedConstraints = [
              where('authorIsPrivate', '==', false),
              where('visibility', '==', 'public'),
              where('status', '==', 'published'),
              where('isDeleted', '==', false),
              ...(resolvedType ? [where('type', '==', resolvedType)] : []),
              orderBy('createdAt', 'desc'),
              ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
              firestoreLimit(scanLimit),
            ];
            const snap = await getDocs(firestoreQuery(postsRef, ...orderedConstraints));
            addDocs(snap.docs);
            if (!lastSnapshot && snap.docs.length === scanLimit) {
              lastSnapshot = snap.docs[snap.docs.length - 1];
            }
          } catch (_e) {
            if (this._isMissingIndexError(_e)) this._markSparkIndexMiss('search_posts_order');
            await runPlainPostScan();
          }
        } else {
          await runPlainPostScan();
        }
      } catch (_fallbackErr) {
        logger.debug('[Search] fallback page query failed; returning empty', { error: _fallbackErr?.message });
      }
    }

    // Legacy image posts may have been saved as type='media' or type='post' with image attachments.
    if (resolvedType === 'image' && countMatchedPosts() < limitCount) {
      const filterImageDocs = (docs) => docs.filter((d) => {
        const data = d.data() || {};
        return data.type === 'image' || data.type === 'media' || Boolean(data.imageUrl) ||
          (Array.isArray(data.media) && data.media.some((m) => m && (!m.type || m.type === 'image')));
      });
      try {
        let imgFallbackSnap;
        if (!this._hasSparkIndexMiss('search_posts_img')) {
          try {
            imgFallbackSnap = await getDocs(firestoreQuery(
              postsRef,
              where('authorIsPrivate', '==', false),
              where('visibility', '==', 'public'),
              where('status', '==', 'published'),
              where('isDeleted', '==', false),
              orderBy('createdAt', 'desc'),
              firestoreLimit(limitCount)
            ));
          } catch (_imgOrdErr) {
            if (this._isMissingIndexError(_imgOrdErr)) this._markSparkIndexMiss('search_posts_img');
            imgFallbackSnap = await getDocs(firestoreQuery(
              postsRef,
              where('authorIsPrivate', '==', false),
              where('visibility', '==', 'public'),
              where('status', '==', 'published'),
              where('isDeleted', '==', false),
              firestoreLimit(limitCount)
            ));
          }
        } else {
          imgFallbackSnap = await getDocs(firestoreQuery(
            postsRef,
            where('authorIsPrivate', '==', false),
            where('visibility', '==', 'public'),
            where('status', '==', 'published'),
            where('isDeleted', '==', false),
            firestoreLimit(limitCount)
          ));
        }
        addDocs(filterImageDocs(imgFallbackSnap.docs));
      } catch (_imgErr) {
        logger.debug('[Search] image fallback skipped', { error: _imgErr?.message });
      }
    }

    const docs = Array.from(docMap.values());
    const hits = docs.map(scorePostDoc);

    if (tokens.length > 0) {
      hits.sort((a, b) => b._score - a._score);
    }
    const matched = tokens.length > 0 ? hits.filter((h) => h._score > 0) : hits;
    const limited = matched.slice(0, limitCount);
    if (limited.length > 0) {
      const lastReturned = limited[limited.length - 1];
      lastSnapshot = snapshotById.get(lastReturned.id) || lastSnapshot;
    }
    await countersManager.applyAll({
      items: limited,
      collection: 'posts',
      fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
      scope: 'stats',
      maxSyncItems: 8,
      skipDeferred: true,
    });
    return { hits: limited, lastSnapshot };
  }

  async _firestoreSearchVideos(queryStr, limitCount, cursorSnapshot, { viewerId: explicitViewerId } = {}) {
    const postsRef = collection(this.firestore, 'posts');
    const videosRef = collection(this.firestore, 'videos');
    const rawQ = String(queryStr || '').trim();
    const isHashtagQuery = rawQ.startsWith('#');
    const cleanQ = rawQ.toLowerCase().replace(/^#/, '');
    const tokens = cleanQ.split(/\s+/).filter(t => t.length > 0).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    const viewerId = explicitViewerId || this._resolveViewerId();
    const postDocMap = new Map();
    let legacyDocs = [];
    let lastSnapshot = null;

    const scoreVideoDoc = (d) => {
      const data = typeof d.data === 'function' ? (d.data() || {}) : d;
      let score = 0;
      const locObj = data.location && typeof data.location === 'object' ? data.location : null;
      const locText = [
        data.country,
        data.state,
        data.city,
        typeof data.location === 'string' ? data.location : '',
        locObj?.displayName,
        locObj?.city,
        locObj?.state,
        locObj?.country,
      ].filter(Boolean).join(' ');
      const text = `${data.title || ''} ${data.description || data.content || ''} ${data.authorName || ''} ${data.authorUsername || ''} ${(data.tags || data.hashtags || []).join(' ')} ${locText}`.toLowerCase();
      const indexedTokens = Array.isArray(data.searchTokens) ? data.searchTokens : [];
      if (cleanQ && (data.hashtags || []).some((t) => String(t || '').replace(/^#/, '').toLowerCase() === cleanQ)) score += 8;
      if (cleanQ && text.includes(cleanQ)) score += 5;
      for (const token of tokens) {
        const cleanTok = token.replace(/[^a-z0-9]/g, '') || token;
        if (text.includes(token)) {
          score += 1;
        } else if (cleanTok && indexedTokens.some((st) => typeof st === 'string' && (st === cleanTok || st.startsWith(cleanTok)))) {
          score += 0.75;
        }
      }
      if (tokens.length === 0) score = 1;
      const canonicalId = data.canonicalPostId || data.postId || d.id;
      return {
        objectID: canonicalId,
        id: canonicalId,
        ...data,
        _score: score,
      };
    };

    const countMatchedVideos = () => {
      const seen = new Set();
      let matchedCount = 0;
      for (const d of postDocMap.values()) {
        seen.add(d.id);
        if (scoreVideoDoc(d)._score > 0) matchedCount += 1;
      }
      for (const d of legacyDocs) {
        const data = d.data() || {};
        const canonicalId = data.canonicalPostId || data.postId || d.id;
        if (seen.has(canonicalId) || seen.has(d.id)) continue;
        seen.add(canonicalId);
        if (scoreVideoDoc(d)._score > 0) matchedCount += 1;
      }
      return matchedCount;
    };

    const searchToken = tokens[0]?.replace(/[^a-z0-9]/g, '') || tokens[0];
    const legacyPromise = (() => {
      const legacyQ = tokens.length > 0
        ? firestoreQuery(videosRef, where('isDeleted', '==', false), where('status', '==', 'ready'), where('visibility', '==', 'public'), where('searchTokens', 'array-contains', searchToken), firestoreLimit(limitCount))
        : firestoreQuery(videosRef, where('isDeleted', '==', false), where('status', '==', 'ready'), where('visibility', '==', 'public'), firestoreLimit(limitCount));
      return getDocs(legacyQ);
    })();

    const videoPrimaryTasks = [legacyPromise];
    if (tokens.length > 0) {
      const baseVideoConstraints = [
        where('authorIsPrivate', '==', false),
        where('visibility', '==', 'public'),
        where('status', '==', 'published'),
        where('isDeleted', '==', false),
        where('type', '==', 'video'),
      ];
      if (isHashtagQuery) {
        videoPrimaryTasks.push(
          getDocs(firestoreQuery(
            postsRef,
            ...baseVideoConstraints,
            where('hashtags', 'array-contains', tokens[0]),
            ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
            firestoreLimit(limitCount)
          ))
        );
      }
      videoPrimaryTasks.push(
        getDocs(firestoreQuery(
          postsRef,
          ...baseVideoConstraints,
          where('searchTokens', 'array-contains', searchToken),
          ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
          firestoreLimit(limitCount)
        ))
      );
    }

    const fetchOwnVideos = async () => {
      if (!viewerId || cursorSnapshot) return [];
      try {
        if (!this._hasSparkIndexMiss('search_videos_own')) {
          try {
            const ordered = await getDocs(firestoreQuery(
              postsRef,
              where('authorId', '==', viewerId),
              orderBy('createdAt', 'desc'),
              firestoreLimit(Math.min(Math.max(limitCount, 20), 35))
            ));
            return ordered.docs;
          } catch (_orderedErr) {
            if (this._isMissingIndexError(_orderedErr)) this._markSparkIndexMiss('search_videos_own');
          }
        }
        const plain = await getDocs(firestoreQuery(
          postsRef,
          where('authorId', '==', viewerId),
          firestoreLimit(Math.min(Math.max(limitCount, 20), 35))
        ));
        return plain.docs;
      } catch (_ownVidErr) {
        logger.debug('[Search] author-scoped video read skipped', { error: _ownVidErr?.message });
        return [];
      }
    };

    const [videoSettled, ownVideoDocs] = await Promise.all([
      Promise.allSettled(videoPrimaryTasks),
      fetchOwnVideos(),
    ]);
    if (videoSettled[0]?.status === 'fulfilled') {
      legacyDocs = videoSettled[0].value.docs;
    }
    for (const res of videoSettled.slice(1)) {
      if (res.status === 'fulfilled' && !res.value.empty) {
        for (const d of res.value.docs) {
          const p = d.data() || {};
          if (p.status !== 'published' || p.isDeleted === true || p.type !== 'video') continue;
          if (!postDocMap.has(d.id)) postDocMap.set(d.id, d);
        }
        if (!lastSnapshot) lastSnapshot = res.value.docs[res.value.docs.length - 1];
      } else if (res.status === 'rejected') {
        logger.debug('[Search] canonical video query note:', { error: res.reason?.message });
      }
    }
    for (const d of ownVideoDocs) {
      const p = d.data() || {};
      if (p.status !== 'published' || p.isDeleted === true || p.type !== 'video') continue;
      if (!postDocMap.has(d.id)) postDocMap.set(d.id, d);
    }

    if (countMatchedVideos() < limitCount) {
      const scanLimit = tokens.length > 0 ? Math.min(Math.max(limitCount * 2, 35), 50) : limitCount;
      const runPlainVideoScan = async () => {
        const fallbackSnap = await getDocs(firestoreQuery(
          postsRef,
          where('authorIsPrivate', '==', false),
          where('visibility', '==', 'public'),
          where('status', '==', 'published'),
          where('isDeleted', '==', false),
          where('type', '==', 'video'),
          ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
          firestoreLimit(scanLimit)
        ));
        for (const d of fallbackSnap.docs) {
          if (!postDocMap.has(d.id)) postDocMap.set(d.id, d);
        }
        if (!lastSnapshot && fallbackSnap.docs.length === scanLimit) {
          lastSnapshot = fallbackSnap.docs[fallbackSnap.docs.length - 1];
        }
      };
      try {
        if (!this._hasSparkIndexMiss('search_videos_order')) {
          try {
            const fallbackConstraints = [
              where('authorIsPrivate', '==', false),
              where('visibility', '==', 'public'),
              where('status', '==', 'published'),
              where('isDeleted', '==', false),
              where('type', '==', 'video'),
              orderBy('createdAt', 'desc'),
              ...(cursorSnapshot ? [startAfter(cursorSnapshot)] : []),
              firestoreLimit(scanLimit),
            ];
            const fallbackSnap = await getDocs(firestoreQuery(postsRef, ...fallbackConstraints));
            for (const d of fallbackSnap.docs) {
              if (!postDocMap.has(d.id)) postDocMap.set(d.id, d);
            }
            if (!lastSnapshot && fallbackSnap.docs.length === scanLimit) {
              lastSnapshot = fallbackSnap.docs[fallbackSnap.docs.length - 1];
            }
          } catch (_e) {
            if (this._isMissingIndexError(_e)) this._markSparkIndexMiss('search_videos_order');
            await runPlainVideoScan();
          }
        } else {
          await runPlainVideoScan();
        }
      } catch (_fallbackErr) {
        logger.debug('[Search] canonical video page query note:', { error: _fallbackErr?.message });
      }
    }

    const postDocs = Array.from(postDocMap.values());
    const seenIds = new Set();
    const docs = [];
    for (const d of postDocs) {
      seenIds.add(d.id);
      docs.push(d);
    }
    for (const d of legacyDocs) {
      const data = d.data() || {};
      const canonicalId = data.canonicalPostId || data.postId || d.id;
      if (!seenIds.has(canonicalId) && !seenIds.has(d.id)) {
        seenIds.add(canonicalId);
        docs.push(d);
      }
    }

    const hits = docs.map(scoreVideoDoc);

    if (tokens.length > 0) {
      hits.sort((a, b) => b._score - a._score);
    }
    const matched = tokens.length > 0 ? hits.filter((h) => h._score > 0) : hits;
    const limited = matched.slice(0, limitCount);
    await countersManager.applyAll({
      items: limited,
      collection: 'posts',
      fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
      scope: 'stats',
      maxSyncItems: 8,
      skipDeferred: true,
    });
    limited.forEach((item) => {
      if (!item?.stats) return;
      if (typeof item.stats.likes === 'number') item.likesCount = item.stats.likes;
      if (typeof item.stats.comments === 'number') item.commentsCount = item.stats.comments;
      if (typeof item.stats.shares === 'number') item.sharesCount = item.stats.shares;
      if (typeof item.stats.views === 'number') item.viewsCount = item.stats.views;
    });
    return { hits: limited, lastSnapshot };
  }

  async _firestoreSearchCommunities(queryStr, limitCount) {
    const communitiesRef = collection(this.firestore, 'communities');
    const cleanQ = String(queryStr || '').trim().toLowerCase();
    const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    try {
      let snap;
      if (!this._hasSparkIndexMiss('search_communities_order')) {
        try {
          snap = await getDocs(firestoreQuery(
            communitiesRef,
            where('isDeleted', '==', false),
            where('discoveryEnabled', '==', true),
            where('privacy', 'in', ['public', 'private']),
            orderBy('stats.memberCount', 'desc'),
            firestoreLimit(limitCount)
          ));
        } catch (_idxErr) {
          if (this._isMissingIndexError(_idxErr)) this._markSparkIndexMiss('search_communities_order');
          snap = await getDocs(firestoreQuery(
            communitiesRef,
            where('isDeleted', '==', false),
            where('privacy', 'in', ['public', 'private']),
            firestoreLimit(limitCount)
          ));
        }
      } else {
        snap = await getDocs(firestoreQuery(
          communitiesRef,
          where('isDeleted', '==', false),
          where('privacy', 'in', ['public', 'private']),
          firestoreLimit(limitCount)
        ));
      }
      const hits = snap.docs
        .map((d) => {
          const data = d.data();
          if (data.discoveryEnabled === false || data.privacy === 'secret') return null;
          const text = `${data.name || ''} ${data.description || ''} ${data.category || ''} ${(data.tags || []).join(' ')}`.toLowerCase();
          let score = tokens.length === 0 ? 1 + Math.log10((data.stats?.memberCount || 0) + 1) : 0;
          if (cleanQ && text.includes(cleanQ)) score += 5;
          for (const t of tokens) {
            if (text.includes(t)) score += 1;
          }
          return { objectID: d.id, id: d.id, title: data.name, ...data, _score: score };
        })
        .filter(Boolean);
      const matched = tokens.length > 0 ? hits.filter((h) => h._score > 0).sort((a, b) => b._score - a._score) : hits;
      return { hits: matched.slice(0, limitCount), lastSnapshot: null };
    } catch (err) {
      logger.debug('[Search] communities query skipped', { error: err?.message });
      return { hits: [], lastSnapshot: null };
    }
  }

  async _firestoreSearchEvents(queryStr, limitCount) {
    const eventsRef = collection(this.firestore, 'events');
    const cleanQ = String(queryStr || '').trim().toLowerCase();
    const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    const hits = [];
    const runEventsQuery = async () => {
      if (!this._hasSparkIndexMiss('search_events_order')) {
        try {
          return await getDocs(firestoreQuery(
            eventsRef,
            where('status', 'in', ['published', 'open', 'live', 'ended']),
            orderBy('startDate', 'asc'),
            firestoreLimit(limitCount)
          ));
        } catch (idxErr) {
          if (this._isMissingIndexError(idxErr)) this._markSparkIndexMiss('search_events_order');
          return getDocs(firestoreQuery(
            eventsRef,
            where('status', 'in', ['published', 'open', 'live', 'ended']),
            firestoreLimit(limitCount)
          ));
        }
      }
      return getDocs(firestoreQuery(
        eventsRef,
        where('status', 'in', ['published', 'open', 'live', 'ended']),
        firestoreLimit(limitCount)
      ));
    };

    const [eventsRes, postEventsRes] = await Promise.allSettled([
      runEventsQuery(),
      this._firestoreSearchPosts(queryStr, limitCount, null, { typeFilter: 'event' }),
    ]);

    if (eventsRes.status === 'fulfilled') {
      eventsRes.value.docs.forEach((d) => {
        const data = d.data();
        const locText = typeof data.location === 'string' ? data.location : (data.location?.displayName || data.location?.address || '');
        const text = `${data.title || ''} ${data.description || ''} ${data.category || ''} ${locText}`.toLowerCase();
        let score = tokens.length === 0 ? 1 : 0;
        if (cleanQ && text.includes(cleanQ)) score += 5;
        for (const t of tokens) {
          if (text.includes(t)) score += 1;
        }
        if (score > 0) hits.push({ objectID: d.id, id: d.id, ...data, _score: score });
      });
    } else {
      logger.debug('[Search] events collection query note', { error: eventsRes.reason?.message });
    }

    if (postEventsRes.status === 'fulfilled') {
      const seen = new Set(hits.map((h) => h.id));
      for (const pe of postEventsRes.value?.hits || []) {
        if (!seen.has(pe.id)) {
          hits.push({
            ...pe,
            title: pe.event?.title || pe.title || pe.content?.slice(0, 80) || 'Event',
            description: pe.event?.description || pe.content || '',
            _isPostEvent: true,
          });
        }
      }
    } else {
      logger.debug('[Search] post events query note', { error: postEventsRes.reason?.message });
    }
    if (tokens.length > 0) hits.sort((a, b) => b._score - a._score);
    return { hits: hits.slice(0, limitCount), lastSnapshot: null };
  }

  async _firestoreSearchLive(queryStr, limitCount) {
    const liveRef = collection(this.firestore, 'live_streams');
    const cleanQ = String(queryStr || '').trim().toLowerCase();
    const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    try {
      let snap;
      if (!this._hasSparkIndexMiss('search_live_order')) {
        try {
          snap = await getDocs(firestoreQuery(
            liveRef,
            where('status', '==', 'live'),
            where('isDeleted', '==', false),
            where('visibility', '==', 'public'),
            orderBy('startTime', 'desc'),
            firestoreLimit(limitCount)
          ));
        } catch (_idxErr) {
          if (this._isMissingIndexError(_idxErr)) this._markSparkIndexMiss('search_live_order');
          snap = await getDocs(firestoreQuery(
            liveRef,
            where('status', '==', 'live'),
            where('isDeleted', '==', false),
            where('visibility', '==', 'public'),
            firestoreLimit(limitCount)
          ));
        }
      } else {
        snap = await getDocs(firestoreQuery(
          liveRef,
          where('status', '==', 'live'),
          where('isDeleted', '==', false),
          where('visibility', '==', 'public'),
          firestoreLimit(limitCount)
        ));
      }
      const hits = snap.docs
        .map((d) => {
          const data = d.data();
          if (data.isDeleted === true || (data.visibility && data.visibility !== 'public')) return null;
          const text = `${data.title || ''} ${data.description || ''} ${data.hostName || data.authorName || ''} ${data.category || ''}`.toLowerCase();
          let score = tokens.length === 0 ? 1 + (data.viewerCount || 0) : 0;
          if (cleanQ && text.includes(cleanQ)) score += 5;
          for (const t of tokens) {
            if (text.includes(t)) score += 1;
          }
          return { objectID: d.id, id: d.id, ...data, _score: score };
        })
        .filter(Boolean);
      const matched = tokens.length > 0 ? hits.filter((h) => h._score > 0).sort((a, b) => b._score - a._score) : hits;
      return { hits: matched.slice(0, limitCount), lastSnapshot: null };
    } catch (err) {
      logger.debug('[Search] live streams query skipped', { error: err?.message });
      return { hits: [], lastSnapshot: null };
    }
  }

  async _firestoreSearchPlaces(queryStr, limitCount) {
    const cleanQ = String(queryStr || '').trim().toLowerCase();
    const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_TOKENS);
    // Reuse the post search pipeline but keep only place-typed documents; the
    // previous unfiltered call searched every post and re-ranked the same work
    // twice, so Places showed ordinary text posts.
    const { hits } = await this._firestoreSearchPosts(queryStr, limitCount, null, { typeFilter: 'place' });
    const withPlaces = hits.filter((h) => {
      const loc = h.location?.displayName || h.location?.city || (typeof h.location === 'string' ? h.location : '') || h.event?.location || '';
      if (!loc) return false;
      if (tokens.length === 0) return true;
      const locLower = String(loc).toLowerCase();
      return tokens.some((t) => locLower.includes(t)) || h._score > 0;
    });
    return { hits: withPlaces.slice(0, limitCount), lastSnapshot: null };
  }

  async _vectorSearch(query, _userId) {
    if (!SEARCH_CONFIG.VECTOR_ENABLED) return { hits: [] };

    const tokens = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 8);
    if (tokens.length === 0) return { hits: [] };

    try {
      await this.ensureInitialized();
      const { collection, query: fq, where, getDocs, limit } = await import('firebase/firestore');

      const candidates = [];
      const seen = new Set();
      for (const token of tokens.slice(0, 4)) {
        if (candidates.length >= 20) break;
        const refs = [
          collection(this.firestore, 'posts'),
          collection(this.firestore, 'users'),
        ];
        for (const ref of refs) {
          try {
            const q = ref.id === 'posts'
              ? fq(ref, where('authorIsPrivate', '==', false), where('visibility', '==', 'public'), where('status', '==', 'published'), where('isDeleted', '==', false), where('searchTokens', 'array-contains', token), limit(12))
              : fq(ref, where('searchTokens', 'array-contains', token), limit(12));
            const snap = await getDocs(q);
            snap.docs.forEach((d) => {
              const data = d.data();
              if (seen.has(d.id)) return;
              const text = [data.title, data.username, data.displayName, data.content, data.caption]
                .filter(Boolean).join(' ').toLowerCase();
              let score = tokens.reduce((acc, t) => acc + (text.includes(t) ? 1 : 0), 0);
              score = score / Math.max(tokens.length, 1);
              if (score <= 0) return;
              seen.add(d.id);
              candidates.push({
                id: d.id,
                type: ref.id === 'users' ? 'user' : 'post',
                score,
                raw: { ...data, id: d.id },
              });
            });
          } catch (err) {
            // A candidate missing required fields (e.g. a partially written
            // document) is skipped; log so a systematic schema drift shows.
            logger.warn('Search candidate skipped (missing fields)', { error: err?.message });
          }
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      return { hits: candidates.slice(0, 10) };
    } catch (err) {
      logger.warn('Vector search degraded to empty results', { error: err.message });
      return { hits: [] };
    }
  }

  _mergeVectorResults(original, vectorResults) {
    const hits = original?.hits || [];
    const vectorHits = vectorResults?.hits || [];
    if (vectorHits.length === 0) return original;
    const seen = new Set(hits.map((h) => h.id));
    const merged = [...hits];
    for (const vh of vectorHits) {
      if (seen.has(vh.id)) continue;
      seen.add(vh.id);
      merged.push(vh);
    }
    return { ...original, hits: merged };
  }

  async _applyPersonalizationBoost(resultsByType, _userProfile, _query) {
    const boosted = {};
    const typeBoost = SEARCH_CONFIG.PERSONALIZATION.TYPE_BOOST;
    const freshnessDays = SEARCH_CONFIG.PERSONALIZATION.FRESHNESS_DAYS;
    const freshnessBoost = SEARCH_CONFIG.PERSONALIZATION.FRESHNESS_BOOST;
    const engagementCap = SEARCH_CONFIG.PERSONALIZATION.ENGAGEMENT_BOOST_CAP;
    const now = Date.now();

    for (const [type, hits] of Object.entries(resultsByType)) {
      if (type.startsWith('_')) continue;
      const boost = typeBoost[type] || 1.0;
      boosted[type] = hits.map(hit => {
        let score = (hit.score || 0.5) * boost;
        if (hit.createdAt) {
          const ageDays = (now - new Date(hit.createdAt).getTime()) / (1000 * 60 * 60 * 24);
          if (ageDays <= freshnessDays) score *= freshnessBoost;
        }
        // Mirror `functions/search.js#buildPostRecord`: the index stores
        // `likeCount`/`commentCount`/`viewCount` (and its own `engagementScore`),
        // never `shareCount`. Reading a `shareCount` that no writer sets made the
        // share term a constant 0, so the boost ignored a real ranking signal.
        const engagement = Number.isFinite(Number(hit.engagementScore))
          ? Number(hit.engagementScore)
          : (Number(hit.likeCount) || 0) * 2
            + (Number(hit.commentCount) || 0) * 3
            + (Number(hit.viewCount) || 0) * 0.2;
        const engagementBoost = Math.min(engagementCap, 1 + Math.log10(engagement + 1) * 0.1);
        score *= engagementBoost;
        return { ...hit, score, normalizedScore: hit.normalizedScore };
      });
    }
    return boosted;
  }

  async _fuseResults(resultsByType, query, userProfile, intentScore = 1.0) {
    const all = [];
    const weights = SEARCH_CONFIG.RANKING_FUSION.TYPE_WEIGHTS;
    const trendingBoostFactor = SEARCH_CONFIG.RANKING_FUSION.TRENDING_BOOST;

    for (const [type, hits] of Object.entries(resultsByType)) {
      if (type.startsWith('_')) continue;
      const weight = weights[type] || 0.2;
      hits.forEach(hit => {
        let baseScore = hit.normalizedScore || (hit.score / (resultsByType[`_${type}_metadata`]?.maxScore || 1));
        const trending = hit.trendingScore || 0;
        const boost = 1 + trending * trendingBoostFactor;
        const finalScore = baseScore * weight * intentScore * boost;
        all.push({ ...hit, globalScore: finalScore });
      });
    }
    all.sort((a, b) => b.globalScore - a.globalScore);
    const diversified = [];
    const typeCounter = new Map();
    for (const item of all) {
      const count = typeCounter.get(item.type) || 0;
      const decay = 1 / (1 + SEARCH_CONFIG.RANKING_FUSION.DIVERSITY_FACTOR * Math.log(count + 2));
      const adjusted = item.globalScore * decay;
      diversified.push({ ...item, finalScore: adjusted });
      typeCounter.set(item.type, count + 1);
    }
    diversified.sort((a, b) => b.finalScore - a.finalScore);
    return diversified;
  }

  _computeIntentScore(query) {
    const lower = query.toLowerCase();
    let score = SEARCH_CONFIG.INTENT_SCORING.DEFAULT;
    if (/\b@\w+|\buser\b|\bprofile\b|\bpeople\b|\bfollowers\b/.test(lower)) score = Math.max(score, SEARCH_CONFIG.INTENT_SCORING.USER);
    if (/\bvideo\b|\bwatch\b|\bstream\b|\breel\b|\bshorts\b|\bclip\b/.test(lower)) score = Math.max(score, SEARCH_CONFIG.INTENT_SCORING.VIDEO);
    if (/\bpost\b|\bphoto\b|\bimage\b|\bpicture\b|\bgallery\b/.test(lower)) score = Math.max(score, SEARCH_CONFIG.INTENT_SCORING.POST);
    return score;
  }

  async getSuggestions(query, options = {}) {
    await this.ensureInitialized();
    const normalized = normalizeQuery(query);
    if (!normalized) return { success: true, suggestions: [] };

    // The fallback below derives suggestion text from viewer-filtered results.
    // Caching by query alone replayed a blocked/private author's name after the
    // viewer changed or blocked them.
    const viewerScope = this._resolveViewerId(options) || 'public';
    const suggestionKey = `${viewerScope}:${normalized}`;
    const cached = this._suggestionCache.get(suggestionKey);
    if (cached && Date.now() - cached.ts < 2 * 60 * 1000) {
      return { success: true, suggestions: cached.suggestions, query: normalized };
    }

    try {
      if (!this.client) throw new Error('Algolia disabled');
      const index = this.client.initIndex('arvdoul_suggestions');
      const res = await index.search(normalized, { hitsPerPage: 10 });
      const suggestions = res.hits.map(h => h.query);
      this._suggestionCache.set(suggestionKey, { suggestions, ts: Date.now() });
      return { success: true, suggestions, query: normalized };
    } catch (err) {
      const searchRes = await this.search(normalized, {
        ...options,
        indices: ['users', 'posts'],
        hitsPerPage: 5,
        cache: true,
        background: true,
        skipDirectoryScan: true,
      });
      if (!searchRes.success) return { success: false, suggestions: [] };
      const suggestions = [...new Set(
        searchRes.items
          .map((item) => pickDisplayName([item.raw?.displayName, item.raw?.username], { fallback: null })
            || item.raw?.title
            || item.raw?.content?.slice(0, 50))
          .filter(Boolean)
      )];
      this._suggestionCache.set(suggestionKey, { suggestions, ts: Date.now() });
      while (this._suggestionCache.size > 60) {
        this._suggestionCache.delete(this._suggestionCache.keys().next().value);
      }
      return { success: true, suggestions, query: normalized };
    }
  }

  /**
   * Honest trending-hashtag source when no Algolia index is configured:
   * aggregate the `hashtags` array off a bounded page of public, published
   * posts. Counts are what the sample actually contains — never a constant.
   */
  async _hashtagFacetsFromPosts(queryStr, hitsPerPage) {
    const needle = String(queryStr || '').trim().toLowerCase().replace(/^#/, '');
    try {
      const postsRef = collection(this.firestore, 'posts');
      const sampleLimit = Math.min(SEARCH_CONFIG.FIRESTORE_FALLBACK.MAX_RESULTS || 50, 60);
      let snap;
      if (!this._hasSparkIndexMiss('search_hashtags_order')) {
        try {
          snap = await getDocs(firestoreQuery(
            postsRef,
            where('authorIsPrivate', '==', false),
            where('visibility', '==', 'public'),
            where('status', '==', 'published'),
            where('isDeleted', '==', false),
            orderBy('createdAt', 'desc'),
            firestoreLimit(sampleLimit)
          ));
        } catch (idxErr) {
          if (this._isMissingIndexError(idxErr)) this._markSparkIndexMiss('search_hashtags_order');
          snap = await getDocs(firestoreQuery(
            postsRef,
            where('authorIsPrivate', '==', false),
            where('visibility', '==', 'public'),
            where('status', '==', 'published'),
            where('isDeleted', '==', false),
            firestoreLimit(sampleLimit)
          ));
        }
      } else {
        snap = await getDocs(firestoreQuery(
          postsRef,
          where('authorIsPrivate', '==', false),
          where('visibility', '==', 'public'),
          where('status', '==', 'published'),
          where('isDeleted', '==', false),
          firestoreLimit(sampleLimit)
        ));
      }
      const counts = new Map();
      snap.docs.forEach((doc) => {
        for (const raw of doc.data().hashtags || []) {
          const tag = String(raw).replace(/^#/, '').toLowerCase();
          if (!tag || (needle && !tag.includes(needle))) continue;
          counts.set(tag, (counts.get(tag) || 0) + 1);
        }
      });
      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, hitsPerPage)
        .map(([value, count]) => ({ value, count, highlighted: value, hashtag: value }));
    } catch (error) {
      logger.warn('[Search] Hashtag facet fallback failed', { error: error?.message });
      // A failed read is not "zero trending tags". Let the caller render an
      // error/empty state instead of caching a fabricated empty facet list.
      throw error;
    }
  }

  async getFacetValues(indexName, facetName, query = '', options = {}) {
    await this.ensureInitialized();
    const facetKey = `${indexName}:${facetName}:${String(query || '').trim().toLowerCase()}:${options?.hitsPerPage || 10}`;
    const cachedFacet = this._facetCache.get(facetKey);
    if (cachedFacet && Date.now() - cachedFacet.ts < 5 * 60 * 1000) {
      return cachedFacet.value;
    }
    const existingFacetReq = this._inflightFacetRequests.get(facetKey);
    if (existingFacetReq) return existingFacetReq;

    const req = (async () => {
      if (!this.client) {
        try {
          const facetValues = facetName === 'hashtags'
            ? await this._hashtagFacetsFromPosts(query, options?.hitsPerPage || 10)
            : [];
          const res = { success: true, facetValues };
          this._facetCache.set(facetKey, { value: res, ts: Date.now() });
          return res;
        } catch (error) {
          return { success: false, facetValues: [], error: error?.message || 'Facet read failed' };
        }
      }
      const fullIndexName = this._resolveIndexName(indexName);
      let index = this.indices[fullIndexName];
      if (!index) {
        index = this.client.initIndex(fullIndexName);
        this.indices[fullIndexName] = index;
      }
      try {
        const result = await index.searchForFacetValues(facetName, query, options);
        const res = { success: true, facetValues: result.facetHits };
        this._facetCache.set(facetKey, { value: res, ts: Date.now() });
        return res;
      } catch (error) {
        logger.error(`[Search] Facet values error`, error);
        return { success: false, facetValues: [] };
      }
    })().finally(() => {
      if (this._inflightFacetRequests.get(facetKey) === req) {
        this._inflightFacetRequests.delete(facetKey);
      }
    });

    this._inflightFacetRequests.set(facetKey, req);
    return req;
  }

  async trackClick(eventData) {
    if (!SEARCH_CONFIG.ANALYTICS.ENABLED) return;
    const { queryID, objectIDs, positions, index, userToken } = eventData;
    this.analyticsBuffer.add({
      type: 'click',
      queryID,
      objectIDs,
      positions,
      index,
      userToken: userToken ? this._stableUserToken(userToken) : undefined,
      timestamp: Date.now(),
    });
  }

  async _sendAnalyticsEvent(event) {
    if (!this.insightsClient) {
      const aa = (await import('search-insights')).default;
      aa('init', {
        appId: SEARCH_CONFIG.ALGOLIA_APP_ID,
        apiKey: SEARCH_CONFIG.ALGOLIA_SEARCH_KEY,
      });
      this.insightsClient = aa;
    }
    if (event.type === 'click') {
      this.insightsClient('clickedObjectIDsAfterSearch', {
        eventName: 'Result Click',
        index: event.index,
        queryID: event.queryID,
        objectIDs: event.objectIDs,
        positions: event.positions,
        userToken: event.userToken,
      });
    }
  }

  _resolveIndexName(baseIndex, sortBy = 'relevance') {
    const cacheKey = `${baseIndex}_${sortBy}`;
    if (this.indexNameCache.has(cacheKey)) return this.indexNameCache.get(cacheKey);
    const sortReplicas = SEARCH_CONFIG.SORT_REPLICAS[baseIndex];
    if (!sortReplicas) return baseIndex;
    const replica = sortReplicas[sortBy];
    const result = replica || baseIndex;
    this.indexNameCache.set(cacheKey, result);
    return result;
  }

  _normalizeFacetFilters(facetFilters) {
    if (!facetFilters) return [];
    if (Array.isArray(facetFilters)) {
      const normalized = facetFilters.map(item => Array.isArray(item) ? [...item].sort() : item);
      return normalized.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    }
    return [facetFilters];
  }

  _stableUserToken(userId) {
    return `user_${userId.slice(0, 16)}`;
  }

  async _getSponsoredResult(query, userId) {
    try {
      if (!featureFlagService.isEnabled('search.sponsored_ads') || !featureFlagService.isEnabled('ads.campaign_delivery')) {
        return null;
      }
      // 1. Prefer real Advertiser Center search-placement campaigns ranked via unified ad decisioning
      try {
        const { selectAdForPlacement } = await import('./adDecisionEngine.js');
        const best = await selectAdForPlacement({
          placement: 'search',
          userId,
          query,
          limit: 5,
          allowLegacyFallback: false,
        }).catch(() => null);
        if (best && (best.id || best.campaignId)) {
          const campaignId = best.campaignId || best.id;
          const advertiser = best.advertiserName || best.brandName || best.title || 'Sponsored';
          return {
            id: `ad_${campaignId}`,
            type: 'post',
            source: 'sponsored',
            raw: {
              ...best,
              id: campaignId,
              campaignId,
              _isSponsored: true,
              _adPlacement: 'search',
              advertiser,
            },
            score: 0.9,
            metadata: { advertiser, isSponsored: true },
          };
        }
      } catch (error) { logIgnored('src/services/searchService.js:2645')(error);
        // Fall through to legacy monetization inventory
      }

      if (!this.monetizationService) return null;
      const sponsored = await this.monetizationService.getSponsoredSearchResult(userId, query);
      if (!sponsored) return null;
      return {
        id: sponsored.id,
        type: sponsored.type,
        source: 'sponsored',
        raw: {
          ...(sponsored.data || {}),
          id: sponsored.id,
          _isSponsored: true,
          _adPlacement: 'search',
        },
        score: 0.9,
        metadata: {
          advertiser: sponsored.data?.advertiser || sponsored.data?.advertiserName || 'Sponsored',
          isSponsored: true,
        },
      };
    } catch (err) {
      logger.warn('[Search] Sponsored result lookup failed', err);
      return null;
    }
  }

  async _getUserProfile(userId) {
    if (this.userProfileCache.has(userId)) return this.userProfileCache.get(userId);
    try {
      const userService = await import('./userService.js');
      const profile = await userService.getUserProfile(userId);
      if (profile) this.userProfileCache.set(userId, profile);
      return profile;
    } catch (err) {
      logger.warn('[Search] Profile lookup failed', err);
      return null;
    }
  }

  takeFallbackCursor(token) {
    if (!token || typeof token !== 'string' || !token.startsWith('fc_')) return null;
    return this.fallbackCursorCache.get(token) || null;
  }

  clearCache() {
    this.localCache.clear();
    if (this.ttlCache) this.ttlCache.clear();
    this.indexNameCache.clear();
    this.userProfileCache.clear();
    // Viewer-scoped block/mute sets and fallback cursors must not survive a
    // graph mutation or an account switch.
    this.blockCache.clear();
    this.fallbackCursorCache.clear();
    this.directoryScanCache.clear();
    this.profileInfoCache.clear();
    this._facetCache.clear();
    this._suggestionCache.clear();
  }

  invalidateSearchCache(actorUid = null) {
    this.clearCache();
    if (actorUid) {
      removeWarmSearch(actorUid);
    }
  }

  /**
   * Invalidate cached search results. `prefix` scopes the invalidation to the
   * result-cache namespace; without it every cached entry is dropped. Returns
   * the number of entries removed so callers can log/verify the effect.
   */
  async invalidateDistributedCache(prefix = null) {
    const scope = prefix || SEARCH_CONFIG.LOCAL_TTL_CACHE.PREFIX;
    const removed = this.ttlCache ? this.ttlCache.delByPrefix(scope) : 0;
    this.localCache.clear();
    this.userProfileCache.clear();
    return removed;
  }

  getStats() {
    return {
      localCacheSize: this.localCache.size,
      indexNameCacheSize: this.indexNameCache.size,
      userProfileCacheSize: this.userProfileCache.size,
      initialized: this.initialized,
    };
  }

  destroy() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.analyticsBuffer.flush();
    this.clearCache();
    this.client = null;
    this.indices = {};
    this.insightsClient = null;
    this.initialized = false;
    this.initPromise = null;
  }
}

let instance = null;
export function getSearchService() {
  if (!instance) instance = new UltimateSearchService();
  return instance;
}

const searchService = {
  initialize: () => getSearchService().initialize(),
  ensureInitialized: () => getSearchService().ensureInitialized(),
  search: (q, opts) => getSearchService().search(q, opts),
  searchUsers: async (q, opts) => {
    const result = await getSearchService().search(q, { ...opts, indices: ['users'] });
    if (!result.success) return { success: false, users: [] };
    const users = result.items.map(item => {
      const raw = item.raw;
      return {
        id: raw.objectID || raw.id,
        uid: raw.objectID || raw.id,
        username: raw.username,
        displayName: raw.displayName,
        photoURL: raw.photoURL,
        ...raw,
      };
    });
    return { success: true, users };
  },
  searchPosts: (q, opts) => getSearchService().search(q, { ...opts, indices: ['posts'] }),
  searchVideos: (q, opts) => getSearchService().search(q, { ...opts, indices: ['videos'] }),
  getSuggestions: (q, opts) => getSearchService().getSuggestions(q, opts),
  getFacetValues: (idx, facet, q, opts) => getSearchService().getFacetValues(idx, facet, q, opts),
  trackClick: (data) => getSearchService().trackClick(data),
  takeFallbackCursor: (token) => getSearchService().takeFallbackCursor(token),
  clearCache: () => getSearchService().clearCache(),
  invalidateSearchCache: (uid) => getSearchService().invalidateSearchCache(uid),
  invalidateDistributedCache: (prefix) => getSearchService().invalidateDistributedCache(prefix),
  getStats: () => getSearchService().getStats(),
  destroy: () => getSearchService().destroy(),
  CONFIG: SEARCH_CONFIG,
};

export default searchService;