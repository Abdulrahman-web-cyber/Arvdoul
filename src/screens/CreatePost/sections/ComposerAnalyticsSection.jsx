// src/screens/CreatePost/sections/ComposerAnalyticsSection.jsx
import { logger as __log } from '../../../utils/Logger.js';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BarChart3 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext.jsx';
import { SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { InsightsPanel } from '../ComposerPanels.jsx';
import { getUserAnalytics } from '../../../services/analyticsService.js';
import useInViewport from '../../../hooks/useInViewport.js';

export default function ComposerAnalyticsSection() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [baseline, setBaseline] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sectionRef, sectionVisible] = useInViewport();

  useEffect(() => {
    setBaseline(null);
  }, [user?.uid]);

  useEffect(() => {
    let active = true;
    if (!user?.uid || !sectionVisible) return undefined;
    setLoading(true);
    getUserAnalytics(user.uid, '30d')
      .then((res) => {
        if (active) setBaseline(res || null);
      })
      .catch((err) => {
        __log.warn('[ComposerAnalyticsSection] Baseline analytics load skipped:', err?.message);
        if (active) setBaseline(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.uid, sectionVisible]);

  const reach30d =
    typeof baseline?.totalReach === 'number'
      ? baseline.totalReach.toLocaleString()
      : typeof baseline?.profileViews === 'number'
      ? baseline.profileViews.toLocaleString()
      : '—';
  const posts30d =
    typeof baseline?.postsCount === 'number'
      ? baseline.postsCount.toLocaleString()
      : typeof baseline?.totalPosts === 'number'
      ? baseline.totalPosts.toLocaleString()
      : '—';
  const engagementRate =
    typeof baseline?.engagementRate === 'number'
      ? `${baseline.engagementRate.toFixed(1)}%`
      : '—';

  return (
    <section
      ref={sectionRef}
      id="composer-section-analytics"
      aria-labelledby="heading-analytics"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-xs tabular-nums">
            08
          </span>
          <div>
            <h3 id="heading-analytics" className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
              Analytics &amp; Performance Preview
            </h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Your 30-day creator baseline paired with post heuristic forecast
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/profile/analytics')}
          className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-xs font-semibold text-arv-ink dark:text-arv-ink hover:border-arvdoul-indigo/40 dark:hover:border-[color-mix(in_srgb,var(--arv-brand-electric)_40%,transparent)] transition-colors flex items-center gap-1.5 whitespace-nowrap"
        >
          <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Creator Analytics</span>
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block text-[11px]">30d Reach</span>
          <span className="font-semibold text-sm text-arv-ink dark:text-arv-ink">
            {loading ? '...' : reach30d}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block text-[11px]">Posts (30d)</span>
          <span className="font-semibold text-sm text-arv-ink dark:text-arv-ink">
            {loading ? '...' : posts30d}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block text-[11px]">Engagement</span>
          <span className="font-semibold text-sm text-arv-ink dark:text-arv-ink">
            {loading ? '...' : engagementRate}
          </span>
        </div>
      </div>

      <InsightsPanel defaultOpen={true} />
    </section>
  );
}
