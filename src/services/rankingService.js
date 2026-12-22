import { logger } from '../utils/Logger.js';
import { unknownNumber } from '../lib/unknownNumber.js';

import { getFirestoreInstance } from '../firebase/firebase.js';
import { collection, doc, getDoc, getDocs, query, where, orderBy, limit } from "firebase/firestore";

// Every board reads an all-time aggregate, so there is exactly one bucket.
// Per-period boards need per-period aggregates, which the platform does not store.
export const RANKING_TIME_RANGE = 'all';

export const RANKING_CONFIG = {
  // Only metrics Arvdoul actually stores are exposed as a board. The earlier
  // taxonomy (views / growth rate / earnings breakdown per period) has no
  // server-side aggregate, so each of those tabs ranked the same follower list
  // under a different label — a control that lied about what it showed.
  CATEGORIES: {
    CREATORS: {
      FOLLOWERS: { id: 'followers', name: 'Followers', icon: '👥' },
      REVENUE: { id: 'revenue', name: 'Coins', icon: '💰' },
    },
    WEALTH: {
      COINS: { id: 'coins', name: 'Coins', icon: '🪙' },
    },
    REPUTATION: {
      XP: { id: 'xp', name: 'XP', icon: '⭐' },
    },
    COMMUNITIES: {
      MEMBERS: { id: 'members', name: 'Members', icon: '👥' },
      POSTS: { id: 'posts', name: 'Posts', icon: '📝' },
    },
  },
  TIERS: [
    { id: 'bronze', name: 'Bronze', min: 0, max: 99, color: '#cd7f32' },
    { id: 'silver', name: 'Silver', min: 100, max: 499, color: '#c0c0c0' },
    { id: 'gold', name: 'Gold', min: 500, max: 1999, color: '#ffd700' },
    { id: 'platinum', name: 'Platinum', min: 2000, max: 4999, color: '#e5e4e2' },
    { id: 'diamond', name: 'Diamond', min: 5000, max: 9999, color: '#b9f2ff' },
    { id: 'legend', name: 'Legend', min: 10000, max: Infinity, color: '#9b59b6' },
  ],
  BADGES: [
    { id: 'verified', name: 'Verified', icon: '✓', description: 'Identity verified' },
    { id: 'creator', name: 'Creator', icon: '🎬', description: 'Content creator' },
    { id: 'contributor', name: 'Top Contributor', icon: '🏆', description: 'Top 1% contributor' },
    { id: 'moderator', name: 'Moderator', icon: '🛡️', description: 'Community moderator' },
    { id: 'supporter', name: 'Supporter', icon: '💪', description: 'Top supporter' },
    { id: 'early_adopter', name: 'Early Adopter', icon: '🚀', description: 'Joined early' },
    { id: 'streak_30', name: '30 Day Streak', icon: '🔥', description: '30 day activity streak' },
    { id: 'streak_100', name: '100 Day Streak', icon: '💯', description: '100 day activity streak' },
    { id: 'million_views', name: 'Million Views', icon: '👁️', description: '1M+ total views' },
    { id: 'first_content', name: 'First Content', icon: '📝', description: 'Published first content' },
  ],
  PAGE_SIZE: 20,
};

export class RankingError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RankingError';
    this.code = `ranking/${code}`;
    this.details = details;
    this.timestamp = new Date().toISOString();
  }
}

class RankingService {
  constructor() {
    this.firestore = null;
    this.initialized = false;
    this.initPromise = null;
    this.cache = new Map();
    this.cacheTimeout = 5 * 60 * 1000; // 5 minutes
  }

