// src/screens/CreatePost/CreatorInsightsDrawer.jsx
import { logger as __log } from '../../utils/Logger.js';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, BarChart3, Calendar, ChevronRight, Eye, Heart, MessageCircle, RefreshCw, TrendingUp, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import LoadingSpinner from '../../components/Shared/LoadingSpinner.jsx';
import { getFirestoreService } from '../../services/firestoreService.js';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import { SURFACE_GLASS_CLASS } from './createPostConstants.js';

export default function CreatorInsightsDrawer({
  scheduledDrafts = [],
  onEditScheduledDraft,
  activeTab = 'analytics',
  onClose,
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [analyticsData, setAnalyticsData] = useState(null);
  const [analyticsFetched, setAnalyticsFetched] = useState(false);
  const [analyticsError, setAnalyticsError] = useState(null);
  const [recentPostsData, setRecentPostsData] = useState([]);
  const [serverScheduledPosts, setServerScheduledPosts] = useState([]);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [loadingScheduled, setLoadingScheduled] = useState(false);

  // Reset per-account caches whenever the authenticated UID changes.
  useEffect(() => {
    setAnalyticsData(null);
    setAnalyticsFetched(false);
    setAnalyticsError(null);
    setRecentPostsData([]);
    setServerScheduledPosts([]);
  }, [user?.uid]);

  const loadAnalyticsData = useCallback(async () => {
    if (!user?.uid) return;
    setLoadingAnalytics(true);
    setAnalyticsError(null);
    try {
      const { default: analyticsService } = await import('../../services/analyticsService.js');
      const data = await analyticsService.getUserAnalytics(user.uid);
      setAnalyticsData(data);

      const fsService = getFirestoreService();
      if (fsService && typeof fsService.getUserPosts === 'function') {
        const postsRes = await fsService
          .getUserPosts(user.uid, { limit: 4 })
          .catch((e) => {
            __log.warn('[CreatorInsightsDrawer] Recent posts fetch failed:', e?.message);
            return null;
          });
        if (postsRes?.posts) {
          setRecentPostsData(postsRes.posts);
        }
      }
    } catch (err) {
      __log.warn('[CreatorInsightsDrawer] Analytics unavailable:', err?.message);
      setAnalyticsError('Unable to load insights right now.');
    } finally {
      setAnalyticsFetched(true);
      setLoadingAnalytics(false);
    }
  }, [user?.uid]);

  const loadScheduledPosts = useCallback(async () => {
    if (!user?.uid) return;
    setLoadingScheduled(true);
    try {
      const fsService = getFirestoreService();
      if (fsService && typeof fsService.getScheduledPosts === 'function') {
        const res = await fsService.getScheduledPosts(user.uid, 20);
        if (Array.isArray(res?.posts)) {
          setServerScheduledPosts(res.posts);
        }
      }
    } catch (err) {
      __log.warn('[CreatorInsightsDrawer] Scheduled posts fetch failed:', err?.message);
    } finally {
      setLoadingScheduled(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    if (activeTab === 'analytics' && user?.uid && !analyticsFetched) {
      loadAnalyticsData();
    } else if (activeTab === 'schedule' && user?.uid) {
      loadScheduledPosts();
    }
  }, [activeTab, user?.uid, analyticsFetched, loadAnalyticsData, loadScheduledPosts]);

  if (activeTab === 'schedule') {
    const combinedEmpty = serverScheduledPosts.length === 0 && scheduledDrafts.length === 0;
    return (
      <div className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-3.5 relative overflow-hidden`}>
        <div className="absolute top-0 inset-x-0 h-[2px]" style={{ background: BRAND_GRADIENT }} />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]"
              style={{ backgroundColor: brandRgba(0.12) }}
            >
              <Calendar className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-arv-ink dark:text-arv-ink truncate">
                Scheduled Queue
              </h3>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                Upcoming queued releases
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={loadScheduledPosts}
              disabled={loadingScheduled}
              aria-label="Refresh scheduled posts"
              title="Refresh scheduled posts"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loadingScheduled ? 'animate-spin' : ''}`} />
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close schedule panel"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {loadingScheduled ? (
          <div className="flex items-center justify-center py-8 gap-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            <LoadingSpinner size="sm" />
            <span>Loading scheduled posts...</span>
          </div>
        ) : combinedEmpty ? (
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary py-5 text-center">
            No scheduled posts yet.
          </p>
        ) : (
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {serverScheduledPosts.map((post) => (
              <div
                key={`srv-${post.id}`}
                className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_75%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                    <span className="capitalize font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">
                      {post.type || 'post'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">
                      {post.scheduledTime
                        ? new Date(
                            post.scheduledTime?.toDate?.() || post.scheduledTime
                          ).toLocaleString()
                        : 'Pending'}
                    </span>
                  </div>
                  <p className="text-sm text-arv-ink dark:text-arv-ink truncate mt-0.5">
                    {post.content?.slice(0, 60) || 'Scheduled post'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate(`/edit/${post.id}`)}
                  className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-xl text-onmedia hover:opacity-90 transition-opacity shrink-0"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Edit
                </button>
              </div>
            ))}

            {scheduledDrafts.map((draft) => (
              <div
                key={`dft-${draft.id}`}
                className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_75%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                    <span className="capitalize font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">
                      {draft.postType}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Draft</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{new Date(draft.data.scheduledTime).toLocaleString()}</span>
                  </div>
                  <p className="text-sm text-arv-ink dark:text-arv-ink truncate mt-0.5">
                    {draft.data?.content?.slice(0, 60) || 'Untitled'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onEditScheduledDraft?.(draft)}
                  className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-xl border border-arv-line dark:border-white/15 text-arv-ink dark:text-onmedia hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_60%,transparent)] dark:hover:bg-arv-surface-raised transition-colors shrink-0"
                >
                  Resume
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-3.5 relative overflow-hidden`}>
      <div className="absolute top-0 inset-x-0 h-[2px]" style={{ background: BRAND_GRADIENT }} />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]"
            style={{ backgroundColor: brandRgba(0.12) }}
          >
            <BarChart3 className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-arv-ink dark:text-arv-ink truncate">
              Creator Insights
            </h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
              Account reach and post performance
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={loadAnalyticsData}
            disabled={loadingAnalytics}
            aria-label="Refresh analytics"
            title="Refresh analytics"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loadingAnalytics ? 'animate-spin' : ''}`} />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close insights panel"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {!user ? (
        <div className="text-center py-6 text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
          Please sign in to view your post analytics.
        </div>
      ) : loadingAnalytics ? (
        <div className="flex flex-col items-center justify-center py-8 gap-2">
          <LoadingSpinner size="sm" />
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">Loading creator metrics...</p>
        </div>
      ) : analyticsError ? (
        <div className="py-6 text-center space-y-2">
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">{analyticsError}</p>
          <button
            type="button"
            onClick={loadAnalyticsData}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-arv-line dark:border-white/12 text-xs font-semibold text-arv-ink dark:text-onmedia hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
            <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
              <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">Total Views</p>
              <p className="text-base font-bold text-arv-ink dark:text-arv-ink mt-0.5">
                {analyticsData?.totalViews ?? '—'}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
              <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">Total Reach</p>
              <p className="text-base font-bold text-arv-ink dark:text-arv-ink mt-0.5">
                {analyticsData?.totalReach ?? '—'}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
              <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">Engagement</p>
              <p className="text-base font-bold text-arv-ink dark:text-arv-ink mt-0.5">
                {analyticsData?.totalEngagement ?? '—'}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
              <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">Coins Earned</p>
              <p className="text-base font-bold text-arv-ink dark:text-arv-ink mt-0.5">
                {analyticsData?.coinsEarned ?? '—'}
              </p>
            </div>
          </div>

          <div className="px-3.5 py-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_75%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08] flex items-center justify-between text-xs tabular-nums">
            <div className="flex items-center gap-2 text-arv-ink-secondary dark:text-arv-ink">
              <TrendingUp className="w-4 h-4 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]" aria-hidden="true" />
              <span>Engagement Change</span>
            </div>
            <span className="font-semibold text-arv-ink dark:text-arv-ink">
              {typeof analyticsData?.changes?.engagement === 'number'
                ? `${analyticsData.changes.engagement >= 0 ? '+' : ''}${Math.round(
                    analyticsData.changes.engagement
                  )}% this week`
                : 'Unavailable'}
            </span>
          </div>

          {recentPostsData && recentPostsData.length > 0 && (
            <div className="pt-2 border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10 space-y-1.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink">
                  Recent Posts
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/profile/analytics')}
                  className="min-h-[44px] px-2 -mr-2 text-xs font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:underline flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Full Studio</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-1.5">
                {recentPostsData.slice(0, 4).map((post, idx) => (
                  <button
                    key={post.id || idx}
                    type="button"
                    onClick={() => post.id && navigate(`/post/${post.id}/analytics`)}
                    className="w-full min-h-[44px] flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_75%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08] text-xs hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)] dark:hover:bg-arv-surface-raised transition-colors text-left"
                  >
                    <span className="truncate font-medium text-arv-ink dark:text-arv-ink">
                      {post.content || post.title || 'Untitled Post'}
                    </span>
                    <div className="flex items-center gap-2.5 text-arv-ink-secondary dark:text-arv-ink-secondary shrink-0 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Heart className="w-3 h-3" aria-hidden="true" />
                        {typeof (post.stats?.likes ?? post.likeCount) === 'number'
                          ? post.stats?.likes ?? post.likeCount
                          : '—'}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MessageCircle className="w-3 h-3" aria-hidden="true" />
                        {typeof (post.stats?.comments ?? post.commentCount) === 'number'
                          ? post.stats?.comments ?? post.commentCount
                          : '—'}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Eye className="w-3 h-3" aria-hidden="true" />
                        {typeof (post.stats?.views ?? post.viewCount) === 'number'
                          ? post.stats?.views ?? post.viewCount
                          : '—'}
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
