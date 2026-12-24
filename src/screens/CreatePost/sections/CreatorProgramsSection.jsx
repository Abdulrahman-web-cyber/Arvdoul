// src/screens/CreatePost/sections/CreatorProgramsSection.jsx
import { logger as __log } from '../../../utils/Logger.js';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banknote, Coins, CreditCard } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext.jsx';
import { useCreatePostState } from '../CreatePostContext.jsx';
import { SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { resolveCreatorFlag } from '../../../services/profileReadModel.js';
import { getPayoutSettings } from '../../../services/monetizationService.js';
import useInViewport from '../../../hooks/useInViewport.js';

export default function CreatorProgramsSection() {
  const navigate = useNavigate();
  const { user, userProfile } = useAuth();
  const { state, dispatch } = useCreatePostState();
  const [payoutReady, setPayoutReady] = useState(null);
  const [sectionRef, sectionVisible] = useInViewport();

  useEffect(() => {
    setPayoutReady(null);
  }, [user?.uid]);

  const isCreator = resolveCreatorFlag(userProfile || {}, user || {}, userProfile?.level);
  const programs = state.creatorPrograms || {};

  useEffect(() => {
    let active = true;
    if (!user?.uid || !sectionVisible) return undefined;
    getPayoutSettings()
      .then((res) => {
        if (active) setPayoutReady(res?.status === 'ready');
      })
      .catch((err) => {
        // Non-blocking: payout onboarding status falls back to unknown
        __log.warn('[CreatorProgramsSection] Payout status read note:', err?.message);
        if (active) setPayoutReady(false);
      });
    return () => {
      active = false;
    };
  }, [user?.uid, sectionVisible]);

  const toggleProgram = (key) => {
    dispatch({
      type: 'SET_CREATOR_PROGRAMS',
      payload: { [key]: !programs[key] },
    });
  };

  return (
    <section
      ref={sectionRef}
      id="composer-section-programs"
      aria-labelledby="heading-programs"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-xs tabular-nums">
            06
          </span>
          <div>
            <h3 id="heading-programs" className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
              Creator Monetization &amp; Eligibility
            </h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Server-verified revenue eligibility separated across Arvdoul&apos;s three financial ledgers
            </p>
          </div>
        </div>
        <span
          className={`text-xs font-semibold ${
            isCreator ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
          }`}
        >
          {isCreator ? 'Creator Eligible' : 'Creator Onboarding Required for Ad Share'}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {[
          { key: 'enableGiftsForPost', label: 'Virtual gifts & creator tips', alwaysAllowed: true },
          { key: 'enableAdRevenueShare', label: 'Creator ad-revenue share pool', alwaysAllowed: false },
        ].map((item) => {
          const disabled = !item.alwaysAllowed && !isCreator;
          const checked = item.key === 'enableGiftsForPost' ? programs[item.key] !== false : Boolean(programs[item.key]);
          return (
            <label
              key={item.key}
              className={`flex items-center justify-between gap-3 p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_75%,transparent)] dark:bg-arv-surface-raised ${
                disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
              }`}
            >
              <span className="text-xs font-medium text-arv-ink dark:text-arv-ink">
                {item.label}
              </span>
              <input
                type="checkbox"
                disabled={disabled}
                checked={disabled ? false : checked}
                onChange={() => toggleProgram(item.key)}
                className="w-4 h-4 accent-arvdoul-indigo dark:accent-[var(--arv-brand-electric)] rounded"
              />
            </label>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <button
          type="button"
          onClick={() => navigate('/wallet')}
          className="p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-white dark:bg-arv-surface-raised text-left hover:border-arvdoul-indigo/40 dark:hover:border-[color-mix(in_srgb,var(--arv-brand-electric)_40%,transparent)] transition-colors"
        >
          <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">
            <span>Virtual Coins Wallet</span>
            <Coins className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
          </div>
          <p className="font-semibold text-arv-ink dark:text-arv-ink">Gifts, Tips &amp; Purchases</p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/creator-payout')}
          className="p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-white dark:bg-arv-surface-raised text-left hover:border-arvdoul-indigo/40 dark:hover:border-[color-mix(in_srgb,var(--arv-brand-electric)_40%,transparent)] transition-colors"
        >
          <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">
            <span>Creator Earnings Ledger</span>
            <Banknote className="w-3.5 h-3.5 text-[var(--arv-success)]" />
          </div>
          <p className="font-semibold text-arv-ink dark:text-arv-ink">
            {payoutReady ? 'Payouts Connected' : 'Manage Creator Payouts'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/ads/billing')}
          className="p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-white dark:bg-arv-surface-raised text-left hover:border-arvdoul-indigo/40 dark:hover:border-[color-mix(in_srgb,var(--arv-brand-electric)_40%,transparent)] transition-colors"
        >
          <div className="flex items-center justify-between text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">
            <span>Advertiser Billing</span>
            <CreditCard className="w-3.5 h-3.5 text-[var(--arv-info)]" />
          </div>
          <p className="font-semibold text-arv-ink dark:text-arv-ink">Separate Ad Spend Ledger</p>
        </button>
      </div>
    </section>
  );
}
