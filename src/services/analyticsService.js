// src/services/analyticsService.js

import { logger } from '../utils/Logger.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { cacheManager } from '../utils/CacheManager.js';
import { countersManager } from '../utils/CountersManager.js';
import { errorHandler } from '../utils/ErrorHandler.js';
import { metricsService } from './metricsService.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { PRIVATE_PROFILE_COLLECTION } from '../config/profileContracts.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';

// ---------------------------------------------------------------------------
// Interaction-event sink.
//
// The PostCard sub-cards emit `onAnalytics(event, data)` for their own
// interaction events (`image_load`, `link_click`, `poll_vote_success`,
// `text_copy`, batched `batch` events, …), but no caller ever supplied a real
// handler: PostCard passed `() => {}` and the drawers received nothing, so
// every emit was a silent no-op. `trackAnalyticsEvent` is the handler — it
// batches the events and folds them into the shared `metricsService` counters
// (the real in-app metrics registry).
//
// This is client-side interaction telemetry, NOT author analytics: post views
// come from the server-authoritative `recordPostView` callable and
// likes/comments/shares from the post document, so these device-local counts
// are never presented as author analytics.
const INTERACTION_MAX_QUEUE = 200;
const INTERACTION_NAME_RE = /^[a-z0-9_]{1,40}$/;
const INTERACTION_POST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function normalizeInteractionEvent(event) {
  if (typeof event !== 'string') return null;
  const name = event
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return INTERACTION_NAME_RE.test(name) ? name : null;
}

// Keep only a postId (when it is a plausible doc id) and a coarse error flag —
// never the raw payload, which can carry URLs and user content.
function normalizeInteractionData(data) {
  if (!data || typeof data !== 'object') return {};
  const out = {};
  if (typeof data.postId === 'string' && INTERACTION_POST_ID_RE.test(data.postId)) out.postId = data.postId;
  if (data.error !== undefined) out.error = true;
  return out;
}


const ANALYTICS_CONFIG = {
  CACHE_TTL: 45 * 1000, // 45s short TTL so profile view counts update quickly
  MAX_DAILY_STATS: 365, // Store up to 1 year of daily stats
  TIMEFRAMES: ['7d', '30d', '90d', '365d'],
  TOP_POSTS_LIMIT: 10,
  DEMOGRAPHICS_BUCKETS: {
    age: ['13-17', '18-24', '25-34', '35-44', '45-54', '55-64', '65+'],
    gender: ['male', 'female', 'other', 'prefer_not_to_say'],
  },
  // Configurable via VITE_ANALYTICS_RANKING_TOP_N (env) - no hardcoded value.
  RANKING_TOP_N: Number(import.meta.env?.VITE_ANALYTICS_RANKING_TOP_N) || 100,
  // Rate limits (generous - UX guard; server enforces the real boundary)
  RATE_LIMITS: {
    TRACK_VIEW_MAX: 120, // profile view writes per minute per viewer
    HISTORY_READ_MAX: 60, // coin history reads per minute per user
  },
  SNAPSHOT_COLLECTION: 'user_daily_stats', // follower-count snapshots (migration: REFACTOR_PROGRESS.md)
};

function enhanceError(error, defaultMessage) {
  const errorMap = {
    'permission-denied': 'You do not have permission to access analytics.',
    'unauthenticated': 'Authentication required to view analytics.',
    'not-found': 'Analytics data not found.',
    'already-exists': 'Analytics record already exists.',
    'resource-exhausted': 'Analytics quota exceeded.',
    'failed-precondition': 'Operation failed. Please try again.',
    'deadline-exceeded': 'Analytics request timed out.',
    'unavailable': 'Analytics service temporarily unavailable.',
    'invalid-argument': 'Invalid analytics request.',
  };
  
  const code = error?.code || 'unknown';
  let message = errorMap[code] || defaultMessage || 'Analytics operation failed';
  
  const enhanced = new Error(message);
  enhanced.code = code;
  enhanced.originalError = error;
  enhanced.timestamp = new Date().toISOString();
  return enhanced;
}

class UltimateAnalyticsService {
  constructor() {
    this.firestore = null;
    this.initialized = false;
    // Centralized cache (CacheManager namespace) - replaces local LRU Map.
    this.cache = cacheManager.namespace('analytics', ANALYTICS_CONFIG.CACHE_TTL);
    this.subscriptions = new Map();
    this._cacheCleanupInterval = null;

    if (typeof window !== 'undefined') {
      this._cacheCleanupInterval = unrefTimer(setInterval(() => this.clearExpiredCache(), 5 * 60 * 1000));
    }

  }

  async initialize() {
    if (this.initialized && this.firestore) return this.firestore;

    try {
      // Analytics service initializing
      const firebase = await import('../firebase/firebase.js');
      this.firestore = await firebase.getFirestoreInstance();

      this.initialized = true;
      return this.firestore;
    } catch (error) {
      logger.error('Analytics initialization failed', { error: error.message });
      throw enhanceError(error, 'Failed to initialize analytics service');
    }
  }

  async _ensureInitialized() {
    if (!this.initialized || !this.firestore) await this.initialize();
    return this.firestore;
  }

  /**
   * Record one post-surface interaction event into the shared metrics registry.
   * Batches and flushes; never touches Firestore (see the sink note above).
   * @param {string} event - Event name emitted by a PostCard sub-card
   * @param {Object} [data] - Event payload (only postId/error are retained)
   * @returns {boolean} whether the event was accepted
   */
  trackAnalyticsEvent(event, data) {
    const name = normalizeInteractionEvent(event);
    if (!name) return false;

    if (!this._interactionQueue) {
      this._interactionQueue = [];
      this._interactionTimer = null;
    }
    this._interactionQueue.push({ name, data: normalizeInteractionData(data) });
    if (this._interactionQueue.length >= INTERACTION_MAX_QUEUE) this._flushInteractionEvents();
    else if (!this._interactionTimer && typeof window !== 'undefined') {
      this._interactionTimer = setTimeout(() => this._flushInteractionEvents(), 5000);
    }
    return true;
  }

