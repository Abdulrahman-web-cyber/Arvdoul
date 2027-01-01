/**
 * Zustand store with Immer for analytics state management.
 * Manages user analytics data, timeframes, and dashboard metrics.
 * 
 * Features:
 * - User analytics loading
 * - Timeframe selection
 * - Daily stats and trends
 * - Demographics and ranking
 * 
 * @author ARVDOUL Engineering Team
 * @version 1.0.0
 */

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { logger } from '../utils/Logger.js';
import { readWarmAnalytics, writeWarmAnalytics } from '../utils/localContentCache.js';

const initialState = {
  // Analytics data
  analytics: null,
  analyticsUserId: null,
  analyticsTimeframe: null,
  requestSeq: 0,
  loading: false,
  error: null,
  
  // Timeframe
  timeframe: '30d',
  
  // Detailed metrics
  dailyStats: [],
  topPosts: [],
  ranking: null,
  demographics: null,
  dailyStatsError: null,
  rankingError: null,
  demographicsError: null,
  
  // Summary metrics
  growthRate: 0,
  activeDays: 0,
  
  // Refresh
  refreshKey: 0,
};

export const useAnalyticsStore = create(
  immer((set, get) => ({
    ...initialState,
    
    /**
     * Load user analytics
     * @param {string} userId - User ID
     * @param {string} timeframe - Timeframe (7d, 30d, 90d, 365d)
     */
    loadAnalytics: async (userId, timeframe, options = {}) => {
      if (!userId) return;
      
      const selectedTimeframe = timeframe || get().timeframe;
      const forceRefresh = Boolean(options?.forceRefresh);
      const requestId = (get().requestSeq || 0) + 1;
      const dataScopeChanged = get().analyticsUserId !== userId || get().analyticsTimeframe !== selectedTimeframe;
      const warmHit = !forceRefresh && dataScopeChanged ? readWarmAnalytics(userId, selectedTimeframe) : null;

      set((state) => {
        state.requestSeq = requestId;
        state.analyticsUserId = userId;
        state.analyticsTimeframe = selectedTimeframe;
        state.error = null;
        state.timeframe = selectedTimeframe;
        if (warmHit) {
          state.analytics = warmHit;
          state.loading = false;
          state.dailyStats = warmHit.dailyStats || [];
          state.topPosts = warmHit.topPosts || [];
          state.ranking = warmHit.ranking || null;
          state.demographics = warmHit.demographics || null;
          state.growthRate = typeof warmHit.growthRate === 'number' ? warmHit.growthRate : null;
          state.activeDays = typeof warmHit.activeDays === 'number' ? warmHit.activeDays : null;
        } else if (dataScopeChanged) {
          state.loading = true;
          state.analytics = null;
          state.dailyStats = [];
          state.topPosts = [];
          state.ranking = null;
          state.demographics = null;
          state.growthRate = null;
          state.activeDays = null;
        } else {
          state.loading = !state.analytics && !forceRefresh;
        }
      });
      
      try {
        const analyticsService = (await import('../services/analyticsService.js')).getAnalyticsService();
        
        const analytics = await analyticsService.getUserAnalytics(userId, selectedTimeframe, { forceRefresh });
        if (get().requestSeq !== requestId || get().analyticsUserId !== userId) return;

        writeWarmAnalytics(userId, selectedTimeframe, analytics);

        set((state) => {
          state.analytics = analytics;
          state.loading = false;
          state.error = null;
          state.dailyStats = analytics.dailyStats || [];
          state.topPosts = analytics.topPosts || [];
          state.ranking = analytics.ranking || null;
          state.demographics = analytics.demographics || null;
          state.growthRate = typeof analytics.growthRate === 'number' ? analytics.growthRate : null;
          state.activeDays = typeof analytics.activeDays === 'number' ? analytics.activeDays : null;
        });
      } catch (error) {
        // A failed read is *unknown*, not zero: never fabricate all-zero metrics.
        // If warm/cached analytics for this exact scope already hydrated, preserve
        // it instead of blanking the UI while still recording the refresh error.
        logger.error('Analytics load failed', { userId, error: error?.message });
        if (get().requestSeq !== requestId || get().analyticsUserId !== userId) return;
        const current = get();
        const hasWarmForScope = Boolean(
          current.analytics &&
          current.analyticsUserId === userId &&
          current.analyticsTimeframe === selectedTimeframe
        );
        set((state) => {
          state.loading = false;
          state.error = error?.message || 'Could not load analytics.';
          if (!hasWarmForScope) {
            state.analytics = null;
            state.dailyStats = [];
            state.topPosts = [];
            state.ranking = null;
            state.demographics = null;
            // A failed read is unknown, not a measured 0.
            state.growthRate = null;
            state.activeDays = null;
          }
        });
      }
    },
    
    /**
     * Refresh analytics
     * @param {string} userId - User ID
     */
    refresh: async (userId) => {
      const { timeframe } = get();
      
      set((state) => {
        state.refreshKey += 1;
      });
      
      await get().loadAnalytics(userId, timeframe, { forceRefresh: true });
    },
    
    /**
     * Load daily stats
     * @param {string} userId - User ID
     * @param {number} days - Number of days
     */
    loadDailyStats: async (userId, days) => {
      if (!userId) return;
      
      try {
        const analyticsService = (await import('../services/analyticsService.js')).getAnalyticsService();
        const dailyStats = await analyticsService.getUserAnalytics(userId, `${days}d`);
        
        set((state) => {
          state.dailyStats = dailyStats.dailyStats || [];
          state.dailyStatsError = null;
        });
      } catch (error) {
        logger.error('Load daily stats failed', { error: error?.message });
        set((state) => {
          state.dailyStats = [];
          state.dailyStatsError = error?.message || 'Daily stats unavailable';
        });
      }
    },
    
    /**
     * Load creator ranking
     * @param {string} userId - User ID
     */
    loadRanking: async (userId) => {
      if (!userId) return;
      
      try {
        const analyticsService = (await import('../services/analyticsService.js')).getAnalyticsService();
        const ranking = await analyticsService.getCreatorRanking(userId);
        
        set((state) => {
          state.ranking = ranking;
          state.rankingError = null;
        });
      } catch (error) {
        logger.error('Load ranking failed', { error: error?.message });
        set((state) => {
          state.ranking = null;
          state.rankingError = error?.message || 'Ranking unavailable';
        });
      }
    },
    
    /**
     * Load audience demographics
     * @param {string} userId - User ID
     */
    loadDemographics: async (userId) => {
      if (!userId) return;
      
      try {
        const analyticsService = (await import('../services/analyticsService.js')).getAnalyticsService();
        const demographics = await analyticsService.getAudienceDemographics(userId);
        
        set((state) => {
          state.demographics = demographics;
          state.demographicsError = null;
        });
      } catch (error) {
        logger.error('Load demographics failed', { error: error?.message });
        set((state) => {
          state.demographics = null;
          state.demographicsError = error?.message || 'Demographics unavailable';
        });
      }
    },
    
    /**
     * Set timeframe and reload analytics
     * @param {string} timeframe - Timeframe (7d, 30d, 90d, 365d)
     */
    setTimeframe: (timeframe) => {
      set((state) => {
        state.timeframe = timeframe;
      });
    },
    
    /**
     * Clear analytics state
     */
    clear: () => {
      set((state) => {
        const nextSeq = (state.requestSeq || 0) + 1;
        Object.assign(state, initialState);
        state.requestSeq = nextSeq;
      });
    },
  }))
);

export const selectAnalytics = (state) => state.analytics;
export const selectLoading = (state) => state.loading;
export const selectError = (state) => state.error;
export const selectTimeframe = (state) => state.timeframe;
export const selectDailyStats = (state) => state.dailyStats;
export const selectTopPosts = (state) => state.topPosts;
export const selectRanking = (state) => state.ranking;
export const selectDemographics = (state) => state.demographics;
export const selectGrowthRate = (state) => state.growthRate;

export default useAnalyticsStore;
