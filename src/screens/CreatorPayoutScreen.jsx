// src/screens/CreatorPayoutScreen.jsx

import { logIgnored } from '../utils/logIgnored.js';
import { useState, useEffect, useCallback, useMemo } from "react";
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '@context/ThemeContext';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { Banknote, DollarSign, TrendingUp, ShieldCheck, CreditCard, Sparkles, Clock, ArrowUpRight, RefreshCw, Wallet, Link2, Tag, Copy, Loader2, ExternalLink, CheckCircle2, Globe, FileText, Download, AlertTriangle } from "lucide-react";
import { getMonetizationService } from '../services/monetizationService';
import { getAnalyticsService } from '../services/analyticsService';
import creatorEarningsService from '../services/creatorEarningsService';
import { callFunction, FUNCTIONS } from '../services/callableService.js';
import { copyToClipboard } from '../utils/shareUtils';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { MIN_CREATOR_PAYOUT_MINOR } from '../shared/levelConfig.cjs';
import {
  getPayoutCountriesCatalog,
  validatePayoutJurisdiction,
  CREATOR_TAX_CLASSIFICATIONS,
} from '../shared/jurisdictionCatalog.cjs';
import { unknownNumber } from '../lib/unknownNumber.js';
import { resolveCreatorFlag } from '../services/profileReadModel.js';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useFeatureFlag } from '../hooks/useFeatureFlag.js';
import { logger } from '../utils/Logger.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

// The earnings breakdown must come from the real coin ledger, never a fixed
// ratio. Gifts/tips and ad revenue are credited with these reasons by
// functions/monetization.js; the split is a sum over actual transactions.
const GIFT_REASONS = [
  'gift',
  'tip',
  'super_thanks',
  'gift_received',
  'post_gift',
  'creator_tip',
  'vibe_gift_received',
  'live_gift',
  'live_tip',
  'video_gift',
  'chat_gift',
];
const AD_REASONS = ['ad_reward', 'ad_share', 'ad_revenue'];
const OTHER_EARNING_REASONS = ['poll_vote_reward', 'level_up_reward', 'subscription', 'purchase', 'bonus', 'reward', 'event_ticket', 'brand_collab'];

function sumCredits(items, reasons) {
  const matched = items.filter((tx) => reasons.includes(tx.reason));
  // An amount the ledger did not carry is unknown; summing it as 0 understated
  // the earnings and rendered a measured figure. Return unknown instead.
  let total = 0;
  for (const tx of matched) {
    const amount = unknownNumber(tx.amount);
    if (amount == null) return null;
    total += amount;
  }
  return total;
}