  /**
   * Accept a sub-card batch (`onAnalytics('batch', { events })`).
   * @param {Array<{event: string, data?: Object}>} events
   * @returns {number} number of events accepted
   */
  trackAnalyticsBatch(events) {
    if (!Array.isArray(events)) return 0;
    let accepted = 0;
    for (const entry of events) {
      if (entry && typeof entry.event === 'string' && this.trackAnalyticsEvent(entry.event, entry.data)) {
        accepted += 1;
      }
    }
    return accepted;
  }

  _flushInteractionEvents() {
    if (this._interactionTimer) {
      clearTimeout(this._interactionTimer);
      this._interactionTimer = null;
    }
    const batch = this._interactionQueue || [];
    this._interactionQueue = [];
    for (const { name, data } of batch) {
      metricsService.incrementCounter(`event_${name}`, 1);
      if (data.postId) metricsService.incrementCounter(`post_event_${name}`, 1);
    }
    return batch.length;
  }

  // Recorded count for one interaction event name (post-flush).
  getInteractionCount(event) {
    const name = normalizeInteractionEvent(event);
    if (!name) return 0;
    return metricsService.counters.get(`event_${name}`) || 0;
  }

  _getDateString(date = new Date()) {
    return date.toISOString().split('T')[0];
  }

  _getTimeframeDays(timeframe) {
    const map = {
      '7d': 7,
      '30d': 30,
      '90d': 90,
      '365d': 365,
    };
    return map[timeframe] || 30;
  }

