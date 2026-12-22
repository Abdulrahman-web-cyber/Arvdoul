// src/screens/Economy/WalletScreen.jsx
//
// Double-entry, ledger-backed, multi-state transactions.

import { useState, useEffect, useCallback } from "react";
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import walletService from '../../services/walletService';
import { getMonetizationService } from '../../services/monetizationService';
import creatorEarningsService from '../../services/creatorEarningsService.js';
import { callFunction, FUNCTIONS } from '../../services/callableService.js';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import PaymentModal from '../../components/Shared/PaymentModal';
import { Coins, ArrowUpRight, ArrowDownLeft, AlertCircle, Plus, Building, RefreshCw, Receipt, ShieldCheck, Sparkles, Ticket, ShoppingBag } from "lucide-react";
import { toast } from 'sonner';
import { MIN_CREATOR_PAYOUT_MINOR, COIN_PACKAGES as COIN_PACKAGES_CANONICAL, LEVEL_GATES, getCreatorCapabilities } from '../../shared/levelConfig.cjs';
import { unknownNumber } from '../../lib/unknownNumber';
import { formatMoneyMinor } from '../../lib/displayValue.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import { readWarmEconomy, writeWarmEconomy } from '../../utils/localContentCache.js';
import { logger } from '../../utils/Logger.js';

// Package amounts/prices come from the shared COIN_PACKAGES (the same table the
// server prices from). The server credits `coins` exactly, so no bonus is
// advertised here.
const COIN_PACKAGES = COIN_PACKAGES_CANONICAL.map((pkg, i) => ({
  id: pkg.id,
  coins: pkg.coins,
  popular: i === 1,
  price: `$${(pkg.priceUsdCents / 100).toFixed(2)}`,
}));

const MIN_CREATOR_PAYOUT_USD = (MIN_CREATOR_PAYOUT_MINOR / 100).toFixed(2);

// The canonical gate the server enforces (`functions/creatorFinance.js`
// requestCreatorPayout reads the creator capability gate). Keep both ends
// reading the shared table.
const WITHDRAWAL_MIN_LEVEL = LEVEL_GATES.withdrawals;

/**
 * A user may request a payout when the canonical capability helper says so
 * (verified, partner/elite creator, or level >= LEVEL_GATES.withdrawals).
 * This mirrors `functions/monetization.js` so a low-level user is told *why*
 * instead of submitting a request the server will reject.
 */
function resolveWithdrawEligibility(wallet) {
  if (!wallet) return { allowed: false, reason: 'Wallet not loaded.' };
  const capabilities = getCreatorCapabilities({
    level: wallet.level,
    isVerified: wallet.isVerified,
    isCreator: wallet.isCreator,
    creatorTier: wallet.creatorTier,
  });
  if (capabilities.canWithdraw) return { allowed: true, reason: null };
  const hasLevel = wallet.level != null && Number.isFinite(Number(wallet.level));
  return {
    allowed: false,
    reason: hasLevel
      ? `Cash payouts unlock at Level ${WITHDRAWAL_MIN_LEVEL} (you are Level ${wallet.level}).`
      : `Cash payouts unlock at Level ${WITHDRAWAL_MIN_LEVEL} (your level is not yet available).`,
  };
}

function isTransactionCredit(tx, amount) {
  if (tx?.type === 'credit') return true;
  if (tx?.type === 'debit' || tx?.type === 'withdrawal_lock' || tx?.type === 'withdrawal') return false;
  return amount != null && amount >= 0;
}

