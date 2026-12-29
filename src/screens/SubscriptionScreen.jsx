// src/screens/SubscriptionScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { useState, useCallback, useMemo, useEffect } from "react";
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { formatMoneyMinor } from '../lib/displayValue.js';
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import { useNavigate, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '@context/AuthContext';
import { cn } from '../lib/utils';
import {
  getSubscriptionStatus,
  createSubscription,
  changeSubscriptionTier,
  cancelSubscription,
} from '../services/monetizationService.js';
import { callFunction, FUNCTIONS } from '../services/callableService.js';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { useFeatureFlag } from '../hooks/useFeatureFlag.js';
import { SUBSCRIPTION_TIERS } from '../shared/levelConfig.cjs';
import { getDailyUploadLimit } from '../shared/videoConfig.cjs';
import PaymentModal from '../components/Shared/PaymentModal';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { AlertTriangle, Receipt } from 'lucide-react';

// Ids, prices and monthly coin grants come from the shared config — the same
// table `functions/monetization.js#createSubscription` validates against.
// The feature bullets list ONLY what the server actually grants: the monthly
// coin credit (`creditSubscriptionCoins`).
const TIER_PRESENTATION = {
  basic: {
    name: 'Basic',
    description: 'For casual users who want an enhanced experience',
    popular: false,
    features: [],
  },
  pro: {
    name: 'Pro',
    description: 'For content creators who want to grow their audience',
    popular: true,
    features: [],
  },
  premium: {
    name: 'Premium',
    description: 'For professional creators and businesses',
    popular: false,
    features: [],
  },
};

const TIERS = Object.entries(SUBSCRIPTION_TIERS).map(([id, cfg]) => {
  const presentation = TIER_PRESENTATION[id] || { name: id, features: [] };
  return {
    id,
    name: presentation.name,
    description: presentation.description,
    popular: Boolean(presentation.popular),
    price: `$${(cfg.priceUsdCents / 100).toFixed(2)}`,
    priceUsdCents: cfg.priceUsdCents,
    period: '/month',
    features: [
      `${cfg.coinsPerMonth.toLocaleString()} coins monthly`,
      `${getDailyUploadLimit({ subscriptionTier: id })} Spark uploads per day`,
      'Premium member badge on your profile',
      ...(presentation.features || []),
    ],
  };
});

function formatSubscriptionDate(value, options) {
  if (!value) return null;
  const date = typeof value?.toDate === 'function'
    ? value.toDate()
    : typeof value?.seconds === 'number'
      ? new Date(value.seconds * 1000)
      : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, options);
}