  /**
   * Get comprehensive user analytics for a given timeframe
   * @param {string} userId - User ID
   * @param {string} timeframe - Timeframe (7d, 30d, 90d, 365d)
   * @returns {Object} Analytics data including views, reach, engagement, coins, daily stats
   */
  async getUserAnalytics(userId, timeframe = '30d', { forceRefresh = false } = {}) {
    const cacheKey = `analytics_${userId}_${timeframe}`;
    try {
      await this._ensureInitialized();
      const docPath = `profile_analytics/${userId}`;

      if (forceRefresh) {
        this.cache.delete(cacheKey);
        countersManager.invalidate({ docPath, field: 'totalViews' });
        countersManager.invalidate({ docPath, field: 'totalReach' });
      } else {
        const cached = this.cache.get(cacheKey);
        if (cached) return cached;
      }

      const { doc, getDoc } = await import('firebase/firestore');
      
      // Get profile analytics document
      const profileAnalyticsRef = doc(this.firestore, 'profile_analytics', userId);
      const profileAnalyticsSnap = await getDoc(profileAnalyticsRef);

      // `profile_analytics.totalEngagement`/`coinsEarned` are seeded to 0 at
      // creation and NO writer ever increments them, so the stored fields are
      // always fabricated measured zeros. Derive both live instead: the
      // engagement total from the creator's recent public posts, the earnings
      // figure from the wallet balance on the user doc.
      const [liveCoins, liveEngagement] = await Promise.all([
        this._readLiveCoinBalance(userId),
        this._computeRecentEngagement(userId, { withTopPosts: true }),
      ]);
      
      let analytics = {
        userId,
        timeframe,
        hasData: false,
        totalViews: 0,
        totalReach: 0,
        // Overwritten with the live-derived values in both branches below;
        // never leave a fabricated measured 0 here.
        totalEngagement: null,
        coinsEarned: null,
        dailyStats: [],
        topPosts: [],
        // Nothing computes a growth rate or an active-day count into
        // profile_analytics, so an absent value is unknown (rendered '—' /
        // hidden), never a fabricated measured 0.
        growthRate: null,
        activeDays: null,
        demographics: {
          ageGroups: {},
          gender: {},
          locations: {},
          interests: {},
        },
        ranking: null,
        // No previous period has been compared yet, so every change is
        // unknown (the UI hides the badge), never a measured "0% change".
        changes: {
          views: null,
          reach: null,
          engagement: null,
          coins: null,
        },
        lastUpdated: new Date().toISOString(),
      };

      if (profileAnalyticsSnap.exists()) {
        const data = profileAnalyticsSnap.data();
        const days = this._getTimeframeDays(timeframe);
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - days);

        // Shard-backed totals with legacy + dailyStats fallback (no shards = dailyStats/old doc value).
        const dailyEntries = data.dailyStats && typeof data.dailyStats === 'object'
          ? Object.values(data.dailyStats)
          : [];
        const dailyViewsSum = dailyEntries.reduce((sum, entry) => sum + (Number(entry?.views) || 0), 0);
        const dailyReachSum = dailyEntries.reduce((sum, entry) => sum + (Number(entry?.reach) || 0), 0);
        const fallbackViews = Math.max(Number(data.totalViews) || 0, dailyViewsSum);
        const fallbackReach = Math.max(Number(data.totalReach) || 0, dailyReachSum);
        const [shardViews, shardReach] = await Promise.all([
          countersManager.get({ docPath, field: 'totalViews', fallback: fallbackViews }),
          countersManager.get({ docPath, field: 'totalReach', fallback: fallbackReach }),
        ]);
        const totalViews = Math.max(Number(shardViews) || 0, fallbackViews);
        const totalReach = Math.max(Number(shardReach) || 0, fallbackReach);

        analytics = {
          ...analytics,
          hasData: true,
          totalViews,
          totalReach,
          // Live-derived (the stored `totalEngagement`/`coinsEarned` are never
          // written past their 0 seed). Unknown stays null (rendered '—').
          totalEngagement: liveEngagement.totalEngagement,
          coinsEarned: liveCoins,
          dailyStats: this._extractDailyStats(data.dailyStats, startDate),
          topPosts: liveEngagement.topPosts.length ? liveEngagement.topPosts : (data.topPosts || []),
          // Nothing writes a growth rate, so a stored value is the only real
          // one; an absent one is unknown (the dashboard hides the card).
          growthRate: typeof data.growthRate === 'number' ? data.growthRate : null,
          // Active days live on the user doc (functions/levelSystem
          // recordActiveDay writes `activeDaysCount`), never on the analytics
          // doc; an absent value is unknown, not a measured 0.
          activeDays: typeof data.activeDays === 'number' ? data.activeDays : null,
          demographics: data.demographics || analytics.demographics,
        };

        // Calculate changes compared to previous period
        const previousStartDate = new Date(startDate);
        previousStartDate.setDate(previousStartDate.getDate() - days);
        
        const previousStats = this._extractDailyStats(data.dailyStats, previousStartDate, startDate);
        if (previousStats.length > 0) {
          const previousTotalViews = previousStats.reduce((sum, s) => sum + (s.views || 0), 0);
          const previousTotalReach = previousStats.reduce((sum, s) => sum + (s.reach || 0), 0);
          const previousTotalEngagement = previousStats.reduce((sum, s) => sum + (s.engagement || 0), 0);
          const previousCoins = previousStats.reduce((sum, s) => sum + (s.coins || 0), 0);

          analytics.changes = {
            // A change is only known when a real previous period exists and
            // its baseline is non-zero; otherwise it is unknown (null), never
            // a fabricated "0%".
            views: previousTotalViews > 0 ? ((analytics.totalViews - previousTotalViews) / previousTotalViews) * 100 : null,
            reach: previousTotalReach > 0 ? ((analytics.totalReach - previousTotalReach) / previousTotalReach) * 100 : null,
            engagement: previousTotalEngagement > 0 && typeof analytics.totalEngagement === 'number'
              ? ((analytics.totalEngagement - previousTotalEngagement) / previousTotalEngagement) * 100
              : null,
            coins: previousCoins > 0 && typeof analytics.coinsEarned === 'number'
              ? ((analytics.coinsEarned - previousCoins) / previousCoins) * 100
              : null,
          };
        }
      } else {
        // Fallback for new creators: load live sharded views plus the live
        // engagement/earnings computed above (both derived from real data, not
        // the never-incremented stored counters).
        const docPath = `profile_analytics/${userId}`;
        const [totalViews, totalReach] = await Promise.all([
          countersManager.get({ docPath, field: 'totalViews', fallback: 0 }),
          countersManager.get({ docPath, field: 'totalReach', fallback: 0 }),
        ]);

        const coinsEarned = liveCoins;
        const { totalEngagement, topPosts } = liveEngagement;

        // No per-day series is stored for a brand-new creator, and a synthetic
        // flat-then-spike series would render as measured daily data in the
        // chart and sparkline. Report the real total and no series instead.
        const dailyStats = [];

        analytics = {
          ...analytics,
          hasData: Boolean(totalViews > 0 || coinsEarned > 0 || topPosts.length > 0),
          totalViews,
          // `totalReach` is the sharded counter read; inventing it as
          // max(views, followers) presented an estimate as a measurement.
          totalReach,
          totalEngagement,
          coinsEarned,
          dailyStats,
          topPosts: topPosts.slice(0, 5),
          // The number of recent posts is NOT the canonical active-day count
          // (`users/{uid}.activeDaysCount`, written by recordActiveDay); deriving
          // one from the other fabricated a measured streak of activity.
          growthRate: null,
          activeDays: null,
          demographics: analytics.demographics,
        };
      }

      // Get ranking safely (reuse pre-fetched profileAnalyticsSnap to avoid duplicate read)
      try {
        analytics.ranking = await this.getCreatorRanking(userId, {
          prefetchedData: profileAnalyticsSnap.exists() ? profileAnalyticsSnap.data() : null,
        });
      } catch (rankErr) {
        // A failed ranking read is *unknown*, not a measured "0 creators".
        // `getCreatorRanking`'s own catch already returns an unavailable shape;
        // this path previously fabricated a different one carrying a
        // `totalCreators` of 0 (a measured population of zero, for a read that
        // merely failed) with keys no consumer reads. Keep one honest shape:
        // the ranking is unavailable.
        logger.warn('Creator ranking unavailable', { error: rankErr?.message, userId });
        analytics.ranking = { position: null, percentile: null, label: null, total: null };
      }

      this.cache.set(cacheKey, analytics);
      return analytics;
    } catch (error) {
      // A failed read is *unknown*, not zero. Returning (and caching!) an
      // all-zero "resilient fallback" rendered 0 views / 0 reach / 0 coins as
      // measured data, cleared the caller's error branch and poisoned the cache
      // so later reads returned the fabricated zeros without retrying. Surface
      // the failure; the callers (analyticsStore, VideoAnalyticsScreen) already
      // render an error state, and CreatePost treats analytics as advisory.
      logger.error('Get user analytics failed', { error: error?.message, userId });
      throw error;
    }
  }

  /**
   * Fast path for bottom-nav badge checks: reads only `profile_analytics/{uid}`
   * + the single `totalViews` counter with a 5-minute L1 + localStorage cache.
   * Skips recent-posts engagement scans, wallet reads, `totalReach`, and ranking.
   */
  async getFastProfileViewsTotal(userId, { forceRefresh = false } = {}) {
    if (!userId) return null;
    const cacheKey = `fast_views_${userId}`;
    const storageKey = `arvdoul_fast_views_${userId}`;
    const TTL_MS = 5 * 60 * 1000;

    if (!forceRefresh) {
      const mem = this.cache.get(cacheKey);
      if (mem && typeof mem.totalViews === 'number' && Date.now() - (mem.ts || 0) < TTL_MS) {
        return { totalViews: mem.totalViews, cached: true };
      }
      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          const raw = window.localStorage.getItem(storageKey);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.totalViews === 'number' && Date.now() - (parsed.ts || 0) < TTL_MS) {
              this.cache.set(cacheKey, parsed);
              return { totalViews: parsed.totalViews, cached: true };
            }
          }
        } catch (err) {
          logger.debug('Fast profile views cache read skipped', { error: err?.message });
        }
      }
    }

    if (this._fastViewsInFlight?.get?.(userId)) {
      return this._fastViewsInFlight.get(userId);
    }
    if (!this._fastViewsInFlight) this._fastViewsInFlight = new Map();

    const promise = (async () => {
      try {
        await this._ensureInitialized();
        const { doc, getDoc } = await import('firebase/firestore');
        const docPath = `profile_analytics/${userId}`;
        if (forceRefresh) {
          countersManager.invalidate({ docPath, field: 'totalViews' });
        }
        const snap = await getDoc(doc(this.firestore, 'profile_analytics', userId)).catch(() => null);
        let fallbackViews = 0;
        if (snap?.exists?.()) {
          const data = snap.data() || {};
          const dailyEntries = data.dailyStats && typeof data.dailyStats === 'object'
            ? Object.values(data.dailyStats)
            : [];
          const dailyViewsSum = dailyEntries.reduce((sum, entry) => sum + (Number(entry?.views) || 0), 0);
          fallbackViews = Math.max(Number(data.totalViews) || 0, dailyViewsSum);
        }
        const shardViews = await countersManager.get({ docPath, field: 'totalViews', fallback: fallbackViews });
        const totalViews = Math.max(0, Math.max(Number(shardViews) || 0, fallbackViews));
        const entry = { totalViews, ts: Date.now() };
        this.cache.set(cacheKey, entry);
        if (typeof window !== 'undefined' && window.localStorage) {
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(entry));
          } catch (err) {
            logger.debug('Fast profile views cache write skipped', { error: err?.message });
          }
        }
        return { totalViews, cached: false };
      } catch (err) {
        logger.debug('Fast profile views fetch skipped', { userId, error: err?.message });
        return null;
      } finally {
        this._fastViewsInFlight.delete(userId);
      }
    })();
    this._fastViewsInFlight.set(userId, promise);
    return promise;
  }

  _extractDailyStats(dailyStatsMap, startDate, endDate = new Date()) {
    if (!dailyStatsMap) return [];
    
    const stats = [];
    const endDateStr = endDate.toISOString().split('T')[0];
    
    for (const [date, data] of Object.entries(dailyStatsMap)) {
      if (date >= startDate.toISOString().split('T')[0] && date <= endDateStr) {
        stats.push({
          date,
          ...data,
        });
      }
    }
    
    return stats.sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Live engagement total for a creator's recent public posts.
   *
   * `profile_analytics.totalEngagement` is seeded to `0` at creation and no
   * writer ever increments it, so the stored field is always a fabricated
   * measured zero. Compute the total from the posts themselves instead: sum
   * only while every counter is known (a post whose `stats` block was never
   * written contributes an unknown count; adding it as 0 understated the real
   * total). Any unknown makes the whole aggregate null (rendered '—').
   */
  async _computeRecentEngagement(userId, { withTopPosts = false } = {}) {
    const empty = { totalEngagement: null, topPosts: [] };
    try {
      const { collection, query, where, getDocs, orderBy, limit } = await import('firebase/firestore');
      const postsRef = collection(this.firestore, 'posts');
      const baseConstraints = [
        where('authorId', '==', userId),
        where('isDeleted', '==', false),
        where('status', '==', 'published'),
        where('visibility', '==', 'public'),
      ];
      let pSnap;
      if (hasSparkIndexHint('analytics_recent_posts')) {
        pSnap = await getDocs(query(postsRef, ...baseConstraints, limit(20)));
      } else {
        try {
          pSnap = await getDocs(query(
            postsRef,
            ...baseConstraints,
            orderBy('createdAt', 'desc'),
            limit(10),
          ));
        } catch (err) {
          if (!isMissingIndexError(err)) throw err;
          markSparkIndexMissing('analytics_recent_posts');
          pSnap = await getDocs(query(postsRef, ...baseConstraints, limit(20)));
        }
      }
      const topPosts = sortDocsByTimestampDesc(pSnap.docs).slice(0, 10).map((d) => ({ id: d.id, ...d.data() }));
      if (topPosts.length > 0) {
        const hadStats = topPosts.map((p) => Boolean(p.stats && typeof p.stats === 'object'));
        const origStats = topPosts.map((p) => (p.stats ? { ...p.stats } : null));
        await countersManager.applyAll({
          items: topPosts,
          collection: 'posts',
          fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue'],
          scope: 'stats',
          maxSyncItems: 10,
          skipDeferred: true,
        });
        topPosts.forEach((p, idx) => {
          if (!hadStats[idx]) {
            const hasPositiveShard = (p.stats?.likes || 0) > 0 || (p.stats?.comments || 0) > 0 || (p.stats?.saves || 0) > 0 || (p.stats?.shares || 0) > 0 || (p.stats?.gifts || 0) > 0 || (p.stats?.giftValue || 0) > 0;
            if (!hasPositiveShard) {
              p.stats = origStats[idx] || undefined;
            }
          } else if (origStats[idx]) {
            for (const f of ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue']) {
              if (origStats[idx][f] == null && p.stats[f] === 0) {
                delete p.stats[f];
              }
            }
          }
        });
      }
      let complete = true;
      const add = (raw) => {
        const n = unknownNumber(raw);
        if (n === null) { complete = false; return 0; }
        return n;
      };
      let totalEngagement = topPosts.reduce((sum, p) => {
        const s = p.stats || {};
        return sum + add(s.likes) + add(s.comments) + add(s.shares);
      }, 0);
      if (!complete) totalEngagement = null;
      return { totalEngagement, topPosts: withTopPosts ? topPosts : [] };
    } catch (e) {
      logger.warn('Analytics top-posts read failed; engagement is unavailable', { userId, error: e?.message });
      return empty;
    }
  }

  /**
   * Live coin balance (creator earnings) read from `users/{uid}`.
   *
   * `profile_analytics.coinsEarned` is seeded to `0` and never incremented
   * server-side; the wallet balance on the user doc is the real figure. An
   * absent/unreadable balance is unknown (null, rendered '—'), never a
   * fabricated "0 coins earned".
   */
  async _readLiveCoinBalance(userId) {
    try {
      // The balance lives on users_private/{uid} (N324). This runs on the
      // owner's own dashboard, so the owner-scoped read succeeds; a non-owner
      // would be denied and render the balance as unknown, never as 0.
      const { doc, getDoc } = await import('firebase/firestore');
      const uSnap = await getDoc(doc(this.firestore, PRIVATE_PROFILE_COLLECTION, userId));
      if (!uSnap.exists()) return null;
      const raw = uSnap.data().coins ?? uSnap.data().coinBalance;
      return typeof raw === 'number' ? raw : null;
    } catch (e) {
      logger.warn('Analytics identity read failed; coins unknown', { userId, error: e?.message });
      return null;
    }
  }

  /**
   * Track a profile view
   * @param {string} viewerId - The user viewing the profile
   * @param {string} profileOwnerId - The profile being viewed
   */
  async trackProfileView(viewerId, profileOwnerId) {
    if (!viewerId || viewerId === profileOwnerId) return false; // Don't track self-views

    // Client-side UX guard against view-write storms (the callable enforces the
    // real server-side rate limit).
    const rl = rateLimiter.checkAndHit(`analytics:view:${viewerId}`, { max: ANALYTICS_CONFIG.RATE_LIMITS.TRACK_VIEW_MAX, windowMs: 60000 });
    if (!rl.allowed) return false; // silently drop excess view events

    try {
      // Counting is server-authoritative: the daily marker, the owner's daily
      // stats and the sharded totals are written by the trackProfileView
      // callable in one transaction. The client no longer writes
      // profile_views/profile_analytics (rules deny those writes).
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const result = await callFunction(FUNCTIONS.TRACK_PROFILE_VIEW, { profileOwnerId });

      if (result?.counted) {
        // Invalidate cache (centralized CacheManager)
        this.cache.invalidatePattern(`analytics_${profileOwnerId}_*`);
        const docPath = `profile_analytics/${profileOwnerId}`;
        countersManager.invalidate({ docPath, field: 'totalViews' });
        countersManager.invalidate({ docPath, field: 'totalReach' });
      }
      return Boolean(result?.success !== false);
    } catch (error) {
      logger.warn('Track profile view failed', { error: error.message, profileOwnerId });
      // Don't throw - allow retry by returning false
      return false;
    }
  }

  /**
   * Fetch recent viewers of the profile owner's profile.
   * Bounded, owner-verified, hidden-author filtered, and batch-hydrated.
   */
  async getProfileViewers(userId, options = {}) {
    if (!userId) return { success: false, viewers: [], error: 'Missing user ID' };
    await this._ensureInitialized();

    const sessionUid = this.auth?.currentUser?.uid || null;
    if (!sessionUid || sessionUid !== userId) {
      return { success: false, viewers: [], error: 'Unauthorized' };
    }

    const limitCount = Math.min(Math.max(1, Number(options.limit) || 30), 50);
    const cacheKey = `profile_viewers_${userId}_${limitCount}`;
    if (!options.forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (cached) return { success: true, viewers: cached, cached: true };
    }

    try {
      const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
      const viewsRef = collection(this.firestore, 'profile_views');
      const q = query(
        viewsRef,
        where('profileOwnerId', '==', userId),
        orderBy('viewedAt', 'desc'),
        limit(limitCount)
      );
      const snap = await getDocs(q);

      const rawRows = [];
      const seenViewerIds = new Set();
      for (const d of snap.docs) {
        const data = d.data() || {};
        const viewerId = data.viewerId;
        if (!viewerId || viewerId === userId || seenViewerIds.has(viewerId)) continue;
        seenViewerIds.add(viewerId);
        const rawViewedAt = data.viewedAt;
        const viewedAt = rawViewedAt?.toDate?.()
          || (typeof rawViewedAt?.seconds === 'number' ? new Date(rawViewedAt.seconds * 1000) : null)
          || (rawViewedAt ? new Date(rawViewedAt) : null);
        rawRows.push({
          id: d.id,
          viewerId,
          date: data.date || null,
          viewedAt: viewedAt && !Number.isNaN(viewedAt.getTime()) ? viewedAt : null,
        });
      }

      if (rawRows.length === 0) {
        this.cache.set(cacheKey, []);
        return { success: true, viewers: [] };
      }

      const { getSocialGraphService } = await import('./socialGraphService.js');
      const graph = getSocialGraphService();
      const [hiddenResult, profilesResult] = await Promise.allSettled([
        graph.getHiddenAuthorIds(userId),
        graph.hydrateProfiles(rawRows.map((r) => r.viewerId), { viewerId: userId }),
      ]);

      const hiddenSet =
        hiddenResult.status === 'fulfilled' && hiddenResult.value instanceof Set
          ? hiddenResult.value
          : new Set();
      const profiles =
        profilesResult.status === 'fulfilled' && Array.isArray(profilesResult.value)
          ? profilesResult.value
          : [];
      const profileById = new Map(profiles.map((p) => [p.id || p.uid, p]));

      const enriched = rawRows
        .filter((row) => !hiddenSet.has(row.viewerId))
        .map((row) => ({
          id: row.id,
          viewerId: row.viewerId,
          date: row.date,
          viewedAt: row.viewedAt,
          profile: profileById.get(row.viewerId) || null,
        }));

      this.cache.set(cacheKey, enriched);
      return { success: true, viewers: enriched };
    } catch (error) {
      logger.warn('Failed to fetch profile viewers', { error: error?.message, userId });
      return { success: false, viewers: [], error: error?.message || 'Could not load profile viewers' };
    }
  }

  /**
   * Get creator ranking (Top 1%, Top 5%, etc.)
   * @param {string} userId - User ID
   * @returns {Object} Ranking data
   */
  async getCreatorRanking(userId, { prefetchedData = undefined } = {}) {
    try {
      let analyticsData = prefetchedData;
      if (analyticsData === undefined) {
        await this._ensureInitialized();
        const { doc, getDoc } = await import('firebase/firestore');

        // `profile_analytics/{uid}` is owner/admin-only per firestore.rules, so a
        // cross-user `profile_analytics` collection query is always rejected with
        // `permission-denied`. Read only the caller's own doc and keep ranking
        // unavailable unless a positive, maintained score & cohort exist.
        const ownSnap = await getDoc(doc(this.firestore, 'profile_analytics', userId));
        analyticsData = ownSnap.exists() ? ownSnap.data() : null;
      }
      const userScore = analyticsData?.coinsEarned ?? null;

      let ranking = {
        position: null,
        percentile: null,
        label: null,
        total: null,
      };

      if (typeof userScore === 'number' && userScore > 0) {
        // Cross-user earnings cohorts are private (`users_private`/`profile_analytics`),
        // so without a server-computed `rankings` snapshot, cohort placement remains
        // unavailable rather than fabricated.
        ranking.label = null;
      }

      return ranking;
    } catch (error) {
      return {
        position: null,
        percentile: null,
        label: null,
        total: null,
      };
    }
  }


  /**
   * Get audience demographics for a user
   * @param {string} userId - User ID
   * @returns {Object} Demographics data
   */
  async getAudienceDemographics(userId) {
    try {
      await this._ensureInitialized();
      
      const { doc, getDoc } = await import('firebase/firestore');
      
      const analyticsRef = doc(this.firestore, 'profile_analytics', userId);
      const snap = await getDoc(analyticsRef);
      
      if (!snap.exists() || !snap.data().demographics) {
        return {
          ageGroups: {},
          gender: {},
          locations: {},
          interests: {},
        };
      }
      
      return snap.data().demographics;
    } catch (error) {
      logger.error('Get audience demographics failed', { error: error.message });
      // Empty demographics is a real answer; a failed read is not.
      throw error;
    }
  }

  /**
   * Get follower growth data
   * @param {string} userId - User ID
   * @param {number} days - Number of days to fetch
   * @returns {Array} Daily growth data
   */
  async getFollowerGrowth(userId, days = 30) {
    try {
      await this._ensureInitialized();
      
      const { collection, query, where, getDocs, orderBy, limit } = await import('firebase/firestore');
      
      // Real historical follower snapshots (user_daily_stats) when available.
      const snapshotsRef = collection(this.firestore, ANALYTICS_CONFIG.SNAPSHOT_COLLECTION);
      const q = query(
        snapshotsRef,
        where('userId', '==', userId),
        where('type', '==', 'follower_count'),
        orderBy('date', 'desc'),
        limit(days)
      );
      const snapshot = await getDocs(q);
      if (!snapshot.empty) {
        const growthData = snapshot.docs
          .map(d => d.data())
          .reverse()
          .map(s => ({
            date: s.date,
            // `_recordFollowerSnapshotIfDue` writes `value` only; a missing
            // field is unknown, not a measured 0.
            followers: typeof s.value === 'number' ? s.value : null,
            newFollowers: typeof s.delta === 'number' ? s.delta : null,
          }));
        return growthData;
      }

      // No snapshots yet means there is no measured growth to report — an
      // invented straight-line estimate (currentFollowers / days) would render
      // a fabricated trend. Return nothing until real snapshots exist;
      // `userService._recordFollowerSnapshotIfDue` writes them on follow/unfollow.
      return [];
    } catch (error) {
      logger.error('Get follower growth failed', { error: error.message, userId });
      // A failed read is not "no growth snapshots". Let the screen render unknown.
      throw error;
    }
  }

  /**
   * Record a daily follower-count snapshot (called by userService on
   * follow/unfollow changes). New export - no existing behavior removed.
   * @param {string} userId
   * @param {number} followerCount
   */
  async recordFollowerSnapshot(userId, followerCount) {
    if (!userId || typeof followerCount !== 'number') return;
    try {
      await this._ensureInitialized();
      const { doc, setDoc, serverTimestamp } = await import('firebase/firestore');
      const today = this._getDateString();
      const ref = doc(this.firestore, ANALYTICS_CONFIG.SNAPSHOT_COLLECTION, `${userId}_${today}`);
      await setDoc(ref, {
        userId,
        type: 'follower_count',
        date: today,
        value: followerCount,
        recordedAt: serverTimestamp(),
      }, { merge: true });
    } catch (error) {
      logger.warn('Record follower snapshot failed', { error: error.message, userId });
    }
  }

  /**
   * Get engagement trends
   * @param {string} userId - User ID
   * @param {number} days - Number of days
   * @returns {Array} Daily engagement data
   */
  async getEngagementTrends(userId, days = 30) {
    try {
      await this._ensureInitialized();
      
      const analytics = await this.getUserAnalytics(userId, `${days}d`);
      // Real per-day engagement from stored daily stats (no fabricated ratios).
      // A day whose metric was never recorded stays `null` (unknown), never a
      // measured-looking 0 — matching the convention used above for
      // `activeDays`.
      const asKnown = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      return analytics.dailyStats.map(stat => ({
        date: stat.date,
        engagement: asKnown(stat.engagement),
        likes: asKnown(stat.likes),
        comments: asKnown(stat.comments),
        shares: asKnown(stat.shares),
        views: asKnown(stat.views),
        reach: asKnown(stat.reach),
      }));
    } catch (error) {
      logger.error('Get engagement trends failed', { error: error.message, userId });
      // A failed read is not an empty trend. Let the caller render unavailable.
      throw error;
    }
  }

  /**
   * Get coin earning history
   * @param {string} userId - User ID
   * @param {number} limitCount - Maximum number of records
   * @returns {Array} Coin earning history
   */
  async getCoinEarningHistory(userId, limitCount = 50) {
    try {
      await this._ensureInitialized();
      
      // Client-side UX guard against history-scraping storms.
      const rl = rateLimiter.checkAndHit(`analytics:history:${userId}`, { max: ANALYTICS_CONFIG.RATE_LIMITS.HISTORY_READ_MAX, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Rate limit exceeded for analytics history'), { code: 5001, defaultMessage: 'Too many analytics requests. Please try again shortly.' });
      }

      // Audit analytics data access (GDPR/CCPA compliance).
      auditLogger.log('analytics.read', { userId, meta: { resource: 'coin_earning_history', limit: limitCount } });

      const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
      
      const transactionsRef = collection(this.firestore, 'coin_transactions');
      const q = query(
        transactionsRef,
        where('userId', '==', userId),
        where('type', '==', 'credit'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      );
      
      const snapshot = await getDocs(q);
      const results = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        createdAt: doc.data().createdAt?.toDate?.()?.toISOString(),
      }));
      // Cursor pagination support: nextCursor attached to the array (backward-compatible).
      results.nextCursor = snapshot.docs.length === limitCount ? snapshot.docs[snapshot.docs.length - 1].id : null;
      return results;
    } catch (error) {
      if (error?.errorCode) throw error;
      logger.error('Get coin earning history failed', { error: error.message, userId });
      // A failed read is not an empty ledger. Callers must render unknown.
      throw error;
    }
  }

  /**
   * Cursor-paginated coin earning history (new export - additive).
   * @param {string} userId
   * @param {Object} [options] { limit, cursor }
   * @returns {Promise<{items: Array, nextCursor: string|null, hasMore: boolean}>}
   */
  async getCoinEarningHistoryPage(userId, options = {}) {
    const { limit: limitCount = 50, cursor = null } = options;
    try {
      await this._ensureInitialized();

      const rl = rateLimiter.checkAndHit(`analytics:history:${userId}`, { max: ANALYTICS_CONFIG.RATE_LIMITS.HISTORY_READ_MAX, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Rate limit exceeded for analytics history'), { code: 5001, defaultMessage: 'Too many analytics requests. Please try again shortly.' });
      }

      auditLogger.log('analytics.read', { userId, meta: { resource: 'coin_earning_history', limit: limitCount, cursor } });

      const { collection, query, where, orderBy, limit, getDocs, startAfter, doc: fDoc, getDoc } = await import('firebase/firestore');
      const transactionsRef = collection(this.firestore, 'coin_transactions');
      let q = query(
        transactionsRef,
        where('userId', '==', userId),
        where('type', '==', 'credit'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      );
      if (cursor) {
        const cursorRef = fDoc(this.firestore, 'coin_transactions', cursor);
        const cursorSnap = await getDoc(cursorRef);
        if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
      }
      const snapshot = await getDocs(q);
      const items = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        createdAt: doc.data().createdAt?.toDate?.()?.toISOString(),
      }));
      const hasMore = snapshot.docs.length === limitCount;
      return { items, hasMore, nextCursor: hasMore ? snapshot.docs[snapshot.docs.length - 1].id : null };
    } catch (error) {
      if (error?.errorCode) throw error;
      logger.error('Get coin earning history page failed', { error: error.message, userId });
      // A failed page read must not look like the end of the ledger.
      throw error;
    }
  }

  /**
   * Get coin spending history
   * @param {string} userId - User ID
   * @param {number} limitCount - Maximum number of records
   * @returns {Array} Coin spending history
   */
  async getCoinSpendingHistory(userId, limitCount = 50) {
    try {
      await this._ensureInitialized();

      const rl = rateLimiter.checkAndHit(`analytics:history:${userId}`, { max: ANALYTICS_CONFIG.RATE_LIMITS.HISTORY_READ_MAX, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Rate limit exceeded for analytics history'), { code: 5001, defaultMessage: 'Too many analytics requests. Please try again shortly.' });
      }

      auditLogger.log('analytics.read', { userId, meta: { resource: 'coin_spending_history', limit: limitCount } });

      const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
      
      const transactionsRef = collection(this.firestore, 'coin_transactions');
      const q = query(
        transactionsRef,
        where('userId', '==', userId),
        where('type', '==', 'debit'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      );
      
      const snapshot = await getDocs(q);
      const results = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        createdAt: doc.data().createdAt?.toDate?.()?.toISOString(),
      }));
      results.nextCursor = snapshot.docs.length === limitCount ? snapshot.docs[snapshot.docs.length - 1].id : null;
      return results;
    } catch (error) {
      if (error?.errorCode) throw error;
      logger.error('Get coin spending history failed', { error: error.message, userId });
      // A failed read is not an empty spending ledger.
      throw error;
    }
  }

  /**
   * Cursor-paginated coin spending history (new export - additive).
   * @param {string} userId
   * @param {Object} [options] { limit, cursor }
   * @returns {Promise<{items: Array, nextCursor: string|null, hasMore: boolean}>}
   */
  async getCoinSpendingHistoryPage(userId, options = {}) {
    const { limit: limitCount = 50, cursor = null } = options;
    try {
      await this._ensureInitialized();

      const rl = rateLimiter.checkAndHit(`analytics:history:${userId}`, { max: ANALYTICS_CONFIG.RATE_LIMITS.HISTORY_READ_MAX, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Rate limit exceeded for analytics history'), { code: 5001, defaultMessage: 'Too many analytics requests. Please try again shortly.' });
      }

      auditLogger.log('analytics.read', { userId, meta: { resource: 'coin_spending_history', limit: limitCount, cursor } });

      const { collection, query, where, orderBy, limit, getDocs, startAfter, doc: fDoc, getDoc } = await import('firebase/firestore');
      const transactionsRef = collection(this.firestore, 'coin_transactions');
      let q = query(
        transactionsRef,
        where('userId', '==', userId),
        where('type', '==', 'debit'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      );
      if (cursor) {
        const cursorRef = fDoc(this.firestore, 'coin_transactions', cursor);
        const cursorSnap = await getDoc(cursorRef);
        if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
      }
      const snapshot = await getDocs(q);
      const items = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        createdAt: doc.data().createdAt?.toDate?.()?.toISOString(),
      }));
      const hasMore = snapshot.docs.length === limitCount;
      return { items, hasMore, nextCursor: hasMore ? snapshot.docs[snapshot.docs.length - 1].id : null };
    } catch (error) {
      if (error?.errorCode) throw error;
      logger.error('Get coin spending history page failed', { error: error.message, userId });
      // A failed page read must not look like the end of the ledger.
      throw error;
    }
  }

  clearExpiredCache() {
    const now = Date.now();
    for (const [key, entry] of cacheManager.getStore().entries()) {
      if (key.startsWith('analytics:') && entry.expiresAt && now > entry.expiresAt) {
        cacheManager.getStore().delete(key);
      }
    }
  }

  clearCache(userId = null) {
    if (userId) {
      this.cache.invalidatePattern(`analytics_${userId}_*`);
      cacheManager.invalidateUser(userId);
    } else {
      this.cache.clear();
    }
  }

  destroy() {
    if (this._cacheCleanupInterval) {
      clearInterval(this._cacheCleanupInterval);
    }
    
    for (const unsub of this.subscriptions.values()) {
      try { unsub(); } catch (e) {
        logger.warn('Analytics listener unsubscribe failed', { error: e?.message });
      }
    }
    this.subscriptions.clear();
    
    this.cache.clear();
    this.initialized = false;
    this.firestore = null;
    
    // Analytics service destroyed
  }
}