export default function WalletScreen() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme } = useTheme();

  const isDark = theme !== 'light';
  const coinPurchasesEnabled = useFeatureFlag('monetization.coin_purchases');

  const [warmSnapshot] = useState(() => readWarmEconomy(user?.uid || null, 'wallet'));
  const [loading, setLoading] = useState(!warmSnapshot);
  const [showLoadingShell, setShowLoadingShell] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [wallet, setWallet] = useState(warmSnapshot?.wallet || null);
  const [creatorCash, setCreatorCash] = useState(warmSnapshot?.creatorCash || null);
  const [payoutSettings, setPayoutSettings] = useState(warmSnapshot?.payoutSettings || null);
  const [billingHistory, setBillingHistory] = useState(warmSnapshot?.billingHistory || null);
  const [transactions, setTransactions] = useState(Array.isArray(warmSnapshot?.transactions) ? warmSnapshot.transactions : []);
  const [activeTab, setActiveTab] = useState('all'); // all | in | out
  const [paymentPkg, setPaymentPkg] = useState(null);
  const [purchasing, setPurchasing] = useState(false);

  useEffect(() => {
    if (!loading || wallet) {
      setShowLoadingShell(false);
      return undefined;
    }
    const timer = setTimeout(() => setShowLoadingShell(true), 150);
    return () => clearTimeout(timer);
  }, [loading, wallet]);

  const loadWallet = useCallback(async () => {
    if (!user?.uid) return;
    try {
      const monetizationService = getMonetizationService();
      const [wData, txData, payoutRes, billingRes, cashRes] = await Promise.all([
        walletService.getWalletOverview(user.uid),
        walletService.getTransactions(user.uid, 50),
        monetizationService.getPayoutSettings().catch((err) => {
          logger.warn('[Wallet] payout settings unavailable', { error: err?.message });
          return null;
        }),
        callFunction(FUNCTIONS.GET_USER_BILLING_HISTORY).catch((err) => {
          logger.warn('[Wallet] billing history unavailable', { error: err?.message });
          return null;
        }),
        creatorEarningsService.getCashBalance().catch((err) => {
          logger.warn('[Wallet] creator cash balance unavailable', { error: err?.message });
          return null;
        }),
      ]);
      setWallet(wData);
      setTransactions(txData);
      setPayoutSettings(payoutRes);
      setBillingHistory(billingRes?.success ? billingRes : null);
      setCreatorCash(cashRes?.success ? cashRes : null);
      setLoadError(null);
      writeWarmEconomy(user.uid, 'wallet', {
        wallet: wData,
        transactions: txData.slice(0, 50),
        payoutSettings: payoutRes,
        billingHistory: billingRes?.success ? billingRes : null,
        creatorCash: cashRes?.success ? cashRes : null,
      });
    } catch (err) {
      // A failed read is *unknown*, not an empty wallet: the balance card must
      // not present "0 Coins" for a wallet that never loaded.
      setLoadError(err?.message || 'Failed to load wallet data');
      toast.error('Failed to load wallet data');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadWallet();
  }, [loadWallet]);

  useEffect(() => {
    if (!user?.uid) return undefined;
    const onBalanceUpdated = (evt) => {
      if (evt?.detail?.source === 'wallet_screen') return;
      if (!evt?.detail?.userId || evt.detail.userId === user.uid) {
        loadWallet();
      }
    };
    window.addEventListener('arvdoul:balance_updated', onBalanceUpdated);
    return () => window.removeEventListener('arvdoul:balance_updated', onBalanceUpdated);
  }, [user?.uid, loadWallet]);

  // Real Stripe purchase: the modal hands back a PaymentMethod id (plus 3DS
  // confirmation helper) verified server-side by purchaseCoins. No free-coin path.
  const confirmPurchase = useCallback(async (paymentMethodId, helpers = {}) => {
    if (!paymentPkg || purchasing) return;
    setPurchasing(true);
    try {
      const monetizationService = getMonetizationService();
      const res = await monetizationService.purchaseCoins(paymentPkg.id, paymentMethodId, helpers);
      if (res?.success) {
        toast.success(`+${res?.coinsAdded ?? paymentPkg.coins} coins added to your wallet.`);
        setPaymentPkg(null);
        if (user?.uid) {
          window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid, source: 'wallet_screen' } }));
        }
        await loadWallet();
      } else if (res?.offlineQueued) {
        toast.info('Purchase queued — it will complete when you are back online.');
        setPaymentPkg(null);
      } else {
        throw new Error(res?.error || res?.message || 'Purchase could not be completed.');
      }
    } finally {
      setPurchasing(false);
    }
  }, [paymentPkg, purchasing, loadWallet, user?.uid]);

  const handleWithdrawal = () => {
    toast.info('Coins are non-cash spending credits. Cash payouts are requested from Creator Earnings.');
    navigate('/creator-payout');
  };

  const filteredTxs = transactions.filter((tx) => {
    // A transaction with no readable amount belongs to neither tab — it must
    // not be fabricated as 0 and bucketed into "out".
    const amount = unknownNumber(tx.amount);
    const isCredit = isTransactionCredit(tx, amount);
    if (activeTab === 'in') return amount != null && isCredit;
    if (activeTab === 'out') return amount != null && !isCredit;
    return true;
  });

  if (loading && !wallet) {
    return (
      <div
        aria-busy="true"
        aria-label="Loading wallet"
        className={cn(
          'min-h-screen pb-24 transition-colors',
          isDark ? 'bg-[#03071B] text-slate-100' : 'bg-[#F6F8FC] text-slate-900'
        )}
      >
        {showLoadingShell && (
          <main className="max-w-3xl mx-auto px-4 py-4 space-y-6 animate-pulse">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-1.5">
                <div className={cn('h-5 w-32 rounded-lg', isDark ? 'bg-white/10' : 'bg-slate-200')} />
                <div className={cn('h-3 w-48 rounded-lg', isDark ? 'bg-white/[0.06]' : 'bg-slate-200/80')} />
              </div>
              <div className={cn('h-10 w-10 rounded-xl', isDark ? 'bg-white/10' : 'bg-slate-200')} />
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className={cn('h-14 rounded-2xl', isDark ? 'bg-white/[0.06]' : 'bg-slate-200/80')} />
              ))}
            </div>
            <div className={cn('h-44 rounded-3xl', isDark ? 'bg-white/[0.05]' : 'bg-white border border-slate-200')} />
            <div className={cn('h-56 rounded-3xl', isDark ? 'bg-white/[0.04]' : 'bg-white border border-slate-200')} />
          </main>
        )}
      </div>
    );
  }

  // A read that failed is *unknown*, never an empty wallet: show a retry state
  // instead of a "0 Coins" balance the ledger never confirmed.
  if (loadError && !wallet) {
    return (
      <div className={cn(
        'min-h-screen pb-24 flex items-center justify-center px-4',
        isDark ? 'bg-[#03071B] text-slate-100' : 'bg-[#F6F8FC] text-slate-900'
      )}>
        <div role="alert" className="text-center space-y-4 max-w-sm">
          <AlertCircle className="w-10 h-10 mx-auto text-amber-500" />
          <h2 className="text-lg font-semibold">Wallet unavailable</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">{loadError}</p>
          <button
            type="button"
            onClick={() => { setLoading(true); loadWallet(); }}
            className="min-h-[44px] px-4 py-2 rounded-xl text-white text-sm font-semibold cursor-pointer whitespace-nowrap"
            style={{ background: BRAND_GRADIENT }}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  // Unknown balances render as an em-dash, not a fabricated 0.
  const fmtCoins = (value) => (
    value === null || value === undefined ? '—' : Number(value).toLocaleString()
  );

  return (
    <div className={cn(
      'min-h-screen pb-24 transition-colors',
      isDark ? 'bg-[#03071B] text-slate-100' : 'bg-[#F6F8FC] text-slate-900'
    )}>
      <main className="max-w-3xl mx-auto px-4 py-4 space-y-6">
        {/* In-page utility bar (TopAppBar handles main app title and back navigation) */}
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">
              Wallet Ledger
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Economic Ledger &amp; Sovereign Balance
            </p>
          </div>
          <button
            type="button"
            onClick={loadWallet}
            aria-label="Refresh wallet"
            className={cn(
              'min-h-[44px] min-w-[44px] p-2 rounded-xl border flex items-center justify-center transition-colors cursor-pointer shrink-0',
              isDark ? 'bg-[#080F2E] border-white/[0.1] hover:bg-white/[0.06] text-slate-300' : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-600'
            )}
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        {/* 3-Ledger Architecture Strip */}
        <nav aria-label="Financial Ledgers" className="grid grid-cols-3 gap-2">
          <div className={cn(
            'p-3 rounded-2xl border text-left',
            isDark ? 'bg-purple-500/15 border-purple-500/40' : 'bg-purple-50 border-purple-300'
          )}>
            <span className="text-[10px] font-bold uppercase tracking-wider text-purple-500 block">Active Ledger</span>
            <span className="text-xs font-bold text-slate-900 dark:text-white block truncate mt-0.5">Golden Coins</span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/creator-payout')}
            className={cn(
              'p-3 rounded-2xl border text-left transition-colors cursor-pointer',
              isDark ? 'bg-[#0B1435] border-white/[0.11] hover:border-purple-500/40' : 'bg-white border-slate-200 hover:border-purple-300'
            )}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">Ledger 2</span>
            <span className="text-xs font-bold text-slate-900 dark:text-white block truncate mt-0.5">Creator Earnings</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/ads/billing')}
            className={cn(
              'p-3 rounded-2xl border text-left transition-colors cursor-pointer',
              isDark ? 'bg-[#0B1435] border-white/[0.11] hover:border-purple-500/40' : 'bg-white border-slate-200 hover:border-purple-300'
            )}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">Ledger 3</span>
            <span className="text-xs font-bold text-slate-900 dark:text-white block truncate mt-0.5">Ad Spend &amp; Billing</span>
          </button>
        </nav>

        {/* Sovereign Balance Card */}
        <section
          aria-labelledby="balance-heading"
          className={cn(
            'p-6 sm:p-8 rounded-3xl border transition-all',
            isDark
              ? 'bg-[#0B1435] border-white/[0.11] shadow-xl'
              : 'bg-white border-slate-200/90 shadow-sm'
          )}
        >
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-500 dark:text-amber-400">
                Spendable Purchased Coins
              </span>
              <div className="flex items-baseline gap-2.5 mt-1">
                <Coins className="w-6 h-6 text-amber-500 self-center shrink-0" />
                <h2 id="balance-heading" className="text-4xl font-extrabold tracking-tight tabular-nums text-slate-900 dark:text-white">
                  {Number.isFinite(wallet?.purchasedCoins) ? fmtCoins(wallet.purchasedCoins) : '—'}
                </h2>
                <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">Golden Coins</span>
              </div>
              {Number.isFinite(wallet?.purchasedCoins)
                && Number.isFinite(wallet?.availableCoins)
                && wallet.purchasedCoins !== wallet.availableCoins && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                  {fmtCoins(wallet.availableCoins)} total · gifts, tips and purchases use purchased coins
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={!coinPurchasesEnabled}
              onClick={() => {
                if (!coinPurchasesEnabled) {
                  toast.error('Coin checkouts are temporarily paused by platform controls.');
                  return;
                }
                setPaymentPkg(COIN_PACKAGES[1]);
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0 shadow-md disabled:opacity-55 disabled:cursor-not-allowed"
              style={{ background: BRAND_GRADIENT }}
            >
              <Plus className="w-4 h-4" />
              <span>{coinPurchasesEnabled ? 'Acquire Coins' : 'Purchases Paused'}</span>
            </button>
          </div>

          {!coinPurchasesEnabled && (
            <div className={cn(
              'mt-4 rounded-xl border px-3.5 py-2.5 text-xs font-medium',
              isDark ? 'bg-amber-500/10 border-amber-500/30 text-amber-300' : 'bg-amber-50 border-amber-200 text-amber-800'
            )}>
              Coin checkouts are temporarily paused for financial maintenance. Your existing coin reserve remains available.
            </div>
          )}

          {/* Sub-balances breakdown */}
          <div className={cn(
            'mt-7 pt-5 border-t grid grid-cols-3 gap-3 text-xs',
            isDark ? 'border-white/[0.08]' : 'border-slate-200'
          )}>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Pending / Held</span>
              <span className="font-semibold text-amber-500 dark:text-amber-400 mt-0.5 block tabular-nums">
                {fmtCoins(wallet?.pendingCoins)} Coins
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Lifetime Cash Earned</span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5 block tabular-nums">
                {creatorCash ? formatMoneyMinor(creatorCash.lifetimeEarnedMinor) : '—'}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 block tabular-nums">
                Lifetime cash earnings
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Lifetime Spent</span>
              <span className="font-semibold text-slate-700 dark:text-slate-300 mt-0.5 block tabular-nums">
                {fmtCoins(wallet?.totalSpent)} Coins
              </span>
            </div>
          </div>

          {billingHistory?.walletBreakdown && (
            <div className={cn(
              'mt-4 pt-4 border-t space-y-2.5',
              isDark ? 'border-white/[0.08]' : 'border-slate-200'
            )}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Reserve Backing Breakdown</span>
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Backed: {formatMoneyMinor(billingHistory.walletBreakdown.purchasedRemainingValueMinor)}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
                <div className={cn('p-2.5 rounded-xl border', isDark ? 'bg-white/[0.03] border-white/[0.08]' : 'bg-slate-50 border-slate-200/80')}>
                  <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Purchased-Allocated</span>
                  <span className="font-bold text-emerald-600 dark:text-emerald-400 mt-0.5 block">
                    {fmtCoins(billingHistory.walletBreakdown.purchasedAllocatedCoins)}
                  </span>
                </div>
                <div className={cn('p-2.5 rounded-xl border', isDark ? 'bg-white/[0.03] border-white/[0.08]' : 'bg-slate-50 border-slate-200/80')}>
                  <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Promo / Unallocated</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200 mt-0.5 block">
                    {fmtCoins(billingHistory.walletBreakdown.promotionalOrUnallocatedCoins)}
                  </span>
                </div>
                <div className={cn('p-2.5 rounded-xl border', isDark ? 'bg-white/[0.03] border-white/[0.08]' : 'bg-slate-50 border-slate-200/80')}>
                  <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Escrow / Locked</span>
                  <span className="font-bold text-amber-500 mt-0.5 block">
                    {fmtCoins(billingHistory.walletBreakdown.lockedCoins)}
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Only purchased-allocated coins carry Stripe-backed reserve value and can fund creator gifts, paid events, or milestone escrows.
              </p>
            </div>
          )}
        </section>

        {/* Quick Packages */}
        <section aria-labelledby="packages-heading" className="space-y-3">
          <h3 id="packages-heading" className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Coin Packages
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {COIN_PACKAGES.map((pkg) => (
              <button
                type="button"
                key={pkg.id}
                disabled={!coinPurchasesEnabled}
                onClick={() => setPaymentPkg(pkg)}
                className={cn(
                  'min-h-[44px] p-4 rounded-2xl border text-left flex flex-col justify-between transition-all cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed',
                  isDark ? 'bg-[#0B1435] border-white/[0.11] hover:border-purple-500/60' : 'bg-white border-slate-200 hover:border-purple-400 shadow-sm'
                )}
              >
                <div>
                  <span className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">{pkg.coins}</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 block">Coins</span>
                </div>
                <div className={cn('mt-4 pt-2 border-t flex items-center justify-between', isDark ? 'border-white/[0.08]' : 'border-slate-200')}>
                  <span className="text-xs font-semibold text-purple-600 dark:text-purple-400 tabular-nums">{pkg.price}</span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">{coinPurchasesEnabled ? 'USD' : 'Paused'}</span>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Creator Payouts Card */}
        {wallet?.monetizationEligible && (
          <section aria-labelledby="payout-heading" className={cn(
            'p-6 rounded-2xl border',
            isDark ? 'bg-[#0B1435] border-white/[0.11]' : 'bg-white border-slate-200/90 shadow-sm'
          )}>
            <h3 id="payout-heading" className="text-base font-bold flex items-center gap-2 text-slate-900 dark:text-white">
              <Building className="w-4 h-4 text-emerald-500" />
              <span>Creator Payouts</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              Convert earned creator revenue into fiat currency via Stripe Connect. Minimum payout: ${MIN_CREATOR_PAYOUT_USD} USD.
            </p>

            {(() => {
              const eligibility = resolveWithdrawEligibility(wallet);
              if (!eligibility.allowed) {
                return (
                  <div className={cn(
                    'mt-4 flex items-start gap-2 p-3 rounded-xl text-xs border',
                    isDark ? 'bg-amber-500/10 border-amber-500/20 text-amber-300' : 'bg-amber-50 border-amber-200 text-amber-700'
                  )}>
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{eligibility.reason}</span>
                  </div>
                );
              }
              if (payoutSettings?.status !== 'ready' || !payoutSettings?.stripeAccountId) {
                return (
                  <div className={cn(
                    'mt-4 flex items-center justify-between gap-3 p-3.5 rounded-xl text-xs border flex-wrap',
                    isDark ? 'bg-amber-500/10 border-amber-500/20 text-amber-300' : 'bg-amber-50 border-amber-200 text-amber-800'
                  )}>
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>Connect your Stripe Express payout account before requesting a withdrawal.</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/creator-payout')}
                      className="min-h-[44px] px-3.5 py-1.5 rounded-xl text-white font-semibold cursor-pointer whitespace-nowrap shrink-0"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      Set Up Stripe Payouts
                    </button>
                  </div>
                );
              }
              return (
                <div className="mt-4 rounded-xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 p-3">
                  <p className="text-xs text-emerald-800 dark:text-emerald-300">
                    Coins are non-cash spending credits. Cash payouts are requested from Creator Earnings.
                  </p>
                  <button
                    type="button"
                    onClick={handleWithdrawal}
                    className="mt-2 min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Open Creator Earnings
                  </button>
                </div>
              );
            })()}
          </section>
        )}

        {/* Ledger Transaction History */}
        <section aria-labelledby="ledger-heading" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 id="ledger-heading" className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 tabular-nums">
              Audit Ledger ({filteredTxs.length})
            </h3>
            <div className={cn(
              'flex rounded-xl p-0.5 border',
              isDark ? 'bg-[#0B1435] border-white/[0.11]' : 'bg-white border-slate-200'
            )}>
              {['all', 'in', 'out'].map((tab) => (
                <button
                  type="button"
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={cn(
                    'min-h-[44px] text-[11px] uppercase tracking-wider px-3 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap',
                    activeTab === tab
                      ? isDark
                        ? 'bg-white/[0.12] text-white font-semibold'
                        : 'bg-slate-100 text-slate-900 font-semibold'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  )}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          <div className={cn(
            'rounded-2xl border divide-y',
            isDark ? 'bg-[#0B1435] border-white/[0.11] divide-white/[0.06]' : 'bg-white border-slate-200 divide-slate-100 shadow-sm'
          )}>
            {filteredTxs.map((tx) => {
              // An unreadable amount renders as an explicit unavailable state
              // ('—'), never a fabricated '+0 Coins' ledger row.
              const amount = unknownNumber(tx.amount);
              const isCredit = isTransactionCredit(tx, amount);
              return (
              <div key={tx.id} className="p-4 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={cn(
                    'p-2 rounded-xl shrink-0',
                    isCredit ? 'bg-emerald-500/15 text-emerald-500' : 'bg-rose-500/15 text-rose-500'
                  )}>
                    {isCredit ? (
                      <ArrowDownLeft className="w-4 h-4" />
                    ) : (
                      <ArrowUpRight className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {tx.description || (tx.reason ? tx.reason.replace(/_/g, ' ') : null) || tx.type || 'Transaction'}
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {tx.createdAt ? new Date(tx.createdAt).toLocaleDateString() : '—'}
                    </p>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className={cn(
                    'font-mono font-bold block tabular-nums',
                    isCredit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'
                  )}>
                    {amount == null ? '—' : `${isCredit ? '+' : '-'}${Math.abs(amount).toLocaleString()}`} Coins
                  </span>
                  <span className="text-[10px] uppercase font-mono text-slate-500 dark:text-slate-400">{tx.status}</span>
                </div>
              </div>
              );
            })}

            {filteredTxs.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No ledger transactions recorded yet.
              </div>
            )}
          </div>
        </section>

        {/* Verified Payment Orders & Subscription Invoices */}
        {billingHistory && (
          <section aria-labelledby="receipts-heading" className="space-y-3">
            <h3 id="receipts-heading" className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Receipt className="w-3.5 h-3.5 text-sky-500" />
              <span>Stripe Orders &amp; Subscription Invoices</span>
            </h3>
            {billingHistory.billingHistoryTruncated && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                Showing the most recent page of orders and invoices; older entries are not included here.
              </p>
            )}
            <div className={cn(
              'rounded-2xl border divide-y',
              isDark ? 'bg-[#0B1435] border-white/[0.11] divide-white/[0.06]' : 'bg-white border-slate-200 divide-slate-100 shadow-sm'
            )}>
              {(billingHistory.paymentOrders || []).map((ord) => (
                <div key={`ord-${ord.id}`} className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <h4 className="font-semibold text-slate-900 dark:text-slate-100 truncate capitalize">
                      {String(ord.productType || 'payment').replace(/_/g, ' ')} · {ord.productId || ord.id}
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {ord.createdAt ? new Date(ord.createdAt).toLocaleDateString() : '—'} · {ord.provider || 'stripe'} ({ord.storefront || 'web'})
                    </p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <span className="font-mono font-bold block text-slate-900 dark:text-white">
                      {formatMoneyMinor(ord.amountMinor, ord.currency || 'USD')}
                    </span>
                    <span className="text-[10px] uppercase font-mono text-slate-500 dark:text-slate-400">
                      {ord.status}{unknownNumber(ord.taxMinor) > 0 ? ` · tax ${formatMoneyMinor(ord.taxMinor, ord.currency || 'USD')}` : ''}
                    </span>
                  </div>
                </div>
              ))}
              {(billingHistory.subscriptionInvoices || []).map((inv) => (
                <div key={`inv-${inv.id}`} className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <h4 className="font-semibold text-slate-900 dark:text-slate-100 truncate capitalize">
                      Membership Invoice · {inv.tier || 'Pro'}
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {inv.createdAt ? new Date(inv.createdAt).toLocaleDateString() : '—'} · #{inv.invoiceId}
                    </p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <span className="font-mono font-bold block text-slate-900 dark:text-white">
                      {formatMoneyMinor(inv.grossCents, inv.currency || 'USD')}
                    </span>
                    <span className="text-[10px] uppercase font-mono text-slate-500 dark:text-slate-400">
                      {inv.billingReason || 'subscription'}
                    </span>
                  </div>
                </div>
              ))}
              {(billingHistory.paymentOrders || []).length === 0 && (billingHistory.subscriptionInvoices || []).length === 0 && (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No verified Stripe payment orders or subscription invoices yet.
                </div>
              )}
            </div>
          </section>
        )}

        {/* Paid-content entitlements: every coin purchase path is visible here. */}
        {Array.isArray(billingHistory?.contentPurchases) && billingHistory.contentPurchases.length > 0 && (
          <section aria-labelledby="content-purchases-heading" className="space-y-3">
            <h3 id="content-purchases-heading" className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-purple-500" />
              <span>Paid Content &amp; Entitlements</span>
            </h3>
            {billingHistory.billingHistoryTruncated?.contentPurchases && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                Showing the most recent page of paid content; older purchases are not included here.
              </p>
            )}
            <div className={cn(
              'rounded-2xl border divide-y',
              isDark ? 'bg-[#0B1435] border-white/[0.11] divide-white/[0.06]' : 'bg-white border-slate-200 divide-slate-100 shadow-sm'
            )}>
              {billingHistory.contentPurchases.map((purchase) => {
                const Icon = purchase.kind === 'event_ticket'
                  ? Ticket
                  : purchase.kind === 'marketplace'
                    ? ShoppingBag
                    : Sparkles;
                const label = purchase.kind === 'event_ticket'
                  ? 'Event ticket'
                  : purchase.kind === 'marketplace'
                    ? 'Marketplace order'
                    : 'Spark unlock';
                return (
                  <div key={`${purchase.kind}-${purchase.id}`} className="p-4 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className={cn(
                        'w-9 h-9 rounded-xl flex items-center justify-center shrink-0',
                        isDark ? 'bg-white/[0.06] text-purple-300' : 'bg-purple-50 text-purple-600'
                      )}>
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 truncate">{purchase.title}</h4>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {label} · {purchase.createdAt ? new Date(purchase.createdAt).toLocaleDateString() : '—'}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <span className="font-mono font-bold block text-slate-900 dark:text-white">
                        {fmtCoins(purchase.amountCoins)} Coins
                      </span>
                      <span className="text-[10px] uppercase font-mono text-slate-500 dark:text-slate-400">
                        {purchase.status}
                      </span>
                      {purchase.href && (
                        <button
                          type="button"
                          onClick={() => navigate(purchase.href)}
                          aria-label={`Open ${purchase.title || label}`}
                          className="block ml-auto mt-1 text-[11px] font-semibold text-sky-500 hover:underline cursor-pointer"
                        >
                          Open
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* Payment Modal — real Stripe checkout */}
      <PaymentModal
        open={!!paymentPkg}
        title={paymentPkg ? `Buy ${paymentPkg.coins.toLocaleString()} Coins` : 'Buy Coins'}
        amountLabel={paymentPkg ? paymentPkg.price : ''}
        amountCents={paymentPkg?.priceUsdCents}
        onConfirm={confirmPurchase}
        onClose={() => setPaymentPkg(null)}
      />
    </div>
  );
}
