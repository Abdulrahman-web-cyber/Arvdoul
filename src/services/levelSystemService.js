import { logIgnored } from '../utils/logIgnored.js';
// src/services/levelSystemService.js

import { logger } from '../utils/Logger.js';
import {
  LEVELS,
  RANK_TITLES,
  CITIZEN_TIERS,
  LEVEL_PERKS,
  XP_RULES,
  LEVEL_GATES,
  ROYAL_ELIGIBILITY,
  PASSPORT_STAMP_GATES,
  getRankTitle,
  getPerksForLevel,
  getLevelInfo,
  getLifetimeRewards,
  getLevelUpReward,
  getCitizenTier,
  getCreatorCapabilities,
  meetsLevelGate,
  getRoyalEligibility,
  getIdentityBadge,
  getLevelBandColor,
  ACHIEVEMENTS_CATALOG,
  TITLES_CATALOG,
  REPUTATION_BANDS,
  INFLUENCE_BANDS,
  CONTRIBUTION_BANDS,
  CREATOR_TIERS,
  TRANSACTION_STATES,
  getReputationBand,
  getInfluenceBand,
  getContributionBand,
  getPrestigeInfo,
  COINS_PER_DOLLAR,
  MIN_WITHDRAWAL_COINS,
  NEW_USER_DEFAULTS,
  AD_REWARD_COINS,
  BOOST_DAILY_RATE_COINS,
  coinsToUsd,
  formatCoinsAsUsd,
} from '../shared/levelConfig.cjs';

// The curve, reward tables, XP rules and gating thresholds live in ONE place:
// src/shared/levelConfig.cjs, which is also required by functions/levelSystem.js.
// Re-export them so existing imports (`from '../services/levelSystemService'`)
// keep working without a second copy drifting out of sync.
export {
  LEVELS,
  RANK_TITLES,
  CITIZEN_TIERS,
  LEVEL_PERKS,
  XP_RULES,
  LEVEL_GATES,
  ROYAL_ELIGIBILITY,
  PASSPORT_STAMP_GATES,
  ACHIEVEMENTS_CATALOG,
  TITLES_CATALOG,
  REPUTATION_BANDS,
  INFLUENCE_BANDS,
  CONTRIBUTION_BANDS,
  CREATOR_TIERS,
  TRANSACTION_STATES,
  getRankTitle,
  getPerksForLevel,
  getLevelInfo,
  getLifetimeRewards,
  getLevelUpReward,
  getCitizenTier,
  getCreatorCapabilities,
  meetsLevelGate,
  getRoyalEligibility,
  getIdentityBadge,
  getLevelBandColor,
  getReputationBand,
  getInfluenceBand,
  getContributionBand,
  getPrestigeInfo,
  COINS_PER_DOLLAR,
  MIN_WITHDRAWAL_COINS,
  NEW_USER_DEFAULTS,
  AD_REWARD_COINS,
  BOOST_DAILY_RATE_COINS,
  coinsToUsd,
  formatCoinsAsUsd,
};

class LevelSystemService {
  constructor() {
    this._cache = new Map(); // userId -> levelInfo (short TTL, invalidated on award)
  }

  _cacheKey(userId) {
    return `level_${userId}`;
  }

  /** Read-only level info (cached 60s). Pure math; never throws. */
  async getLevelInfo(userId, options = {}) {
    if (!userId) return { ...getLevelInfo(0), experience: 0 };
    const cached = !options?.force ? this._cache.get(this._cacheKey(userId)) : null;
    if (cached && Date.now() - cached.at < 60_000) return cached.info;

    try {
      const { getFirestoreInstance } = await import('../firebase/firebase.js');
      const fstore = await import('firebase/firestore');
      const db = await getFirestoreInstance();
      const snap = await fstore.getDoc(fstore.doc(db, 'users', userId));
      const data = snap.exists() ? (snap.data() || {}) : {};
      const experience = Number(data.experience ?? data.xp) || 0;
      const computed = getLevelInfo(experience);
      const storedLevel = Number(data.level);
      const level = Number.isFinite(storedLevel) && storedLevel > computed.level ? storedLevel : computed.level;
      const rankTitle = getRankTitle(level);
      const info = {
        ...computed,
        level,
        title: rankTitle,
        rankTitle,
        experience,
        activeStreak: data.activeStreak ?? null,
        activeDaysCount: data.activeDaysCount ?? data.activeDays ?? null,
      };
      this._cache.set(this._cacheKey(userId), { info, at: Date.now() });
      return info;
    } catch (err) {
      logger.warn('[LevelSystem] Level info unavailable', { error: err.message });
      // A missing read is not Level 1. Consumers render an unavailable state
      // instead of a fabricated standing.
      return {
        level: null,
        title: null,
        rankTitle: null,
        experience: null,
        currentLevelXp: null,
        nextLevelXp: null,
        xpIntoLevel: null,
        xpToNext: null,
        progress: null,
        isMaxLevel: false,
        activeStreak: null,
        activeDaysCount: null,
        unavailable: true,
      };
    }
  }