let serviceInstance = null;

export function getAnalyticsService() {
  if (!serviceInstance) {
    serviceInstance = new UltimateAnalyticsService();
  }
  return serviceInstance;
}

// Named exports for convenience
export const getUserAnalytics = (userId, timeframe) => 
  getAnalyticsService().getUserAnalytics(userId, timeframe);

export const trackProfileView = (viewerId, profileOwnerId) => 
  getAnalyticsService().trackProfileView(viewerId, profileOwnerId);

export const getProfileViewers = (userId, options) =>
  getAnalyticsService().getProfileViewers(userId, options);

export const getCreatorRanking = (userId) => 
  getAnalyticsService().getCreatorRanking(userId);

export const getAudienceDemographics = (userId) => 
  getAnalyticsService().getAudienceDemographics(userId);

export const getFollowerGrowth = (userId, days) => 
  getAnalyticsService().getFollowerGrowth(userId, days);

export const getEngagementTrends = (userId, days) => 
  getAnalyticsService().getEngagementTrends(userId, days);

export const getCoinEarningHistory = (userId, limitCount) => 
  getAnalyticsService().getCoinEarningHistory(userId, limitCount);

export const getCoinSpendingHistory = (userId, limitCount) => 
  getAnalyticsService().getCoinSpendingHistory(userId, limitCount);

export const getCoinEarningHistoryPage = (userId, options) =>
  getAnalyticsService().getCoinEarningHistoryPage(userId, options);

export const getCoinSpendingHistoryPage = (userId, options) =>
  getAnalyticsService().getCoinSpendingHistoryPage(userId, options);

export const recordFollowerSnapshot = (userId, followerCount) =>
  getAnalyticsService().recordFollowerSnapshot(userId, followerCount);

export const clearAnalyticsCache = (userId) => 
  getAnalyticsService().clearCache(userId);

const analyticsService = new Proxy(getAnalyticsService, {
  get(target, prop) {
    if (prop in target) return target[prop];
    const instance = target();
    const value = instance[prop];
    if (typeof value === 'function') {
      return value.bind(instance);
    }
    return value;
  }
});

export default analyticsService;

// Stable, module-level handler for the PostCard sub-cards' `onAnalytics(event,
// data)` prop. A module-level function keeps the prop identity stable across
// renders (the sub-cards memoise on it), so passing it does not defeat their
// `React.memo`.
export const trackAnalyticsEvent = (event, data) => {
  if (event === 'batch') return analyticsService.trackAnalyticsBatch(data?.events);
  return analyticsService.trackAnalyticsEvent(event, data);
};
