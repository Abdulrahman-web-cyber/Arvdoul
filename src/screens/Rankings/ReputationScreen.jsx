// src/screens/Rankings/ReputationScreen.jsx
//
// Multidimensional: Trust Standing, Genuine Influence, Civic Contribution.
// WCAG 2.1 AA Compliant, Zero-Pill discipline.

import { useState, useEffect, useCallback } from "react";
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ShieldCheck,
  Award,
  Zap,
} from 'lucide-react';
import reputationService from '../../services/reputationService.js';
import { TopAppLoadingBanner } from '../../components/Navigation/RouteProgressBar';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

export default function ReputationScreen() {
  const { isDark } = useTheme();
  const { user, authInitialized } = useAuth();
  const navigate = useNavigate();
  const { userId } = useParams();

  const targetUserId = userId || user?.uid || null;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [profile, setProfile] = useState(null);

  const fetchReputation = useCallback(async () => {
    if (!targetUserId) {
      if (authInitialized) setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await raceWithTimeout(
        reputationService.getReputationProfile(targetUserId, null, user?.uid || null),
        10000,
        { timeoutError: 'Loading reputation profile timed out.' }
      );
      setProfile(data);
    } catch (err) {
      setError(err?.message || 'Failed to load reputation profile');
      toast.error('Failed to load reputation profile');
    } finally {
      setLoading(false);
    }
  }, [targetUserId, authInitialized, user?.uid]);

  useEffect(() => {
    fetchReputation();
  }, [fetchReputation]);

  if ((!authInitialized && !userId) || loading) {
    return (
      <div className={cn(
        'min-h-[100dvh] p-4',
        isDark ? 'bg-arv-canvas text-arv-ink-muted' : 'bg-arv-canvas text-arv-ink-secondary'
      )}>
        <div className="max-w-2xl mx-auto pt-4">
          <TopAppLoadingBanner isAnimating={true} label="Loading standing..." />
        </div>
      </div>
    );
  }

  if (!targetUserId) {
    return (
      <div className={cn(
        'min-h-[100dvh] flex items-center justify-center p-6',
        isDark ? 'bg-arv-canvas text-arv-ink-muted' : 'bg-arv-canvas text-arv-ink'
      )}>
        <div className={cn(
          'max-w-sm w-full rounded-2xl border p-6 text-center space-y-3',
          isDark ? 'bg-arv-surface-raised border-white/[0.08]' : 'bg-white border-arv-line shadow-sm'
        )}>
          <h2 className="text-base font-bold">Sign in to view standing</h2>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            Access your multidimensional civic standing by signing in.
          </p>
          <button
            type="button"
            onClick={() => navigate('/login')}
            className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-onmedia cursor-pointer"
            style={{ background: BRAND_GRADIENT }}
          >
            Sign In
          </button>
        </div>
      </div>
    );
  }

  // Real values only; when a dimension is not stored, show an explicit
  // unavailable state instead of a fabricated baseline.
  const rep = profile?.reputation || { score: null, band: null, available: false };
  const inf = profile?.influence || { score: null, band: null, available: false };
  const con = profile?.contribution || { score: null, band: null, available: false };
  const repAvailable = rep.available !== false && rep.score !== null;
  const repHasRange = Number.isFinite(rep.min) && Number.isFinite(rep.max);
  const infAvailable = inf.available !== false && inf.score !== null;
  const conAvailable = con.available !== false && con.score !== null;

  return (
    <div className={cn(
      'min-h-[100dvh] pb-24 transition-colors',
      isDark ? 'bg-arv-canvas text-arv-ink-muted' : 'bg-arv-canvas text-arv-ink'
    )}>
      <main className="max-w-2xl mx-auto px-4 py-4 sm:py-6 space-y-4">
        <div className="flex items-center justify-between pb-1 gap-3 flex-wrap">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-arv-ink dark:text-onmedia">
              Trust &amp; Standing
            </h2>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Multidimensional Civic Standing
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate(targetUserId ? `/passport/${targetUserId}` : '/passport')}
            className="min-h-[44px] text-xs font-bold px-4 py-2 rounded-xl text-onmedia shadow-md hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            Digital Passport
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-2xl border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] p-4 flex items-center justify-between gap-3"
          >
            <p className="text-xs text-[var(--arv-error)]">{error}</p>
            <button
              type="button"
              onClick={fetchReputation}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-xs font-bold text-onmedia shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Dimension 1: Trust Standing (Reputation) */}
        <section
          aria-labelledby="trust-heading"
          className={cn(
            'p-6 rounded-2xl border transition-colors',
            isDark ? 'bg-arv-surface-raised border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm'
          )}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className={cn(
                'p-3 rounded-xl shrink-0',
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)]' : 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)]'
              )}>
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                  Trust Dimension
                </span>
                <h2 id="trust-heading" className="text-xl font-bold mt-0.5 text-arv-ink dark:text-onmedia truncate">
                  {repAvailable ? `${rep.band} Standing` : 'Trust Standing unavailable'}
                </h2>
              </div>
            </div>
            <div className="text-right shrink-0">
              {repAvailable ? (
                <>
                  <span className="text-2xl font-black text-[var(--arv-success)] dark:text-[var(--arv-success)] tabular-nums">{rep.score}</span>
                  <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary block tabular-nums">/ 100</span>
                </>
              ) : (
                <span className="text-2xl font-black text-arv-ink-muted dark:text-arv-ink-secondary">—</span>
              )}
            </div>
          </div>

          {repAvailable ? (
            <div className="mt-5 space-y-2">
              <div className="flex justify-between text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                <span>{repHasRange ? `Current Range: ${rep.min}–${rep.max}` : (rep.band ? `Current Standing: ${rep.band}` : '')}</span>
                <span>Next: {rep.nextBand || 'Maximum Trust'}</span>
              </div>
              <div className={cn('h-2.5 w-full rounded-full overflow-hidden', isDark ? 'bg-white/[0.08]' : 'bg-arv-surface-secondary')}>
                <div
                  className="h-full bg-[var(--arv-success)] rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(5, rep.score))}%` }}
                />
              </div>
            </div>
          ) : (
            <p className="mt-5 text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
              No trust score is recorded for this account yet.
            </p>
          )}
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-3 leading-relaxed">
            Grounded in civility, verified authenticity, zero community safety violations, and peer endorsements.
          </p>
        </section>

        {/* Dimension 2: Ecosystem Reach (Influence) */}
        <section
          aria-labelledby="influence-heading"
          className={cn(
            'p-6 rounded-2xl border transition-colors',
            isDark ? 'bg-arv-surface-raised border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm'
          )}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className={cn(
                'p-3 rounded-xl shrink-0',
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]'
              )}>
                <Zap className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]">
                  Reach &amp; Authority
                </span>
                <h2 id="influence-heading" className="text-xl font-bold mt-0.5 text-arv-ink dark:text-onmedia truncate">
                  {infAvailable ? `${inf.band} Influence` : 'Influence unavailable'}
                </h2>
              </div>
            </div>
            <div className="text-right shrink-0">
              {infAvailable ? (
                <>
                  <span className="text-2xl font-black text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] tabular-nums">{inf.score}</span>
                  <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary block">Score</span>
                </>
              ) : (
                <span className="text-2xl font-black text-arv-ink-muted dark:text-arv-ink-secondary">—</span>
              )}
            </div>
          </div>

          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-3 leading-relaxed">
            Measures constructive reach, engagement depth, and authentic discussion propagation across the network.
          </p>
        </section>

        {/* Dimension 3: Ecosystem Contribution */}
        <section
          aria-labelledby="contribution-heading"
          className={cn(
            'p-6 rounded-2xl border transition-colors',
            isDark ? 'bg-arv-surface-raised border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm'
          )}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className={cn(
                'p-3 rounded-xl shrink-0',
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)]' : 'bg-[color-mix(in_srgb,var(--arv-success)_12%,transparent)] text-[var(--arv-success)]'
              )}>
                <Award className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                  Civic Building
                </span>
                <h2 id="contribution-heading" className="text-xl font-bold mt-0.5 text-arv-ink dark:text-onmedia truncate">
                  {conAvailable ? `${con.band} Tier` : 'Contribution unavailable'}
                </h2>
              </div>
            </div>
            <div className="text-right shrink-0">
              {conAvailable ? (
                <>
                  <span className="text-2xl font-black text-[var(--arv-success)] dark:text-[var(--arv-success)] tabular-nums">{con.score}</span>
                  <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary block">Contribution</span>
                </>
              ) : (
                <span className="text-2xl font-black text-arv-ink-muted dark:text-arv-ink-secondary">—</span>
              )}
            </div>
          </div>

          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-3 leading-relaxed">
            Synthesizes publication velocity, community moderation participation, and patronage within Arvdoul.
          </p>
        </section>
      </main>
    </div>
  );
}