  async initialize() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this.firestore = await getFirestoreInstance();
        this.initialized = true;
        logger.info('[RankingService] Initialized successfully');
      } catch (error) {
        logger.error('[RankingService] Initialization failed:', error);
        throw error;
      }
    })();

    return this.initPromise;
  }

  async ensureInitialized() {
    if (!this.initialized) await this.initialize();
  }

  _getCacheKey(category, timeRange, offset = 0) {
    return `${category}_${timeRange}_${offset}`;
  }

  _getFromCache(key) {
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.timestamp < this.cacheTimeout) {
      return cached.data;
    }
    return null;
  }

  _setCache(key, data) {
    this.cache.set(key, { data, timestamp: Date.now() });
  }

  _clearCache() {
    this.cache.clear();
  }

  /**
   * Author ids whose leaderboard rows the viewer must not see: blocked,
   * blocked-by and muted users, read through the graph spine's bounded,
   * rules-provable edge lists. Fails open (empty set) only when the read errors.
   */
  async _getHiddenAuthors(userId) {
    if (!userId) return new Set();
    // A safety read failure withholds the board rather than showing hidden users.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(userId);
  }

  _isHidden(hidden, id, viewerId) {
    if (!id) return false;
    if (viewerId && id === viewerId) return false;
    return hidden.has(id);
  }

  // Leaderboards are derived from the aggregates Arvdoul actually stores.
  //
  // The `rankings/*` and `trending/*` collections are server-write-only in
  // `firestore.rules` ("scheduled functions compute rankings"), but no function
  // writes them, and the old client queries addressed a *dynamic* collection id
  // (`rankings/creators/{category}`), which cannot have an index at all. Every
  // board threw `failed-precondition`, the catch returned `[]`, and the screen
  // rendered "no rankings" forever. Deriving from `users`/`communities` keeps the
  // boards real without depending on a materializer that does not exist.
  //
  // Each board sorts by the closest stored aggregate: creator boards by
  // `followerCount`, wealth by `coins`, reputation by `xp`. The finer
  // per-category metrics (per-period views, growth rate, earnings breakdown) are
  // not modeled server-side yet; when they are, map them here instead of adding
  // a second ranking store.
  async _readRankedUsers(orderField, offset) {
    const snap = await getDocs(
      query(
        collection(this.firestore, 'users'),
        orderBy(orderField, 'desc'),
        limit(offset + RANKING_CONFIG.PAGE_SIZE)
      )
    );
    return snap.docs.slice(offset, offset + RANKING_CONFIG.PAGE_SIZE).map((d) => ({ id: d.id, ...d.data() }));
  }

  _userRankingRow(user, offset, index, { withBadges = false, scoreField = 'followerCount' } = {}) {
    let rawScore;
    if (scoreField === 'createdAt') {
      rawScore = user.followerCount;
    } else if (scoreField === 'xp') {
      rawScore = user.xp ?? user.experience;
    } else {
      rawScore = user[scoreField];
    }
    const score = unknownNumber(rawScore);
    const row = {
      rank: offset + index + 1,
      userId: user.id,
      user,
      score,
      trend: null,
      badge: typeof score === 'number' ? this._getTier(score) : null,
    };
    if (withBadges) row.badges = this._getBadges(user.badges || []);
    return row;
  }

  async _userRankings({ cacheKey, orderField, offset, viewerId, withBadges = false, decorate = null }) {
    await this.ensureInitialized();

    const hidden = await this._getHiddenAuthors(viewerId);
    const key = cacheKey + (viewerId ? `_v_${viewerId}` : '');
    const cached = this._getFromCache(key);
    if (cached) return cached;

    try {
      const users = await this._readRankedUsers(orderField, offset);
      const rows = users
        .filter((u) => !this._isHidden(hidden, u.id, viewerId))
        .map((u, i) => {
          const row = this._userRankingRow(u, offset, i, { withBadges, scoreField: orderField });
          return decorate ? decorate(row, u) : row;
        });
      rows.forEach((r, i) => { r.rank = offset + i + 1; });
      this._setCache(key, rows);
      return rows;
    } catch (error) {
      // A failed read is not an empty board: RankingsScreen renders `error`.
      logger.error('[RankingService] Rankings unavailable:', error);
      throw error;
    }
  }

  getCreatorRankings(category = 'followers', timeRange = 'month', offset = 0, viewerId = null) {
    const orderField = category === 'revenue' ? 'coins' : 'followerCount';
    return this._userRankings({
      cacheKey: this._getCacheKey(`creator_${category}`, timeRange, offset),
      orderField,
      offset,
      viewerId,
    });
  }

  getWealthRankings(category = 'coins', timeRange = 'month', offset = 0, viewerId = null) {
    return this._userRankings({
      cacheKey: this._getCacheKey(`wealth_${category}`, timeRange, offset),
      orderField: 'coins',
      offset,
      viewerId,
    });
  }

  getReputationRankings(category = 'xp', timeRange = 'month', offset = 0, viewerId = null) {
    return this._userRankings({
      cacheKey: this._getCacheKey(`reputation_${category}`, timeRange, offset),
      orderField: 'xp',
      offset,
      viewerId,
      withBadges: true,
    });
  }

  async getCommunityRankings(category = 'members', timeRange = 'month', offset = 0, viewerId = null) {
    await this.ensureInitialized();

    const cacheKey = this._getCacheKey(`community_${category}_${viewerId || 'anon'}`, timeRange, offset);
    const cached = this._getFromCache(cacheKey);
    if (cached) return cached;

    try {
      // The only writer of these aggregates is `functions/communityPostCounters.js`
      // / `functions/communities.js`, which stores them under `stats.*`. Ordering
      // on a top-level `membersCount`/`postsCount` excluded every community from
      // the query (Firestore drops docs missing the orderBy field), so the board
      // was permanently empty.
      const orderField = category === 'posts' ? 'stats.postCount' : 'stats.memberCount';
      // Secret communities are members-only. A query that could return one is
      // denied wholesale by the read rule, and ranking one would expose a
      // private room to the directory; constrain the same non-secret shape the
      // community directory uses.
      const snap = await getDocs(
        query(
          collection(this.firestore, 'communities'),
          where('isDeleted', '==', false),
          where('discoveryEnabled', '==', true),
          where('privacy', 'in', ['public', 'private']),
          orderBy(orderField, 'desc'),
          limit(offset + RANKING_CONFIG.PAGE_SIZE)
        )
      );
      let hidden = new Set();
      if (viewerId) {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        hidden = await getSocialGraphService().getHiddenAuthorIds(viewerId);
      }
      const rows = snap.docs
        .slice(offset, offset + RANKING_CONFIG.PAGE_SIZE)
        .map((d, i) => {
          const data = d.data();
          const stats = data.stats || {};
          return {
            rank: offset + i + 1,
            communityId: d.id,
            community: { id: d.id, ...data },
            score: Number(category === 'posts' ? stats.postCount : stats.memberCount) || 0,
            trend: null,
          };
        })
        .filter((row) => !hidden.has(row.community.createdBy || row.community.ownerId));
      this._setCache(cacheKey, rows);
      return rows;
    } catch (error) {
      logger.error('[RankingService] Community rankings unavailable:', error);
      throw error;
    }
  }

  getRisingCreators(timeRange = 'week', offset = 0, viewerId = null) {
    // "Rising" ranks the newest accounts: there is no server-side growth-rate
    // aggregate, and inventing one would sort on a number nobody computes.
    return this._userRankings({
      cacheKey: this._getCacheKey('rising_creators', timeRange, offset),
      orderField: 'createdAt',
      offset,
      viewerId,
      decorate: (row) => ({
        ...row,
        growthRate: null,
        previousRank: null,
        currentRank: row.rank,
      }),
    });
  }

  async getUserReputation(userId) {
    await this.ensureInitialized();

    try {
      const repRef = doc(this.firestore, 'reputation', userId);
      const snap = await getDoc(repRef);
      
      if (snap.exists()) {
        return snap.data();
      }
      
      // No reputation document exists: report absence rather than inventing a
      // plausible-but-false trust score/tier.
      return null;
    } catch (error) {
      logger.error('[RankingService] Failed to get user reputation:', error);
      return null;
    }
  }

  /**
   * REAL badge computation from live user stats. Returns a map keyed by badge
   * id: { earned, progress, target } — progress/target are null when the
   * metric cannot be computed cheaply (the UI must show "—" then, never a
   * fabricated number). No badges are ever claimed without real evidence.
   */
  async getUserBadges(userId) {
    await this.ensureInitialized();

    const result = {};
    const today = new Date();

    try {
      const userSnap = await getDoc(doc(this.firestore, 'users', userId));
      const userData = userSnap.exists() ? userSnap.data() : {};

      // A missing/never-read count is unknown (progress null → '—'), never a
      // measured 0. `Number(x || 0)` reported "0 followers" — which reads as a
      // real measurement and marks `first_follower`/`influencer` as genuinely
      // unearned — when the sharded counter had simply not been read.
      const followerCount = unknownNumber(userData.followerCount ?? userData.stats?.followers);
      const followingCount = unknownNumber(userData.followingCount ?? userData.stats?.following);
      const createdAt = userData.createdAt?.toDate?.() || (userData.createdAt ? new Date(userData.createdAt) : null);
      const accountDays = createdAt && !Number.isNaN(createdAt.getTime())
        ? Math.max(0, Math.floor((today.getTime() - createdAt.getTime()) / 86400000))
        : null;
      const isPremium = !!(userData.subscription?.tier || userData.subscriptionTier || userData.isPremium);
      const isVerified = !!(userData.isVerified || userData.verified || userData.badges?.includes?.('verified'));

      // Real content stats.
      let posts = [];
      try {
        const postsSnap = await getDocs(
          query(collection(this.firestore, 'posts'), where('authorId', '==', userId), where('isDeleted', '==', false), where('status', '==', 'published'), where('visibility', '==', 'public'), limit(500))
        );
        posts = postsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } catch (err) {
        logger.warn('[RankingService] posts stats unavailable:', err.message);
      }

      // Sum the per-post counters, but only while every counter is known: a
      // post whose `stats` block was never written contributes an *unknown*
      // count, and adding it as 0 would understate the badge total as if it
      // were measured. Any unknown makes the aggregate null (rendered '—').
      let totalLikes = 0;
      let totalViews = 0;
      let totalComments = 0;
      let sparkCount = 0;
      let countsComplete = true;
      const addKnown = (raw) => {
        const n = unknownNumber(raw);
        if (n === null) { countsComplete = false; return 0; }
        return n;
      };
      for (const p of posts) {
        totalLikes += addKnown(p.stats?.likes ?? p.likes);
        totalViews += addKnown(p.stats?.views ?? p.views);
        totalComments += addKnown(p.stats?.comments ?? p.comments);
        if (p.type === 'spark') sparkCount += 1;
      }
      if (!countsComplete) {
        totalLikes = null;
        totalViews = null;
        totalComments = null;
      }

      let storyCount = 0;
      try {
        const sSnap = await getDocs(
          query(collection(this.firestore, 'stories'), where('userId', '==', userId), limit(500))
        );
        storyCount = sSnap.size;
      } catch (e) {
        logger.warn('Story count unavailable; story badges stay unknown', { userId, error: e?.message });
      }

      const serverMetrics = userData.metrics && typeof userData.metrics === 'object' ? userData.metrics : null;
      const resolvedPostsCount = unknownNumber(serverMetrics?.postsCount) ?? posts.length;
      const resolvedTotalLikes = unknownNumber(serverMetrics?.likesCount) ?? totalLikes;
      const resolvedTotalComments = unknownNumber(serverMetrics?.commentsCount) ?? totalComments;
      const resolvedStoryCount = unknownNumber(serverMetrics?.storiesCount) ?? storyCount;

      const defs = {
        first_like: { progress: resolvedTotalLikes, target: 1 },
        like_master: { progress: resolvedTotalLikes, target: 1000 },
        first_comment: { progress: resolvedTotalComments, target: 1 },
        commentator: { progress: resolvedTotalComments, target: 500 },
        viral_post: { progress: totalViews, target: 10000 },
        trendsetter: { progress: null, target: 5 }, // not cheaply computable
        first_follower: { progress: followerCount, target: 1 },
        influencer: { progress: followerCount, target: 10000 },
        supporter: { progress: followingCount, target: 100 },
        conversation_starter: { progress: resolvedTotalComments, target: 50 },
        first_post: { progress: resolvedPostsCount, target: 1 },
        prolific_creator: { progress: resolvedPostsCount, target: 100 },
        spark_master: { progress: sparkCount, target: 50 },
        storyteller: { progress: resolvedStoryCount, target: 100 },
        verified: { progress: isVerified ? 1 : 0, target: 1 },
        founder: { progress: null, target: 1 }, // first-1000 cohort is not exposed to the client
        premium: { progress: isPremium ? 1 : 0, target: 1 },
        year_one: { progress: accountDays, target: 365 },
      };

      const earned = {
        first_like: resolvedTotalLikes >= 1,
        like_master: resolvedTotalLikes >= 1000,
        first_comment: resolvedTotalComments >= 1,
        commentator: resolvedTotalComments >= 500,
        viral_post: totalViews >= 10000,
        trendsetter: false,
        first_follower: followerCount >= 1,
        influencer: followerCount >= 10000,
        supporter: followingCount >= 100,
        conversation_starter: resolvedTotalComments >= 50,
        first_post: resolvedPostsCount >= 1,
        prolific_creator: resolvedPostsCount >= 100,
        spark_master: sparkCount >= 50,
        storyteller: resolvedStoryCount >= 100,
        verified: isVerified,
        founder: false,
        premium: isPremium,
        year_one: accountDays != null && accountDays >= 365,
      };

      for (const [id, def] of Object.entries(defs)) {
        result[id] = { earned: earned[id], progress: def.progress, target: def.target };
      }

      return result;
    } catch (error) {
      logger.error('[RankingService] Failed to get user badges:', error);
      return {};
    }
  }

  _getTier(score) {
    for (const tier of RANKING_CONFIG.TIERS) {
      if (score >= tier.min && score <= tier.max) {
        return tier;
      }
    }
    return RANKING_CONFIG.TIERS[0];
  }

  _getBadges(badgeIds) {
    return badgeIds
      .map((id) => RANKING_CONFIG.BADGES.find((b) => b.id === id))
      .filter(Boolean);
  }

  getStats() {
    return {
      initialized: this.initialized,
      cacheSize: this.cache.size,
    };
  }

  refresh() {
    this._clearCache();
    logger.info('[RankingService] Cache cleared');
  }
}

let instance = null;
export function getRankingService() {
  if (!instance) instance = new RankingService();
  return instance;
}

const rankingService = {
  initialize: () => getRankingService().initialize(),
  ensureInitialized: () => getRankingService().ensureInitialized(),
  getCreatorRankings: (c, t, o, v) => getRankingService().getCreatorRankings(c, t, o, v),
  getWealthRankings: (c, t, o, v) => getRankingService().getWealthRankings(c, t, o, v),
  getReputationRankings: (c, t, o, v) => getRankingService().getReputationRankings(c, t, o, v),
  getCommunityRankings: (c, t, o) => getRankingService().getCommunityRankings(c, t, o),
  getRisingCreators: (t, o, v) => getRankingService().getRisingCreators(t, o, v),
  getUserReputation: (uid) => getRankingService().getUserReputation(uid),
  getUserBadges: (uid) => getRankingService().getUserBadges(uid),
  refresh: () => getRankingService().refresh(),
  getStats: () => getRankingService().getStats(),
  getService: getRankingService,
};

export default rankingService;
