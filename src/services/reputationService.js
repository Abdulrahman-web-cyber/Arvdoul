// src/services/reputationService.js
//
// Measures genuine trust, impact, and ecosystem value. Zero Pay-to-Legitimacy.

import {
  getReputationBand,
  getInfluenceBand,
  getContributionBand,
  REPUTATION_BANDS,
  INFLUENCE_BANDS,
  CONTRIBUTION_BANDS,
} from './levelSystemService.js';
import { readStandingScore } from './profileReadModel.js';
import { getUserService } from './userService.js';
import { logger } from '../utils/Logger.js';

class ReputationService {
  constructor() {
    this._cache = new Map();
    this.TTL_MS = 60_000;
  }

  /**
   * Evaluates user profile attributes and calculates unified standing breakdown.
   * Safe public representation with zero exposure of internal anti-abuse heuristics.
   *
   * Every dimension is derived from a stored, server-authoritative field. When a
   * dimension is absent the service reports it as unavailable (`null` score,
   * `available: false`) instead of inventing a plausible-but-false baseline.
   */
  async getReputationProfile(userId, fallbackData = null, viewerId = null) {
    if (!userId) return this._getUnavailableProfile();
    const cacheKey = `${viewerId || 'anon'}:${userId}`;

    const cached = this._cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < this.TTL_MS) {
      return cached.profile;
    }

    try {
      let data = fallbackData;
      if (!data) {
        // Route through the canonical profile read (one graph + privacy
        // decision) instead of a second direct `users/{uid}` read.
        data = (await getUserService().getUserProfile(userId, viewerId).catch(() => null)) || {};
      }

      const repScore = readStandingScore(data.reputationScore, data.reputation);
      const infScore = readStandingScore(data.influenceScore, data.influence);
      const conScore = readStandingScore(data.contributionScore, data.contribution);

      const dimension = (score, bandFn, bands) => {
        if (score === null) {
          return { score: null, band: null, color: null, description: null, available: false };
        }
        const band = bandFn(score);
        const bandIndex = bands.findIndex((entry) => entry.label === band.label);
        const nextBand = bandIndex > 0 ? bands[bandIndex - 1] : null;
        return {
          score,
          band: band.label,
          color: band.color,
          description: band.description || null,
          min: band.minScore,
          max: nextBand ? nextBand.minScore - 1 : 100,
          nextBand: nextBand ? nextBand.label : 'Maximum Trust',
          available: true,
        };
      };

      const reputation = dimension(repScore, getReputationBand, REPUTATION_BANDS);
      const influence = dimension(infScore, getInfluenceBand, INFLUENCE_BANDS);
      const contribution = dimension(conScore, getContributionBand, CONTRIBUTION_BANDS);

      // Trust factors (audit items safe for display). Only positive, evidence-backed
      // signals; never a synthetic "Good Standing" placeholder.
      const trustFactors = [];
      if (data.isVerified) {
        trustFactors.push({ id: 'verified', label: 'Identity Verified', icon: 'ShieldCheck', positive: true });
      }
      if ((data.activeDaysCount || 0) >= 7) {
        trustFactors.push({ id: 'active', label: 'Consistent Citizen', icon: 'Flame', positive: true });
      }
      if (data.policyStanding === 'good') {
        trustFactors.push({ id: 'standing', label: 'Good Policy Standing', icon: 'CheckCircle', positive: true });
      }
      const commentsCount = Number(data.metrics?.commentsCount ?? data.commentsCount) || 0;
      const postsCount = Number(data.metrics?.postsCount ?? data.postsCount ?? data.postCount) || 0;
      if (commentsCount >= 10 || postsCount >= 5) {
        trustFactors.push({ id: 'community', label: 'Constructive Participation', icon: 'Users', positive: true });
      }
      if (data.isCreator) {
        trustFactors.push({ id: 'creator', label: 'Accredited Creator', icon: 'Award', positive: true });
      }

      const profile = {
        userId,
        available: reputation.available || influence.available || contribution.available,
        reputation,
        influence,
        contribution,
        trustFactors,
        activeDaysCount: Number(data.activeDaysCount) || null,
        activeStreak: Number(data.activeStreak) || null,
        level: Number(data.level) || null,
      };

      this._cache.set(cacheKey, { profile, timestamp: Date.now() });
      return profile;
    } catch (err) {
      logger.warn('[ReputationService] Failed to load reputation profile:', { userId, error: err.message });
      return this._getUnavailableProfile();
    }
  }

  _getUnavailableProfile() {
    const unavailable = { score: null, band: null, color: null, description: null, available: false };
    return {
      available: false,
      reputation: unavailable,
      influence: unavailable,
      contribution: unavailable,
      trustFactors: [],
      activeDaysCount: null,
      activeStreak: null,
      level: null,
    };
  }

  invalidate(userId) {
    if (!userId) return;
    for (const key of this._cache.keys()) {
      if (key.endsWith(`:${userId}`)) this._cache.delete(key);
    }
  }
}

export const reputationService = new ReputationService();
export default reputationService;