  /**
   * Awards XP for an action and processes level-ups atomically.
   *
   * Prefers the server-authoritative Cloud Function
   * (`functions/levelSystem.js awardExperience`) so XP cannot be farmed by
   * tampering with client code. There is no local fallback: if the function is
   * unreachable the award fails and the caller retries later.
   *
   * @param {Object} opts
   * @param {string} opts.userId
   * @param {keyof XP_RULES} opts.action
   * @param {number} [opts.count=1]
   * @param {string} [opts.source] - entity id (post/comment/etc) for idempotency
   * @returns {Promise<{success: boolean, xpAwarded: number, leveledUp: boolean,
   *                   newLevel: number, coinReward: number, info: Object}>}
   */
  async awardExperience({ userId, action, count = 1, source = null }) {
    const rule = XP_RULES[action];
    if (!rule) {
      throw new Error(`LEVEL_UNKNOWN_ACTION: "${action}" is not a registered XP action`);
    }
    if (!userId) throw new Error('LEVEL_NO_USER: userId is required');

    // Server-authoritative path first (best-effort, never blocks the caller).
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      try {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        // `userId` is forwarded so the server can resolve a *received* action
        // (like/follow) to the real recipient; the server re-verifies the
        // relationship and ignores this hint for self-credit actions.
        const data = await callFunction(FUNCTIONS.AWARD_EXPERIENCE, { action, count, source, userId });
        if (data && data.success) {
          this._cache.delete(this._cacheKey(userId));
          import('./achievementService.js')
            .then((m) => m?.achievementService?.invalidate?.(userId))
            .catch(logIgnored('src/services/levelSystemService.js:154'));
          if (data.leveledUp) {
            logger.info('[LevelSystem] Level up (server)!', {
              userId,
              newLevel: data.newLevel,
              coinReward: data.coinReward,
            });
          }
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('arvdoul:xp_updated', {
              detail: {
                userId,
                action,
                xpAwarded: data.xpAwarded || 0,
                experience: data.experience ?? null,
                newLevel: data.newLevel,
                leveledUp: Boolean(data.leveledUp),
                coinReward: data.coinReward || 0,
                ...(data.standing || {}),
              },
            }));
            if (data.leveledUp) {
              window.dispatchEvent(new CustomEvent('arvdoul:level_up', {
                detail: {
                  userId,
                  newLevel: data.newLevel,
                  experience: data.experience ?? null,
                  // coinReward is carried once, on xp_updated. Repeating it here
                  // made every listener credit the same level-up twice.
                },
              }));
            }
          }
          return data;
        }
      } catch (err) {
        logger.warn('[LevelSystem] Server award unavailable:', { error: err.message });
      }
    }

    // No client-side fallback. XP, level and coin balances are
    // server-authoritative: a client transaction could be forged or replayed,
    // so if the callable is unreachable the award is refused rather than
    // applied locally. Callers surface this as a retryable error.
    throw new Error(
      'LEVEL_SERVER_UNAVAILABLE: XP awards require the awardExperience Cloud Function.'
    );
  }

  /** Invalidates the cached level for a user. */
  invalidate(userId) {
    this._cache.delete(this._cacheKey(userId));
  }

  /**
   * Records today's activity and advances the streak. Delegates entirely to the
   * `recordActiveDay` Cloud Function: the streak counters and the
   * active_days_ledger audit entry are server-authoritative, so there is no
   * client-side path that can fabricate an active day.
   *
   * @param {Object} opts
   * @param {string} opts.userId
   * @returns {Promise<{success: boolean, activeStreak: number, activeDaysCount: number, alreadyRecordedToday: boolean}>}
   */
  async recordActiveDay({ userId }) {
    if (!userId) return { success: false, error: 'User ID required' };

    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      try {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        const data = await callFunction(FUNCTIONS.RECORD_ACTIVE_DAY, { userId });
        if (data?.success) {
          this._cache.delete(this._cacheKey(userId));
          import('./achievementService.js')
            .then((m) => m?.achievementService?.invalidate?.(userId))
            .catch(logIgnored('src/services/levelSystemService.js:225'));
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('arvdoul:xp_updated', {
              detail: {
                userId,
                action: 'daily_login',
                activeStreak: data.activeStreak,
                activeDaysCount: data.activeDaysCount,
                lastActiveDay: data.lastActiveDay,
                xpAwarded: data.xpAwarded || 0,
                experience: data.experience ?? null,
                newLevel: data.newLevel ?? null,
                leveledUp: Boolean(data.leveledUp),
                coinReward: data.coinReward || 0,
                ...(data.standing || {}),
              },
            }));
            if (data.leveledUp) {
              window.dispatchEvent(new CustomEvent('arvdoul:level_up', {
                detail: {
                  userId,
                  newLevel: data.newLevel,
                  experience: data.experience ?? null,
                  // coinReward is carried once, on xp_updated. Repeating it here
                  // made every listener credit the same level-up twice.
                },
              }));
            }
          }
          return data;
        }
      } catch (err) {
        logger.warn('[LevelSystem] recordActiveDay callable failed:', { error: err.message });
      }
    }

    // Active-day and streak counters are server-authoritative; the callable
    // above is the only permitted writer.
    throw new Error(
      'LEVEL_SERVER_UNAVAILABLE: active-day recording requires the recordActiveDay Cloud Function.'
    );
  }
}

export const levelSystemService = new LevelSystemService();
export default levelSystemService;
