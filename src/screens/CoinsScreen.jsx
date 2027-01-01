// src/screens/CoinsScreen.jsx
//
// Real flows only: live balance, CF-verified purchases, peer transfers,
// transaction history and a handoff to creator cash payouts. No demo/simulated paths.

import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import { motion } from "framer-motion";
import { toast } from 'sonner';
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';
import { unknownNumber } from '../lib/unknownNumber.js';
import { formatMoneyMinor } from '../lib/displayValue.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { MIN_CREATOR_PAYOUT_MINOR, COIN_PACKAGES as COIN_PACKAGES_CANONICAL, SUBSCRIPTION_TIERS as SUBSCRIPTION_TIERS_CANONICAL } from '../shared/levelConfig.cjs';

import { Coins, Crown, Zap, Rocket, Star, CheckCircle, Shield, Gift, TrendingUp, History, Banknote, Loader2, Sparkles, Send, Search, X, Check, Megaphone, AlertTriangle, Receipt } from "lucide-react";
import PaymentModal from '../components/Shared/PaymentModal';
import CoinStackIcon from '../components/Shared/CoinStackIcon';
import { LazyImage } from '../components/Shared/LazyImage';
import ErrorState from '../design-system/ErrorState.jsx';
import { adMobService } from '../services/adMobService.js';
import AdSlot from '../components/Ads/AdSlot.jsx';
import { callFunction, FUNCTIONS } from '../services/callableService.js';
import { searchUsers } from '../services/userService.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import { resolveActorName } from '../services/profileReadModel.js';
import { logger } from '../utils/Logger.js';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useFeatureFlag } from '../hooks/useFeatureFlag.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
// Presentation-only icon/accent, keyed by the canonical package id. Amounts and
// prices come from COIN_PACKAGES in the shared levelConfig (same table the
// server prices from), so the client can never advertise a price or coin amount
// the server will not honour.
const PACKAGE_STYLE = {
  coins_100:  { icon: Coins,  iconTone: 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]' },
  coins_500:  { icon: Crown,  iconTone: 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]', popular: true },
  coins_1200: { icon: Star,   iconTone: 'bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)]' },
  coins_2500: { icon: Rocket, iconTone: 'bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)]' },
  coins_5000: { icon: Zap,    iconTone: 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)]' },
};
const BASE_CENTS_PER_COIN = COIN_PACKAGES_CANONICAL[0]
  ? COIN_PACKAGES_CANONICAL[0].priceUsdCents / COIN_PACKAGES_CANONICAL[0].coins
  : 0.99;

const COIN_PACKAGES = COIN_PACKAGES_CANONICAL.map((pkg) => {
  const centsPerCoin = pkg.coins > 0 ? pkg.priceUsdCents / pkg.coins : BASE_CENTS_PER_COIN;
  const savingsPercent = BASE_CENTS_PER_COIN > 0
    ? Math.max(0, Math.round((1 - centsPerCoin / BASE_CENTS_PER_COIN) * 100))
    : 0;
  return {
    ...pkg,
    ...(PACKAGE_STYLE[pkg.id] || {}),
    savingsPercent,
    price: `$${(pkg.priceUsdCents / 100).toFixed(2)}`,
  };
});