export default function SubscriptionScreen() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { theme, resolvedTheme, isDark: ctxIsDark } = useTheme();
  const { user } = useAuth();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (resolvedTheme === 'dark' || resolvedTheme === 'midnight' || theme === 'dark' || theme === 'midnight');
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const coinPurchasesEnabled = useFeatureFlag('monetization.coin_purchases');
  const [loading, setLoading] = useState(null);
  const [selectedTier, setSelectedTier] = useState(null);
  const [currentSubscription, setCurrentSubscription] = useState(null);
  const [subDetails, setSubDetails] = useState(null);
  const [graceInfo, setGraceInfo] = useState({ inGracePeriod: false, gracePeriodEndsAt: null });
  const [billingHistory, setBillingHistory] = useState(null);
  const [showManage, setShowManage] = useState(false);

  const loadSubscription = useCallback(async () => {
    if (!user?.uid) return;
    try {
      const [statusRes, billingRes] = await Promise.allSettled([
        getSubscriptionStatus(),
        callFunction(FUNCTIONS.GET_USER_BILLING_HISTORY),
      ]);
      if (statusRes.status === 'fulfilled') {
        const status = statusRes.value;
        const activeTier = status?.active ? (status.tier || status.subscription?.tier || null) : null;
        setCurrentSubscription(activeTier);
        setSubDetails(status?.active ? (status.subscription || null) : null);
        setGraceInfo({
          inGracePeriod: Boolean(status?.inGracePeriod),
          gracePeriodEndsAt: status?.gracePeriodEndsAt || status?.subscription?.gracePeriodEndsAt || null,
        });
      } else {
        __log.warn('Subscription status read failed', statusRes.reason?.message);
      }
      if (billingRes.status === 'fulfilled' && billingRes.value?.success) {
        setBillingHistory(billingRes.value);
      }
    } catch (e) {
      __log.warn('Subscription status read failed', e?.message);
    }
  }, [user?.uid]);

  useEffect(() => {
    loadSubscription();
  }, [loadSubscription]);

  const handleSubscribe = useCallback(async (tier) => {
    if (!coinPurchasesEnabled) {
      toast.error('Memberships and coin checkouts are temporarily paused for maintenance.');
      return;
    }
    if (!user?.uid) {
      navigate('/login');
      return;
    }
    if (currentSubscription && currentSubscription !== tier.id) {
      const ok = await confirm({
        title: `Switch plan to ${tier.name}?`,
        description: `Your existing Stripe membership will switch to ${tier.name} (${tier.price}${tier.period}) with automatic proration. Monthly coin allocations update on your next renewal invoice.`,
        confirmText: `Switch to ${tier.name}`,
      });
      if (!ok) return;
      setLoading(tier.id);
      try {
        const res = await changeSubscriptionTier(tier.id, newIdempotencyKey());
        if (res?.success) {
          setCurrentSubscription(tier.id);
          toast.success(`Membership updated to ${tier.name}.`);
          window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', {
            detail: { userId: user.uid, source: 'subscription_screen' },
          }));
          await loadSubscription();
        } else {
          toast.error('Could not switch subscription tier.');
        }
      } catch (err) {
        toast.error(err?.message || 'Plan switch failed. Please try again.');
      } finally {
        setLoading(null);
      }
      return;
    }
    setSelectedTier(tier);
  }, [coinPurchasesEnabled, user?.uid, navigate, currentSubscription, confirm, loadSubscription]);

  const confirmSubscription = useCallback(async (paymentMethodId, helpers = {}) => {
    if (!selectedTier || loading) return;
    setLoading(selectedTier.id);
    try {
      const res = await createSubscription(selectedTier.id, paymentMethodId, helpers);
      if (res?.success) {
        setCurrentSubscription(selectedTier.id);
        toast.success(`Subscribed to ${selectedTier.name}! Coins credited.`);
        setSelectedTier(null);
        if (user?.uid) {
          window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', {
            detail: { userId: user.uid, source: 'subscription_screen' },
          }));
        }
        await loadSubscription();
      } else {
        throw new Error(res?.message || 'Subscription could not be completed.');
      }
    } finally {
      setLoading(null);
    }
  }, [selectedTier, loading, loadSubscription, user?.uid]);

  const handleCancel = useCallback(async () => {
    if (!user?.uid) return;
    const ok = await confirm({
      title: 'Cancel subscription?',
      description: 'You will keep access until the end of the billing period.',
      confirmText: 'Cancel subscription',
      tone: 'danger',
    });
    if (!ok) return;

    setLoading('cancel');
    try {
      const res = await cancelSubscription();
      if (res?.status === 'active' || res?.cancelAtPeriodEnd) {
        setSubDetails((prev) => ({ ...(prev || {}), cancelAtPeriodEnd: true, status: res?.status || 'active' }));
      } else {
        setCurrentSubscription(null);
        setSubDetails(null);
      }
      setShowManage(false);
      toast.success('Subscription will end at the end of your billing period');
      await loadSubscription();
    } catch (error) {
      toast.error(error?.message || 'Failed to cancel subscription');
    } finally {
      setLoading(null);
    }
  }, [user?.uid, confirm, loadSubscription]);

  const handleManage = useCallback(() => {
    setShowManage((prev) => !prev);
  }, []);

  const backgroundStyle = useMemo(() => ({
    background: brandCanvasBackground(isDark),
  }), [isDark]);

  return (
    <div
      className={cn(
        'min-h-[100dvh] pb-24 pt-4 px-4 transition-colors',
        isDark ? 'text-onmedia' : 'text-arv-ink'
      )}
      style={backgroundStyle}
    >
      {/* Header */}
      <motion.div
        initial={motionEnabled ? { opacity: 0, y: -20 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={motionEnabled ? undefined : { duration: 0 }}
        className="text-center mb-8"
      >
        <h1 className={cn(
          'text-3xl font-display font-bold mb-2',
          isDark ? 'text-onmedia' : 'text-arv-ink'
        )}>
          Choose Your Plan
        </h1>
        <p className={isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}>
          Monthly coin memberships backed by verified Stripe billing
        </p>
      </motion.div>

      {/* Feature Flag Pause Banner */}
      {!coinPurchasesEnabled && (
        <div className="max-w-4xl mx-auto mb-6 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] px-4 py-3 text-xs font-medium text-[var(--arv-warning)] dark:text-[var(--arv-warning)] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>New membership checkouts are temporarily paused by platform controls. Active renewals and coin balances remain unaffected.</span>
        </div>
      )}

      {/* Past-Due / Failed Invoice Attention Banner */}
      {(billingHistory?.subscription?.status === 'past_due' ||
        billingHistory?.subscription?.status === 'unpaid' ||
        billingHistory?.subscription?.lastFailedInvoice) && (
        <div
          role="alert"
          className="max-w-4xl mx-auto mb-6 rounded-2xl border border-[color-mix(in_srgb,var(--arv-error)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] px-4 py-3.5 text-xs text-[var(--arv-error)] dark:text-[var(--arv-error)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[var(--arv-error)] shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                Membership billing requires attention ({billingHistory.subscription.status || 'payment failed'})
              </p>
              <p className="mt-0.5 opacity-90">
                {billingHistory.subscription.lastFailedInvoice
                  ? `Invoice #${billingHistory.subscription.lastFailedInvoice} failed renewal.`
                  : 'Your latest subscription invoice could not be settled.'}{' '}
                {billingHistory.subscription.lastPaymentFailedAt
                  ? `Recorded ${formatSubscriptionDate(billingHistory.subscription.lastPaymentFailedAt) || 'recently'}. `
                  : ''}
                {graceInfo.inGracePeriod && graceInfo.gracePeriodEndsAt
                  ? `Grace access continues until ${formatSubscriptionDate(graceInfo.gracePeriodEndsAt, { dateStyle: 'medium', timeStyle: 'short' }) || 'the grace period ends'}. `
                  : ''}
                Update your payment method in billing or cancel auto-renewal to stop retries.
              </p>
            </div>
          </div>
          <Link
            to="/wallet"
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia font-semibold inline-flex items-center justify-center shrink-0 whitespace-nowrap"
          >
            Inspect Billing
          </Link>
        </div>
      )}

      {/* Current Subscription Badge */}
      {currentSubscription && (
        <motion.div
          initial={motionEnabled ? { opacity: 0, scale: 0.96 } : false}
          animate={{ opacity: 1, scale: 1 }}
          transition={motionEnabled ? undefined : { duration: 0 }}
          className="max-w-md mx-auto mb-8"
        >
          <div className={cn(
            'p-4 rounded-2xl border flex items-center justify-between gap-3',
            blurEnabled && 'backdrop-blur',
            isDark
              ? (blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] border-white/10 text-onmedia' : 'bg-arv-surface-raised border-white/12 text-onmedia')
              : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink shadow-sm'
          )}>
            <div>
              <p className={cn('text-xs uppercase tracking-wider font-semibold', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                Current Plan
              </p>
              <p className={cn('font-bold text-base', isDark ? 'text-onmedia' : 'text-arv-ink')}>
                {TIERS.find((t) => t.id === currentSubscription)?.name || currentSubscription}
              </p>
              {formatSubscriptionDate(subDetails?.currentPeriodEnd) && (
                <p className={cn('text-xs mt-0.5', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                  {subDetails?.cancelAtPeriodEnd ? 'Ends ' : 'Renews '}
                  {formatSubscriptionDate(subDetails.currentPeriodEnd)}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={handleManage}
              className="text-[var(--arv-info)] hover:underline text-sm font-semibold cursor-pointer min-h-[44px] px-2"
            >
              {showManage ? 'Close' : 'Manage'}
            </button>
          </div>
          {showManage && (
            <div className={cn(
              'mt-3 p-3.5 rounded-xl border flex items-center justify-between gap-3',
              isDark
                ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_70%,transparent)] border-white/10 text-arv-ink-muted'
                : 'bg-white border-arv-line text-arv-ink shadow-sm'
            )}>
              <p className={cn('text-xs', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                {subDetails?.cancelAtPeriodEnd
                  ? 'Cancellation scheduled. Your benefits remain active until the end of this period.'
                  : 'Your plan renews automatically. Cancel anytime.'}
              </p>
              <button
                type="button"
                onClick={handleCancel}
                disabled={loading === 'cancel' || Boolean(subDetails?.cancelAtPeriodEnd)}
                className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] text-xs font-semibold border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] disabled:opacity-50 transition-colors cursor-pointer shrink-0"
              >
                {subDetails?.cancelAtPeriodEnd
                  ? 'Cancellation scheduled'
                  : (loading === 'cancel' ? 'Cancelling…' : 'Cancel subscription')}
              </button>
            </div>
          )}
        </motion.div>
      )}

      {/* Pricing Cards */}
      <div className="max-w-4xl mx-auto grid gap-6 md:grid-cols-3">
        {TIERS.map((tier, index) => {
          const isCurrent = currentSubscription === tier.id;
          return (
            <motion.div
              key={tier.id}
              initial={motionEnabled ? { opacity: 0, y: 20 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={motionEnabled ? { delay: index * 0.08 } : { duration: 0 }}
              className={cn(
                'relative rounded-3xl p-6 border flex flex-col justify-between transition-all',
                blurEnabled && 'backdrop-blur',
                tier.popular
                  ? isDark
                    ? (blurEnabled ? 'border-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] shadow-xl' : 'border-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)] bg-arv-surface-raised shadow-lg')
                    : 'border-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)] bg-white shadow-lg'
                  : isDark
                    ? (blurEnabled ? 'border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-surface-raised)_70%,transparent)]' : 'border-white/12 bg-arv-surface-raised')
                    : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] bg-white shadow-sm'
              )}
            >
              <div>
                {/* Popular Badge */}
                {tier.popular && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                    <span
                      className="text-onmedia text-[11px] font-bold tracking-wider px-3.5 py-1 rounded-full shadow-md whitespace-nowrap"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      MOST POPULAR
                    </span>
                  </div>
                )}

                {/* Tier Header */}
                <div className="text-center mb-5 mt-1">
                  <h3 className={cn(
                    'text-xl font-bold mb-1',
                    isDark ? 'text-onmedia' : 'text-arv-ink'
                  )}>
                    {tier.name}
                  </h3>
                  <div className="flex items-baseline justify-center gap-1">
                    <span className={cn(
                      'text-4xl font-display font-bold tabular-nums',
                      isDark ? 'text-onmedia' : 'text-arv-ink'
                    )}>
                      {tier.price}
                    </span>
                    <span className={cn('text-sm', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                      {tier.period}
                    </span>
                  </div>
                  <p className={cn(
                    'text-sm mt-2 leading-relaxed',
                    isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
                  )}>
                    {tier.description}
                  </p>
                </div>

                {/* Features List */}
                <ul className="space-y-3 mb-6">
                  {tier.features.map((feature, i) => (
                    <li key={i} className="flex items-start gap-2.5">
                      <svg
                        className={cn(
                          'w-5 h-5 flex-shrink-0',
                          tier.popular ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-info)]'
                        )}
                        fill="currentColor"
                        viewBox="0 0 20 20"
                        aria-hidden="true"
                      >
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                      <span className={cn(
                        'text-sm',
                        isDark ? 'text-arv-ink-muted' : 'text-arv-ink'
                      )}>
                        {feature}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Subscribe Button */}
              <motion.button
                type="button"
                whileHover={motionEnabled ? { scale: isCurrent ? 1 : 1.01 } : undefined}
                whileTap={motionEnabled ? { scale: isCurrent ? 1 : 0.98 } : undefined}
                onClick={() => handleSubscribe(tier)}
                disabled={loading === tier.id || isCurrent || !coinPurchasesEnabled}
                style={!isCurrent && tier.popular ? { background: BRAND_GRADIENT } : undefined}
                className={cn(
                  'w-full min-h-[46px] py-3 px-4 rounded-2xl font-semibold text-sm transition-all duration-200 cursor-pointer disabled:opacity-50',
                  isCurrent
                    ? 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] border border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] cursor-default'
                    : tier.popular
                      ? 'text-onmedia shadow-lg hover:brightness-110'
                      : isDark
                        ? 'bg-white/[0.08] border border-white/10 text-onmedia hover:bg-white/[0.14]'
                        : 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:bg-[var(--arv-surface-pressed)]',
                  loading === tier.id && 'opacity-50 cursor-wait'
                )}
              >
                {loading === tier.id
                  ? 'Processing…'
                  : isCurrent
                    ? 'Current Plan'
                    : !coinPurchasesEnabled
                      ? 'Paused'
                      : currentSubscription
                        ? `Switch to ${tier.name}`
                        : `Subscribe to ${tier.name}`}
              </motion.button>
            </motion.div>
          );
        })}
      </div>

      {/* Subscription Invoices & Renewal History */}
      {user?.uid && billingHistory && (
        <section aria-labelledby="sub-invoices-heading" className="max-w-4xl mx-auto mt-8">
          <div className={cn(
            'rounded-2xl border p-5',
            isDark ? 'bg-arv-surface-raised border-white/[0.11]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm'
          )}>
            <h2 id="sub-invoices-heading" className="text-sm font-bold flex items-center gap-2 mb-3">
              <Receipt className="w-4 h-4 text-[var(--arv-info)] shrink-0" />
              <span>Membership Invoices</span>
            </h2>
            {(billingHistory.subscriptionInvoices || []).length === 0 ? (
              <p className={cn('text-xs', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                No membership invoices recorded for this account yet.
              </p>
            ) : (
              <div className={cn('divide-y', isDark ? 'divide-white/[0.07]' : 'divide-[var(--arv-border-subtle)]')}>
                {billingHistory.subscriptionInvoices.map((inv) => (
                  <div key={inv.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold capitalize truncate">
                        {inv.tier || 'Pro'} · {String(inv.billingReason || 'subscription').replace(/_/g, ' ')}
                      </p>
                      <p className={cn('text-[11px] font-mono tabular-nums', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                        #{inv.invoiceId} · {formatSubscriptionDate(inv.createdAt) || '—'}
                      </p>
                    </div>
                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <span className="font-bold block">
                        {formatMoneyMinor(inv.grossCents, inv.currency || 'USD')}
                      </span>
                      {Number(inv.taxCents || 0) > 0 && (
                        <span className="text-[10px] text-arv-ink-secondary dark:text-arv-ink-secondary">
                          incl. ${(inv.taxCents / 100).toFixed(2)} tax
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* FAQ Hint */}
      <motion.p
        initial={motionEnabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={motionEnabled ? { delay: 0.35 } : { duration: 0 }}
        className={cn(
          'text-center text-sm mt-8',
          isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
        )}
      >
        Questions?{' '}
        <Link to="/help" className="text-[var(--arv-info)] hover:underline font-medium">
          Contact Support
        </Link>
      </motion.p>

      {/* Stripe Checkout Modal */}
      <PaymentModal
        open={Boolean(selectedTier)}
        title={selectedTier ? `Subscribe to ${selectedTier.name}` : 'Subscribe'}
        amountLabel={selectedTier ? `${selectedTier.price}${selectedTier.period}` : ''}
        amountCents={selectedTier?.priceUsdCents}
        currency="usd"
        onConfirm={confirmSubscription}
        onClose={() => {
          if (!loading) setSelectedTier(null);
        }}
      />
    </div>
  );
}