export default function CreatorPayoutScreen() {
  const navigate = useNavigate();
  const { user, userProfile, authInitialized } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const { blurEnabled, motionEnabled, tier } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();
  const creatorPayoutsEnabled = useFeatureFlag('monetization.creator_payouts');

  const creatorLevel = userProfile?.level ?? user?.level ?? null;
  const isCreator = resolveCreatorFlag(userProfile || {}, user || {}, creatorLevel);
  const creatorKnown = isCreator !== null && isCreator !== undefined;

  useEffect(() => {
    if (!authInitialized) return;
    if (!user) navigate('/login', { replace: true });
    else if (userProfile && creatorKnown && !isCreator) {
      toast.error('Creator payouts are available to creator accounts.');
      navigate('/profile', { replace: true });
    }
  }, [authInitialized, user, userProfile, creatorKnown, isCreator, navigate]);

  const [loading, setLoading] = useState(true);
  const [cashBalance, setCashBalance] = useState(null);
  const [payoutsLoadFailed, setPayoutsLoadFailed] = useState(false);
  const [payouts, setPayouts] = useState([]);
  const [earnings, setEarnings] = useState({ gifts: null, ads: null, other: null });
  const [stripeConnected, setStripeConnected] = useState(false);
  const [payoutAccountId, setPayoutAccountId] = useState(null);
  const [onboardingUrl, setOnboardingUrl] = useState(null);
  const [connectingStripe, setConnectingStripe] = useState(false);
  const [selectedCountry, setSelectedCountry] = useState('US');
  const [taxForm, setTaxForm] = useState({
    countryCode: 'US',
    classification: 'individual_us',
    taxFormStatus: 'unverified',
    legalEntityName: '',
  });
  const [savingTaxProfile, setSavingTaxProfile] = useState(false);
  const countryCatalog = useMemo(() => getPayoutCountriesCatalog(), []);
  const jurisdiction = useMemo(() => validatePayoutJurisdiction(selectedCountry), [selectedCountry]);

  // Server Creator Earnings Ledger + Affiliate Links & Promo Codes
  const [ledgerSummary, setLedgerSummary] = useState(null);
  const [ledgerEntries, setLedgerEntries] = useState([]);
  const [affiliateLinks, setAffiliateLinks] = useState([]);
  const [promoCodes, setPromoCodes] = useState([]);
  const [affiliateForm, setAffiliateForm] = useState({ label: '', destinationUrl: '', commissionRatePct: 10 });
  const [creatingLink, setCreatingLink] = useState(false);
  const [promoForm, setPromoForm] = useState({ code: '', discountText: '' });
  const [creatingPromo, setCreatingPromo] = useState(false);

  // Request payout state
  const [requestModal, setRequestModal] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    if (!authInitialized) return;
    if (!user?.uid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const monSvc = getMonetizationService();
      const anaSvc = getAnalyticsService();
      const [, earnRes, ledgerRes, assetsRes, cashRes, payoutRes, billingRes, payoutSettingsRes] = await raceWithTimeout(
        Promise.allSettled([
          Promise.resolve(null),
          anaSvc?.getCoinEarningHistory?.(user.uid, 200),
          creatorEarningsService.getEarningsLedger(30),
          creatorEarningsService.listAffiliateAssets(),
          creatorEarningsService.getCashBalance(),
          creatorEarningsService.getPayouts(25),
          callFunction(FUNCTIONS.GET_USER_BILLING_HISTORY),
          monSvc.getPayoutSettings(),
        ]),
        12000,
        { timeoutError: 'Loading payout data timed out.' }
      );

      if (cashRes.status === 'fulfilled' && cashRes.value?.success) {
        setCashBalance(cashRes.value);
      }
      if (payoutRes.status === 'fulfilled' && Array.isArray(payoutRes.value?.payouts)) {
        setPayouts(payoutRes.value.payouts);
      } else {
        // Coin ledger debits are not cash payouts; never relabel them as USD.
        setPayouts([]);
        setPayoutsLoadFailed(true);
      }
      let nextGifts = null;
      let nextAds = null;
      let nextOther = null;
      if (earnRes.status === 'fulfilled' && Array.isArray(earnRes.value)) {
        const earned = earnRes.value;
        nextGifts = sumCredits(earned, GIFT_REASONS);
        nextAds = sumCredits(earned, AD_REASONS);
        nextOther = sumCredits(earned, OTHER_EARNING_REASONS);
      }
      if (ledgerRes.status === 'fulfilled' && ledgerRes.value?.success) {
        const summary = ledgerRes.value.summary || null;
        setLedgerSummary(summary);
        setLedgerEntries(Array.isArray(ledgerRes.value.entries) ? ledgerRes.value.entries : []);
        const ledgerGiftCoins = unknownNumber(summary?.totalGiftCoins);
        if (ledgerGiftCoins != null && ledgerGiftCoins > 0) {
          nextGifts = nextGifts == null ? ledgerGiftCoins : Math.max(nextGifts, ledgerGiftCoins);
        }
      }
      setEarnings({ gifts: nextGifts, ads: nextAds, other: nextOther });
      if (assetsRes.status === 'fulfilled') {
        setAffiliateLinks(Array.isArray(assetsRes.value?.affiliateLinks) ? assetsRes.value.affiliateLinks : []);
        setPromoCodes(Array.isArray(assetsRes.value?.promoCodes) ? assetsRes.value.promoCodes : []);
      }
      const taxData = billingRes.status === 'fulfilled' && billingRes.value?.success
        ? billingRes.value.creatorTaxProfile
        : null;
      if (taxData) {
        setTaxForm({
          countryCode: taxData.taxCountry || 'US',
          classification: taxData.classification || 'individual_us',
          taxFormStatus: taxData.taxFormStatus || 'unverified',
          legalEntityName: taxData.legalEntityName || '',
        });
        if (taxData.taxCountry) {
          setSelectedCountry(taxData.taxCountry);
        }
      }
      if (payoutSettingsRes.status === 'fulfilled') {
        const settings = payoutSettingsRes.value;
        setStripeConnected(settings?.status === 'ready');
        setPayoutAccountId(settings?.stripeAccountId || null);
        if (!taxData?.taxCountry && settings?.countryCode) {
          setSelectedCountry(settings.countryCode);
          setTaxForm((prev) => ({ ...prev, countryCode: settings.countryCode }));
        }
      } else {
        logger.warn('Failed to load payout settings', { error: payoutSettingsRes.reason?.message });
        setStripeConnected(false);
        setPayoutAccountId(null);
      }
    } catch (err) {
      logger.warn('Failed to load creator payout data', { error: err?.message });
    } finally {
      setLoading(false);
    }
  }, [user?.uid, authInitialized]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!user?.uid) return undefined;
    const onBalanceUpdated = (evt) => {
      if (!evt?.detail?.userId || evt.detail.userId === user.uid) {
        loadData();
      }
    };
    window.addEventListener('arvdoul:balance_updated', onBalanceUpdated);
    return () => window.removeEventListener('arvdoul:balance_updated', onBalanceUpdated);
  }, [user?.uid, loadData]);

  const handleCreateAffiliateLink = async (e) => {
    e.preventDefault();
    if (!affiliateForm.label.trim() || !affiliateForm.destinationUrl.trim() || creatingLink) return;
    setCreatingLink(true);
    try {
      await creatorEarningsService.createAffiliateLink({
        label: affiliateForm.label.trim(),
        destinationUrl: affiliateForm.destinationUrl.trim(),
        commissionRatePct: Number(affiliateForm.commissionRatePct) || 10,
      });
      toast.success('Affiliate link created');
      setAffiliateForm({ label: '', destinationUrl: '', commissionRatePct: 10 });
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Could not create affiliate link');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleCreatePromoCode = async (e) => {
    e.preventDefault();
    if (!promoForm.code.trim() || creatingPromo) return;
    setCreatingPromo(true);
    try {
      await creatorEarningsService.createPromoCode({
        code: promoForm.code.trim().toUpperCase(),
        discountText: promoForm.discountText.trim(),
      });
      toast.success('Promo code created');
      setPromoForm({ code: '', discountText: '' });
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Could not create promo code');
    } finally {
      setCreatingPromo(false);
    }
  };

  const handleConnectStripe = async () => {
    if (!user?.uid) {
      toast.error('Sign in to connect a payout account');
      return;
    }
    if (!jurisdiction.allowed) {
      toast.error(jurisdiction.reason || 'Payouts are not supported in the selected country yet.');
      return;
    }
    setConnectingStripe(true);
    try {
      // Stripe Express onboarding via the Cloud Function
      // (functions/monetization.js createPayoutAccount). No timers, no
      // simulated success — the account is only "connected" once the server
      // reports `payouts_enabled`, so we re-read the real status afterwards
      // rather than trusting the creation response (which is returned before
      // onboarding and is not proof of a payable account).
      const returnUrl = `${window.location.origin}/creator-payout`;
      const result = await getMonetizationService().createPayoutAccount(jurisdiction.code, returnUrl);
      if (result?.onboardingUrl) {
        setOnboardingUrl(result.onboardingUrl);
        toast.info('Your Stripe onboarding link is ready below.');
      } else if (!result?.success && !result?.accountId) {
        toast.error(result?.message || 'Could not create the payout account. Is the Cloud Function deployed?');
        return;
      } else {
        toast.info('Onboarding link unavailable — reload once onboarding completes.');
      }
      // Re-read the authoritative status; only `ready` means payable.
      try {
        const settings = await getMonetizationService().getPayoutSettings();
        const connected = settings?.status === 'ready';
        setStripeConnected(connected);
        setPayoutAccountId(settings?.stripeAccountId || null);
        if (connected) {
          setOnboardingUrl(null);
          toast.success('Payout account connected');
        }
      } catch (error) { logIgnored('src/screens/CreatorPayoutScreen.jsx:292')(error);
        // Status stays as previously loaded; the reload will reconcile.
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to connect payout account. The Stripe Connect Cloud Function must be deployed.');
    } finally {
      setConnectingStripe(false);
    }
  };

  const handleSaveTaxProfile = async (e) => {
    e.preventDefault();
    if (!user?.uid || savingTaxProfile) return;
    setSavingTaxProfile(true);
    try {
      const res = await callFunction(FUNCTIONS.UPDATE_CREATOR_TAX_PROFILE, {
        countryCode: taxForm.countryCode,
        classification: taxForm.classification,
        legalEntityName: taxForm.legalEntityName.trim(),
      });
      if (res?.success) {
        if (res.creatorTaxProfile?.taxCountry) {
          setSelectedCountry(res.creatorTaxProfile.taxCountry);
        }
        if (res.creatorTaxProfile) {
          setTaxForm((prev) => ({
            ...prev,
            countryCode: res.creatorTaxProfile.taxCountry || prev.countryCode,
            classification: res.creatorTaxProfile.classification || prev.classification,
            taxFormStatus: res.creatorTaxProfile.taxFormStatus || 'declared',
            legalEntityName: res.creatorTaxProfile.legalEntityName ?? prev.legalEntityName,
          }));
        }
        toast.success('Creator tax declaration profile saved.');
      } else {
        toast.error('Could not update tax declaration profile.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to update tax declaration profile.');
    } finally {
      setSavingTaxProfile(false);
    }
  };

  const handleExportEarningsCsv = () => {
    if (payouts.length === 0 && ledgerEntries.length === 0) {
      toast.info('No payouts or earnings entries to export yet.');
      return;
    }
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['record_type', 'id', 'date', 'source_or_reason', 'amount_usd', 'coins', 'currency', 'status']];
    for (const p of payouts) {
      const minor = unknownNumber(p.amountMinor);
      const amtUsd = minor != null ? (minor / 100).toFixed(2) : (unknownNumber(p.amount) != null ? String(p.amount) : '');
      const dt = p.createdAt?.toDate ? p.createdAt.toDate().toISOString() : (p.createdAt || '');
      rows.push(['payout', p.id || '', dt, p.reason || 'Creator Withdrawal', amtUsd, '', p.currency || 'USD', p.status || p.state || '']);
    }
    for (const entry of ledgerEntries) {
      const amtUsd = entry.amountCents != null ? (Number(entry.amountCents) / 100).toFixed(2) : '';
      const coinsVal = entry.coinsEquivalent ?? entry.amountCoins ?? '';
      const dt = entry.createdAt?.toDate ? entry.createdAt.toDate().toISOString() : (entry.createdAt || '');
      rows.push(['earning', entry.id || '', dt, entry.sourceType || entry.source || entry.type || '', amtUsd, coinsVal, entry.currency || 'USD', entry.status || '']);
    }
    const csv = rows.map((r) => r.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `arvdoul-creator-earnings-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success('Creator earnings & payouts CSV exported.');
  };

  const handleRequestPayout = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!creatorPayoutsEnabled) {
      toast.error('Creator payout requests are temporarily paused for maintenance.');
      return;
    }
    const amountMinor = Math.round(Number(withdrawAmount) * 100);
    const availableMinor = unknownNumber(cashBalance?.availableMinor);
    if (availableMinor == null) {
      toast.error('Available creator earnings could not be read. Retry before requesting a payout.');
      return;
    }
    if (!Number.isFinite(amountMinor) || amountMinor < MIN_CREATOR_PAYOUT_MINOR) {
      toast.error(`Minimum payout is $${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)}.`);
      return;
    }
    if (amountMinor > availableMinor) {
      toast.error('Payout amount exceeds your available creator earnings.');
      return;
    }
    if (!stripeConnected || !payoutAccountId) {
      toast.error('Connect a Stripe payout account before requesting a payout.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await creatorEarningsService.requestPayout({
        amountMinor,
        currency: cashBalance?.currency || 'USD',
        idempotencyKey: newIdempotencyKey(),
      });
      if (res?.success) {
        toast.success('Payout request submitted for review. The transfer is sent only after approval.');
        setRequestModal(false);
        setWithdrawAmount('');
        loadData();
      } else {
        toast.error(res?.message || 'Payout request failed.');
      }
    } catch (err) {
      toast.error(err?.message || 'Payout request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const availableMinor = unknownNumber(cashBalance?.availableMinor);
  const estimatedUsd = availableMinor == null ? null : (availableMinor / 100).toFixed(2);
  const eligibleForPayout = availableMinor != null && availableMinor >= MIN_CREATOR_PAYOUT_MINOR;
  const progressPercent = availableMinor == null
    ? 0
    : Math.min(100, Math.round((availableMinor / MIN_CREATOR_PAYOUT_MINOR) * 100));

  return (
    <div
      data-material-tier={tier}
      className={cn(
        "min-h-[100dvh] pb-24 transition-colors",
        'arv-page'
      )}
    >
      <main className="max-w-4xl mx-auto px-4 py-4 sm:py-6 space-y-6">
        {/* In-page utility bar (TopAppBar handles main app title and back navigation) */}
        <div className="flex items-center justify-between gap-3">
          {!hasTopAppBar && (
            <div>
              <h2 className="text-lg font-extrabold tracking-tight flex items-center gap-2 text-arv-ink dark:text-onmedia">
                <Banknote className="w-5 h-5 text-[var(--arv-success)] shrink-0" />
                <span>Creator Payouts</span>
              </h2>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">Monetization and direct revenue earnings</p>
            </div>
          )}
          <button
            type="button"
            onClick={loadData}
            className={cn(
              "min-h-[44px] px-3.5 py-2 rounded-xl border flex items-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0",
              isDark ? "border-white/[0.1] bg-arv-surface-raised hover:bg-white/[0.06] text-arv-ink-muted" : "border-arv-line bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink"
            )}
          >
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            <span>Refresh</span>
          </button>
        </div>

        {/* 3-Ledger Architecture Strip */}
        <nav aria-label="Financial Ledgers" className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => navigate('/wallet')}
            className={cn(
              'p-3 rounded-2xl border text-left transition-colors cursor-pointer',
              isDark ? 'bg-arv-surface-raised border-white/[0.08] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-white border-arv-line hover:border-[var(--arv-brand-violet)]'
            )}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-arv-ink-secondary dark:text-arv-ink-secondary block">Ledger 1</span>
            <span className="text-xs font-bold text-arv-ink dark:text-onmedia block truncate mt-0.5">Virtual Coins</span>
          </button>
          <div className={cn(
            'p-3 rounded-2xl border text-left',
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)]'
          )}>
            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-brand-violet)] block">Active Ledger</span>
            <span className="text-xs font-bold text-arv-ink dark:text-onmedia block truncate mt-0.5">Creator Earnings</span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/ads/billing')}
            className={cn(
              'p-3 rounded-2xl border text-left transition-colors cursor-pointer',
              isDark ? 'bg-arv-surface-raised border-white/[0.08] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]' : 'bg-white border-arv-line hover:border-[var(--arv-brand-violet)]'
            )}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-arv-ink-secondary dark:text-arv-ink-secondary block">Ledger 3</span>
            <span className="text-xs font-bold text-arv-ink dark:text-onmedia block truncate mt-0.5">Ad Spend &amp; Billing</span>
          </button>
        </nav>

        {/* Earnings Card */}
        <div
          className="relative overflow-hidden rounded-3xl p-6 sm:p-7 text-onmedia shadow-xl"
          style={{ background: BRAND_GRADIENT }}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
            <div>
              <span className="text-[11px] uppercase font-bold tracking-widest text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Available Creator Earnings</span>
              <div className="flex items-baseline gap-2.5 mt-1 flex-wrap">
                <h2 className="text-4xl font-extrabold tracking-tight tabular-nums">
                  {estimatedUsd == null ? '—' : `$${estimatedUsd}`}
                </h2>
                <span className="text-base font-medium text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">USD</span>
                {Number(cashBalance?.pendingMinor || 0) > 0 && (
                  <span className="text-xs font-semibold text-[var(--arv-warning)] ml-1 tabular-nums">
                    +${(Number(cashBalance.pendingMinor) / 100).toFixed(2)} pending release
                  </span>
                )}
              </div>
              <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] mt-2 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[var(--arv-success)] shrink-0" />
                <span>Server-verified ledger · payouts reviewed before settlement</span>
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setRequestModal(true)}
                disabled={!eligibleForPayout || !creatorPayoutsEnabled}
                className={cn(
                  "min-h-[44px] px-5 py-2.5 rounded-xl font-bold text-xs shadow-lg transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0",
                  eligibleForPayout && creatorPayoutsEnabled
                    ? "bg-white text-[var(--arv-info)] hover:bg-[var(--arv-surface-hover)] active:scale-95"
                    : "bg-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] cursor-not-allowed"
                )}
              >
                <DollarSign className="w-4 h-4" />
                <span>{creatorPayoutsEnabled ? 'Request Payout' : 'Payouts Paused'}</span>
              </button>
            </div>
          </div>

          {!creatorPayoutsEnabled && (
            <div className="mt-4 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] bg-black/25 px-3.5 py-2.5 text-xs font-medium text-[var(--arv-warning)]">
              Creator payout disbursements are temporarily paused for treasury review. Earnings continue accruing normally.
            </div>
          )}

          {/* Threshold Progress */}
          <div className="mt-6 pt-4 border-t border-white/15">
            <div className="flex justify-between text-xs font-semibold mb-1.5 tabular-nums">
              <span>Payout Threshold (${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)})</span>
              <span>{progressPercent}% Complete</span>
            </div>
            <div className="w-full h-2 rounded-full bg-black/25 overflow-hidden">
              <div
                className="h-full bg-[var(--arv-success)] rounded-full transition-all duration-500"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        </div>

        {/* Payout Method Status & Country Jurisdiction */}
        <div className={cn(
          "rounded-2xl border p-5 transition-colors space-y-4",
          isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
        )}>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-sm text-arv-ink dark:text-onmedia">Payout Account</h3>
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                  {stripeConnected
                    ? `Stripe Express account connected & active (${selectedCountry})`
                    : 'Select your country of residence & connect Stripe Express'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleConnectStripe}
              disabled={connectingStripe || stripeConnected || !jurisdiction.allowed}
              className={cn(
                "min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-55 disabled:cursor-not-allowed",
                stripeConnected
                  ? "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]"
                  : "text-onmedia hover:opacity-95 active:scale-95"
              )}
              style={!stripeConnected ? { background: BRAND_GRADIENT } : undefined}
            >
              {connectingStripe ? (
                <span>Connecting...</span>
              ) : stripeConnected ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Connected</span>
                </>
              ) : !jurisdiction.allowed ? (
                <span>Region Unavailable</span>
              ) : (
                <span>Connect Stripe ({jurisdiction.code})</span>
              )}
            </button>
          </div>

          {/* Payout Country Selector */}
          <div className={cn(
            "pt-4 border-t grid grid-cols-1 md:grid-cols-2 gap-3 items-start",
            isDark ? "border-white/[0.08]" : "border-arv-line"
          )}>
            <div>
              <label htmlFor="payout-country-select" className="text-xs font-semibold flex items-center gap-1.5 mb-1.5">
                <Globe className="w-3.5 h-3.5 text-[var(--arv-info)]" />
                <span>Payout Country / Jurisdiction</span>
              </label>
              <select
                id="payout-country-select"
                value={selectedCountry}
                disabled={stripeConnected}
                onChange={(e) => {
                  const nextCode = e.target.value;
                  setSelectedCountry(nextCode);
                  setTaxForm((prev) => ({
                    ...prev,
                    countryCode: nextCode,
                    classification: nextCode === 'US'
                      ? (prev.classification.endsWith('_us') ? prev.classification : 'individual_us')
                      : (prev.classification.startsWith('non_us') ? prev.classification : 'non_us_individual'),
                  }));
                }}
                className={cn(
                  "w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-xs outline-none",
                  isDark ? "bg-black/30 border-white/[0.12] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                )}
              >
                <optgroup label="Supported Stripe Connect Jurisdictions">
                  {countryCatalog.supported.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name} ({c.code} · {c.currency})
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Waitlist / Currently Restricted Jurisdictions">
                  {countryCatalog.restricted.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name} ({c.code} · Unavailable)
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
            <div className={cn(
              "p-3 rounded-xl border text-xs leading-relaxed",
              jurisdiction.allowed
                ? (isDark ? "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_25%,transparent)] text-[var(--arv-success)]" : "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[var(--arv-success)] text-[var(--arv-success)]")
                : (isDark ? "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)]" : "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[var(--arv-warning)] text-[var(--arv-warning)]")
            )}>
              <div className="font-semibold flex items-center gap-1.5">
                {!jurisdiction.allowed && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                <span>{jurisdiction.allowed ? `${jurisdiction.name} · ${jurisdiction.currency}` : jurisdiction.reason}</span>
              </div>
              <p className="mt-1 opacity-90">{jurisdiction.guidance}</p>
            </div>
          </div>

          {onboardingUrl && !stripeConnected && (
            <div className={cn(
              "pt-4 border-t flex flex-col sm:flex-row sm:items-center justify-between gap-3",
              isDark ? "border-white/[0.08]" : "border-arv-line"
            )}>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink">
                Complete your Stripe Express verification, then tap Refresh above once finished.
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={onboardingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia inline-flex items-center gap-1.5 hover:opacity-95"
                >
                  <span>Continue Stripe Onboarding</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    await copyToClipboard(onboardingUrl);
                    toast.success('Stripe onboarding link copied');
                  }}
                  aria-label="Copy Stripe onboarding link"
                  className={cn(
                    "min-h-[44px] min-w-[44px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer",
                    isDark ? "border-white/[0.12] bg-white/[0.05] text-arv-ink-muted" : "border-arv-line bg-arv-canvas-elevated text-arv-ink"
                  )}
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Creator Tax Declaration Profile */}
        <section className={cn(
          "rounded-2xl border p-5 space-y-4",
          isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
        )}>
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h3 className="font-bold text-sm flex items-center gap-2 text-arv-ink dark:text-onmedia">
                <FileText className="w-4 h-4 text-[var(--arv-info)]" />
                <span>Creator Tax Classification &amp; Declaration</span>
              </h3>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5">
                Government TIN / SSN / EIN verification is collected exclusively inside Stripe Connect onboarding — Arvdoul never stores raw tax IDs.
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveTaxProfile} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="block space-y-1">
              <span className="font-semibold text-arv-ink-secondary dark:text-arv-ink">Tax Residence Country</span>
              <select
                aria-label="Tax residence country"
                value={taxForm.countryCode}
                onChange={(e) => setTaxForm((f) => ({ ...f, countryCode: e.target.value }))}
                className={cn(
                  "w-full min-h-[44px] px-3 py-2 rounded-xl border outline-none",
                  isDark ? "bg-black/30 border-white/[0.12] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                )}
              >
                {[...countryCatalog.supported, ...countryCatalog.restricted].map((c) => (
                  <option key={`tax-${c.code}`} value={c.code}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-semibold text-arv-ink-secondary dark:text-arv-ink">Tax Classification</span>
              <select
                aria-label="Tax classification"
                value={taxForm.classification}
                onChange={(e) => setTaxForm((f) => ({ ...f, classification: e.target.value }))}
                className={cn(
                  "w-full min-h-[44px] px-3 py-2 rounded-xl border outline-none",
                  isDark ? "bg-black/30 border-white/[0.12] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                )}
              >
                {Object.values(CREATOR_TAX_CLASSIFICATIONS).map((cls) => (
                  <option key={cls.id} value={cls.id}>{cls.label}</option>
                ))}
              </select>
            </label>

            <div className="block space-y-1">
              <span className="font-semibold text-arv-ink-secondary dark:text-arv-ink">Declaration Status</span>
              <div
                aria-label="Tax declaration status"
                className={cn(
                  "w-full min-h-[44px] px-3 py-2.5 rounded-xl border text-sm",
                  isDark ? "bg-black/30 border-white/[0.12] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                )}
              >
                {taxForm.taxFormStatus === 'w9_confirmed'
                  ? 'W-9 submitted on Stripe'
                  : taxForm.taxFormStatus === 'w8ben_confirmed'
                    ? 'W-8BEN submitted on Stripe'
                    : 'Self-declared profile'}
              </div>
              <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">
                Tax forms are confirmed by Stripe during onboarding; Arvdoul never stores raw tax IDs.
              </p>
            </div>

            <label className="block space-y-1">
              <span className="font-semibold text-arv-ink-secondary dark:text-arv-ink">Legal Name / Business</span>
              <input
                aria-label="Legal name or business"
                type="text"
                maxLength={120}
                value={taxForm.legalEntityName}
                onChange={(e) => setTaxForm((f) => ({ ...f, legalEntityName: e.target.value }))}
                placeholder="Optional legal entity name"
                className={cn(
                  "w-full min-h-[44px] px-3 py-2 rounded-xl border outline-none",
                  isDark ? "bg-black/30 border-white/[0.12] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                )}
              />
            </label>

            <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
              <button
                type="submit"
                disabled={savingTaxProfile}
                style={{ background: BRAND_GRADIENT }}
                className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-onmedia inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {savingTaxProfile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{savingTaxProfile ? 'Saving…' : 'Save Tax Declaration'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Breakdown Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className={cn(
            "rounded-2xl border p-4",
            isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
          )}>
            <div className="flex items-center justify-between text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">
              <span>Gifts &amp; Tips</span>
              <Sparkles className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
            </div>
            <p className="text-xl font-bold tabular-nums text-arv-ink dark:text-onmedia">
              {earnings.gifts == null ? '—' : earnings.gifts.toLocaleString()} <span className="text-xs font-normal text-arv-ink-secondary dark:text-arv-ink-secondary">Coins</span>
            </p>
          </div>

          <div className={cn(
            "rounded-2xl border p-4",
            isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
          )}>
            <div className="flex items-center justify-between text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">
              <span>Ad Revenue Share</span>
              <TrendingUp className="w-3.5 h-3.5 text-[var(--arv-success)]" />
            </div>
            <p className="text-xl font-bold tabular-nums text-arv-ink dark:text-onmedia">
              {earnings.ads == null ? '—' : earnings.ads.toLocaleString()} <span className="text-xs font-normal text-arv-ink-secondary dark:text-arv-ink-secondary">Coins</span>
            </p>
            {Number(ledgerSummary?.totalCashCents || 0) > 0 && (
              <p className="text-[11px] font-semibold text-[var(--arv-success)] tabular-nums mt-0.5">
                +${(Number(ledgerSummary.totalCashCents) / 100).toFixed(2)} USD Rev-Share
              </p>
            )}
          </div>

          <div className={cn(
            "rounded-2xl border p-4",
            isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
          )}>
            <div className="flex items-center justify-between text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-1">
              <span>Lifetime Withdrawn</span>
              <Clock className="w-3.5 h-3.5 text-[var(--arv-info)]" />
            </div>
            <p className="text-xl font-bold tabular-nums text-arv-ink dark:text-onmedia">
              {ledgerSummary?.totalPaidCents == null ? '—' : `$${(Number(ledgerSummary.totalPaidCents) / 100).toFixed(2)}`} <span className="text-xs font-normal text-arv-ink-secondary dark:text-arv-ink-secondary">USD</span>
            </p>
          </div>
        </div>

        {/* Payout History */}
        <div className={cn(
          "rounded-2xl border p-5",
          isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
        )}>
          <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
            <h3 className="font-bold text-base flex items-center gap-2">
              <Clock className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span>Payout &amp; Withdrawal History</span>
            </h3>
            <button
              type="button"
              onClick={handleExportEarningsCsv}
              disabled={payouts.length === 0 && ledgerEntries.length === 0}
              className={cn(
                "min-h-[44px] px-3.5 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
                isDark ? "border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-arv-ink-muted" : "border-arv-line bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] text-arv-ink"
              )}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>

          {payoutsLoadFailed ? (
            <div className="text-center py-10">
              <Wallet className="w-10 h-10 arv-text-secondary mx-auto mb-2 opacity-50" />
              <p className="text-sm font-semibold">Payout history could not be loaded</p>
              <p className="text-xs arv-text-secondary mt-1">This is a read failure, not an empty history. Retry before treating it as zero payouts.</p>
            </div>
          ) : payouts.length === 0 ? (
            <div className="text-center py-10">
              <Wallet className="w-10 h-10 arv-text-secondary mx-auto mb-2 opacity-50" />
              <p className="text-sm font-semibold">No withdrawals yet</p>
              <p className="text-xs arv-text-secondary mt-1">
                When your available earnings reach ${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)}, you can request a cash payout.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/5">
              {payouts.map((tx, idx) => (
                <div key={tx.id || idx} className="py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] flex items-center justify-center">
                      <ArrowUpRight className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold capitalize">{tx.reason || 'Creator Withdrawal'}</p>
                      <p className="text-xs arv-text-secondary">
                        {(() => {
                          if (!tx.createdAt) return '—';
                          const d = tx.createdAt?.toDate ? tx.createdAt.toDate() : new Date(tx.createdAt);
                          return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
                        })()}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    {(() => {
                      const minor = unknownNumber(tx.amountMinor);
                      const amt = minor != null ? minor / 100 : unknownNumber(tx.amount);
                      const label = amt == null ? '—' : `-$${amt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                      const state = String(tx.status || tx.state || '').toLowerCase();
                      // Never assert "Completed" for a withdrawal the ledger
                      // does not mark settled; an unknown state shows no badge.
                      const badge = state === 'completed' || state === 'settled' || state === 'paid'
                        ? { text: state === 'paid' ? 'Paid' : 'Completed', cls: 'text-[var(--arv-success)] bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)]' }
                        : state === 'pending' || state === 'processing' || state === 'pending_review' || state === 'requested'
                          ? { text: state === 'pending_review' ? 'In Review' : 'Pending', cls: 'text-[var(--arv-warning)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)]' }
                          : state === 'failed' || state === 'rejected'
                            ? { text: 'Failed', cls: 'text-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]' }
                            : null;
                      return (
                        <>
                          <p className="text-sm font-bold text-[var(--arv-success)]">{label}</p>
                          {badge && (
                            <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${badge.cls}`}>
                              {badge.text}
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Affiliate Links & Promo Codes */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className={cn(
            "rounded-2xl border p-5 space-y-4",
            isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
          )}>
            <h3 className="font-bold text-base flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              Affiliate Links ({affiliateLinks.length})
            </h3>
            <form onSubmit={handleCreateAffiliateLink} className="space-y-2.5">
              <input
                aria-label="Affiliate link label"
                type="text"
                required
                value={affiliateForm.label}
                onChange={(e) => setAffiliateForm((f) => ({ ...f, label: e.target.value }))}
                placeholder="Product or partner label"
                className={cn(
                  "w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-xs outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  isDark ? "bg-white/[0.04] border-white/[0.1] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                )}
              />
              <div className="flex gap-2">
                <input
                  aria-label="Destination URL"
                  type="url"
                  required
                  value={affiliateForm.destinationUrl}
                  onChange={(e) => setAffiliateForm((f) => ({ ...f, destinationUrl: e.target.value }))}
                  placeholder="https://partner.example.com/item"
                  className={cn(
                    "flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border text-xs outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isDark ? "bg-white/[0.04] border-white/[0.1] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                  )}
                />
                <input
                  aria-label="Commission percentage"
                  type="number"
                  min="1"
                  max="80"
                  value={affiliateForm.commissionRatePct}
                  onChange={(e) => setAffiliateForm((f) => ({ ...f, commissionRatePct: e.target.value }))}
                  className={cn(
                    "w-20 min-h-[44px] px-3 py-2 rounded-xl border text-xs outline-none tabular-nums focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isDark ? "bg-white/[0.04] border-white/[0.1] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                  )}
                />
              </div>
              <button
                type="submit"
                disabled={creatingLink}
                style={{ background: BRAND_GRADIENT }}
                className="w-full min-h-[44px] py-2.5 rounded-xl text-xs font-bold text-onmedia flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {creatingLink && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{creatingLink ? 'Creating…' : 'Create Affiliate Link'}</span>
              </button>
            </form>
            {affiliateLinks.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-arv-line dark:border-white/[0.06]">
                {affiliateLinks.map((lnk) => (
                  <div key={lnk.id} className="p-3 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold truncate">{lnk.label}</p>
                      <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                        {lnk.clicks ?? 0} clicks · {lnk.conversions ?? 0} conversions · {lnk.commissionRatePct ?? 10}%
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Copy link ${lnk.label}`}
                      onClick={async () => {
                        await copyToClipboard(lnk.destinationUrl);
                        toast.success('Affiliate URL copied');
                      }}
                      className="min-h-[44px] min-w-[44px] p-2 rounded-lg border border-arv-line dark:border-white/10 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 cursor-pointer shrink-0 flex items-center justify-center"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className={cn(
            "rounded-2xl border p-5 space-y-4",
            isDark ? "bg-arv-surface-raised border-white/[0.08]" : "bg-white border-arv-line shadow-sm"
          )}>
            <h3 className="font-bold text-base flex items-center gap-2">
              <Tag className="w-4 h-4 text-[var(--arv-warning)]" />
              Promo Codes &amp; Ledger ({promoCodes.length})
            </h3>
            <form onSubmit={handleCreatePromoCode} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <input
                  aria-label="Promo code"
                  type="text"
                  required
                  value={promoForm.code}
                  onChange={(e) => setPromoForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
                  placeholder="ARVDOUL20"
                  className={cn(
                    "min-h-[44px] px-3.5 py-2 rounded-xl border text-xs font-mono uppercase outline-none",
                    isDark ? "bg-white/[0.04] border-white/[0.1] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                  )}
                />
                <input
                  aria-label="Discount description"
                  type="text"
                  value={promoForm.discountText}
                  onChange={(e) => setPromoForm((f) => ({ ...f, discountText: e.target.value }))}
                  placeholder="20% off first order"
                  className={cn(
                    "min-h-[44px] px-3.5 py-2 rounded-xl border text-xs outline-none",
                    isDark ? "bg-white/[0.04] border-white/[0.1] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                  )}
                />
              </div>
              <button
                type="submit"
                disabled={creatingPromo}
                style={{ background: BRAND_GRADIENT }}
                className="w-full min-h-[44px] py-2.5 rounded-xl text-xs font-bold text-onmedia flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {creatingPromo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{creatingPromo ? 'Creating…' : 'Create Promo Code'}</span>
              </button>
            </form>
            {promoCodes.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {promoCodes.map((pc) => (
                  <button
                    type="button"
                    key={pc.id}
                    onClick={async () => {
                      await copyToClipboard(pc.code);
                      toast.success(`Copied ${pc.code}`);
                    }}
                    className="min-h-[44px] px-3 py-1.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] text-xs font-mono font-bold text-[var(--arv-warning)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>{pc.code}</span>
                    {pc.discountText && <span className="font-sans font-normal text-arv-ink-secondary dark:text-arv-ink-secondary">· {pc.discountText}</span>}
                  </button>
                ))}
              </div>
            )}

            <div className="pt-3 border-t border-arv-line dark:border-white/[0.06] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary">Creator Earnings Ledger</span>
                {ledgerSummary && (
                  <span className="font-bold tabular-nums text-[var(--arv-success)]">
                    {ledgerSummary.totalGiftCoins != null ? `${ledgerSummary.totalGiftCoins.toLocaleString()} Coins` : '—'}
                    {ledgerSummary.totalCashCents ? ` · $${(ledgerSummary.totalCashCents / 100).toFixed(2)}` : ''}
                  </span>
                )}
              </div>
              {ledgerEntries.length === 0 ? (
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">No creator earnings ledger entries yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {ledgerEntries.map((entry) => {
                    const coinsVal = entry.coinsEquivalent ?? entry.amountCoins ?? null;
                    const label = (entry.sourceType || entry.source || entry.type || 'earning').replace(/_/g, ' ');
                    const amountLabel =
                      coinsVal != null && (coinsVal > 0 || !entry.amountCents)
                        ? `+${Number(coinsVal).toLocaleString()} Coins`
                        : entry.amountCents != null
                          ? `+$${(Number(entry.amountCents) / 100).toFixed(2)}`
                          : '—';
                    return (
                      <div key={entry.id} className="p-2.5 rounded-xl bg-arv-canvas-elevated dark:bg-white/[0.03] border border-arv-line dark:border-white/10 flex items-center justify-between text-xs">
                        <span className="capitalize truncate">{label}</span>
                        <span className="font-bold tabular-nums text-[var(--arv-success)] shrink-0">
                          {amountLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>

      {/* Payout Request Modal */}
      <AnimatePresence>
        {requestModal && (
          <div className={cn("fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70", blurEnabled ? "backdrop-blur-sm" : "")}>
            <motion.div
              initial={motionEnabled ? { scale: 0.95, opacity: 0 } : false}
              animate={{ scale: 1, opacity: 1 }}
              exit={motionEnabled ? { scale: 0.95, opacity: 0 } : undefined}
              transition={motionEnabled ? undefined : { duration: 0 }}
              className={cn(
                "w-full max-w-md rounded-2xl border p-6 shadow-2xl",
                isDark ? "bg-arv-surface-raised border-white/[0.12] text-onmedia" : "bg-white border-arv-line text-arv-ink"
              )}
            >
              <h2 className="text-lg font-bold font-display mb-1">Request Creator Payout</h2>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-4">
                Request a payout from your available creator earnings to your connected Stripe account. PayPal is not supported.
              </p>

              <form onSubmit={handleRequestPayout} className="space-y-4">
                {!stripeConnected && (
                  <div className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] px-3 py-2.5 text-xs text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                    <CreditCard className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                    <span>Connect a Stripe payout account before you can withdraw.</span>
                  </div>
                )}

                <div>
                  <label className="text-xs font-semibold block mb-1.5">
                    Amount to Withdraw (USD)
                  </label>
                  <input aria-label="Amount to Withdraw (USD)"
                    type="number"
                    min={MIN_CREATOR_PAYOUT_MINOR / 100}
                    max={availableMinor / 100}
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    placeholder={`Min: $${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)}`}
                    className={cn(
                      "w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs border outline-none",
                      isDark ? "bg-black/30 border-white/[0.12] text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                    )}
                  />
                  {withdrawAmount && (
                    <p className="text-[11px] text-[var(--arv-success)] dark:text-[var(--arv-success)] mt-1">
                      Estimated payout: ${Number(withdrawAmount || 0).toFixed(2)} USD
                    </p>
                  )}
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setRequestModal(false)}
                    className={cn(
                      "flex-1 min-h-[44px] py-2.5 rounded-xl text-xs font-bold border cursor-pointer",
                      isDark ? "border-white/[0.12] hover:bg-white/5" : "border-arv-line hover:bg-[var(--arv-surface-hover)]"
                    )}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    style={{ background: BRAND_GRADIENT }}
                    className="flex-1 min-h-[44px] py-2.5 rounded-xl text-xs font-bold text-onmedia hover:brightness-110 active:scale-95 disabled:opacity-50 cursor-pointer"
                  >
                    {submitting ? 'Processing...' : 'Confirm Withdrawal'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