export default function CoinsScreen() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { user } = useAuth();
  const { motionEnabled } = useAdaptiveMaterial();
  const coinPurchasesEnabled = useFeatureFlag('monetization.coin_purchases');
  const monetizationSvcRef = useRef(null);
  const mountedRef = useRef(true);
  const purchaseKeyRef = useRef(null);

  const getMonSvc = useCallback(async () => {
    if (monetizationSvcRef.current) return monetizationSvcRef.current;
    const mod = await import('../services/monetizationService.js');
    const svc = mod.getMonetizationService();
    monetizationSvcRef.current = svc;
    return svc;
  }, []);

  const [balance, setBalance] = useState(null);
  const [balanceLoading, setBalanceLoading] = useState(true);
  const [transactions, setTransactions] = useState([]);
  const [transactionsLoading, setTransactionsLoading] = useState(true);
  const [transactionsError, setTransactionsError] = useState(null);
  const [transactionsCursor, setTransactionsCursor] = useState(null);
  const [transactionsLoadingMore, setTransactionsLoadingMore] = useState(false);

  const [selectedPackage, setSelectedPackage] = useState('coins_500');
  const [purchasing, setPurchasing] = useState(null); // package id in flight

  const [paymentPkg, setPaymentPkg] = useState(null); // coin package being bought
  const [subTier, setSubTier] = useState(null); // subscription tier being bought
  const [currentSub, setCurrentSub] = useState(null);
  const [billingHistory, setBillingHistory] = useState(null);
  const [confirmingCancelSub, setConfirmingCancelSub] = useState(false);
  const [cancelingSub, setCancelingSub] = useState(false);

  const [shareModalOpen, setShareModalOpen] = useState(false);
  const shareDialog = useDialogA11y({ open: shareModalOpen, onClose: () => setShareModalOpen(false) });
  const [recipientQuery, setRecipientQuery] = useState('');
  const [recipientResults, setRecipientResults] = useState([]);
  const [recipientSearching, setRecipientSearching] = useState(false);
  const [selectedRecipient, setSelectedRecipient] = useState(null);
  const [shareAmount, setShareAmount] = useState('50');
  const [shareNote, setShareNote] = useState('');
  const [sharingCoins, setSharingCoins] = useState(false);
  const shareSearchSeqRef = useRef(0);

  // Amounts/prices come from the shared SUBSCRIPTION_TIERS; only names and
  // popularity are presentation. The monthly coin line is derived from the
  // tier's `coinsPerMonth` so it can never disagree with the server grant.
  // No perk bullet is listed here: the server grants ONLY the monthly coin
  // credit (functions/monetization.js#creditSubscriptionCoins) — it never reads
  // a subscription to gate ads, badges, analytics, discounts or support, so
  // advertising those perks would fabricate a capability (N422).
  const TIER_PRESENTATION = {
    basic: { name: 'Basic', perks: [] },
    pro: { name: 'Pro', popular: true, perks: [] },
    premium: { name: 'Premium', perks: [] },
  };
  const SUBSCRIPTION_TIERS = Object.entries(SUBSCRIPTION_TIERS_CANONICAL).map(([id, cfg]) => {
    const presentation = TIER_PRESENTATION[id] || { name: id, perks: [] };
    return {
      id,
      name: presentation.name,
      popular: Boolean(presentation.popular),
      perks: [`${cfg.coinsPerMonth.toLocaleString()} coins monthly`, ...(presentation.perks || [])],
      ...cfg,
      price: `$${(cfg.priceUsdCents / 100).toFixed(2)}/mo`,
    };
  });

  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const colors = {
    bg: 'arv-page',
    card: isDark ? 'bg-arv-surface-raised' : 'bg-white shadow-sm',
    border: isDark ? 'border-white/[0.11]' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)]',
    text: isDark ? 'text-onmedia' : 'text-arv-ink',
    secondary: isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary',
  };

  const balanceSeqRef = useRef(0);
  const txSeqRef = useRef(0);
  const subSeqRef = useRef(0);

  const loadBalance = useCallback(async () => {
    const seq = ++balanceSeqRef.current;
    const targetUid = user?.uid || null;
    if (!targetUid) {
      setBalance(null);
      setBalanceLoading(false);
      return;
    }
    try {
      const svc = await getMonSvc();
      const bal = await raceWithTimeout(
        svc.getBalance(targetUid),
        10000,
        { timeoutError: 'Loading coin balance timed out.' }
      );
      if (!mountedRef.current || seq !== balanceSeqRef.current) return;
      // An unknown balance stays null (renders —); coercing it to 0 would
      // claim an empty wallet the read never confirmed.
      const value = typeof bal === 'number' ? bal : (bal?.coins ?? bal?.balance ?? null);
      setBalance(value === null ? null : Number(value));
    } catch (err) {
      if (mountedRef.current && seq === balanceSeqRef.current) {
        toast.error('Could not load your coin balance.');
      }
    } finally {
      if (mountedRef.current && seq === balanceSeqRef.current) {
        setBalanceLoading(false);
      }
    }
  }, [user?.uid, getMonSvc]);

  const loadBillingHistory = useCallback(async () => {
    const targetUid = user?.uid || null;
    if (!targetUid) {
      setBillingHistory(null);
      return;
    }
    try {
      const billingRes = await callFunction(FUNCTIONS.GET_USER_BILLING_HISTORY);
      if (mountedRef.current) {
        setBillingHistory(billingRes?.success ? billingRes : null);
      }
    } catch (err) {
      logger.warn('[Coins] billing history unavailable', { error: err?.message });
    }
  }, [user?.uid]);

  const loadTransactions = useCallback(async () => {
    const seq = ++txSeqRef.current;
    const targetUid = user?.uid || null;
    if (!targetUid) {
      setTransactions([]);
      setTransactionsCursor(null);
      setTransactionsLoading(false);
      return;
    }
    try {
      setTransactionsLoading(true);
      setTransactionsError(null);
      const svc = await getMonSvc();
      const page = await raceWithTimeout(
        svc.getTransactionHistory(targetUid, 15),
        10000,
        { timeoutError: 'Loading transaction history timed out.' }
      );
      if (!mountedRef.current || seq !== txSeqRef.current) return;
      setTransactions(Array.isArray(page?.items) ? page.items : []);
      setTransactionsCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (!mountedRef.current || seq !== txSeqRef.current) return;
      // A failed history read must not render "No transactions yet" — that
      // tells the user their wallet history is empty when the read failed.
      setTransactionsError(err?.message || 'Could not load your transaction history.');
      setTransactions([]);
      setTransactionsCursor(null);
    } finally {
      if (mountedRef.current && seq === txSeqRef.current) {
        setTransactionsLoading(false);
      }
    }
  }, [user?.uid, getMonSvc]);

  const loadMoreTransactions = useCallback(async () => {
    if (!user?.uid || !transactionsCursor || transactionsLoadingMore) return;
    setTransactionsLoadingMore(true);
    try {
      const svc = await getMonSvc();
      const page = await svc.getTransactionHistory(user.uid, 15, transactionsCursor);
      if (!mountedRef.current) return;
      const items = Array.isArray(page?.items) ? page.items : [];
      setTransactions((prev) => [...prev, ...items]);
      setTransactionsCursor(page?.nextCursor ?? null);
    } catch (err) {
      if (mountedRef.current) {
        toast.error('Could not load more transactions.');
      }
    } finally {
      if (mountedRef.current) {
        setTransactionsLoadingMore(false);
      }
    }
  }, [user?.uid, getMonSvc, transactionsCursor, transactionsLoadingMore]);

  useEffect(() => { loadBalance(); }, [loadBalance]);
  useEffect(() => { loadBillingHistory(); }, [loadBillingHistory]);
  useEffect(() => { loadTransactions(); }, [loadTransactions]);
  useEffect(() => {
    if (!user?.uid) return undefined;
    const onBalanceUpdated = (evt) => {
      if (evt?.detail?.source === 'coins_screen') return;
      if (!evt?.detail?.userId || evt.detail.userId === user.uid) {
        loadBalance();
        loadBillingHistory();
        loadTransactions();
      }
    };
    window.addEventListener('arvdoul:balance_updated', onBalanceUpdated);
    return () => window.removeEventListener('arvdoul:balance_updated', onBalanceUpdated);
  }, [user?.uid, loadBalance, loadBillingHistory, loadTransactions]);

  // Track mount state on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Open the secure checkout for a coin package.
  const handlePurchase = (pkg) => {
    if (!coinPurchasesEnabled) {
      toast.error('Coin purchases are temporarily paused for financial maintenance.');
      return;
    }
    if (!user?.uid) { toast.info('Sign in to buy coins.'); return; }
    setPaymentPkg(pkg);
  };

  useEffect(() => {
    purchaseKeyRef.current = paymentPkg ? newIdempotencyKey() : null;
  }, [paymentPkg]);

  // Called by PaymentModal after Stripe creates a real PaymentMethod.
  const confirmPurchase = async (paymentMethodId, helpers = {}) => {
    if (!paymentPkg || purchasing) return;
    setPurchasing(paymentPkg.id);
    try {
      const svc = await getMonSvc();
      const res = await svc.purchaseCoins(
        paymentPkg.id,
        paymentMethodId,
        helpers,
        purchaseKeyRef.current || newIdempotencyKey()
      );
      if (res?.success) {
        toast.success(`+${res?.coinsAdded ?? paymentPkg.coins} coins added to your account`);
        if (mountedRef.current) setPaymentPkg(null);
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid, source: 'coins_screen' } }));
        await loadBalance();
        await loadTransactions();
      } else if (res?.redirecting) {
        toast.info(res.message || 'Complete the payment in the Stripe checkout window.');
        if (mountedRef.current) setPaymentPkg(null);
      } else if (res?.offlineQueued) {
        toast.info('Purchase queued — will be processed when you are back online.');
        if (mountedRef.current) setPaymentPkg(null);
      } else {
        throw new Error(res?.message || res?.error || 'Purchase could not be completed.');
      }
    } finally {
      if (mountedRef.current) {
        setPurchasing(null);
      }
    }
  };

  const handlePaystackPurchase = async () => {
    if (!paymentPkg || purchasing) return;
    setPurchasing(paymentPkg.id);
    try {
      const svc = await getMonSvc();
      const res = await svc.initializePaystackPurchase(
        paymentPkg.id,
        purchaseKeyRef.current || newIdempotencyKey()
      );
      if (!res?.authorizationUrl) {
        throw new Error('Paystack checkout could not be opened.');
      }
      toast.info('Redirecting to Paystack…');
      window.location.assign(res.authorizationUrl);
    } catch (err) {
      toast.error(err?.message || 'Paystack checkout could not be opened.');
      if (mountedRef.current) setPurchasing(null);
    }
  };

  // Paystack returns to /coins with a reference. Verify it server-side before
  // showing a balance change; the query parameter is not a payment proof.
  const paystackVerifyRef = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reference = params.get('reference') || params.get('trxref');
    if (!reference || !user?.uid || paystackVerifyRef.current) return undefined;
    paystackVerifyRef.current = true;
    let cancelled = false;
    (async () => {
      setPurchasing('paystack');
      try {
        const svc = await getMonSvc();
        const res = await svc.verifyPaystackPurchase(reference);
        if (!res?.success) throw new Error(res?.message || 'Paystack payment is not confirmed.');
        if (!cancelled) {
          toast.success(`+${res.coinsAdded ?? 0} coins added to your account`);
          setPaymentPkg(null);
          window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid, source: 'paystack' } }));
          await loadBalance();
          await loadTransactions();
        }
      } catch (err) {
        if (!cancelled) toast.error(err?.message || 'Paystack payment could not be verified.');
      } finally {
        if (!cancelled) setPurchasing(null);
        const url = new URL(window.location.href);
        url.searchParams.delete('reference');
        url.searchParams.delete('trxref');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.uid, getMonSvc, loadBalance, loadTransactions]);

  // Open the secure checkout for a subscription tier, or switch plans directly if already subscribed.
  const handleSubscribe = async (tier) => {
    if (!coinPurchasesEnabled) {
      toast.error('Memberships and coin checkouts are temporarily paused for maintenance.');
      return;
    }
    if (!user?.uid) { toast.info('Sign in to subscribe.'); return; }
    if (currentSub?.tier && currentSub.tier !== tier.id) {
      const ok = await confirm({
        title: `Switch plan to ${tier.name}?`,
        description: `Your active Stripe membership will switch to ${tier.name} (${tier.price}) with automatic proration.`,
        confirmText: `Switch to ${tier.name}`,
      });
      if (!ok) return;
      setPurchasing(tier.id);
      try {
        const svc = await getMonSvc();
        const res = await svc.changeSubscriptionTier(tier.id, newIdempotencyKey());
        if (res?.success) {
          toast.success(`Membership updated to ${tier.name}.`);
          window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid, source: 'coins_screen' } }));
          await Promise.all([loadBalance(), loadTransactions(), loadSubscriptionStatus()]);
        } else {
          toast.error('Could not switch subscription tier.');
        }
      } catch (err) {
        toast.error(err?.message || 'Plan switch failed.');
      } finally {
        if (mountedRef.current) setPurchasing(null);
      }
      return;
    }
    setSubTier(tier);
  };

  const loadSubscriptionStatus = useCallback(async () => {
    const seq = ++subSeqRef.current;
    if (!user?.uid) {
      setCurrentSub(null);
      return;
    }
    try {
      const svc = await getMonSvc();
      const status = await svc.getSubscriptionStatus();
      if (!mountedRef.current || seq !== subSeqRef.current) return;
      if (status?.success && status.active) {
        setCurrentSub(status.subscription || (status.tier ? { tier: status.tier, status: 'active' } : null));
      } else {
        setCurrentSub(null);
      }
    } catch (err) {
      if (mountedRef.current && seq === subSeqRef.current) {
        logger.warn('[Coins] subscription status unavailable', { error: err?.message });
      }
    }
  }, [user?.uid, getMonSvc]);

  const confirmSubscription = async (paymentMethodId, helpers = {}) => {
    if (!subTier || purchasing) return;
    setPurchasing(subTier.id);
    try {
      const svc = await getMonSvc();
      const res = await svc.createSubscription(subTier.id, paymentMethodId, helpers);
      if (res?.success) {
        if (mountedRef.current) {
          setCurrentSub({ tier: subTier.id, status: 'active' });
          setSubTier(null);
        }
        toast.success(`Subscribed to ${subTier.name}! Coins granted.`);
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid, source: 'coins_screen' } }));
        await Promise.all([loadBalance(), loadTransactions(), loadSubscriptionStatus()]);
      } else {
        throw new Error(res?.message || 'Subscription failed.');
      }
    } finally {
      if (mountedRef.current) {
        setPurchasing(null);
      }
    }
  };

  const handleCancelSubscription = async () => {
    if (cancelingSub || !currentSub) return;
    setCancelingSub(true);
    try {
      const svc = await getMonSvc();
      const res = await svc.cancelSubscription();
      if (res?.success) {
        toast.success('Subscription will remain active until the end of the current period.');
        if (mountedRef.current) setConfirmingCancelSub(false);
        await loadSubscriptionStatus();
      } else {
        toast.error(res?.message || 'Could not cancel subscription.');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not cancel subscription.');
    } finally {
      if (mountedRef.current) setCancelingSub(false);
    }
  };

  // Load current subscription status once.
  useEffect(() => {
    loadSubscriptionStatus();
  }, [loadSubscriptionStatus]);

  useEffect(() => {
    adMobService.syncFirebaseAdConfig?.().catch(() => null);
  }, [user?.uid]);

  const coinsNativeAdConfigured = adMobService.isNativeAdMobConfigured?.() ?? false;

  useEffect(() => {
    if (!coinsNativeAdConfigured) return undefined;
    let active = true;
    let acquired = false;
    const bannerOpts = { position: 'BOTTOM_CENTER', margin: 64 };
    const initNativeBanner = async () => {
      const res = typeof adMobService.acquireNativeBanner === 'function'
        ? await adMobService.acquireNativeBanner('coins_screen', bannerOpts)
        : await adMobService.showNativeBanner?.(bannerOpts);
      if (!active) {
        if (res?.shown) {
          if (typeof adMobService.releaseNativeBanner === 'function') {
            adMobService.releaseNativeBanner('coins_screen');
          } else {
            adMobService.hideNativeBanner?.();
          }
        }
        return;
      }
      if (res?.shown) acquired = true;
    };
    initNativeBanner();
    return () => {
      active = false;
      if (acquired) {
        if (typeof adMobService.releaseNativeBanner === 'function') {
          adMobService.releaseNativeBanner('coins_screen');
        } else {
          adMobService.hideNativeBanner?.();
        }
      }
    };
  }, [coinsNativeAdConfigured]);

  // Recipient lookup for Share / Send Coins modal
  useEffect(() => {
    if (!shareModalOpen) return undefined;
    const q = recipientQuery.trim();
    if (q.length < 2) {
      setRecipientResults([]);
      setRecipientSearching(false);
      return undefined;
    }
    const seq = ++shareSearchSeqRef.current;
    setRecipientSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await searchUsers(q, { limit: 6 });
        if (shareSearchSeqRef.current !== seq) return;
        const list = Array.isArray(res) ? res : res?.users || [];
        setRecipientResults(
          list.filter((u) => {
            const uid = u?.uid || u?.id;
            return uid && uid !== user?.uid;
          })
        );
      } catch (err) {
        if (shareSearchSeqRef.current === seq) {
          logger.warn('[Coins] Recipient search failed', { error: err?.message });
          setRecipientResults([]);
        }
      } finally {
        if (shareSearchSeqRef.current === seq) setRecipientSearching(false);
      }
    }, 240);
    return () => clearTimeout(timer);
  }, [shareModalOpen, recipientQuery, user?.uid]);

  const openShareModal = () => {
    if (!user?.uid) {
      toast.info('Sign in to send a coin tip.');
      return;
    }
    setShareModalOpen(true);
  };

  const closeShareModal = () => {
    if (sharingCoins) return;
    setShareModalOpen(false);
    setRecipientQuery('');
    setRecipientResults([]);
    setSelectedRecipient(null);
    setShareAmount('50');
    setShareNote('');
  };

  const handleTransferCoins = async (e) => {
    e?.preventDefault?.();
    if (!user?.uid || sharingCoins) return;
    const recipientUid = selectedRecipient?.uid || selectedRecipient?.id;
    if (!recipientUid || recipientUid === user.uid) {
      toast.error('Please select another member to tip.');
      return;
    }
    const parsedAmount = Math.floor(Number(shareAmount));
    if (!Number.isFinite(parsedAmount) || parsedAmount < 1) {
      toast.error('Enter at least 1 coin to tip.');
      return;
    }
    if (typeof balance === 'number' && parsedAmount > balance) {
      toast.error('Insufficient coin balance for this tip.');
      return;
    }

    setSharingCoins(true);
    try {
      const creatorEarnings = (await import('../services/creatorEarningsService.js')).default;
      const recipientName = resolveActorName(
        [selectedRecipient.displayName, selectedRecipient.username],
        recipientUid
      );
      await creatorEarnings.sendTip({
        recipientUid,
        amount: parsedAmount,
        contextType: 'coin_send',
        contextId: recipientUid,
        message: shareNote.trim().slice(0, 120),
        idempotencyKey: newIdempotencyKey(),
      });
      toast.success(`Sent a ${parsedAmount.toLocaleString()} coin tip to ${recipientName}`);
      window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid, source: 'coins_screen' } }));
      closeShareModal();
      await Promise.all([loadBalance(), loadTransactions()]);
    } catch (err) {
      toast.error(err?.message || 'Could not send the tip. Please try again.');
    } finally {
      if (mountedRef.current) setSharingCoins(false);
    }
  };


  return (
    <div className={cn("min-h-[100dvh] pb-24 transition-colors", colors.bg, colors.text)}>
      <main className="max-w-6xl mx-auto px-4 py-4 sm:py-6 space-y-8">
        {/* Balance Card */}
        <motion.div
          initial={motionEnabled ? { opacity: 0, y: 12 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={motionEnabled ? undefined : { duration: 0 }}
          className={cn("rounded-3xl p-6 sm:p-8 relative overflow-hidden border", colors.card, colors.border)}
        >
          <div className="flex flex-col md:flex-row items-center justify-between gap-6 relative">
            <div className="text-center md:text-left">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--arv-warning)] dark:text-[var(--arv-warning)] block mb-1">
                Treasury &amp; Balance
              </span>
              <h2 className={cn("text-2xl sm:text-3xl font-black tracking-tight mb-3", colors.text)}>Your Coin Vault</h2>
              <div className="flex items-center justify-center md:justify-start gap-4">
                <div className="relative shrink-0">
                  <CoinStackIcon size={52} />
                </div>
                <div>
                  <div className="text-4xl sm:text-5xl font-black text-[var(--arv-warning)] dark:text-[var(--arv-warning)] tracking-tight tabular-nums">
                    {balanceLoading
                      ? '…'
                      : balance === null
                        ? <span className="text-lg font-semibold text-arv-ink-muted dark:text-arv-ink-secondary">Balance unavailable</span>
                        : balance.toLocaleString()}
                  </div>
                  <p className={cn("text-sm font-medium mt-0.5", colors.secondary)}>Arvdoul Golden Coins</p>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-3 w-full md:w-auto">
              <div className="grid grid-cols-2 gap-3 w-full md:w-auto">
                <div className={cn("p-4 rounded-2xl border text-center", isDark ? "bg-white/[0.03] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line")}>
                  <div className="text-xl sm:text-2xl font-extrabold text-[var(--arv-success)] tabular-nums">Stripe</div>
                  <div className={cn("text-xs mt-0.5", colors.secondary)}>Verified treasury ledger</div>
                </div>
                <div className={cn("p-4 rounded-2xl border text-center", isDark ? "bg-white/[0.03] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line")}>
                  <div className="text-xl sm:text-2xl font-extrabold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] tabular-nums">${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)}+</div>
                  <div className={cn("text-xs mt-0.5", colors.secondary)}>Cash payout minimum</div>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={openShareModal}
                  className="flex-1 min-h-[44px] px-5 py-2.5 rounded-2xl text-xs font-bold text-onmedia flex items-center justify-center gap-2 shadow-md hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>Tip a Creator</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/wallet')}
                  className={cn(
                    "min-h-[44px] px-4 py-2.5 rounded-2xl text-xs font-bold border flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap",
                    colors.border,
                    isDark ? "bg-white/[0.06] text-onmedia hover:bg-white/[0.12]" : "bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                  )}
                >
                  <History className="w-4 h-4 shrink-0" />
                  <span>Wallet Ledger</span>
                </button>
              </div>
            </div>
          </div>

          {billingHistory?.walletBreakdown && (
            <div className={cn("mt-5 pt-4 border-t grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs tabular-nums", colors.border)}>
              <div className={cn("p-3 rounded-2xl border", isDark ? "bg-white/[0.03] border-white/[0.08]" : "bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]")}>
                <span className={cn("block text-[11px]", colors.secondary)}>Purchased-Allocated</span>
                <span className="text-base font-bold text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                  {unknownNumber(billingHistory.walletBreakdown.purchasedAllocatedCoins)?.toLocaleString() ?? '—'} Coins
                </span>
                <span className={cn("block text-[11px]", colors.secondary)}>
                  {formatMoneyMinor(billingHistory.walletBreakdown.purchasedRemainingValueMinor)} Stripe-backed
                </span>
              </div>
              <div className={cn("p-3 rounded-2xl border", isDark ? "bg-white/[0.03] border-white/[0.08]" : "bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]")}>
                <span className={cn("block text-[11px]", colors.secondary)}>Promo / Unallocated</span>
                <span className={cn("text-base font-bold", colors.text)}>
                  {unknownNumber(billingHistory.walletBreakdown.promotionalOrUnallocatedCoins)?.toLocaleString() ?? '—'} Coins
                </span>
                <span className={cn("block text-[11px]", colors.secondary)}>Non-cash utility balance</span>
              </div>
              <div className={cn("p-3 rounded-2xl border", isDark ? "bg-white/[0.03] border-white/[0.08]" : "bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]")}>
                <span className={cn("block text-[11px]", colors.secondary)}>Locked / Escrow</span>
                <span className="text-base font-bold text-[var(--arv-warning)]">
                  {unknownNumber(billingHistory.walletBreakdown.lockedCoins)?.toLocaleString() ?? '—'} Coins
                </span>
                <span className={cn("block text-[11px]", colors.secondary)}>Pending holds &amp; milestones</span>
              </div>
            </div>
          )}

          {(billingHistory?.subscription?.status === 'past_due' ||
            billingHistory?.subscription?.status === 'unpaid' ||
            billingHistory?.subscription?.lastFailedInvoice) && (
            <div className="mt-4 rounded-2xl border border-[color-mix(in_srgb,var(--arv-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] px-4 py-3 text-xs text-[var(--arv-error)] dark:text-[var(--arv-error)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[var(--arv-error)] shrink-0" />
                <span>
                  Your membership renewal is <strong>{billingHistory.subscription.status || 'past_due'}</strong>
                  {billingHistory.subscription.lastFailedInvoice ? ` (invoice #${billingHistory.subscription.lastFailedInvoice})` : ''}.
                </span>
              </div>
              <button
                type="button"
                onClick={() => navigate('/subscription')}
                className="min-h-[44px] px-3.5 py-1.5 rounded-xl bg-[var(--arv-error)] text-onmedia font-semibold cursor-pointer shrink-0"
              >
                Review Billing
              </button>
            </div>
          )}
        </motion.div>

        {/* Buy Coins */}
        <section>
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div>
              <h2 className={cn("text-xl font-extrabold tracking-tight", colors.text)}>Buy Coins</h2>
              <p className={cn("text-xs", colors.secondary)}>Server-verified Stripe checkout</p>
            </div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--arv-success)] dark:text-[var(--arv-success)]">
              <Shield className="w-4 h-4 shrink-0" />
              <span>Secure Payment</span>
            </div>
          </div>

          {!coinPurchasesEnabled && (
            <div className="mb-4 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] px-4 py-3 text-xs font-medium text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
              Coin and membership checkouts are temporarily paused by platform controls. Your existing coin balance remains available.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
            {COIN_PACKAGES.map((pkg) => {
              const Icon = pkg.icon;
              const isSelected = selectedPackage === pkg.id;
              const isBuying = purchasing === pkg.id;

              return (
                <div
                  key={pkg.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedPackage(pkg.id)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                      e.preventDefault();
                      setSelectedPackage(pkg.id);
                    }
                  }}
                  className={cn(
                    "rounded-2xl p-5 cursor-pointer transition-all border flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isSelected
                      ? "border-[var(--arv-brand-violet)] shadow-lg ring-1 ring-[color-mix(in_srgb,var(--arv-focus-ring)_30%,transparent)]"
                      : colors.border,
                    colors.card
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <div className={cn("w-11 h-11 rounded-xl flex items-center justify-center", pkg.iconTone)}>
                        <Icon className="w-5 h-5" />
                      </div>
                      {pkg.popular && (
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                          Popular
                        </span>
                      )}
                    </div>
                    <div className="text-2xl font-extrabold tabular-nums">{pkg.coins.toLocaleString()}</div>
                    <div className="flex items-center justify-between gap-2 mb-4">
                      <span className={cn("text-xs", colors.secondary)}>Coins</span>
                      {pkg.savingsPercent >= 5 && (
                        <span className="text-[11px] font-bold text-emerald-500 tabular-nums">
                          Save {pkg.savingsPercent}%
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-xl font-bold mb-3 tabular-nums">{pkg.price}</div>
                    <button
                      type="button"
                      disabled={isBuying || !coinPurchasesEnabled}
                      onClick={(e) => { e.stopPropagation(); handlePurchase(pkg); }}
                      className={cn(
                        "w-full min-h-[44px] py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap disabled:opacity-60",
                        isSelected
                          ? "text-onmedia shadow-sm hover:opacity-95"
                          : isDark
                          ? "bg-white/[0.08] text-arv-ink-muted hover:bg-white/[0.14]"
                          : "bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                      )}
                      style={isSelected ? { background: BRAND_GRADIENT } : undefined}
                    >
                      {!coinPurchasesEnabled ? 'Paused' : isBuying ? 'Processing…' : 'Buy Coins'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Subscriptions */}
        <section>
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div>
              <h2 className={cn("text-xl font-extrabold tracking-tight", colors.text)}>Arvdoul Pro</h2>
              <p className={cn("text-xs", colors.secondary)}>Monthly Golden Coin allocation memberships</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => navigate('/subscription')}
                className={cn(
                  "min-h-[44px] px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap",
                  colors.border,
                  colors.secondary,
                  isDark ? "hover:bg-white/[0.06] hover:text-white" : "hover:bg-slate-100 hover:text-slate-900"
                )}
              >
                Compare Plans
              </button>
              {currentSub && (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] capitalize">
                  Active · {currentSub.tier}{currentSub.cancelAtPeriodEnd ? ' (Ends this period)' : ''}
                </span>
                {!currentSub.cancelAtPeriodEnd && !confirmingCancelSub && (
                  <button
                    type="button"
                    onClick={() => setConfirmingCancelSub(true)}
                    className="min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition cursor-pointer"
                  >
                    Cancel renewal
                  </button>
                )}
                {confirmingCancelSub && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={cancelingSub}
                      onClick={handleCancelSubscription}
                      className="min-h-[44px] text-xs font-bold px-3.5 py-2 rounded-xl bg-[var(--arv-error)] text-onmedia hover:bg-[var(--arv-error)] disabled:opacity-50 cursor-pointer"
                    >
                      {cancelingSub ? 'Canceling…' : 'Confirm cancel'}
                    </button>
                    <button
                      type="button"
                      disabled={cancelingSub}
                      onClick={() => setConfirmingCancelSub(false)}
                      className={cn("min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl border cursor-pointer", colors.border, colors.secondary)}
                    >
                      Keep
                    </button>
                  </div>
                )}
              </div>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {SUBSCRIPTION_TIERS.map((tier) => {
              const isBuying = purchasing === tier.id;
              return (
                <div
                  key={tier.id}
                  className={cn(
                    "rounded-2xl p-6 border flex flex-col justify-between transition-all",
                    colors.card,
                    tier.popular ? "border-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)] shadow-md" : colors.border
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                        <h3 className={cn("text-lg font-bold", colors.text)}>{tier.name}</h3>
                      </div>
                      {tier.popular && (
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]">
                          Recommended
                        </span>
                      )}
                    </div>
                    <div className={cn("text-3xl font-extrabold mb-3 tabular-nums", colors.text)}>{tier.price}</div>
                    <ul className={cn("text-sm space-y-2 mb-6", colors.secondary)}>
                      {tier.perks.map((perk) => (
                        <li key={perk} className="flex items-center gap-2">
                          <CheckCircle className="w-4 h-4 text-[var(--arv-success)] shrink-0" />
                          <span>{perk}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSubscribe(tier)}
                    disabled={isBuying || currentSub?.tier === tier.id || !coinPurchasesEnabled}
                    className={cn(
                      "w-full min-h-[44px] py-2.5 rounded-xl text-xs font-bold transition disabled:opacity-50 cursor-pointer whitespace-nowrap",
                      tier.popular
                        ? "text-onmedia shadow-sm hover:opacity-95"
                        : isDark
                        ? "bg-white/[0.08] text-arv-ink-muted hover:bg-white/[0.14]"
                        : "bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                    )}
                    style={tier.popular ? { background: BRAND_GRADIENT } : undefined}
                  >
                    {currentSub?.tier === tier.id
                      ? 'Active'
                      : !coinPurchasesEnabled
                        ? 'Paused'
                        : isBuying
                          ? 'Processing…'
                          : currentSub?.tier
                            ? `Switch · ${tier.price}`
                            : `Subscribe · ${tier.price}`}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Advertise & Withdraw Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Advertising Center & Creator Commercials */}
          <div className={cn("rounded-2xl p-6 border flex flex-col justify-between gap-4", colors.card, colors.border)}>
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 className={cn("text-lg font-bold flex items-center gap-2", colors.text)}>
                  <Megaphone className="w-5 h-5 text-[var(--arv-success)] shrink-0" />
                  <span>Advertise &amp; Promote</span>
                </h2>
                <span className={cn("text-xs font-semibold", colors.secondary)}>Ad Manager</span>
              </div>
              <p className={cn("text-xs leading-relaxed", colors.secondary)}>
                Launch targeted brand campaigns across Home, Sparks, Search, and Explore, or review live creator monetization performance.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => navigate('/ads')}
                className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl text-xs font-bold text-onmedia bg-[var(--arv-success)] hover:bg-[var(--arv-success)] transition-all cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
              >
                <Megaphone className="w-3.5 h-3.5 shrink-0" />
                <span>Open Ad Center</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/creator/dashboard')}
                className={cn(
                  "w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap",
                  colors.border,
                  colors.secondary,
                  isDark ? "hover:bg-white/[0.06] hover:text-onmedia" : "hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                )}
              >
                <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                <span>Creator Hub</span>
              </button>
            </div>
          </div>

          {/* Withdraw */}
          <div className={cn("rounded-2xl p-6 border flex flex-col justify-between gap-4", colors.card, colors.border)}>
            <div>
              <h2 className={cn("text-lg font-bold flex items-center gap-2 mb-2", colors.text)}>
                <Banknote className="w-5 h-5 text-[var(--arv-brand-violet)] shrink-0" />
                <span>Withdraw Earnings</span>
              </h2>
              <p className={cn("text-xs leading-relaxed", colors.secondary)}>
                Payouts settle to your connected Stripe account (min ${(MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2)} USD).
                Connect and manage your payout account from the creator payout screen.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/creator-payout')}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl text-xs font-bold text-onmedia hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
              style={{ background: BRAND_GRADIENT }}
            >
              Go to Payouts
            </button>
          </div>
        </div>

        {/* Financial checkout route is structurally excluded from Google AdSense */}
        <AdSlot placement="coins" />

        {/* Transaction History (real) */}
        <section className={cn("rounded-2xl p-6 border", colors.card, colors.border)}>
          <h2 className={cn("text-lg font-bold flex items-center gap-2 mb-4", colors.text)}>
            <History className="w-5 h-5 text-[var(--arv-info)] shrink-0" />
            <span>Recent Transactions</span>
          </h2>
          {transactionsLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 text-[var(--arv-brand-violet)] animate-spin" />
            </div>
          ) : transactionsError ? (
            <div className="py-2">
              <ErrorState
                title="Could not load your transaction history"
                message={transactionsError}
                onRetry={() => loadTransactions()}
              />
            </div>
          ) : transactions.length === 0 ? (
            <p className={cn("text-sm py-4", colors.secondary)}>No transactions yet — buy coins or send a gift to get started.</p>
          ) : (
            <div className="space-y-2">
              {transactions.map((tx) => {
                // An unreadable amount is shown as an explicit unavailable state,
                // never a fabricated `+undefined` / `-undefined`.
                const amount = unknownNumber(tx.amount);
                const isCredit = tx.type === 'credit';
                const sign = isCredit ? '+' : '-';
                const amountLabel = amount == null ? '—' : `${sign}${amount.toLocaleString()}`;
                return (
                <div key={tx.id} className={cn("flex items-center justify-between p-3.5 rounded-xl border", isDark ? "bg-arv-surface-raised border-white/[0.1]" : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_70%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]")}>
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={cn(
                      "w-9 h-9 rounded-full flex items-center justify-center shrink-0",
                      isCredit ? "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)]" : "bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)]"
                    )}>
                      {isCredit ? <TrendingUp className="w-4 h-4" /> : <Banknote className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0">
                      <p className={cn("text-sm font-medium capitalize truncate", colors.text)}>{(tx.reason || tx.type || 'transaction').replace(/_/g, ' ')}</p>
                      <p className={cn("text-xs tabular-nums", colors.secondary)}>
                        {tx.createdAt?.toDate ? new Date(tx.createdAt.toDate()).toLocaleDateString() : tx.createdAt ? new Date(tx.createdAt).toLocaleDateString() : '—'}
                      </p>
                    </div>
                  </div>
                  <div className={cn("font-bold tabular-nums shrink-0", isCredit ? "text-[var(--arv-success)]" : "text-[var(--arv-error)]")}>
                    {amountLabel}
                  </div>
                </div>
                );
              })}
            </div>
          )}
          {!transactionsLoading && transactionsCursor && (
            <button
              type="button"
              onClick={loadMoreTransactions}
              disabled={transactionsLoadingMore}
              className={cn(
                "mt-3 w-full min-h-[44px] py-2.5 rounded-xl text-sm font-semibold border transition-all disabled:opacity-60 cursor-pointer",
                colors.border, colors.secondary, "hover:opacity-80"
              )}
            >
              {transactionsLoadingMore ? 'Loading…' : 'Load more'}
            </button>
          )}
        </section>

        {/* Verified Stripe Receipts */}
        {billingHistory && ((billingHistory.paymentOrders || []).length > 0 || (billingHistory.subscriptionInvoices || []).length > 0) && (
          <section className={cn("rounded-2xl p-6 border", colors.card, colors.border)}>
            <h2 className={cn("text-lg font-bold flex items-center gap-2 mb-4", colors.text)}>
              <Receipt className="w-5 h-5 text-[var(--arv-success)] shrink-0" />
              <span>Verified Stripe Payment Receipts</span>
            </h2>
            <div className="space-y-2">
              {(billingHistory.paymentOrders || []).map((ord) => (
                <div
                  key={ord.id}
                  className={cn(
                    "flex items-center justify-between p-3.5 rounded-xl border text-xs",
                    isDark ? "bg-arv-surface-raised border-white/[0.1]" : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_70%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]"
                  )}
                >
                  <div className="min-w-0">
                    <p className={cn("font-semibold capitalize truncate", colors.text)}>
                      {String(ord.productType || 'coin_package').replace(/_/g, ' ')} · {ord.productId || ord.id}
                    </p>
                    <p className={cn("text-[11px] tabular-nums", colors.secondary)}>
                      {ord.createdAt ? new Date(ord.createdAt).toLocaleDateString() : '—'} · {ord.status}
                    </p>
                  </div>
                  <div className="text-right font-mono font-bold tabular-nums shrink-0">
                    {formatMoneyMinor(ord.amountMinor, ord.currency || 'USD')}
                  </div>
                </div>
              ))}
              {(billingHistory.subscriptionInvoices || []).map((inv) => (
                <div
                  key={`inv-${inv.id}`}
                  className={cn(
                    "flex items-center justify-between p-3.5 rounded-xl border text-xs",
                    isDark ? "bg-arv-surface-raised border-white/[0.1]" : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_70%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]"
                  )}
                >
                  <div className="min-w-0">
                    <p className={cn("font-semibold capitalize truncate", colors.text)}>
                      Subscription Invoice · {inv.tier || 'Pro'}
                    </p>
                    <p className={cn("text-[11px] tabular-nums", colors.secondary)}>
                      {inv.createdAt ? new Date(inv.createdAt).toLocaleDateString() : '—'} · #{inv.invoiceId}
                    </p>
                  </div>
                  <div className="text-right font-mono font-bold tabular-nums shrink-0">
                    {formatMoneyMinor(inv.grossCents, inv.currency || 'USD')}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Features */}
        <section className={cn("rounded-2xl p-6 sm:p-8 border", colors.card, colors.border)}>
          <h2 className={cn("text-lg font-extrabold mb-6 text-center", colors.text)}>What Can You Do With Coins?</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="text-center">
              <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] flex items-center justify-center mx-auto mb-3">
                <Rocket className="w-6 h-6 text-[var(--arv-brand-violet)]" />
              </div>
              <h3 className={cn("text-base font-bold mb-1.5", colors.text)}>Boost Posts</h3>
              <p className={cn("text-xs leading-relaxed", colors.secondary)}>Increase your reach and get more engagement on your content</p>
            </div>
            <div className="text-center">
              <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] flex items-center justify-center mx-auto mb-3">
                <Gift className="w-6 h-6 text-[var(--arv-warning)]" />
              </div>
              <h3 className={cn("text-base font-bold mb-1.5", colors.text)}>Send Gifts</h3>
              <p className={cn("text-xs leading-relaxed", colors.secondary)}>Support your favorite creators with virtual gifts</p>
            </div>
            <div className="text-center">
              <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] flex items-center justify-center mx-auto mb-3">
                <Crown className="w-6 h-6 text-[var(--arv-info)]" />
              </div>
              <h3 className={cn("text-base font-bold mb-1.5", colors.text)}>Marketplace &amp; Polls</h3>
              <p className={cn("text-xs leading-relaxed", colors.secondary)}>Buy creator digital goods and vote in community polls</p>
            </div>
          </div>
        </section>

        {/* Trust & Verification Strip (inline, no collision with BottomNav) */}
        <div className={cn("rounded-2xl border p-4 flex flex-col sm:flex-row items-center justify-between gap-3", colors.card, colors.border)}>
          <div className="flex items-center gap-2.5 text-center sm:text-left">
            <CheckCircle className="w-4 h-4 text-[var(--arv-success)] shrink-0" />
            <span className={cn("text-xs", colors.secondary)}>
              Secure Stripe payment • Coins credited after server verification • Support tickets
            </span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/create-post')}
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
            style={{ background: BRAND_GRADIENT }}
          >
            Create Post with Coins
          </button>
        </div>
      </main>

      {/* Secure checkout modals */}
      <PaymentModal
        open={!!paymentPkg}
        title="Buy Coins"
        amountLabel={paymentPkg ? paymentPkg.price : ''}
        amountCents={paymentPkg?.priceUsdCents}
        onConfirm={confirmPurchase}
        onClose={() => setPaymentPkg(null)}
        onPaystack={handlePaystackPurchase}
      />
      <PaymentModal
        open={!!subTier}
        title={`Subscribe to ${subTier ? subTier.name : ''}`}
        amountLabel={subTier ? subTier.price : ''}
        amountCents={subTier?.priceUsdCents}
        onConfirm={confirmSubscription}
        onClose={() => setSubTier(null)}
      />

      {/* Share / Send Coins Modal */}
      {shareModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 arv-media-overlay"
          ref={shareDialog.dialogRef}
          onKeyDown={shareDialog.handleKeyDown}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-coins-modal-title"
          onClick={closeShareModal}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "arv-glass-f w-full max-w-md rounded-3xl p-5 sm:p-6 space-y-4",
              isDark ? "text-onmedia" : "text-arv-ink"
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span
                  className="w-9 h-9 rounded-xl flex items-center justify-center text-onmedia shrink-0"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Send className="w-4 h-4" />
                </span>
                <div>
                  <h3 id="share-coins-modal-title" className="text-base font-extrabold">
                    Tip a Creator
                  </h3>
                  <p className={cn("text-xs tabular-nums", colors.secondary)}>
                    Available: {typeof balance === 'number' ? balance.toLocaleString() : '—'} Golden Coins
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeShareModal}
                disabled={sharingCoins}
                aria-label="Close share coins modal"
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleTransferCoins} className="space-y-4">
              {/* Recipient Search / Selection */}
              <div className="space-y-2">
                <label htmlFor="share-coins-recipient" className="block text-xs font-semibold">
                  Recipient
                </label>
                {selectedRecipient ? (
                  <div className={cn(
                    "flex items-center justify-between gap-3 p-3 rounded-2xl border",
                    isDark ? "bg-white/[0.04] border-white/15" : "bg-arv-canvas-elevated border-arv-line"
                  )}>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <LazyImage
                        src={getSafeAvatarUrl(selectedRecipient.photoURL, selectedRecipient.displayName || selectedRecipient.username, selectedRecipient.uid || selectedRecipient.id)}
                        alt={resolveActorName([selectedRecipient.displayName, selectedRecipient.username], selectedRecipient.uid || selectedRecipient.id)}
                        className="w-9 h-9 rounded-full object-cover shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-bold truncate">
                          {resolveActorName([selectedRecipient.displayName, selectedRecipient.username], selectedRecipient.uid || selectedRecipient.id)}
                        </p>
                        {selectedRecipient.username && (
                          <p className={cn("text-xs truncate", colors.secondary)}>
                            @{String(selectedRecipient.username).replace(/^@+/, '')}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedRecipient(null)}
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] cursor-pointer"
                    >
                      Change
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className={cn("w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none", colors.secondary)} />
                      <input
                        id="share-coins-recipient"
                        type="text"
                        value={recipientQuery}
                        onChange={(e) => setRecipientQuery(e.target.value)}
                        placeholder="Search by name or @username..."
                        className={cn(
                          "w-full min-h-[44px] pl-10 pr-3.5 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-arvdoul-purple",
                          isDark ? "bg-white/[0.04] border-white/12 text-onmedia placeholder:text-arv-ink-secondary" : "bg-arv-canvas-elevated border-arv-line text-arv-ink placeholder:text-arv-ink-muted"
                        )}
                      />
                    </div>
                    {recipientSearching && (
                      <div className="flex items-center gap-2 text-xs px-1 py-1 text-arv-ink-muted">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Searching members...</span>
                      </div>
                    )}
                    {!recipientSearching && recipientQuery.trim().length >= 2 && recipientResults.length === 0 && (
                      <p className={cn("text-xs px-1", colors.secondary)}>No matching members found.</p>
                    )}
                    {recipientResults.length > 0 && (
                      <div className={cn(
                        "max-h-44 overflow-y-auto rounded-2xl border divide-y",
                        isDark ? "border-white/10 divide-white/10 bg-white/[0.03]" : "border-arv-line divide-[var(--arv-border-subtle)] bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_70%,transparent)]"
                      )}>
                        {recipientResults.map((candidate) => {
                          const cid = candidate.uid || candidate.id;
                          const label = resolveActorName([candidate.displayName, candidate.username], cid);
                          return (
                            <button
                              key={cid}
                              type="button"
                              onClick={() => {
                                setSelectedRecipient(candidate);
                                setRecipientQuery('');
                                setRecipientResults([]);
                              }}
                              className="w-full min-h-[44px] px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] transition-colors cursor-pointer"
                            >
                              <LazyImage
                                src={getSafeAvatarUrl(candidate.photoURL, label, cid)}
                                alt={label}
                                className="w-8 h-8 rounded-full object-cover shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-bold truncate">{label}</p>
                                {candidate.username && (
                                  <p className={cn("text-[11px] truncate", colors.secondary)}>
                                    @{String(candidate.username).replace(/^@+/, '')}
                                  </p>
                                )}
                              </div>
                              <Check className="w-4 h-4 opacity-40 shrink-0" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Amount */}
              <div className="space-y-2">
                <label htmlFor="share-coins-amount" className="block text-xs font-semibold">
                  Amount (Golden Coins)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {[25, 50, 100, 250, 500].map((preset) => {
                    const active = Number(shareAmount) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setShareAmount(String(preset))}
                        className={cn(
                          "min-h-[44px] px-3.5 rounded-xl text-xs font-bold border transition-all cursor-pointer tabular-nums",
                          active
                            ? "text-onmedia border-transparent shadow-sm"
                            : isDark
                            ? "bg-white/[0.06] border-white/[0.12] text-arv-ink-muted hover:bg-white/10"
                            : "bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                        )}
                        style={active ? { background: BRAND_GRADIENT } : undefined}
                      >
                        {preset.toLocaleString()}
                      </button>
                    );
                  })}
                </div>
                <input
                  id="share-coins-amount"
                  type="number"
                  min={1}
                  max={typeof balance === 'number' && balance > 0 ? balance : undefined}
                  step={1}
                  value={shareAmount}
                  onChange={(e) => setShareAmount(e.target.value)}
                  className={cn(
                    "w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm font-bold tabular-nums outline-none focus:ring-2 focus:ring-arvdoul-purple",
                    isDark ? "bg-white/[0.04] border-white/12 text-onmedia" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                  )}
                />
                <p className={cn("text-[11px] leading-snug", colors.secondary)}>
                  The recipient receives the value as creator earnings, not spendable coins.
                </p>
              </div>

              {/* Optional Note */}
              <div className="space-y-1.5">
                <label htmlFor="share-coins-note" className="block text-xs font-semibold">
                  Note (optional)
                </label>
                <input
                  id="share-coins-note"
                  type="text"
                  maxLength={120}
                  value={shareNote}
                  onChange={(e) => setShareNote(e.target.value)}
                  placeholder="Thanks for the great work!"
                  className={cn(
                    "w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-arvdoul-purple",
                    isDark ? "bg-white/[0.04] border-white/12 text-onmedia placeholder:text-arv-ink-secondary" : "bg-arv-canvas-elevated border-arv-line text-arv-ink placeholder:text-arv-ink-muted"
                  )}
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={closeShareModal}
                  disabled={sharingCoins}
                  className={cn(
                    "min-h-[44px] flex-1 rounded-xl border text-xs font-bold transition-colors cursor-pointer",
                    colors.border,
                    colors.text
                  )}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sharingCoins || !selectedRecipient || !Number.isFinite(Number(shareAmount)) || Number(shareAmount) < 1}
                  className="min-h-[44px] flex-1 rounded-xl text-xs font-bold text-onmedia shadow-md hover:opacity-95 transition-opacity disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {sharingCoins ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  <span>{sharingCoins ? 'Sending…' : 'Send Coin Tip'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
