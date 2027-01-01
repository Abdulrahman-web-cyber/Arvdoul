// src/screens/Admin/AdminEconomyScreen.jsx

import { useState, useEffect, useCallback } from "react";
import { useConfirm, usePrompt } from '../../components/Shared/ConfirmProvider.jsx';
import { formatMoneyMinor } from '../../lib/displayValue.js';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Coins,
  DollarSign,
  TrendingUp,
  Search,
  RefreshCw,
  Clock,
  ShieldCheck,
  ShieldAlert,
  ChevronRight,
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  Scale,
  AlertTriangle,
  Power,
  CheckCircle2,
  Activity,
  ExternalLink,
  Sliders,
  Database,
  Layers,
  Film,
  Users,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { callFunction, FUNCTIONS, fetchAdminStatus } from '../../services/callableService.js';
import { featureFlagService } from '../../services/featureFlagService.js';
import { formatCoinsAsUsd, COMMISSION_POLICIES } from '../../shared/levelConfig.cjs';
import {
  DEFAULT_SIMULATION_INPUTS,
  SIMULATION_POLICY_PRESETS,
  simulateFinancialScenarios,
} from '../../shared/financialMath.cjs';
import { unknownNumber } from '../../lib/unknownNumber.js';
import { newIdempotencyKey } from '../../utils/IdempotencyKey.js';
import { logger } from '../../utils/Logger.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import PermissionDenied from '../../design-system/PermissionDenied.jsx';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const asUsd = (value) => {
  const n = unknownNumber(value);
  return n === null ? '—' : formatCoinsAsUsd(n);
};

