/**
 * Full analytics dashboard for creators.
 * 
 * @component
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useAnalyticsStore } from '../../store/analyticsStore';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/appStore';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { Download, TrendingUp, TrendingDown, Eye, Heart, Coins, Users, Calendar, RefreshCw, Loader2, Wallet, ArrowUpRight, Video, MessageCircle, UserPlus, Gift, Bell } from "lucide-react";
import { MIN_CREATOR_PAYOUT_MINOR } from '../../shared/levelConfig.cjs';
import { resolveCreatorFlag } from '../../services/profileReadModel.js';
import { getLiveService } from '../../services/liveService';
import { getNotificationsService } from '../../services/notificationsService.js';
import { getProfileViewers } from '../../services/analyticsService.js';
import { markProfileViewsSeen } from '../../hooks/useNavBadges.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { getSafeAvatarUrl } from '../../utils/avatarUtils.js';
import { pickDisplayName, pickHandle } from '../../services/profileReadModel.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/**
 * Format number with K, M suffix
 */
const formatNumber = (num) => {
  // An unmeasured metric is unknown ('—'), never a measured 0.
  if (typeof num !== 'number' || Number.isNaN(num)) return '—';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return num.toString();
};

/**
 * CreatorDashboardScreen Component
 */
export default function CreatorDashboardScreen() {
  const navigate = useNavigate();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const theme = (rawTheme === 'dark' || rawTheme === 'midnight')
    ? rawTheme
    : (resolvedTheme || (ctxIsDark ? 'dark' : 'light'));
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const { user: authUser, userProfile, authInitialized } = useAuth();
  const storeUser = useAppStore(state => state.currentUser);
  // Only the Firebase Auth session establishes identity. Store/profile data is
  // supplementary and accepted only when its UID matches that session.
  const currentUserId = authUser?.uid || null;
  const profileSupplement = currentUserId && userProfile?.uid === currentUserId
    ? userProfile
    : (currentUserId && storeUser?.uid === currentUserId ? storeUser : null);
  // The canonical active-day count lives on the authenticated user's profile.
  const activeDaysCount = profileSupplement?.activeDaysCount ?? null;
  const userLevel = profileSupplement?.level ?? authUser?.level ?? null;
  const isCreator = resolveCreatorFlag(profileSupplement || {}, authUser || {}, userLevel);
  const creatorKnown = isCreator !== null && isCreator !== undefined;

  useEffect(() => {
    if (!authInitialized) return;
    if (!currentUserId) navigate('/login', { replace: true });
    else if (profileSupplement && creatorKnown && !isCreator) navigate('/profile', { replace: true });
  }, [authInitialized, currentUserId, profileSupplement, isCreator, creatorKnown, navigate]);
  
  const analyticsState = useAnalyticsStore(useShallow((state) => ({
    timeframe: state.timeframe,
    analyticsUserId: state.analyticsUserId,
    analyticsTimeframe: state.analyticsTimeframe,
    analytics: state.analytics,
    loading: state.loading,
    error: state.error,
    dailyStats: state.dailyStats,
    ranking: state.ranking,
    demographics: state.demographics,
    loadAnalytics: state.loadAnalytics,
    setTimeframe: state.setTimeframe,
    refresh: state.refresh,
  })));
  const timeframe = analyticsState.timeframe;
  const isAnalyticsForCurrentUser = analyticsState.analyticsUserId === currentUserId && analyticsState.analyticsTimeframe === timeframe;
  const analytics = isAnalyticsForCurrentUser ? analyticsState.analytics : null;
  const loading = analyticsState.loading;
  const error = isAnalyticsForCurrentUser ? analyticsState.error : null;
  const dailyStats = useMemo(
    () => (isAnalyticsForCurrentUser ? analyticsState.dailyStats : []),
    [isAnalyticsForCurrentUser, analyticsState.dailyStats]
  );
  const ranking = isAnalyticsForCurrentUser ? analyticsState.ranking : null;
  const demographics = isAnalyticsForCurrentUser ? analyticsState.demographics : null;
  const loadAnalytics = analyticsState.loadAnalytics;
  const setTimeframe = analyticsState.setTimeframe;
  const refresh = analyticsState.refresh;
  
  // Load analytics (cache-first with 5m TTL; explicit Refresh button bypasses cache)
  useEffect(() => {
    if (currentUserId) {
      loadAnalytics(currentUserId, timeframe);
    }
  }, [currentUserId, timeframe, loadAnalytics]);
  
  // Live totals come from the creator's own ended streams (bounded query).
  const [liveStats, setLiveStats] = useState(null);
  const [liveError, setLiveError] = useState(null);
  const [liveLoading, setLiveLoading] = useState(false);

  useEffect(() => {
    if (!currentUserId) return undefined;
    let cancelled = false;
    setLiveLoading(true);
    setLiveError(null);
    getLiveService().getUserLiveAnalytics(currentUserId, 30)
      .then((stats) => { if (!cancelled) setLiveStats(stats); })
      .catch((err) => { if (!cancelled) setLiveError(err?.message || 'Live stats are unavailable.'); })
      .finally(() => { if (!cancelled) setLiveLoading(false); });
    return () => { cancelled = true; };
  }, [currentUserId]);

  // Recent social feedback (likes, comments, messages, follows, gifts) is the
  // creator's actionable inbox signal. It is cache-first and bounded; the full
  // inbox stays on /notifications.
  const [feedback, setFeedback] = useState({ loading: true, items: [], error: null });
  useEffect(() => {
    if (!currentUserId) return undefined;
    let cancelled = false;
    setFeedback((prev) => ({ ...prev, loading: true, error: null }));
    getNotificationsService().getUserNotifications(currentUserId, { limit: 20, cacheFirst: true })
      .then((res) => {
        if (cancelled) return;
        const socialTypes = new Set([
          'like', 'comment', 'reply', 'mention', 'follow', 'follow_accepted',
          'friend_accepted', 'message', 'group_message', 'gift_received',
          'tip_received', 'post_shared', 'repost', 'quote',
        ]);
        const items = (res?.notifications || [])
          .filter((item) => socialTypes.has(String(item?.type || '').toLowerCase()))
          .slice(0, 6);
        setFeedback({ loading: false, items, error: null });
      })
      .catch((err) => {
        if (!cancelled) setFeedback({ loading: false, items: [], error: err?.message || 'Activity is unavailable.' });
      });
    return () => { cancelled = true; };
  }, [currentUserId]);

  useEffect(() => {
    if (currentUserId && typeof analytics?.totalViews === 'number') {
      markProfileViewsSeen(currentUserId, analytics.totalViews);
    }
  }, [currentUserId, analytics?.totalViews]);

  const [profileViewers, setProfileViewers] = useState({ loading: true, items: [], error: null });
  useEffect(() => {
    if (!currentUserId) return undefined;
    let cancelled = false;
    setProfileViewers((prev) => ({ ...prev, loading: true, error: null }));
    getProfileViewers(currentUserId, { limit: 20 })
      .then((res) => {
        if (cancelled) return;
        if (res?.success) {
          setProfileViewers({ loading: false, items: Array.isArray(res.viewers) ? res.viewers : [], error: null });
        } else {
          setProfileViewers({ loading: false, items: [], error: 'Profile viewer analytics are unavailable right now.' });
        }
      })
      .catch(() => {
        if (!cancelled) setProfileViewers({ loading: false, items: [], error: 'Profile viewer analytics are unavailable right now.' });
      });
    return () => { cancelled = true; };
  }, [currentUserId]);

  const handleRefresh = useCallback(() => {
    if (currentUserId) refresh(currentUserId);
  }, [currentUserId, refresh]);
  
  const handleTimeframeChange = useCallback((tf) => {
    setTimeframe(tf);
  }, [setTimeframe]);
  
  const handleExport = useCallback(() => {
    if (!analytics) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      timeframe,
      userId: currentUserId,
      analytics,
      dailyStats,
      ranking,
      demographics,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    const exportName = `arvdoul_analytics_${timeframe}.json`;

    const linkElement = document.createElement('a');
    linkElement.setAttribute('href', blobUrl);
    linkElement.setAttribute('download', exportName);
    document.body.appendChild(linkElement);
    linkElement.click();
    document.body.removeChild(linkElement);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  }, [analytics, dailyStats, ranking, demographics, timeframe, currentUserId]);
  
  if (!authInitialized) {
    return <div className="min-h-[60vh] flex items-center justify-center" role="status" aria-label="Restoring session"><div className="h-8 w-8 rounded-full border-2 border-current border-t-transparent animate-spin" /></div>;
  }

  // Metrics cards
  const num = (v) => (typeof v === 'number' && !Number.isNaN(v) ? v : null);
  const metrics = [
    { key: 'views', label: 'Total Views', value: num(analytics?.totalViews), icon: Eye, color: 'text-[var(--arv-info)]' },
    { key: 'reach', label: 'Total Reach', value: num(analytics?.totalReach), icon: Users, color: 'text-[var(--arv-brand-violet)]' },
    { key: 'engagement', label: 'Engagement', value: num(analytics?.totalEngagement), icon: Heart, color: 'text-[var(--arv-brand-violet)]' },
    { key: 'coins', label: 'Coins Earned', value: num(analytics?.coinsEarned), icon: Coins, color: 'text-[var(--arv-warning)]' },
  ];
  
  // Changes
  const changes = analytics?.changes || {};
  
  return (
    <div className={cn(
      'min-h-[100dvh] pb-20',
      (theme === 'dark' || theme === 'midnight') ? 'bg-arv-canvas text-onmedia' : 'bg-arv-canvas text-arv-ink'
    )}>
      {/* Top Sub-Toolbar: Timeframe & Actions (TopAppBar handles main app title and back navigation) */}
      <div
        data-material-tier={tier}
        className={cn(
          'sticky top-0 z-20 border-b transition-colors',
          blurEnabled ? 'backdrop-blur' : '',
          (theme === 'dark' || theme === 'midnight')
            ? (blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/[0.08]' : 'bg-arv-canvas border-white/[0.08]')
            : (blurEnabled ? 'bg-white/90 border-arv-line shadow-sm' : 'bg-white border-arv-line shadow-sm')
        )}
      >
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          {/* Timeframe Selector */}
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
            {['7d', '30d', '90d', '365d'].map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => handleTimeframeChange(tf)}
                className={cn(
                  'min-h-[44px] px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all cursor-pointer tabular-nums',
                  timeframe === tf
                    ? 'text-onmedia shadow-sm'
                    : 'bg-arv-surface-inset dark:bg-white/[0.06] text-arv-ink-secondary dark:text-arv-ink hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10'
                )}
                style={timeframe === tf ? { background: BRAND_GRADIENT } : undefined}
              >
                {tf}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/video-analytics')}
              className={cn(
                'min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap',
                'bg-arv-surface-inset dark:bg-white/[0.06] hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10 text-arv-ink dark:text-arv-ink'
              )}
            >
              <Video className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />
              <span className="hidden sm:inline">Sparks Studio</span>
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loading}
              aria-label="Refresh Analytics"
              title="Refresh Analytics"
              className={cn(
                'min-h-[44px] min-w-[44px] p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center',
                'bg-arv-surface-inset dark:bg-white/[0.06] hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10',
                loading && 'opacity-50'
              )}
            >
              <RefreshCw className={cn('w-4 h-4 text-arv-ink-secondary dark:text-arv-ink', loading && 'animate-spin')} />
            </button>
            <button
              type="button"
              onClick={handleExport}
              aria-label="Export Analytics JSON"
              title="Export Analytics JSON"
              className={cn(
                'min-h-[44px] min-w-[44px] p-2 rounded-xl transition-colors cursor-pointer flex items-center justify-center',
                'bg-arv-surface-inset dark:bg-white/[0.06] hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10'
              )}
            >
              <Download className="w-4 h-4 text-arv-ink-secondary dark:text-arv-ink" />
            </button>
          </div>
        </div>
      </div>
      
      {/* Content */}
      <div className="max-w-2xl mx-auto px-4 py-6 space-y-6">
        {loading && !analytics ? (
          <div className="flex items-center justify-center py-20" role="status" aria-label="Loading creator analytics">
            <Loader2 className="w-8 h-8 text-[var(--arv-brand-violet)] animate-spin" />
          </div>
        ) : error ? (
          <div className="text-center py-20">
            <p className="text-[var(--arv-error)] mb-4">{error}</p>
            <button
              type="button"
              onClick={handleRefresh}
              style={{ background: BRAND_GRADIENT }}
              className="px-4 py-2 rounded-xl font-medium cursor-pointer text-onmedia hover:opacity-95 transition-opacity shadow-sm"
            >
              Try Again
            </button>
          </div>
        ) : (
          <>
            {/* Live — real ended-stream totals for this creator. A failed read
                is shown as unavailable, never as measured zeros. */}
            <div className={cn(
              'p-4 rounded-2xl border',
              'bg-arv-canvas-elevated dark:bg-white/[0.03] border-arv-line dark:border-white/[0.08]'
            )}>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Video className="w-4 h-4 text-[var(--arv-error)]" aria-hidden="true" />
                  <p className="text-sm font-semibold text-arv-ink dark:text-onmedia">Live · last 30 days</p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/live')}
                  className="text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline"
                >
                  Go live
                </button>
              </div>
              {liveLoading ? (
                <div className="flex items-center gap-2 text-sm text-arv-ink-secondary" role="status" aria-label="Loading live stats">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Loading live stats…
                </div>
              ) : liveError ? (
                <p className="text-sm text-[var(--arv-error)]">{liveError}</p>
              ) : !liveStats || liveStats.totalStreams === 0 ? (
                <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
                  No ended live streams in the last 30 days.
                </p>
              ) : (
                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: 'Streams', value: liveStats.totalStreams },
                    { label: 'Viewers', value: liveStats.totalViewers },
                    { label: 'Coins earned', value: liveStats.totalCoins },
                    { label: 'Avg viewers', value: liveStats.averageViewers },
                  ].map((item) => (
                    <div key={item.label}>
                      <dt className="text-[11px] uppercase tracking-wide text-arv-ink-secondary">{item.label}</dt>
                      <dd className="text-lg font-bold text-arv-ink dark:text-onmedia">{formatNumber(item.value)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            {/* Ranking — only when a real rank exists; an unranked creator is
                not dressed up as "New Creator". */}
            {(ranking?.label || ranking?.percentile || ranking?.position) && (
              <div className={cn(
                'p-4 rounded-2xl',
                'bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-brand-violet)_10%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_10%,transparent)]',
                'border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]'
              )}>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Your Ranking</p>
                    <p className="text-2xl font-bold text-arv-ink dark:text-onmedia">
                      {ranking.label || '—'}
                    </p>
                  </div>
                  {ranking.position && (
                    <div className="text-right">
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Position</p>
                      <p className="text-2xl font-bold bg-gradient-to-r from-[var(--arv-brand-violet)] to-[var(--arv-info)] bg-clip-text text-transparent">
                        #{ranking.position}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
            
            {/* Metrics Grid */}
            <div className="grid grid-cols-2 gap-4">
              {metrics.map((metric) => {
                const Icon = metric.icon;
                const change = changes[metric.key];
                const hasChange = typeof change === 'number' && !Number.isNaN(change);
                const isPositive = change >= 0;
                
                return (
                  <div
                    key={metric.key}
                    className="p-4 rounded-2xl arv-glass-c"
                  >
                    <div className="flex items-center justify-between mb-2">
                      <Icon className={cn('w-5 h-5', metric.color)} />
                      {hasChange && (
                        <span className={cn(
                          'flex items-center gap-0.5 text-xs font-medium tabular-nums',
                          isPositive ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                        )}>
                          {isPositive ? (
                            <TrendingUp className="w-3 h-3" />
                          ) : (
                            <TrendingDown className="w-3 h-3" />
                          )}
                          {Math.abs(change).toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <p className="text-2xl font-bold text-arv-ink dark:text-onmedia tabular-nums">
                      {formatNumber(metric.value)}
                    </p>
                    <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
                      {metric.label}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Recent feedback — actionable likes/comments/messages/follows */}
            <section
              aria-labelledby="creator-feedback-heading"
              className={cn(
                'p-4 sm:p-5 rounded-2xl border shadow-sm',
                'bg-white dark:bg-white/[0.025] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08]'
              )}
            >
              <div className="flex items-center justify-between gap-3 mb-3">
                <h2 id="creator-feedback-heading" className="text-sm sm:text-base font-semibold flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                  Recent feedback
                </h2>
                <button
                  type="button"
                  onClick={() => navigate('/notifications')}
                  className="text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline"
                >
                  View inbox
                </button>
              </div>
              {feedback.loading ? (
                <div className="flex items-center gap-2 text-sm text-arv-ink-secondary" role="status" aria-label="Loading recent feedback">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Loading activity…
                </div>
              ) : feedback.error ? (
                <p className="text-sm text-[var(--arv-error)]">{feedback.error}</p>
              ) : feedback.items.length === 0 ? (
                <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
                  No likes, comments, messages or follows yet. Publish a post or Spark to start the conversation.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/[0.06]">
                  {feedback.items.map((item) => {
                    const type = String(item.type || '').toLowerCase();
                    const Icon = type === 'like' ? Heart
                      : type.includes('follow') || type.includes('friend') ? UserPlus
                        : type.includes('gift') || type.includes('tip') ? Gift
                          : MessageCircle;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => navigate(item.actionUrl || '/notifications')}
                          className="w-full text-left py-2.5 flex items-start gap-3 rounded-lg hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/[0.04] px-1 transition-colors"
                        >
                          <span className="mt-0.5 w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center shrink-0">
                            <Icon className="w-4 h-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-arv-ink dark:text-onmedia truncate">
                              {item.senderName || item.title || 'A member'}
                            </span>
                            <span className="block text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                              {item.message || item.title || type.replace(/_/g, ' ')}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Sovereign Creator Earnings & Payout Action Card */}
            <div className={cn(
              'p-5 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition-all shadow-sm',
              (theme === 'dark' || theme === 'midnight')
                ? 'bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] via-[color-mix(in_srgb,var(--arv-brand-violet)_10%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]'
                : 'bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] via-[color-mix(in_srgb,var(--arv-brand-violet)_15%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] border-[var(--arv-warning)]'
            )}>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] flex items-center justify-center font-bold">
                    <Coins className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-arv-ink dark:text-onmedia">
                      Creator Sovereign Earnings &amp; Payouts
                    </h3>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                      Gift value received: <strong className="text-[var(--arv-warning)]">{typeof analytics?.coinsEarned === 'number' ? analytics.coinsEarned.toLocaleString() : '—'} coins</strong> · Cash payout minimum: ${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)} USD
                    </p>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2.5 w-full sm:w-auto shrink-0">
                <button
                  type="button"
                  onClick={() => navigate('/coins')}
                  className={cn(
                    'flex-1 sm:flex-none min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold transition border cursor-pointer whitespace-nowrap',
                    (theme === 'dark' || theme === 'midnight')
                      ? 'border-white/10 hover:bg-white/10 text-onmedia'
                      : 'border-arv-line hover:bg-white text-arv-ink'
                  )}
                >
                  Top Up Coins
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/wallet')}
                  className="flex-1 sm:flex-none min-h-[44px] flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-onmedia shadow-md hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Wallet className="w-3.5 h-3.5" />
                  <span>Withdraw in Wallet</span>
                  <ArrowUpRight className="w-3.5 h-3.5 opacity-80" />
                </button>
              </div>
            </div>

            {/* 3-Ledger Architecture & Growth Ecosystem Strip */}
            <nav aria-label="Creator Economy Ledgers" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => navigate('/wallet')}
                className={cn(
                  'p-4 rounded-2xl border text-left transition-all cursor-pointer',
                  (theme === 'dark' || theme === 'midnight') ? 'bg-white/[0.03] border-white/[0.08] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-white border-arv-line hover:border-[var(--arv-brand-violet)] shadow-sm'
                )}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-warning)] block">Ledger 1 · Virtual Coins</span>
                <span className="text-sm font-bold text-arv-ink dark:text-onmedia block mt-0.5">Wallet &amp; Gifts</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/creator-payout')}
                className={cn(
                  'p-4 rounded-2xl border text-left transition-all cursor-pointer',
                  (theme === 'dark' || theme === 'midnight') ? 'bg-white/[0.03] border-white/[0.08] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-white border-arv-line hover:border-[var(--arv-brand-violet)] shadow-sm'
                )}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-success)] block">Ledger 2 · Monetization</span>
                <span className="text-sm font-bold text-arv-ink dark:text-onmedia block mt-0.5">Earnings, Affiliates &amp; Payouts</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/ads')}
                className={cn(
                  'p-4 rounded-2xl border text-left transition-all cursor-pointer',
                  (theme === 'dark' || theme === 'midnight') ? 'bg-white/[0.03] border-white/[0.08] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-white border-arv-line hover:border-[var(--arv-brand-violet)] shadow-sm'
                )}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-brand-violet)] block">Ledger 3 · Advertising</span>
                <span className="text-sm font-bold text-arv-ink dark:text-onmedia block mt-0.5">Ads Center &amp; Billing</span>
              </button>
            </nav>
            
            {/* Daily Stats Chart */}
            <div className="p-4 sm:p-5 rounded-2xl arv-glass-c">
              <h3 className="text-base sm:text-lg font-semibold text-arv-ink dark:text-onmedia mb-4">
                Daily Performance
              </h3>
              {dailyStats.length > 0 ? (
                <div className="space-y-3">
                  {dailyStats.slice(-7).reverse().map((stat, index) => (
                    <div key={stat.date || index} className="flex items-center gap-3">
                      <div className="w-16 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                        {new Date(stat.date).toLocaleDateString('en-US', { weekday: 'short' })}
                      </div>
                      <div className="flex-1 h-6 bg-arv-surface-inset dark:bg-white/[0.06] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-arvdoul-gradient rounded-full"
                          style={{ width: `${Math.min((stat.views / Math.max(...dailyStats.map(s => s.views || 1))) * 100, 100)}%` }}
                        />
                      </div>
                      <div className="w-16 text-xs text-right text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                        {formatNumber(stat.views)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8 text-sm">
                  No data available for this period
                </p>
              )}
            </div>
            
            {/* Growth Rate — only when a real rate was measured. Nothing
                computes one, so the card stays hidden rather than showing a
                fabricated green "+0.0%". */}
            {typeof analytics?.growthRate === 'number' && (
              <div className="p-4 rounded-2xl arv-glass-c">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Growth Rate</p>
                    <p className={cn(
                      'text-2xl font-bold tabular-nums',
                      analytics.growthRate >= 0 ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                    )}>
                      {analytics.growthRate >= 0 ? '+' : ''}{analytics.growthRate.toFixed(1)}%
                    </p>
                  </div>
                  <div className={cn(
                    'w-12 h-12 rounded-full flex items-center justify-center',
                    analytics.growthRate >= 0
                      ? 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]'
                      : 'bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-error)_30%,transparent)]'
                  )}>
                    {analytics.growthRate >= 0 ? (
                      <TrendingUp className="w-6 h-6 text-[var(--arv-success)]" />
                    ) : (
                      <TrendingDown className="w-6 h-6 text-[var(--arv-error)]" />
                    )}
                  </div>
                </div>
              </div>
            )}
            
            {/* Active Days — the canonical count lives on the user profile
                (`activeDaysCount`), never on the analytics doc; an unmeasured
                value renders unknown. */}
            <div className="p-4 rounded-2xl arv-glass-c">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Active Days</p>
                  <p className="text-2xl font-bold text-arv-ink dark:text-onmedia tabular-nums">
                    {typeof activeDaysCount === 'number' ? `${activeDaysCount} days` : '—'}
                  </p>
                </div>
                <Calendar className="w-6 h-6 text-[var(--arv-brand-violet)]" />
              </div>
            </div>

            {/* Recent Profile Viewers */}
            <div className="p-4 sm:p-5 rounded-2xl arv-glass-c">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <Eye className="w-4 h-4 text-[var(--arv-info)]" aria-hidden="true" />
                  <h3 className="text-base sm:text-lg font-semibold text-arv-ink dark:text-onmedia">
                    Recent Profile Viewers
                  </h3>
                </div>
                {profileViewers.items.length > 0 && (
                  <span className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                    {profileViewers.items.length} recent
                  </span>
                )}
              </div>
              {profileViewers.loading ? (
                <div className="flex items-center gap-2 text-sm text-arv-ink-secondary py-2">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Loading profile viewers…</span>
                </div>
              ) : profileViewers.error ? (
                <p className="text-sm text-[var(--arv-error)]">{profileViewers.error}</p>
              ) : profileViewers.items.length === 0 ? (
                <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
                  No profile viewers recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:divide-white/[0.06]">
                  {profileViewers.items.map((item) => {
                    const prof = item.profile || {};
                    const name = pickDisplayName([prof.displayName, prof.name], {
                      fallback: item.viewerId ? `user ${String(item.viewerId).slice(0, 6)}` : 'Arvdoul member',
                    });
                    const handle = pickHandle([prof.username], { fallback: '' });
                    const avatar = getSafeAvatarUrl(prof.photoURL, name, item.viewerId);
                    const dateLabel = item.viewedAt
                      ? item.viewedAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                      : (item.date || '');
                    return (
                      <button
                        key={item.id || item.viewerId}
                        type="button"
                        onClick={() => navigate(`/profile/${encodeURIComponent(item.viewerId)}`)}
                        className="w-full min-h-[52px] py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--arv-bg-dark)]/[0.03] dark:hover:bg-white/[0.04] rounded-xl px-2 -mx-2 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <LazyImage
                            src={avatar}
                            alt={name}
                            className="w-9 h-9 rounded-full object-cover shrink-0 border border-arv-line dark:border-white/15"
                          />
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-arv-ink dark:text-onmedia truncate">{name}</span>
                            {handle && (
                              <span className="block text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">@{handle}</span>
                            )}
                          </span>
                        </span>
                        {dateLabel && (
                          <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary shrink-0 tabular-nums">
                            {dateLabel}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