const asCentsUsd = (centsValue, { signed = false } = {}) => {
  const n = unknownNumber(centsValue);
  if (n === null) return '—';
  const absFormatted = `$${(Math.abs(n) / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  if (n < 0) return `-${absFormatted}`;
  if (signed && n > 0) return `+${absFormatted}`;
  return absFormatted;
};

const asCoins = (value) => {
  const n = unknownNumber(value);
  return n === null ? '—' : n.toLocaleString();
};

const RECON_STATUS_STYLE = {
  healthy: 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)] border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]',
  warning: 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]',
  critical: 'bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)] border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)]',
};

const AdminEconomyScreen = () => {
  const confirm = useConfirm();
  const prompt = usePrompt();
  const navigate = useNavigate();
  const { user, authInitialized } = useAuth();
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [runningRecon, setRunningRecon] = useState(false);
  const [advancingRollup, setAdvancingRollup] = useState(false);
  const [togglingFlag, setTogglingFlag] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [payoutFilter, setPayoutFilter] = useState('awaiting');
  const [simInputs, setSimInputs] = useState(() => ({ ...DEFAULT_SIMULATION_INPUTS }));
  const [simPolicyPreset, setSimPolicyPreset] = useState('live');

  const [metrics, setMetrics] = useState({
    circulatingCoins: null,
    treasuryReserveUsd: null,
    unspentAllocationMinor: null,
    pendingCreatorPayoutMinor: null,
    pendingCreatorPayoutCount: null,
    paidCreatorPayoutMinor: null,
    monthlyVolumeCoins: null,
  });

  const [healthReport, setHealthReport] = useState(null);
  const [healthError, setHealthError] = useState(null);
  const [reconciliations, setReconciliations] = useState([]);
  const [reconError, setReconError] = useState(null);

  const [payouts, setPayouts] = useState([]);
  const [processingPayoutId, setProcessingPayoutId] = useState(null);
  const [legacyPayouts, setLegacyPayouts] = useState([]);
  const [payoutsError, setPayoutsError] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [transactionsError, setTransactionsError] = useState(null);
  const [ledgerCollection, setLedgerCollection] = useState('coin_transactions');
  const [ledgerFilterUid, setLedgerFilterUid] = useState('');
  const [ledgerFilterStatus, setLedgerFilterStatus] = useState('');
  const [ledgerCursorId, setLedgerCursorId] = useState(null);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  // Reconciliation Finding Triage
  const [triagingFindingId, setTriagingFindingId] = useState(null);
  const [findingNotes, setFindingNotes] = useState({});

  // User Finance Inspector & Audited Coin Adjustment
  const [inspectUidInput, setInspectUidInput] = useState('');
  const [inspectingUser, setInspectingUser] = useState(false);
  const [inspectedFinance, setInspectedFinance] = useState(null);
  const [adjustForm, setAdjustForm] = useState({ deltaCoins: '', reasonCode: 'support_refund', notes: '' });
  const [adjustingCoins, setAdjustingCoins] = useState(false);

  const loadData = useCallback(async () => {
    if (!authInitialized) return;
    setRefreshing(true);
    setDenied(false);
    try {
      const isAdmin = user?.uid
        ? await raceWithTimeout(fetchAdminStatus(), 8000, { fallback: false })
        : false;
      if (!user?.uid || !isAdmin) {
        setDenied(true);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const { getAdminService } = await import('../../services/adminService.js');
      const admin = getAdminService();

      const [summaryRes, healthRes, reconListRes, payoutsRes, legacyRes, txRes] = await raceWithTimeout(
        Promise.allSettled([
          callFunction(FUNCTIONS.GET_ECONOMY_SUMMARY),
          callFunction(FUNCTIONS.GET_FINANCIAL_HEALTH_REPORT),
          callFunction(FUNCTIONS.ADMIN_LIST_FINANCIAL_RECONCILIATIONS, { limit: 15 }),
          callFunction(FUNCTIONS.ADMIN_LIST_CREATOR_PAYOUTS, { status: 'all', limit: 100 }),
          admin.listWithdrawalRequests(50),
          admin.listCoinTransactions(100),
        ]),
        12000,
        { timeoutError: 'Loading economy dashboard timed out.' }
      );

      if (summaryRes.status === 'fulfilled' && summaryRes.value?.success) {
        const summary = summaryRes.value;
        setMetrics({
          circulatingCoins: summary.circulatingCoins,
          treasuryReserveUsd: summary.treasuryReserveUsd,
          unspentAllocationMinor: summary.unspentAllocationMinor,
          pendingCreatorPayoutMinor: summary.pendingCreatorPayoutMinor,
          pendingCreatorPayoutCount: summary.pendingCreatorPayoutCount,
          paidCreatorPayoutMinor: summary.paidCreatorPayoutMinor,
          monthlyVolumeCoins: summary.monthlyVolumeCoins,
        });
      }

      if (healthRes.status === 'fulfilled' && healthRes.value?.success) {
        setHealthReport(healthRes.value);
        setHealthError(null);
      } else {
        setHealthError(healthRes.status === 'rejected' ? healthRes.reason?.message : 'Financial health telemetry unavailable.');
      }

      if (reconListRes.status === 'fulfilled' && Array.isArray(reconListRes.value?.reports)) {
        setReconciliations(reconListRes.value.reports);
        setReconError(null);
      } else {
        setReconError(reconListRes.status === 'rejected' ? reconListRes.reason?.message : null);
      }

      if (payoutsRes.status === 'fulfilled') {
        setPayouts(payoutsRes.value?.payouts || []);
        setPayoutsError(null);
      } else {
        setPayoutsError(payoutsRes.reason?.message || 'Could not load the payout queue.');
        setPayouts([]);
      }

      if (legacyRes.status === 'fulfilled') {
        const rows = legacyRes.value || [];
        setLegacyPayouts(rows.filter((r) => r.status === 'pending' || r.status === 'pending_review' || r.status === 'processing'));
      } else {
        logger.warn('Could not load legacy withdrawal requests', { error: legacyRes.reason?.message });
        setLegacyPayouts([]);
      }

      if (txRes.status === 'fulfilled') {
        setTransactions(txRes.value || []);
        setTransactionsError(null);
      } else {
        setTransactionsError(txRes.reason?.message || 'Could not load the ledger.');
        setTransactions([]);
      }
    } catch {
      toast.error('Could not sync live economy data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [authInitialized, user?.uid]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunReconciliation = async () => {
    if (runningRecon) return;
    setRunningRecon(true);
    try {
      const res = await callFunction(FUNCTIONS.ADMIN_RUN_FINANCIAL_RECONCILIATION, {});
      if (res?.success && res?.report) {
        toast.success(`Reconciliation completed: ${String(res.report.status || 'healthy').toUpperCase()}`);
        await loadData();
      } else {
        toast.error('Reconciliation run returned no report.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to run financial reconciliation.');
    } finally {
      setRunningRecon(false);
    }
  };

  const handleAdvanceRollup = async () => {
    if (advancingRollup) return;
    setAdvancingRollup(true);
    try {
      const res = await callFunction(FUNCTIONS.ADMIN_ADVANCE_HISTORICAL_PNL_ROLLUP, { maxPages: 8 });
      if (res?.success && res?.rollup) {
        const { processedDelta, processedRowCount, isComplete } = res.rollup;
        toast.success(
          `Historical P&L rollup synced (+${processedDelta} rows · ${processedRowCount.toLocaleString()} total${isComplete ? ', complete' : ', run again to continue'})`
        );
        await loadData();
      } else {
        toast.error('Historical rollup sync returned no result.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to sync historical P&L rollup.');
    } finally {
      setAdvancingRollup(false);
    }
  };

  const handleToggleKillSwitch = async (flagName, currentlyEnabled) => {
    if (togglingFlag) return;
    const nextValue = !currentlyEnabled;
    const ok = await confirm({
      title: `${nextValue ? 'Enable' : 'Pause'} ${flagName}?`,
      description: nextValue
        ? `Re-enabling ${flagName} restores live financial traffic platform-wide.`
        : `Pausing ${flagName} halts this monetization flow server-side and client-side immediately.`,
      confirmText: nextValue ? 'Enable Flow' : 'Pause Flow',
      tone: nextValue ? 'default' : 'danger',
    });
    if (!ok) return;

    setTogglingFlag(flagName);
    try {
      await callFunction(FUNCTIONS.SET_FEATURE_FLAG_OVERRIDE, { flag: flagName, value: nextValue });
      const res = await callFunction(FUNCTIONS.GET_FEATURE_FLAG_OVERRIDES, {}).catch(() => null);
      if (res?.overrides) {
        featureFlagService.applyRemoteOverrides(res.overrides);
      }
      toast.success(`${flagName} is now ${nextValue ? 'ENABLED' : 'PAUSED'} platform-wide`);
      await loadData();
    } catch (err) {
      toast.error(err?.message || `Failed to update ${flagName}`);
    } finally {
      setTogglingFlag(null);
    }
  };

  const handleApprovePayout = async (payoutId) => {
    if (processingPayoutId) return;
    setProcessingPayoutId(payoutId);
    try {
      const payout = payouts.find((p) => p.id === payoutId);
      if (!payout) return;

      const result = await callFunction(FUNCTIONS.APPROVE_CREATOR_PAYOUT, { payoutId });
      if (!result?.success) throw new Error(result?.error || 'Settlement failed');

      setPayouts((prev) =>
        prev.map((p) => (p.id === payoutId ? { ...p, status: 'paid', providerTransferId: result.providerTransferId } : p))
      );
      const usd = unknownNumber(payout.amountMinor);
      toast.success(usd === null ? 'Payout approved and sent.' : `Payout of $${(usd / 100).toFixed(2)} sent.`);
      loadData();
    } catch (err) {
      toast.error(err?.message || 'Failed to approve payout request');
    } finally {
      setProcessingPayoutId(null);
    }
  };

  const handleRejectPayout = async (payoutId) => {
    if (processingPayoutId) return;
    const reason = await prompt({
      title: 'Rejection reason',
      description: 'This reason is sent to the creator.',
      placeholder: 'Reason',
      confirmText: 'Reject',
    });
    if (!reason) return;

    setProcessingPayoutId(payoutId);
    try {
      const result = await callFunction(FUNCTIONS.REJECT_CREATOR_PAYOUT, {
        payoutId,
        reason,
      });
      if (!result?.success) throw new Error(result?.error || 'Settlement failed');

      setPayouts((prev) =>
        prev.map((p) => (p.id === payoutId ? { ...p, status: 'rejected', rejectionReason: reason } : p))
      );
      toast.info(`Payout request rejected: ${reason}`);
      loadData();
    } catch (err) {
      toast.error(err?.message || 'Failed to reject payout');
    } finally {
      setProcessingPayoutId(null);
    }
  };

  const isAwaitingReview = (status) => status === 'pending' || status === 'pending_review';
  const handleLegacyDecision = async (withdrawalId, action) => {
    if (processingPayoutId) return;
    setProcessingPayoutId(withdrawalId);
    try {
      const reason = action === 'reject'
        ? await prompt({
          title: 'Rejection reason',
          description: 'This reason is sent to the creator.',
          placeholder: 'Reason',
          confirmText: 'Reject',
        })
        : '';
      if (action === 'reject' && !reason) return;
      const result = await callFunction(FUNCTIONS.ADMIN_DECIDE_WITHDRAWAL, { withdrawalId, action, reason });
      if (!result?.success) throw new Error(result?.error || 'Settlement failed');
      toast.success(action === 'approve' ? 'Legacy withdrawal settled.' : 'Legacy withdrawal rejected.');
      loadData();
    } catch (err) {
      toast.error(err?.message || 'Could not settle the legacy withdrawal.');
    } finally {
      setProcessingPayoutId(null);
    }
  };

  const handleUpdateFindingStatus = async (findingId, status) => {
    if (!findingId || triagingFindingId) return;
    setTriagingFindingId(findingId);
    try {
      const resolutionNote = String(findingNotes[findingId] || '').trim();
      const res = await callFunction(FUNCTIONS.ADMIN_UPDATE_RECONCILIATION_FINDING, {
        findingId,
        status,
        resolutionNote,
      });
      if (res?.success) {
        toast.success(`Finding ${findingId} marked ${status}.`);
        await loadData();
      } else {
        toast.error('Could not update reconciliation finding.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to update reconciliation finding.');
    } finally {
      setTriagingFindingId(null);
    }
  };

  const handleInspectUserFinance = async (e) => {
    e?.preventDefault?.();
    const targetUid = inspectUidInput.trim();
    if (!targetUid || inspectingUser) return;
    setInspectingUser(true);
    try {
      const res = await callFunction(FUNCTIONS.ADMIN_INSPECT_USER_FINANCE, { targetUid });
      if (res?.success) {
        setInspectedFinance(res);
      } else {
        toast.error('No financial profile found for this user.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to inspect user finance.');
      setInspectedFinance(null);
    } finally {
      setInspectingUser(false);
    }
  };

  const handleAdjustUserCoins = async (e) => {
    e?.preventDefault?.();
    const targetUid = inspectedFinance?.user?.uid;
    if (!targetUid || adjustingCoins) return;
    const deltaCoins = Math.round(Number(adjustForm.deltaCoins));
    if (!Number.isInteger(deltaCoins) || deltaCoins === 0 || Math.abs(deltaCoins) > 1000000) {
      toast.error('Enter a non-zero integer coin delta (-1,000,000 to +1,000,000).');
      return;
    }
    const notes = adjustForm.notes.trim();
    if (!notes) {
      toast.error('Audit notes are required before adjusting user coin balances.');
      return;
    }

    const ok = await confirm({
      title: `${deltaCoins > 0 ? 'Credit' : 'Debit'} ${Math.abs(deltaCoins).toLocaleString()} coins?`,
      description: `Target account: ${targetUid}. Reason: ${adjustForm.reasonCode}. This double-entry mutation is permanently logged to coin_transactions, ledger_entries, and moderation_logs.`,
      confirmText: 'Apply Audited Adjustment',
      tone: deltaCoins < 0 ? 'danger' : 'default',
    });
    if (!ok) return;

    setAdjustingCoins(true);
    try {
      const res = await callFunction(FUNCTIONS.ADMIN_ADJUST_COIN_BALANCE, {
        targetUid,
        deltaCoins,
        reasonCode: adjustForm.reasonCode,
        notes,
        idempotencyKey: newIdempotencyKey(),
      });
      if (res?.success) {
        toast.success(
          `Balance updated: ${res.previousCoins?.toLocaleString() ?? '—'} -> ${res.newBalance?.toLocaleString() ?? '—'} coins.`
        );
        setAdjustForm((f) => ({ ...f, deltaCoins: '', notes: '' }));
        const freshInspect = await callFunction(FUNCTIONS.ADMIN_INSPECT_USER_FINANCE, { targetUid }).catch(() => null);
        if (freshInspect?.success) setInspectedFinance(freshInspect);
        await loadData();
      } else {
        toast.error('Coin balance adjustment failed.');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to adjust coin balance.');
    } finally {
      setAdjustingCoins(false);
    }
  };

  const handleLoadLedgerPage = useCallback(async ({ collectionName = ledgerCollection, reset = true, cursor = null } = {}) => {
    setLedgerLoading(true);
    try {
      const res = await callFunction(FUNCTIONS.ADMIN_QUERY_FINANCIAL_LEDGER, {
        collection: collectionName,
        limit: 25,
        cursorId: reset ? null : cursor,
        filterUserId: ledgerFilterUid.trim() || null,
        filterStatus: ledgerFilterStatus.trim() || null,
      });
      if (res?.success) {
        const nextEntries = Array.isArray(res.entries) ? res.entries : [];
        setTransactions((prev) => (reset ? nextEntries : [...prev, ...nextEntries]));
        setLedgerCursorId(res.nextCursorId || null);
        setLedgerHasMore(Boolean(res.hasMore));
        setTransactionsError(null);
      } else {
        setTransactionsError('Could not load ledger entries.');
      }
    } catch (err) {
      setTransactionsError(err?.message || 'Could not load the ledger.');
    } finally {
      setLedgerLoading(false);
    }
  }, [ledgerCollection, ledgerFilterUid, ledgerFilterStatus]);

  const filteredPayouts = payouts.filter((p) => {
    if (payoutFilter === 'all') return true;
    if (payoutFilter === 'awaiting') return isAwaitingReview(p.status);
    return p.status === payoutFilter;
  });

  const filteredTransactions = transactions.filter((t) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      String(t.id).toLowerCase().includes(q) ||
      String(t.userId || t.creatorId || t.advertiserId || t.uid || '').toLowerCase().includes(q) ||
      String(t.type || t.sourceType || t.eventType || '').toLowerCase().includes(q) ||
      String(t.reason || t.status || '').toLowerCase().includes(q)
    );
  });

  const callerRoles = Array.isArray(healthReport?.callerRoles) ? healthReport.callerRoles : [];
  // Missing roles are not evidence of authority. Server checks still decide,
  // but the UI must not enable money controls from an unreadable report.
  const canOperateControls = callerRoles.length > 0
    && callerRoles.some((r) => ['payout_reviewer', 'financial_admin', 'super_admin'].includes(r));
  const canAdjustCoins = callerRoles.length > 0
    && callerRoles.some((r) => ['financial_admin', 'super_admin'].includes(r));
  const pnl = healthReport?.pnl || null;
  const historicalRollup = healthReport?.historicalRollup || null;
  const cumulativePnl = historicalRollup?.cumulativePnl || null;
  const mediaCosts = healthReport?.mediaCosts || null;
  const reconciliationFindings = Array.isArray(healthReport?.reconciliationFindings) ? healthReport.reconciliationFindings : [];
  const openFindingsCount = reconciliationFindings.filter((f) => f.status !== 'resolved').length;
  const liabilities = healthReport?.liabilities || null;
  const risk = healthReport?.risk || null;
  const killSwitches = Array.isArray(healthReport?.killSwitches) ? healthReport.killSwitches : [];
  const simulation = simulateFinancialScenarios(simInputs, { policyPreset: simPolicyPreset });
  // Only a real server reconciliation run is evidence. A client-computed
  // snapshot has no negative-balance/payout-hold counts and must never render
  // as an automated "no anomalies" result.
  const latestRecon = healthReport?.latestReconciliation || reconciliations[0] || null;
  const latestAnomalies = Array.isArray(latestRecon?.anomalies) ? latestRecon.anomalies : [];
  const pendingPayoutCount = payouts.filter((p) => isAwaitingReview(p.status)).length;

  if (denied) {
    return <PermissionDenied onGoHome={() => navigate('/')} />;
  }

  return (
    <div id="admin-economy-screen" className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas text-arv-ink">
      <AdminNavHeader
        title="Financial Command Center"
        subtitle={callerRoles.length > 0 ? `Roles: ${callerRoles.join(', ')} · P&L, liabilities, risk controls & reconciliation` : 'P&L separation, deferred liabilities, unit economics, risk controls & reconciliation'}
        actions={
          <div className="flex items-center gap-2">
            <button
              id="run-reconciliation-btn"
              type="button"
              onClick={handleRunReconciliation}
              disabled={runningRecon || !canOperateControls}
              className="min-h-[44px] flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-onmedia rounded-xl transition disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
              style={{ background: BRAND_GRADIENT }}
            >
              <Scale className={`w-3.5 h-3.5 ${runningRecon ? 'animate-pulse' : ''}`} />
              <span>{runningRecon ? 'Reconciling…' : 'Run Reconciliation'}</span>
            </button>
            <button
              id="refresh-economy-btn"
              type="button"
              onClick={loadData}
              disabled={refreshing}
              className="min-h-[44px] flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-arv-surface-raised border border-arv-line hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] rounded-xl transition disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Sync Data</span>
            </button>
          </div>
        }
      />

      {/* Economy sub-tabs */}
      <div className="bg-arv-surface-raised border-b border-arv-line">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex gap-6 overflow-x-auto no-scrollbar">
          {[
            { id: 'overview', label: 'P&L, Cash & Liabilities' },
            { id: 'simulator', label: 'Scenario Simulator' },
            {
              id: 'reconciliation',
              label: 'Reconciliation & Controls',
              badge: (openFindingsCount || latestAnomalies.length) > 0 ? (openFindingsCount || latestAnomalies.length) : null,
            },
            {
              id: 'payouts',
              label: 'Payout Queue',
              badge: pendingPayoutCount > 0 ? pendingPayoutCount : null,
            },
            { id: 'inspector', label: 'User Inspector' },
            { id: 'transactions', label: 'Ledger & Transactions' },
          ].map((tab) => (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[44px] py-3 text-xs font-semibold border-b-2 flex items-center gap-2 transition whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === tab.id
                  ? 'border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]'
                  : 'border-transparent text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge != null && (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] font-mono tabular-nums bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {healthError && (
              <div className="rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] px-4 py-3 text-xs font-medium text-[var(--arv-warning)] dark:text-[var(--arv-warning)] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{healthError}</span>
              </div>
            )}

            {/* Measured P&L & Cash Separation Window */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold tracking-tight">
                    Treasury P&amp;L Separation {healthReport?.measuredWindowRows != null ? `(Latest ${healthReport.measuredWindowRows.toLocaleString()} Ledger Rows)` : ''}
                  </h2>
                  <p className="text-xs text-arv-ink-secondary">
                    Cash top-ups sit in deferred liabilities until spent; recognized revenue excludes top-up cash to prevent double-counting.
                  </p>
                </div>
                {healthReport?.measuredWindowTruncated && (
                  <span className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)]">
                    Capped at latest 1,000 ledger rows
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-arv-ink-secondary">Gross Cash Inflow</span>
                    <DollarSign className="w-4 h-4 text-[var(--arv-info)]" />
                  </div>
                  <div className="text-2xl font-bold tabular-nums">
                    {asCentsUsd(pnl?.cashInflowGrossCents)}
                  </div>
                  <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                    Coins {asCentsUsd(pnl?.coinPurchasesGrossCents)} · Subs {asCentsUsd(pnl?.subscriptionGrossCents)} · Ads {asCentsUsd(pnl?.adDepositsGrossCents)}
                  </p>
                </div>

                <div className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-arv-ink-secondary">Recognized Platform Revenue</span>
                    <TrendingUp className="w-4 h-4 text-[var(--arv-success)]" />
                  </div>
                  <div className="text-2xl font-bold tabular-nums text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                    {asCentsUsd(pnl?.recognizedPlatformRevenueCents)}
                  </div>
                  <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                    Ads {asCentsUsd(pnl?.recognizedAdPlatformNetCents)} · 20% Fees {asCentsUsd(pnl?.recognizedCreatorSettlementPlatformFeeCents)} · Boosts {asCentsUsd(pnl?.recognizedCoinServiceRedemptionCents)}
                  </p>
                </div>

                <div className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-arv-ink-secondary">Contribution Margin</span>
                    <ShieldCheck className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                  </div>
                  <div className="text-2xl font-bold tabular-nums">
                    {asCentsUsd(pnl?.contributionMarginCents, { signed: true })}
                  </div>
                  <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                    After {asCentsUsd(pnl?.netDisputeLossCents)} reversals &amp; {asCentsUsd(pnl?.netDisputeFeesCents)} dispute fees
                  </p>
                </div>

                <div className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-arv-ink-secondary">Est. Net Operating Profit</span>
                    <Activity className="w-4 h-4 text-[var(--arv-info)]" />
                  </div>
                  <div className="text-2xl font-bold tabular-nums">
                    {asCentsUsd(pnl?.estimatedNetOperatingProfitCents, { signed: true })}
                  </div>
                  <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                    Includes {asCentsUsd(pnl?.modeledInfraCostCents)} modeled infra est.
                  </p>
                </div>
              </div>
            </div>

            {/* Balance Sheet Liabilities & Circulation */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div id="card-circulating-coins" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-arv-ink-secondary">Circulating Coins</span>
                  <Coins className="w-4 h-4 text-[var(--arv-warning)]" />
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {asCoins(liabilities?.totalWalletCoins ?? metrics.circulatingCoins)}
                </div>
                <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                  Allocated: {asCoins(liabilities?.unspentAllocatedCoins)} · Unallocated: {asCoins(liabilities?.unallocatedCoins)}
                </p>
              </div>

              <div id="card-treasury-balance" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-arv-ink-secondary">Unspent Coin Reserve</span>
                  <DollarSign className="w-4 h-4 text-[var(--arv-success)]" />
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {liabilities?.unspentCoinBackingMinor != null
                    ? asCentsUsd(liabilities.unspentCoinBackingMinor)
                    : metrics.treasuryReserveUsd === null
                      ? '—'
                      : `$${metrics.treasuryReserveUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                </div>
                <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                  Max 80% creator exposure: {asCentsUsd(liabilities?.maxCreatorShareOnUnspentMinor)}
                </p>
              </div>

              <div id="card-pending-payouts" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-arv-ink-secondary">Awaiting Payouts</span>
                  <Clock className="w-4 h-4 text-[var(--arv-info)]" />
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {metrics.pendingCreatorPayoutCount === null ? '—' : metrics.pendingCreatorPayoutCount}
                </div>
                <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                  Available: {asCentsUsd(liabilities?.creatorAvailableMinor)} · Pending: {asCentsUsd(liabilities?.creatorPendingMinor ?? metrics.pendingCreatorPayoutMinor)}
                </p>
              </div>

              <div id="card-monthly-volume" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-arv-ink-secondary">Advertiser Prepaid Liability</span>
                  <Wallet className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {asCentsUsd(liabilities?.advertiserPrepaidBalancesCents)}
                </div>
                <p className="text-xs text-arv-ink-secondary mt-1 tabular-nums">
                  Reserved: {asCentsUsd(liabilities?.advertiserReservedCents)} · Free: {asCentsUsd(liabilities?.advertiserUnreservedCents)} · 30d Coin Vol: {asCoins(metrics.monthlyVolumeCoins)}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div id="tokenomics-health-panel" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line">
                <div className="flex items-center justify-between mb-4 gap-2">
                  <h3 className="text-base font-semibold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[var(--arv-info)]" />
                    <span>Measured Economics vs Modeled Infra</span>
                  </h3>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-arv-surface-inset dark:bg-arv-surface-inset text-arv-ink-secondary">
                    Unit Floors Enforced
                  </span>
                </div>
                <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10 text-xs">
                  <div className="flex items-center justify-between py-3">
                    <div>
                      <p className="font-medium text-sm">Stripe Processing &amp; Risk Reserves</p>
                      <p className="text-arv-ink-secondary">Deducted before coin allocation backing</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums">
                      {asCentsUsd(pnl?.stripeProcessingFeesCents)} fees · {asCentsUsd(pnl?.riskReservesAllocatedCents)} rsv
                    </span>
                  </div>

                  <div className="flex items-center justify-between py-3">
                    <div>
                      <p className="font-medium text-sm">Subscription Recognized Margin</p>
                      <p className="text-arv-ink-secondary">Gross minus fees, reserve &amp; coin backing liability</p>
                    </div>
                    <span className="font-mono font-semibold text-[var(--arv-success)] dark:text-[var(--arv-success)] tabular-nums">
                      {asCentsUsd(pnl?.recognizedSubscriptionMarginCents)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between py-3">
                    <div>
                      <p className="font-medium text-sm">Creator Cash Payables (Lifetime / Paid)</p>
                      <p className="text-arv-ink-secondary">Held: {asCentsUsd(liabilities?.creatorHeldMinor)} · 30d Paid: {asCentsUsd(metrics.paidCreatorPayoutMinor)}</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums">
                      {asCentsUsd(liabilities?.creatorLifetimeEarnedMinor)} / {asCentsUsd(liabilities?.creatorPaidMinor)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between py-3">
                    <div>
                      <p className="font-medium text-sm flex items-center gap-2">
                        <span>Variable Infra Overhead</span>
                        <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] font-semibold">
                          Modeled Estimate
                        </span>
                      </p>
                      <p className="text-arv-ink-secondary">
                        {pnl?.adEventCount ?? '—'} ad events · {pnl?.monetizationOpCount ?? '—'} ledger ops (GCP/Mux invoices not connected)
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-[var(--arv-warning)] dark:text-[var(--arv-warning)] tabular-nums">
                      {asCentsUsd(pnl?.modeledInfraCostCents)}
                    </span>
                  </div>

                  <div className="pt-3 space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-arv-ink-secondary">
                      Recognized Revenue by Stream ({healthReport?.measuredWindowRows ?? 0} rows)
                    </p>
                    <div className="grid grid-cols-2 gap-2 tabular-nums">
                      <div className="p-2.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                        <span className="text-arv-ink-secondary block">Ad Delivery Net ({pnl?.streams?.ads?.count ?? 0})</span>
                        <span className="font-mono font-semibold text-sm block mt-0.5">{asCentsUsd(pnl?.streams?.ads?.recognizedNetCents ?? pnl?.recognizedAdPlatformNetCents)}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                        <span className="text-arv-ink-secondary block">20% Creator Fees ({pnl?.streams?.creatorSettlements?.count ?? 0})</span>
                        <span className="font-mono font-semibold text-sm block mt-0.5">{asCentsUsd(pnl?.streams?.creatorSettlements?.recognizedPlatformFeeCents ?? pnl?.recognizedCreatorSettlementPlatformFeeCents)}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                        <span className="text-arv-ink-secondary block">Boosts &amp; Services ({pnl?.streams?.coinServiceRedemptions?.count ?? 0})</span>
                        <span className="font-mono font-semibold text-sm block mt-0.5">{asCentsUsd(pnl?.streams?.coinServiceRedemptions?.recognizedCents ?? pnl?.recognizedCoinServiceRedemptionCents)}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                        <span className="text-arv-ink-secondary block">Subscriptions Net ({pnl?.streams?.subscriptions?.count ?? 0})</span>
                        <span className="font-mono font-semibold text-sm block mt-0.5">{asCentsUsd(pnl?.streams?.subscriptions?.recognizedMarginCents ?? pnl?.recognizedSubscriptionMarginCents)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div id="liquidity-operations-panel" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h3 className="text-base font-semibold flex items-center gap-2">
                      <Scale className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                      <span>Reconciliation &amp; Risk Posture</span>
                    </h3>
                    {latestRecon?.status && (
                      <span className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-bold uppercase ${RECON_STATUS_STYLE[latestRecon.status] || RECON_STATUS_STYLE.warning}`}>
                        {latestRecon.status}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-arv-ink-secondary mb-4 leading-relaxed">
                    Latest daily ledger parity check{latestRecon?.createdAt ? ` (${new Date(latestRecon.createdAt).toLocaleString()})` : ''}.
                    Min ad impression floor: {asCentsUsd(risk?.minAdImpressionCents)} · Stripe dispute fee: {asCentsUsd(risk?.stripeDisputeFeeCents)}.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-4 text-xs">
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Open Payment Issues</span>
                      <span className="text-base font-bold tabular-nums mt-0.5 block">
                        {risk?.openPaymentExceptions == null
                          ? '—'
                          : `${risk.openPaymentExceptions}${risk.openPaymentExceptionsTruncated ? '+' : ''}`}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Negative Margin Rows</span>
                      <span className="text-base font-bold tabular-nums mt-0.5 block">
                        {pnl?.negativeMarginRowCount ?? '—'}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Active Payout Holds</span>
                      <span className="text-base font-bold tabular-nums mt-0.5 block">
                        {risk?.payoutHoldsCount ?? latestRecon?.metrics?.payoutHoldsCount ?? '—'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab('reconciliation')}
                    className="w-full min-h-[44px] flex items-center justify-between p-3 bg-arv-surface-inset dark:bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] text-xs font-semibold rounded-xl transition cursor-pointer"
                  >
                    <span>Inspect Reconciliation, Fraud Flags &amp; Kill Switches</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/admin/audit-logs')}
                    className="w-full min-h-[44px] flex items-center justify-between p-3 bg-arv-surface-inset dark:bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] text-xs font-semibold rounded-xl transition cursor-pointer"
                  >
                    <span>Open Immutable Audit Trail</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Checkpointed Cumulative Historical P&L Rollup & Commission Policy */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold flex items-center gap-2">
                      <Database className="w-4 h-4 text-[var(--arv-info)]" />
                      <span>Cumulative Checkpointed Historical Rollup</span>
                    </h3>
                    <p className="text-xs text-arv-ink-secondary">
                      Cursor-checkpointed accumulation beyond the 1,000-row live window without double-counting.
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-lg text-[11px] font-bold uppercase ${
                      historicalRollup?.isComplete
                        ? 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                        : 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                    }`}
                  >
                    {historicalRollup
                      ? historicalRollup.isComplete
                        ? 'Full Ledger Synced'
                        : 'Catch-Up Needed'
                      : 'Not Initialized'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Processed Rows</span>
                    <span className="text-base font-bold block mt-0.5">
                      {historicalRollup ? historicalRollup.processedRowCount.toLocaleString() : '0'}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Lifetime Revenue</span>
                    <span className="text-base font-bold text-[var(--arv-success)] dark:text-[var(--arv-success)] block mt-0.5">
                      {asCentsUsd(cumulativePnl?.recognizedPlatformRevenueCents)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Lifetime Net Profit</span>
                    <span className="text-base font-bold block mt-0.5">
                      {asCentsUsd(cumulativePnl?.estimatedNetOperatingProfitCents, { signed: true })}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                  <span className="text-arv-ink-secondary">
                    {historicalRollup?.updatedAt
                      ? `Last checkpoint: ${new Date(historicalRollup.updatedAt).toLocaleString()}`
                      : 'Run rollup sync to build lifetime cumulative ledger metrics.'}
                  </span>
                  <button
                    id="advance-rollup-btn"
                    type="button"
                    onClick={handleAdvanceRollup}
                    disabled={advancingRollup}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] hover:opacity-90 transition disabled:opacity-50 cursor-pointer"
                  >
                    {advancingRollup ? 'Syncing…' : 'Sync Historical Rollup'}
                  </button>
                </div>
              </div>

              <div className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                      <span>Creator Commission Policy &amp; Reserves</span>
                    </h3>
                    <p className="text-xs text-arv-ink-secondary">
                      Snapshotted per transaction on <code className="font-mono">creator_earnings_ledger</code> (v{COMMISSION_POLICIES.post_gift.policyVersion}).
                    </p>
                  </div>
                </div>
                <div className="space-y-2 text-xs">
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line flex items-center justify-between gap-3">
                    <div>
                      <span className="font-semibold block">Gifts, Tips, Spark PPV &amp; Marketplace</span>
                      <span className="text-arv-ink-secondary">
                        Calculated on eligible net settlement (after Stripe fee &amp; 6% reserve)
                      </span>
                    </div>
                    <span className="font-mono font-bold shrink-0">
                      {Math.round(COMMISSION_POLICIES.post_gift.creatorRate * 100)}% / {Math.round(COMMISSION_POLICIES.post_gift.platformRate * 100)}%
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line flex items-center justify-between gap-3">
                    <div>
                      <span className="font-semibold block">Creator Ad Revenue Share</span>
                      <span className="text-arv-ink-secondary">
                        Up to 35% of billed ad spend, strictly capped after platform processing &amp; serving floor
                      </span>
                    </div>
                    <span className="font-mono font-bold shrink-0">
                      Up to {Math.round(COMMISSION_POLICIES.ad_share.creatorRate * 100)}%
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Modeled Mux Media Cost Telemetry */}
            {mediaCosts && (
              <section id="media-cost-telemetry-panel" className="bg-arv-surface-raised p-5 rounded-2xl border border-arv-line space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold flex items-center gap-2">
                      <Film className="w-4 h-4 text-[var(--arv-info)]" />
                      <span>Media Cost Telemetry (Modeled Mux Estimate)</span>
                    </h3>
                    <p className="text-xs text-arv-ink-secondary">
                      Derived from tracked <code className="font-mono">media_cost_ledger</code> asset events ({mediaCosts.costBasis}). Live GCP/Mux billing invoices are not connected.
                    </p>
                  </div>
                  <span className="text-xs font-mono font-bold text-[var(--arv-warning)] dark:text-[var(--arv-warning)] tabular-nums">
                    {asCentsUsd(mediaCosts.totalEstimatedCostCents)} modeled
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Tracked Events</span>
                    <span className="text-base font-bold block mt-0.5">{asCoins(mediaCosts.totalEvents)}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Ready / Deleted</span>
                    <span className="text-base font-bold block mt-0.5">
                      {asCoins(mediaCosts.assetsReadyCount)} / {asCoins(mediaCosts.assetsDeletedCount)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Transcoded Duration</span>
                    <span className="text-base font-bold block mt-0.5">{asCoins(mediaCosts.totalTranscodedSeconds)}s</span>
                  </div>
                  <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="text-arv-ink-secondary block">Tracked Storage</span>
                    <span className="text-base font-bold block mt-0.5">
                      {unknownNumber(mediaCosts.totalTrackedStorageBytes) == null ? '—' : `${(Number(mediaCosts.totalTrackedStorageBytes) / (1024 * 1024)).toFixed(1)} MB`}
                    </span>
                  </div>
                </div>
              </section>
            )}
          </div>
        )}

        {activeTab === 'simulator' && (
          <div className="space-y-6">
            <div className="rounded-2xl border border-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] px-4 py-3 text-xs font-medium text-[var(--arv-info)] dark:text-[var(--arv-info)] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 shrink-0" />
                <span>
                  <strong>Hypothetical Financial Scenario &amp; Sensitivity Model</strong> — deterministic unit-economics planning tool. Figures below are modeled projections from your inputs, not measured live revenue.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSimInputs({ ...DEFAULT_SIMULATION_INPUTS });
                  setSimPolicyPreset('live');
                }}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-arv-surface-inset dark:bg-arv-surface-inset text-xs font-semibold hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] transition cursor-pointer"
              >
                Reset Defaults
              </button>
            </div>

            {/* Read-only commercial policy comparison toggle (never mutates live production rates) */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold">Commission Split Comparison Preset (Simulation Only)</h2>
                  <p className="text-xs text-arv-ink-secondary">
                    Compare the live production rates (80/20 redemption · up to 35/65 ad share) against the §6.1 target margin proposal (70/30 redemption · 45/55 ad share). Live production rates remain untouched.
                  </p>
                </div>
                <span className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-arv-surface-inset dark:bg-arv-surface-inset text-arv-ink-secondary">
                  Modeled Redemption Share: {Math.round((simulation.inputs?.creatorShareOnRedemptionRate ?? 0.8) * 100)}/{Math.round((1 - (simulation.inputs?.creatorShareOnRedemptionRate ?? 0.8)) * 100)} · Ad Share: {Math.round((simulation.inputs?.adCreatorShareBps ?? 2000) / 100)}/{Math.round(100 - (simulation.inputs?.adCreatorShareBps ?? 2000) / 100)}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {Object.values(SIMULATION_POLICY_PRESETS).map((preset) => {
                  const active = simPolicyPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      id={`sim-preset-${preset.id}`}
                      type="button"
                      onClick={() => setSimPolicyPreset(preset.id)}
                      className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                        active
                          ? 'bg-arvdoul-purple/15 border-arvdoul-purple text-arvdoul-purple dark:text-[var(--arv-brand-violet)]'
                          : 'bg-arv-surface-inset dark:bg-arv-surface-inset border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Configurable Scenario Assumptions */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-4">
              <h2 className="text-sm font-bold">Model Assumptions (Monthly Cohort)</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                {[
                  { key: 'mau', label: 'Monthly Active Users (MAU)', step: 5000, min: 0 },
                  { key: 'dauToMauRatio', label: 'DAU / MAU Ratio (0–1)', step: 0.05, min: 0, max: 1 },
                  { key: 'coinBuyerRate', label: 'Coin Buyer Rate (0–1)', step: 0.005, min: 0, max: 1 },
                  { key: 'avgMonthlyCoinSpendCents', label: 'Avg Coin Spend (cents)', step: 100, min: 0 },
                  { key: 'subscriptionConversionRate', label: 'Subscription Conv. (0–1)', step: 0.005, min: 0, max: 1 },
                  { key: 'effectiveCpmCents', label: 'Ad Effective CPM (cents)', step: 25, min: 0 },
                  { key: 'chargebackRate', label: 'Chargeback Rate (0–0.2)', step: 0.001, min: 0, max: 0.2 },
                  { key: 'monthlyFixedInfraCents', label: 'Monthly Fixed Infra (cents)', step: 10000, min: 0 },
                ].map((field) => (
                  <label key={field.key} className="block space-y-1">
                    <span className="text-arv-ink-secondary font-medium">{field.label}</span>
                    <input
                      type="number"
                      step={field.step}
                      min={field.min}
                      max={field.max}
                      value={simInputs[field.key]}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        setSimInputs((prev) => ({
                          ...prev,
                          [field.key]: Number.isFinite(raw) ? raw : 0,
                        }));
                      }}
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line font-mono text-xs focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                    />
                  </label>
                ))}
              </div>
            </section>

            {/* Low / Base / High Output Cards */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {[
                { key: 'low', title: 'Conservative (Low)', subtitle: '0.70x volume · 0.85x ad yield · 1.5x risk', tone: 'border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]' },
                { key: 'base', title: 'Expected Baseline (Base)', subtitle: '1.00x modeled assumptions', tone: 'border-arv-line-strong' },
                { key: 'high', title: 'Growth Case (High)', subtitle: '1.35x volume · 1.15x ad yield · 0.85x risk', tone: 'border-[color-mix(in_srgb,var(--arv-success)_35%,transparent)]' },
              ].map(({ key, title, subtitle, tone }) => {
                const sc = simulation.scenarios[key];
                return (
                  <div key={key} className={`bg-arv-surface-raised rounded-2xl border ${tone} p-5 space-y-3`}>
                    <div>
                      <h3 className="text-sm font-bold">{title}</h3>
                      <p className="text-[11px] text-arv-ink-secondary">{subtitle}</p>
                    </div>
                    <div className="space-y-1.5 text-xs tabular-nums divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10">
                      <div className="flex justify-between py-1">
                        <span className="text-arv-ink-secondary">Cash Receipts / GTV</span>
                        <span className="font-mono font-semibold">{asCentsUsd(sc.grossCashReceiptsCents)} / {asCentsUsd(sc.grossTransactionVolumeCents)}</span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-arv-ink-secondary">Recognized Revenue</span>
                        <span className="font-mono font-semibold text-[var(--arv-success)] dark:text-[var(--arv-success)]">{asCentsUsd(sc.recognizedPlatformRevenueCents)}</span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-arv-ink-secondary">Creator Payables</span>
                        <span className="font-mono font-semibold">{asCentsUsd(sc.creatorPayablesCents)}</span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-arv-ink-secondary">Operating &amp; Risk Costs</span>
                        <span className="font-mono font-semibold">{asCentsUsd(sc.totalOperatingCostCents)}</span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-arv-ink-secondary">Contribution Margin</span>
                        <span className="font-mono font-semibold">{asCentsUsd(sc.contributionMarginCents, { signed: true })}</span>
                      </div>
                      <div className="flex justify-between py-1.5">
                        <span className="font-semibold">Net Operating Profit</span>
                        <span className={`font-mono font-bold ${sc.netOperatingProfitCents >= 0 ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-error)]'}`}>
                          {asCentsUsd(sc.netOperatingProfitCents, { signed: true })} ({(sc.operatingMarginBps / 100).toFixed(1)}%)
                        </span>
                      </div>
                      <div className="flex justify-between pt-1.5">
                        <span className="text-arv-ink-secondary">Break-Even MAU</span>
                        <span className="font-mono font-semibold">{sc.breakEvenMau != null ? sc.breakEvenMau.toLocaleString() : 'N/A'}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Sensitivity Shocks */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-3">
              <h3 className="text-sm font-bold">Unit Sensitivity Analysis (Delta vs Base Case)</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs tabular-nums">
                {simulation.sensitivity.map((item) => (
                  <div key={item.id} className="p-3.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                    <span className="font-semibold block">{item.label}</span>
                    <div className="mt-1.5 flex items-center justify-between">
                      <span className="text-arv-ink-secondary">Revenue Δ</span>
                      <span className="font-mono font-semibold">{asCentsUsd(item.revenueDeltaCents, { signed: true })}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between">
                      <span className="text-arv-ink-secondary">Profit Δ</span>
                      <span className={`font-mono font-bold ${item.profitDeltaCents >= 0 ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]' : 'text-[var(--arv-error)]'}`}>
                        {asCentsUsd(item.profitDeltaCents, { signed: true })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {activeTab === 'reconciliation' && (
          <div className="space-y-6">
            {/* Emergency Monetization Kill Switches */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <Power className="w-4 h-4 text-[var(--arv-error)]" />
                    <span>Emergency Monetization Kill Switches</span>
                  </h2>
                  <p className="text-xs text-arv-ink-secondary">
                    Server-enforced governed controls written to <code className="font-mono">feature_flags</code> and audited to <code className="font-mono">moderation_logs</code>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/admin/flags')}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/15 text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] cursor-pointer"
                >
                  <span>All Feature Flags</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </div>

              {killSwitches.length === 0 ? (
                <p className="text-xs text-arv-ink-secondary">
                  {loading ? 'Loading kill switches…' : 'Kill switch status unavailable.'}
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {killSwitches.map((sw) => (
                    <div
                      key={sw.name}
                      className="p-4 rounded-xl border border-arv-line bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-inset flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold truncate">{sw.name}</span>
                          <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                            sw.enabled
                              ? 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                              : 'bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                          }`}>
                            {sw.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <p className="text-xs text-arv-ink-secondary mt-1 leading-snug">
                          {sw.description}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={togglingFlag === sw.name}
                        onClick={() => handleToggleKillSwitch(sw.name, sw.enabled)}
                        className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 cursor-pointer transition disabled:opacity-50 ${
                          sw.enabled
                            ? 'bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia'
                            : 'bg-[var(--arv-success)] hover:bg-[var(--arv-success)] text-onmedia'
                        }`}
                      >
                        {togglingFlag === sw.name ? 'Saving…' : sw.enabled ? 'Pause' : 'Resume'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Latest Reconciliation & Anomalies */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-[var(--arv-warning)]" />
                    <span>Latest Automated Reconciliation</span>
                  </h2>
                  <p className="text-xs text-arv-ink-secondary">
                    Verifies wallet sum vs <code className="font-mono">system/coin_supply</code>, negative balances, payment reconciliation exceptions, and unit-profitability rows.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRunReconciliation}
                  disabled={runningRecon}
                  className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia cursor-pointer disabled:opacity-50"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {runningRecon ? 'Running Check…' : 'Run Check Now'}
                </button>
              </div>

              {reconError && (
                <p className="text-xs text-[var(--arv-error)]">{reconError}</p>
              )}

              {!latestRecon && !reconError && (
                <p className="text-xs text-arv-ink-secondary">
                  No automated reconciliation run is available. Use “Run Check Now” and do not treat the ledger as verified until it returns a result.
                </p>
              )}

              {latestRecon ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Status</span>
                      <span className="font-bold uppercase mt-0.5 block">{latestRecon.status}</span>
                    </div>
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Supply vs Wallet</span>
                      <span className="font-bold tabular-nums mt-0.5 block">
                        {asCoins(latestRecon.metrics?.systemCoinSupplyCoins)} / {asCoins(latestRecon.metrics?.totalWalletCoins)}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Negative Balances</span>
                      <span className="font-bold tabular-nums mt-0.5 block">
                        {latestRecon.metrics?.negativeBalanceCount ?? '—'}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Open Payment Issues</span>
                      <span className="font-bold tabular-nums mt-0.5 block">
                        {latestRecon.metrics?.openPaymentReconciliationCount ?? '—'}
                      </span>
                    </div>
                  </div>

                  {latestAnomalies.length === 0 ? (
                    <div className="p-4 rounded-xl bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_25%,transparent)] flex items-center gap-2.5 text-xs font-medium text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>All ledger parity, negative-balance, and unit-margin checks passed in the latest reconciliation.</span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {latestAnomalies.map((anom, idx) => (
                        <div
                          key={`${anom.code}-${idx}`}
                          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                            anom.severity === 'critical'
                              ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                              : 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                          }`}
                        >
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-mono font-bold uppercase">{anom.code}</div>
                            <p className="mt-0.5">{anom.message}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-arv-ink-secondary">
                  No reconciliation run recorded yet. Click &ldquo;Run Check Now&rdquo; to generate the baseline snapshot.
                </p>
              )}

              {reconciliations.length > 0 && (
                <div className="pt-3 border-t border-arv-line space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-arv-ink-secondary">
                    Recent Runs
                  </h3>
                  <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10">
                    {reconciliations.map((r) => (
                      <div key={r.id} className="py-2.5 flex items-center justify-between gap-4 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold">{r.id}</span>
                          <span className="text-arv-ink-secondary ml-2">
                            {r.triggeredBy} · {r.createdAt ? new Date(r.createdAt).toLocaleString() : r.dateKey}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 tabular-nums">
                          <span className="text-arv-ink-secondary">
                            {Array.isArray(r.anomalies) ? `${r.anomalies.length} anomalies` : '0 anomalies'}
                          </span>
                          <span className={`px-2 py-0.5 rounded border text-[11px] font-bold uppercase ${RECON_STATUS_STYLE[r.status] || RECON_STATUS_STYLE.warning}`}>
                            {r.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Reconciliation Findings Triage */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <Wrench className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                    <span>Reconciliation Findings Triage ({reconciliationFindings.length})</span>
                  </h2>
                  <p className="text-xs text-arv-ink-secondary">
                    Persistent anomaly workflow with audited status transitions (<code className="font-mono">reconciliation_findings</code>).
                  </p>
                </div>
              </div>

              {reconciliationFindings.length === 0 ? (
                <p className="text-xs text-arv-ink-secondary">No persistent reconciliation findings recorded.</p>
              ) : (
                <div className="space-y-3">
                  {reconciliationFindings.map((finding) => (
                    <div
                      key={finding.id}
                      className="p-4 rounded-xl border border-arv-line bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] dark:bg-arv-surface-inset space-y-3 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold uppercase">{finding.code}</span>
                            <span className="font-mono uppercase text-[11px] font-semibold text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                              {finding.severity} · {finding.status}
                            </span>
                            {finding.dateKey && (
                              <span className="text-arv-ink-secondary font-mono">{finding.dateKey}</span>
                            )}
                          </div>
                          <p className="mt-1 text-arv-ink-secondary">{finding.message}</p>
                          {finding.resolutionNote && (
                            <p className="mt-1 text-arv-ink-secondary">
                              Latest note: {finding.resolutionNote} {finding.updatedBy ? `(${finding.updatedBy})` : ''}
                            </p>
                          )}
                        </div>
                      </div>

                      {canOperateControls && (
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            aria-label={`Resolution note for ${finding.code}`}
                            type="text"
                            maxLength={500}
                            value={findingNotes[finding.id] ?? finding.resolutionNote ?? ''}
                            onChange={(e) => setFindingNotes((prev) => ({ ...prev, [finding.id]: e.target.value }))}
                            placeholder="Resolution / escalation note..."
                            className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-arv-line dark:border-white/12 bg-arv-surface-raised dark:bg-black/25 text-xs outline-none"
                          />
                          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                            {['investigating', 'resolved', 'escalated'].map((nextStatus) => (
                              <button
                                key={nextStatus}
                                type="button"
                                disabled={triagingFindingId === finding.id || finding.status === nextStatus}
                                onClick={() => handleUpdateFindingStatus(finding.id, nextStatus)}
                                className="min-h-[44px] px-3 py-2 rounded-xl border border-arv-line dark:border-white/15 bg-arv-surface-raised dark:bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] font-semibold capitalize cursor-pointer disabled:opacity-45"
                              >
                                {nextStatus}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Recent Fraud Flags */}
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-3">
              <h2 className="text-base font-bold">Recent Monetary Risk Flags</h2>
              {(risk?.recentFraudFlags || []).length === 0 ? (
                <p className="text-xs text-arv-ink-secondary">No recent fraud flags recorded.</p>
              ) : (
                <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10">
                  {risk.recentFraudFlags.map((flag) => (
                    <div key={flag.id} className="py-2.5 flex items-center justify-between gap-4 text-xs">
                      <div className="min-w-0">
                        <span className="font-mono font-semibold">{flag.userId || flag.id}</span>
                        <span className="text-arv-ink-secondary ml-2">{flag.reason || 'velocity_or_threshold'}</span>
                      </div>
                      <span className="font-mono font-semibold tabular-nums shrink-0">
                        {asCoins(flag.amount)} coins
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === 'payouts' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold">Creator Payout Requests</h2>
                <p className="text-xs text-arv-ink-secondary">Review and disburse funds to verified creators</p>
              </div>

              <div className="flex items-center gap-1 bg-arv-surface-raised border border-arv-line p-1 rounded-xl">
                {['awaiting', 'paid', 'all'].map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setPayoutFilter(status)}
                    className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold capitalize transition cursor-pointer ${
                      payoutFilter === status
                        ? 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] shadow-xs'
                        : 'text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-arv-surface-raised rounded-2xl border border-arv-line overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-arv-surface-inset dark:bg-arv-surface-inset text-xs uppercase font-semibold text-arv-ink-secondary border-b border-arv-line">
                    <tr>
                      <th className="px-5 py-3.5">Creator</th>
                      <th className="px-5 py-3.5">Amount</th>
                      <th className="px-5 py-3.5">Payment Channel</th>
                      <th className="px-5 py-3.5">Risk Evaluation</th>
                      <th className="px-5 py-3.5">Status</th>
                      <th className="px-5 py-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10">
                    {filteredPayouts.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-5 py-12 text-center text-sm text-arv-ink-secondary">
                          {loading
                            ? 'Loading payout queue…'
                            : payoutsError
                              ? `Could not load the payout queue: ${payoutsError}`
                              : 'No payout requests match this filter.'}
                        </td>
                      </tr>
                    )}
                    {filteredPayouts.map((payout) => (
                      <tr key={payout.id} className="hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_70%,transparent)] dark:hover:bg-[var(--arv-surface-hover)] transition">
                        <td className="px-5 py-3.5">
                          <div className="font-mono text-xs font-semibold">{payout.creatorId}</div>
                          <div className="text-xs text-arv-ink-secondary font-mono">{payout.id}</div>
                        </td>
                        <td className="px-5 py-3.5 tabular-nums">
                          <div className="font-semibold">{formatMoneyMinor(payout.amountMinor)}</div>
                          <div className="text-xs text-arv-ink-secondary">{payout.currency || 'USD'}</div>
                        </td>
                        <td className="px-5 py-3.5 text-xs">
                          <div className="font-medium">{payout.provider || 'stripe'}</div>
                          <div className="text-arv-ink-secondary font-mono">{payout.destinationAccountId || '—'}</div>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-arv-ink-secondary dark:text-arv-ink-muted">
                          <span className="inline-flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            {payout.processingError ? 'Payment error' : 'Server-settled'}
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`text-xs font-semibold capitalize ${
                              payout.status === 'paid'
                                ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)]'
                                : payout.status === 'rejected'
                                  ? 'text-[var(--arv-error)] dark:text-[var(--arv-error)]'
                                  : 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                            }`}
                          >
                            {payout.status}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          {isAwaitingReview(payout.status) ? (
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => handleApprovePayout(payout.id)}
                                disabled={Boolean(processingPayoutId)}
                                className="min-h-[36px] px-3 py-1 text-xs font-semibold bg-[var(--arv-success)] hover:bg-[var(--arv-success)] text-onmedia rounded-lg transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRejectPayout(payout.id)}
                                disabled={Boolean(processingPayoutId)}
                                className="min-h-[36px] px-3 py-1 text-xs font-semibold bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-arv-ink-secondary hover:text-[var(--arv-error)] dark:bg-arv-surface-inset dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_50%,transparent)] dark:text-arv-ink-secondary rounded-lg transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-arv-ink-muted">Processed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {legacyPayouts.length > 0 && (
              <div className="bg-arv-surface-raised rounded-2xl border border-[var(--arv-warning)] dark:border-[color-mix(in_srgb,var(--arv-warning)_50%,transparent)] overflow-hidden">
                <div className="px-5 py-4 border-b border-[var(--arv-warning)] dark:border-[color-mix(in_srgb,var(--arv-warning)_50%,transparent)]">
                  <h3 className="text-sm font-semibold">Legacy coin withdrawal requests</h3>
                  <p className="text-xs text-arv-ink-secondary">Settle requests created before the cash-earnings payout migration.</p>
                </div>
                <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10">
                  {legacyPayouts.map((row) => (
                    <div key={row.id} className="px-5 py-3 flex items-center justify-between gap-4 text-sm">
                      <div>
                        <div className="font-mono text-xs font-semibold">{row.userId}</div>
                        <div className="text-xs text-arv-ink-secondary">{asCoins(row.amount)} coins · {row.id}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleLegacyDecision(row.id, 'approve')}
                          disabled={Boolean(processingPayoutId)}
                          className="min-h-[36px] px-3 py-1 text-xs font-semibold bg-[var(--arv-success)] hover:bg-[var(--arv-success)] text-onmedia rounded-lg transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleLegacyDecision(row.id, 'reject')}
                          disabled={Boolean(processingPayoutId)}
                          className="min-h-[36px] px-3 py-1 text-xs font-semibold bg-arv-surface-inset hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-arv-ink-secondary hover:text-[var(--arv-error)] dark:bg-arv-surface-inset dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_50%,transparent)] dark:text-arv-ink-secondary rounded-lg transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'inspector' && (
          <div className="space-y-6">
            <section className="bg-arv-surface-raised rounded-2xl border border-arv-line p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold flex items-center gap-2">
                  <Users className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                  <span>User Finance Inspector &amp; Audited Coin Adjustments</span>
                </h2>
                <p className="text-xs text-arv-ink-secondary">
                  Inspect any citizen&rsquo;s wallet allocations, creator payables, tax jurisdiction status, and apply double-entry coin adjustments.
                </p>
              </div>

              <form onSubmit={handleInspectUserFinance} className="flex flex-col sm:flex-row gap-2">
                <input
                  aria-label="Target user UID"
                  type="text"
                  required
                  value={inspectUidInput}
                  onChange={(e) => setInspectUidInput(e.target.value)}
                  placeholder="Enter exact Firebase UID..."
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/12 bg-arv-surface-inset dark:bg-black/25 text-xs font-mono outline-none"
                />
                <button
                  type="submit"
                  disabled={inspectingUser}
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-onmedia cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {inspectingUser ? 'Inspecting…' : 'Inspect User Finance'}
                </button>
              </form>

              {inspectedFinance && (
                <div className="space-y-5 pt-2 border-t border-arv-line">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="text-sm font-bold block">
                        {inspectedFinance.user?.displayName || inspectedFinance.user?.username || inspectedFinance.user?.uid}
                      </span>
                      <span className="font-mono text-arv-ink-secondary">
                        UID: {inspectedFinance.user?.uid} · Status: {inspectedFinance.user?.accountStatus || 'active'}
                      </span>
                    </div>
                    {inspectedFinance.wallet?.payoutHold && (
                      <span className="text-[var(--arv-error)] font-semibold">
                        Payout Hold Active: {inspectedFinance.wallet?.disputeHoldReason || 'Under review'}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs tabular-nums">
                    <div className="p-3.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Total / Spendable Coins</span>
                      <span className="text-base font-bold block mt-0.5">
                        {asCoins(inspectedFinance.wallet?.coins)} / {asCoins(inspectedFinance.wallet?.spendableCoins)}
                      </span>
                      <span className="text-arv-ink-secondary block mt-0.5">
                        Allocated: {asCoins(inspectedFinance.wallet?.activeAllocatedCoins)} ({asCentsUsd(inspectedFinance.wallet?.activeAllocatedMinor)})
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Creator Available / Pending</span>
                      <span className="text-base font-bold text-[var(--arv-success)] dark:text-[var(--arv-success)] block mt-0.5">
                        {asCentsUsd(inspectedFinance.creatorBalance?.availableMinor)} / {asCentsUsd(inspectedFinance.creatorBalance?.pendingMinor)}
                      </span>
                      <span className="text-arv-ink-secondary block mt-0.5">
                        Paid: {asCentsUsd(inspectedFinance.creatorBalance?.paidMinor)}
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Payout &amp; Jurisdiction</span>
                      <span className="text-base font-bold block mt-0.5 capitalize">
                        {inspectedFinance.payoutSettings?.status || 'not_started'}
                      </span>
                      <span className="text-arv-ink-secondary block mt-0.5">
                        {inspectedFinance.payoutSettings?.countryCode || '—'} · {inspectedFinance.payoutSettings?.taxDeclarationStatus || 'unverified'}
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-inset border border-arv-line dark:border-arv-line">
                      <span className="text-arv-ink-secondary block">Subscription</span>
                      <span className="text-base font-bold block mt-0.5 capitalize">
                        {inspectedFinance.subscription ? `${inspectedFinance.subscription.tier || 'Pro'} (${inspectedFinance.subscription.status})` : 'None'}
                      </span>
                      <span className="text-arv-ink-secondary block mt-0.5">
                        Orders: {(inspectedFinance.recentOrders || []).length} · Payouts: {(inspectedFinance.recentPayouts || []).length}
                      </span>
                    </div>
                  </div>

                  {/* Audited Coin Balance Adjustment */}
                  {canAdjustCoins ? (
                    <form onSubmit={handleAdjustUserCoins} className="p-4 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_5%,transparent)] space-y-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                        Audited Double-Entry Coin Adjustment
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <label className="block space-y-1">
                          <span className="font-semibold">Coin Delta (+ credit / - debit)</span>
                          <input
                            aria-label="Coin adjustment delta"
                            type="number"
                            required
                            step={1}
                            min={-1000000}
                            max={1000000}
                            value={adjustForm.deltaCoins}
                            onChange={(e) => setAdjustForm((f) => ({ ...f, deltaCoins: e.target.value }))}
                            placeholder="e.g. 500 or -200"
                            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-arv-line dark:border-white/12 bg-arv-surface-raised dark:bg-black/25 font-mono outline-none"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="font-semibold">Reason Code</span>
                          <select
                            aria-label="Adjustment reason code"
                            value={adjustForm.reasonCode}
                            onChange={(e) => setAdjustForm((f) => ({ ...f, reasonCode: e.target.value }))}
                            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-arv-line dark:border-white/12 bg-arv-surface-raised dark:bg-black/25 outline-none"
                          >
                            <option value="support_refund">support_refund</option>
                            <option value="promo_grant">promo_grant</option>
                            <option value="fraud_clawback">fraud_clawback</option>
                            <option value="manual_correction">manual_correction</option>
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="font-semibold">Mandatory Audit Notes</span>
                          <input
                            aria-label="Adjustment audit notes"
                            type="text"
                            required
                            maxLength={500}
                            value={adjustForm.notes}
                            onChange={(e) => setAdjustForm((f) => ({ ...f, notes: e.target.value }))}
                            placeholder="Ticket ID & justification..."
                            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-arv-line dark:border-white/12 bg-arv-surface-raised dark:bg-black/25 outline-none"
                          />
                        </label>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={adjustingCoins}
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-warning)] hover:bg-[var(--arv-warning)] text-onmedia text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          {adjustingCoins ? 'Applying…' : 'Apply Audited Coin Adjustment'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="text-xs text-arv-ink-secondary">
                      Coin balance adjustments require <code className="font-mono">financial_admin</code> or <code className="font-mono">super_admin</code> privileges.
                    </p>
                  )}

                  {/* Recent Transactions Snapshot */}
                  {(inspectedFinance.recentTransactions || []).length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-arv-ink-secondary">
                        Recent Coin Ledger Entries ({inspectedFinance.recentTransactions.length})
                      </h4>
                      <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10 text-xs">
                        {inspectedFinance.recentTransactions.slice(0, 10).map((tx) => (
                          <div key={tx.id} className="py-2 flex items-center justify-between gap-2 tabular-nums">
                            <span className="truncate font-mono">
                              {tx.type} · {tx.reason || 'entry'} ({tx.id})
                            </span>
                            <span className="font-bold shrink-0">
                              {asCoins(tx.amount)} coins (bal {tx.balanceAfter ?? '—'})
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === 'transactions' && (
          <div className="space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold">Financial Event Ledger</h2>
                <p className="text-xs text-arv-ink-secondary">
                  Server-verified multi-collection ledger explorer with RBAC &amp; cursor pagination
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select ledger collection"
                  value={ledgerCollection}
                  onChange={(e) => {
                    const nextCol = e.target.value;
                    setLedgerCollection(nextCol);
                    setLedgerCursorId(null);
                    handleLoadLedgerPage({ collectionName: nextCol, reset: true });
                  }}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold bg-arv-surface-raised border border-arv-line rounded-xl outline-none"
                >
                  <option value="coin_transactions">Coin Transactions</option>
                  <option value="platform_revenue">Platform Revenue</option>
                  <option value="creator_earnings_ledger">Creator Earnings</option>
                  <option value="ad_billing_ledger">Ad Billing Ledger</option>
                  <option value="financial_journals">Financial Journals</option>
                  <option value="payment_orders">Payment Orders</option>
                </select>
                <input
                  aria-label="Filter by account UID"
                  type="text"
                  placeholder="Account / Creator UID..."
                  value={ledgerFilterUid}
                  onChange={(e) => setLedgerFilterUid(e.target.value)}
                  className="w-40 min-h-[44px] px-3 py-2 text-xs font-mono bg-arv-surface-raised border border-arv-line rounded-xl outline-none"
                />
                <input
                  aria-label="Filter by status or type"
                  type="text"
                  placeholder="Status / type..."
                  value={ledgerFilterStatus}
                  onChange={(e) => setLedgerFilterStatus(e.target.value)}
                  className="w-36 min-h-[44px] px-3 py-2 text-xs bg-arv-surface-raised border border-arv-line rounded-xl outline-none"
                />
                <button
                  type="button"
                  disabled={ledgerLoading}
                  onClick={() => handleLoadLedgerPage({ collectionName: ledgerCollection, reset: true })}
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia cursor-pointer disabled:opacity-50"
                >
                  {ledgerLoading ? 'Loading…' : 'Query'}
                </button>
                <div className="relative w-full sm:w-56">
                  <Search className="w-4 h-4 text-arv-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    aria-label="Search loaded ledger rows"
                    type="text"
                    placeholder="Filter loaded rows..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full min-h-[44px] pl-10 pr-4 py-2 text-xs bg-arv-surface-raised border border-arv-line rounded-xl focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                  />
                </div>
              </div>
            </div>

            <div className="bg-arv-surface-raised rounded-2xl border border-arv-line overflow-hidden">
              <div className="divide-y divide-[var(--arv-border-subtle)] dark:divide-white/10">
                {filteredTransactions.length === 0 && (
                  <div className="p-12 text-center text-sm text-arv-ink-secondary">
                    {loading || ledgerLoading
                      ? 'Loading ledger…'
                      : transactionsError
                        ? `Could not load the ledger: ${transactionsError}`
                        : 'No ledger entries match this query.'}
                  </div>
                )}
                {filteredTransactions.map((tx) => {
                  const actorId = tx.userId || tx.creatorId || tx.advertiserId || tx.uid || 'system';
                  const entryLabel = String(tx.type || tx.sourceType || tx.eventType || ledgerCollection).replace(/_/g, ' ');
                  const detailLabel = String(tx.reason || tx.status || tx.accountingCategory || '').replace(/_/g, ' ');
                  const minorAmount = tx.netProfitCents ?? tx.grossCents ?? tx.creatorShareMinor ?? tx.amountCents ?? tx.amountMinor ?? tx.grossValueMinor ?? null;
                  const coinAmount = tx.amount ?? tx.grossCoins ?? tx.coinsAdded ?? null;
                  const timestampStr = tx.createdAt ? new Date(tx.createdAt).toLocaleString() : '';

                  return (
                    <div key={tx.id} className="p-4 sm:p-5 flex items-center justify-between gap-4 hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_50%,transparent)] dark:hover:bg-[var(--arv-surface-hover)] transition">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div
                          className={`p-2 rounded-lg shrink-0 ${
                            tx.type === 'credit' || tx.type === 'coin_purchase' || tx.type === 'deposit'
                              ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] dark:bg-[color-mix(in_srgb,var(--arv-success)_50%,transparent)] dark:text-[var(--arv-success)]'
                              : tx.type === 'debit' || tx.type === 'payout' || tx.type === 'spend'
                                ? 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] text-[var(--arv-info)] dark:bg-[color-mix(in_srgb,var(--arv-info)_50%,transparent)] dark:text-[var(--arv-info)]'
                                : 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_50%,transparent)] dark:text-[var(--arv-warning)]'
                          }`}
                        >
                          {tx.type === 'debit' || tx.type === 'payout' || tx.type === 'spend' ? (
                            <ArrowUpRight className="w-4 h-4" />
                          ) : tx.type === 'credit' || tx.type === 'coin_purchase' || tx.type === 'deposit' ? (
                            <ArrowDownLeft className="w-4 h-4" />
                          ) : (
                            <Coins className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-sm capitalize">{entryLabel}</span>
                            <span className="text-xs text-arv-ink-muted font-mono">#{tx.id}</span>
                          </div>
                          <p className="text-xs text-arv-ink-secondary mt-0.5 truncate">
                            Account <span className="font-mono font-medium text-arv-ink-secondary">{actorId}</span>
                            {detailLabel ? ` · ${detailLabel}` : ''}
                            {timestampStr ? ` · ${timestampStr}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0 tabular-nums">
                        {minorAmount != null ? (
                          <>
                            <div className="font-semibold text-sm font-mono">{asCentsUsd(minorAmount, { signed: true })}</div>
                            {coinAmount != null && (
                              <div className="text-xs text-arv-ink-secondary">{asCoins(coinAmount)} Coins</div>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="font-semibold text-sm">{asCoins(coinAmount)} Coins</div>
                            <div className="text-xs text-arv-ink-secondary">{asUsd(coinAmount)} USD</div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {ledgerHasMore && (
                <div className="p-4 border-t border-arv-line flex justify-center">
                  <button
                    type="button"
                    disabled={ledgerLoading}
                    onClick={() => handleLoadLedgerPage({ collectionName: ledgerCollection, reset: false, cursor: ledgerCursorId })}
                    className="min-h-[44px] px-5 py-2 rounded-xl border border-arv-line dark:border-white/15 bg-arv-surface-raised dark:bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-hover)] text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {ledgerLoading ? 'Loading more…' : 'Load More Entries'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AdminEconomyScreen;
