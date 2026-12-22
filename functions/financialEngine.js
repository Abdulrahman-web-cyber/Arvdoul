// functions/financialEngine.js — Authoritative P&L, Liability Separation, Risk Telemetry & Reconciliation
const crypto = require('crypto');
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { assertAdminRole } = require('./auth');
const { checkRateLimit } = require('./rateLimit');
const { writeAudit } = require('./admin');
const { logger } = require('./logger');
const { readCoinBalance, writeCoinBalance } = require('./coinBalance');
const {
  CREATOR_SHARE_RATE,
  MIN_AD_IMPRESSION_CENTS,
  STRIPE_DISPUTE_FEE_CENTS,
} = require('./levelConfig.cjs');
const {
  asInt,
  createEmptyPnlSummary,
  aggregatePlatformRevenueDocs,
  mergeAggregatedPnl,
  evaluateReconciliationFindings,
} = require('./financialMath.cjs');
const { DEFAULT_FLAGS } = require('./featureFlagRegistry.cjs');
const { callableOptions } = require('./callableOptions');

const db = admin.firestore();
const { FieldValue } = admin.firestore;

const HISTORICAL_ROLLUP_DOC_ID = 'financial_pnl_rollup';

function toIsoDateSafe(val) {
  if (!val) return null;
  if (typeof val.toDate === 'function') return val.toDate().toISOString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

async function scanCollectionBounded(collectionName, { pageSize = 500, maxPages = 20 } = {}) {
  const safePageSize = Math.max(10, Math.min(Number(pageSize) || 500, 500));
  const safeMaxPages = Math.max(1, Math.min(Number(maxPages) || 20, 40));
  const docs = [];
  let lastDoc = null;
  let truncated = false;

  for (let page = 0; page < safeMaxPages; page += 1) {
    let q = db.collection(collectionName).orderBy('__name__').limit(safePageSize);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;
    docs.push(...snap.docs);
    if (snap.size < safePageSize) {
      truncated = false;
      break;
    }
    lastDoc = snap.docs[snap.docs.length - 1];
    if (page === safeMaxPages - 1) {
      truncated = true;
    }
  }
  return { docs, truncated };
}

/**
 * Advance the cumulative historical P&L rollup over `platform_revenue` in
 * bounded, cursor-checkpointed pages so lifetime metrics are never truncated
 * silently at 1,000 rows and never double-count prior batches.
 */
async function advanceHistoricalPnlRollup({ maxPages = 4, pageSize = 250 } = {}) {
  const safeMaxPages = Math.max(1, Math.min(Math.round(Number(maxPages) || 4), 10));
  const safePageSize = Math.max(10, Math.min(Math.round(Number(pageSize) || 250), 500));
  const rollupRef = db.collection('system').doc(HISTORICAL_ROLLUP_DOC_ID);
  const existingSnap = await rollupRef.get();
  const existing = existingSnap.exists ? (existingSnap.data() || {}) : {};

  let cumulativePnl = existing.cumulativePnl && typeof existing.cumulativePnl === 'object'
    ? existing.cumulativePnl
    : createEmptyPnlSummary();
  let lastDocId = existing.lastProcessedDocId || null;
  let lastCreatedAtIso = existing.lastProcessedCreatedAtIso || null;
  let processedDelta = 0;
  let isComplete = false;

  let cursorDocSnap = null;
  if (lastDocId) {
    const candidate = await db.collection('platform_revenue').doc(lastDocId).get().catch(() => null);
    if (candidate?.exists) {
      cursorDocSnap = candidate;
    } else {
      // If the prior checkpoint document was deleted manually, keep existing counts safely
      // and avoid rescanning from scratch without an explicit reset.
      return {
        processedDelta: 0,
        processedRowCount: asInt(existing.processedRowCount || cumulativePnl.rowCount || 0),
        lastProcessedDocId: lastDocId,
        lastProcessedCreatedAtIso: lastCreatedAtIso,
        isComplete: Boolean(existing.isComplete),
        cursorMissing: true,
        cumulativePnl,
      };
    }
  }

  for (let page = 0; page < safeMaxPages; page += 1) {
    let q = db.collection('platform_revenue')
      .orderBy('createdAt', 'asc')
      .limit(safePageSize);
    if (cursorDocSnap) {
      q = q.startAfter(cursorDocSnap);
    }
    const snap = await q.get();
    if (snap.empty) {
      isComplete = true;
      break;
    }
    const batchDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const batchPnl = aggregatePlatformRevenueDocs(batchDocs);
    cumulativePnl = mergeAggregatedPnl(cumulativePnl, batchPnl);
    processedDelta += batchDocs.length;

    const tailDoc = snap.docs[snap.docs.length - 1];
    cursorDocSnap = tailDoc;
    lastDocId = tailDoc.id;
    const tailCreatedAt = tailDoc.data()?.createdAt;
    if (tailCreatedAt?.toDate) {
      lastCreatedAtIso = tailCreatedAt.toDate().toISOString();
    }
    if (snap.size < safePageSize) {
      isComplete = true;
      break;
    }
  }

  const totalProcessedRows = asInt(cumulativePnl.rowCount);
  await rollupRef.set({
    lastProcessedDocId: lastDocId,
    lastProcessedCreatedAtIso: lastCreatedAtIso,
    processedRowCount: totalProcessedRows,
    isComplete,
    cumulativePnl,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return {
    processedDelta,
    processedRowCount: totalProcessedRows,
    lastProcessedDocId: lastDocId,
    lastProcessedCreatedAtIso: lastCreatedAtIso,
    isComplete,
    cumulativePnl,
  };
}

async function readAllProcessingPayouts() {
  const docs = [];
  let cursor = null;
  for (;;) {
    let query = db.collection('creator_payouts').where('status', '==', 'processing').limit(500);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    snap.docs.forEach((d) => docs.push(d));
    if (snap.size < 500) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  return { docs };
}

async function runFinancialReconciliationInternal({ triggeredBy = 'scheduler', adminUid = null } = {}) {
  const canAgg = typeof admin.firestore.AggregateField !== 'undefined';

  const [
    supplySnap,
    walletAgg,
    allocAgg,
    negUsersSnap,
    negAdsSnap,
    creatorBalSnap,
    adAccountsSnap,
    payReconSnap,
    recentRevSnap,
    payoutHoldsAgg,
    processingPayoutsSnap,
  ] = await Promise.all([
    db.collection('system').doc('coin_supply').get(),
    canAgg ? db.collection('users_private').aggregate({ total: admin.firestore.AggregateField.sum('coins') }).get().catch(() => null) : null,
    canAgg
      ? db.collection('coin_allocations').aggregate({
          coins: admin.firestore.AggregateField.sum('remainingCoins'),
          minor: admin.firestore.AggregateField.sum('remainingValueMinor'),
        }).get().catch(() => null)
      : null,
    canAgg
      ? db.collection('users_private').where('coins', '<', 0).count().get().catch(() => null)
      : db.collection('users_private').where('coins', '<', 0).limit(20).get().catch(() => ({ size: 0, docs: [] })),
    canAgg
      ? db.collection('ad_accounts').where('balanceCents', '<', 0).count().get().catch(() => null)
      : db.collection('ad_accounts').where('balanceCents', '<', 0).limit(20).get().catch(() => ({ size: 0, docs: [] })),
    scanCollectionBounded('creator_balances', { pageSize: 500, maxPages: 20 }).catch(() => ({ docs: [], truncated: true })),
    scanCollectionBounded('ad_accounts', { pageSize: 500, maxPages: 20 }).catch(() => ({ docs: [], truncated: true })),
    canAgg
      ? db.collection('payment_reconciliation')
        .where('status', 'in', ['refund_failed', 'rollback_failed', 'unsettled_payment', 'refund_pending'])
        .count()
        .get()
        .catch(() => null)
      : db.collection('payment_reconciliation')
        .where('status', 'in', ['refund_failed', 'rollback_failed', 'unsettled_payment', 'refund_pending'])
        .limit(100)
        .get()
        .catch(() => ({ size: 0, docs: [] })),
    db.collection('platform_revenue').orderBy('createdAt', 'desc').limit(1000).get().catch(() => ({ docs: [] })),
    db.collection('users_private')
      .where('payoutHold', '==', true)
      .count()
      .get()
      .catch((err) => {
        logger.warn('payoutHold count query failed during reconciliation', { error: err?.message });
        return null;
      }),
    readAllProcessingPayouts().catch(() => ({ docs: [], truncated: true })),
  ]);

  // A failed aggregate is not a healthy zero. The old fallback compared the
  // system supply with itself and reported "no drift", and treated every
  // allocation as promotional. Refuse to publish a health verdict we could not
  // actually measure.
  if (canAgg && (!walletAgg || !allocAgg)) {
    throw new functions.https.HttpsError(
      'unavailable',
      'Wallet/allocation aggregates are unavailable; reconciliation was not evaluated.'
    );
  }

  const supplyData = supplySnap.exists ? (supplySnap.data() || {}) : {};
  const systemCoinSupplyCoins = asInt(supplyData.totalCoins || 0);
  const totalWalletCoins = walletAgg ? asInt(walletAgg.data()?.total || 0) : systemCoinSupplyCoins;
  const totalAllocatedCoins = allocAgg ? asInt(allocAgg.data()?.coins || 0) : 0;
  const totalAllocatedRemainingMinor = allocAgg ? asInt(allocAgg.data()?.minor || 0) : 0;
  const payoutHoldsCount = payoutHoldsAgg ? asInt(payoutHoldsAgg.data()?.count || 0) : 0;
  const negativeUsersCount = negUsersSnap?.data ? asInt(negUsersSnap.data()?.count || 0) : (negUsersSnap?.size || 0);
  const negativeAdsCount = negAdsSnap?.data ? asInt(negAdsSnap.data()?.count || 0) : (negAdsSnap?.size || 0);
  const openPaymentReconciliationCount = payReconSnap?.data
    ? asInt(payReconSnap.data()?.count || 0)
    : (payReconSnap?.size || 0);

  let negCreatorBal = 0;
  for (const d of creatorBalSnap.docs || []) {
    const b = d.data() || {};
    if (Number(b.pendingMinor) < 0 || Number(b.availableMinor) < 0 || Number(b.heldMinor) < 0) {
      negCreatorBal += 1;
    }
  }
  const negativeBalanceCount = negativeUsersCount + negativeAdsCount + negCreatorBal;

  // Bounded cursor-paged ad account sanity check: no negative spend/refunded fields & reservation bounds
  let adAccountLedgerMismatchCount = 0;
  let adReservationMismatchCount = 0;
  for (const d of adAccountsSnap.docs || []) {
    const acc = d.data() || {};
    const balCents = Number(acc.balanceCents || 0);
    const reservedCents = Number(acc.reservedCents || 0);
    if (balCents < 0 || Number(acc.lifetimeSpendCents) < 0 || Number(acc.refundedCents || 0) < 0) {
      adAccountLedgerMismatchCount += 1;
    }
    if (reservedCents < 0 || reservedCents > Math.max(0, balCents)) {
      adReservationMismatchCount += 1;
    }
  }

  const staleThresholdMs = Date.now() - 15 * 60 * 1000;
  let staleProcessingPayoutCount = 0;
  for (const d of processingPayoutsSnap.docs || []) {
    const p = d.data() || {};
    const startedMs = p.processingStartedAt?.toMillis?.()
      || p.updatedAt?.toMillis?.()
      || 0;
    if (startedMs > 0 && startedMs < staleThresholdMs) {
      staleProcessingPayoutCount += 1;
    }
  }

  const revDocs = (recentRevSnap.docs || []).map((d) => ({ id: d.id, ...d.data() }));
  const pnl = aggregatePlatformRevenueDocs(revDocs);

  const evaluation = evaluateReconciliationFindings({
    systemCoinSupplyCoins,
    totalWalletCoins,
    totalAllocatedCoins,
    totalAllocatedRemainingMinor,
    negativeBalanceCount,
    openPaymentReconciliationCount,
    negativeMarginRowCount: pnl.negativeMarginRowCount,
    adAccountLedgerMismatchCount,
    adReservationMismatchCount,
    staleProcessingPayoutCount,
    payoutHoldsCount,
  });

  const runId = `recon_${Date.now()}`;
  const dateKey = new Date().toISOString().slice(0, 10);
  const report = {
    id: runId,
    triggeredBy,
    adminUid: adminUid || null,
    status: evaluation.status,
    anomalies: evaluation.anomalies,
    metrics: evaluation.metrics,
    scanCoverage: {
      creatorBalancesScanned: (creatorBalSnap.docs || []).length,
      creatorBalancesTruncated: Boolean(creatorBalSnap.truncated),
      adAccountsScanned: (adAccountsSnap.docs || []).length,
      adAccountsTruncated: Boolean(adAccountsSnap.truncated),
      processingPayoutsScanned: (processingPayoutsSnap.docs || []).length,
      processingPayoutsTruncated: Boolean(processingPayoutsSnap.truncated),
      negativeUserBalancesTruncated: !negUsersSnap?.data,
      negativeAdBalancesTruncated: !negAdsSnap?.data,
      paymentReconciliationTruncated: !payReconSnap?.data,
      payoutHoldsUnavailable: canAgg && !payoutHoldsAgg,
    },
    pnlWindowRows: revDocs.length,
    pnlWindowTruncated: revDocs.length >= 1000,
    pnlSummary: {
      cashInflowGrossCents: pnl.cashInflowGrossCents,
      recognizedPlatformRevenueCents: pnl.recognizedPlatformRevenueCents,
      creatorShareAccruedCents: pnl.creatorShareAccruedCents,
      netDisputeLossCents: pnl.netDisputeLossCents,
      netDisputeFeesCents: pnl.netDisputeFeesCents,
      modeledInfraCostCents: pnl.modeledInfraCostCents,
      estimatedNetOperatingProfitCents: pnl.estimatedNetOperatingProfitCents,
    },
    dateKey,
    createdAt: FieldValue.serverTimestamp(),
  };

  await db.collection('financial_reconciliations').doc(runId).set(report);

  if (evaluation.anomalies.length > 0) {
    await db.collection('admin_notifications').doc(`fin_recon_${dateKey}`).set({
      type: 'financial_reconciliation_alert',
      runId,
      status: evaluation.status,
      anomalyCount: evaluation.anomalies.length,
      anomalies: evaluation.anomalies.slice(0, 10),
      createdAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch((err) => {
      logger.warn('Failed to write financial reconciliation alert', { error: err?.message });
    });

    await Promise.allSettled(
      evaluation.anomalies.slice(0, 10).map(async (anomaly) => {
        const findingId = `${dateKey}_${anomaly.code}`;
        const findingRef = db.collection('reconciliation_findings').doc(findingId);
        const existingSnap = await findingRef.get().catch(() => null);
        const currentStatus = existingSnap?.exists ? existingSnap.data()?.status : null;
        await findingRef.set({
          code: anomaly.code,
          severity: anomaly.severity || 'warning',
          message: anomaly.message || '',
          dateKey,
          latestRunId: runId,
          details: anomaly,
          ...(existingSnap?.exists && currentStatus ? {} : { status: 'open', createdAt: FieldValue.serverTimestamp() }),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      })
    );
  }

  const historicalRollup = await advanceHistoricalPnlRollup({ maxPages: 4, pageSize: 250 })
    .catch((err) => {
      logger.warn('Historical P&L rollup advance failed during reconciliation', { error: err?.message });
      return null;
    });

  return {
    ...report,
    historicalRollupSummary: historicalRollup
      ? {
          processedRowCount: historicalRollup.processedRowCount,
          processedDelta: historicalRollup.processedDelta,
          isComplete: historicalRollup.isComplete,
        }
      : null,
    createdAt: new Date().toISOString(),
  };
}

exports.getFinancialHealthReport = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid, roles: callerRoles } = await assertAdminRole(context, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(adminUid, 'getFinancialHealthReport', 30, 60000);

  const canAgg = typeof admin.firestore.AggregateField !== 'undefined';

  const [
    revSnap,
    allocAgg,
    adAgg,
    creatorBalSnap,
    payReconSnap,
    fraudSnap,
    flagSnap,
    lastReconSnap,
    supplySnap,
    walletAgg,
    payoutHoldsAgg,
    historicalRollupSnap,
    mediaCostSummarySnap,
    mediaCostLedgerSnap,
    findingsSnap,
  ] = await Promise.all([
    db.collection('platform_revenue').orderBy('createdAt', 'desc').limit(1000).get(),
    canAgg
      ? db.collection('coin_allocations').aggregate({
          remainingCoins: admin.firestore.AggregateField.sum('remainingCoins'),
          remainingValueMinor: admin.firestore.AggregateField.sum('remainingValueMinor'),
        }).get().catch(() => null)
      : null,
    canAgg
      ? db.collection('ad_accounts').aggregate({
          balanceCents: admin.firestore.AggregateField.sum('balanceCents'),
          reservedCents: admin.firestore.AggregateField.sum('reservedCents'),
          lifetimeSpendCents: admin.firestore.AggregateField.sum('lifetimeSpendCents'),
          refundedCents: admin.firestore.AggregateField.sum('refundedCents'),
        }).get().catch(() => null)
      : null,
    canAgg
      ? db.collection('creator_balances').aggregate({
          pendingMinor: admin.firestore.AggregateField.sum('pendingMinor'),
          availableMinor: admin.firestore.AggregateField.sum('availableMinor'),
          heldMinor: admin.firestore.AggregateField.sum('heldMinor'),
          paidMinor: admin.firestore.AggregateField.sum('paidMinor'),
          lifetimeEarnedMinor: admin.firestore.AggregateField.sum('lifetimeEarnedMinor'),
        }).get().catch(() => null)
      : null,
    canAgg
      ? db.collection('payment_reconciliation')
        .where('status', 'in', ['refund_failed', 'rollback_failed', 'unsettled_payment', 'refund_pending'])
        .count()
        .get()
        .catch(() => null)
      : db.collection('payment_reconciliation')
        .where('status', 'in', ['refund_failed', 'rollback_failed', 'unsettled_payment', 'refund_pending'])
        .limit(50)
        .get()
        .catch(() => null),
    db.collection('fraud_flags').orderBy('createdAt', 'desc').limit(25).get().catch(() => ({ size: 0, docs: [] })),
    db.collection('feature_flags').limit(50).get().catch(() => ({ docs: [] })),
    db.collection('financial_reconciliations').orderBy('createdAt', 'desc').limit(1).get().catch(() => ({ docs: [] })),
    db.collection('system').doc('coin_supply').get(),
    canAgg ? db.collection('users_private').aggregate({ total: admin.firestore.AggregateField.sum('coins') }).get().catch(() => null) : null,
    db.collection('users_private')
      .where('payoutHold', '==', true)
      .count()
      .get()
      .catch((err) => {
        logger.warn('payoutHold count query failed in health report', { error: err?.message });
        return null;
      }),
    db.collection('system').doc(HISTORICAL_ROLLUP_DOC_ID).get().catch(() => null),
    db.collection('system').doc('media_cost_summary').get().catch(() => null),
    db.collection('media_cost_ledger').orderBy('createdAt', 'desc').limit(20).get().catch(() => ({ docs: [] })),
    db.collection('reconciliation_findings').orderBy('updatedAt', 'desc').limit(25).get().catch(() => ({ docs: [] })),
  ]);

  const revDocs = revSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const pnl = aggregatePlatformRevenueDocs(revDocs);

  const allocData = allocAgg?.data?.() || {};
  const adData = adAgg?.data?.() || {};
  const cbData = creatorBalSnap?.data?.() || {};
  const supplyData = supplySnap.exists ? (supplySnap.data() || {}) : {};
  const totalWalletCoins = walletAgg ? asInt(walletAgg.data()?.total || 0) : asInt(supplyData.totalCoins || 0);
  const payoutHoldsCount = payoutHoldsAgg ? asInt(payoutHoldsAgg.data()?.count || 0) : 0;

  const flagOverrides = Object.create(null);
  for (const d of flagSnap.docs || []) {
    const fd = d.data() || {};
    if (fd.overridden === true && fd.value !== undefined) {
      flagOverrides[d.id] = fd.value === true || fd.value === 'true';
    } else if (fd.enabled !== undefined) {
      flagOverrides[d.id] = Boolean(fd.enabled);
    }
  }
  const killSwitches = Object.entries(DEFAULT_FLAGS)
    .filter(([name]) => name.startsWith('monetization.') || name.startsWith('ads.') || name === 'search.sponsored_ads')
    .map(([name, meta]) => ({
      name,
      enabled: flagOverrides[name] !== undefined ? Boolean(flagOverrides[name]) : Boolean(meta.defaultValue),
      description: meta.description,
    }));

  const latestReconDoc = lastReconSnap.docs?.[0];
  const latestReconciliation = latestReconDoc
    ? {
        id: latestReconDoc.id,
        ...latestReconDoc.data(),
        createdAt: toIsoDateSafe(latestReconDoc.data().createdAt),
      }
    : null;

  const rawRollup = historicalRollupSnap?.exists ? (historicalRollupSnap.data() || {}) : null;
  const historicalRollup = rawRollup
    ? {
        processedRowCount: asInt(rawRollup.processedRowCount || 0),
        lastProcessedDocId: rawRollup.lastProcessedDocId || null,
        lastProcessedCreatedAtIso: rawRollup.lastProcessedCreatedAtIso || null,
        isComplete: Boolean(rawRollup.isComplete),
        cumulativePnl: rawRollup.cumulativePnl || null,
        updatedAt: toIsoDateSafe(rawRollup.updatedAt),
      }
    : null;

  const rawMedia = mediaCostSummarySnap?.exists ? (mediaCostSummarySnap.data() || {}) : {};
  const mediaCosts = {
    isEstimated: true,
    costBasis: rawMedia.costBasis || 'modeled_mux_estimate',
    totalEvents: asInt(rawMedia.totalEvents || 0),
    assetsReadyCount: asInt(rawMedia.assetsReadyCount || 0),
    assetsDeletedCount: asInt(rawMedia.assetsDeletedCount || 0),
    totalEstimatedCostCents: asInt(rawMedia.totalEstimatedCostCents || 0),
    totalTranscodedSeconds: asInt(rawMedia.totalTranscodedSeconds || 0),
    totalTrackedStorageBytes: asInt(rawMedia.totalTrackedStorageBytes || 0),
    updatedAt: toIsoDateSafe(rawMedia.updatedAt),
    recentEvents: (mediaCostLedgerSnap.docs || []).map((d) => {
      const row = d.data() || {};
      return {
        id: d.id,
        assetId: row.assetId || null,
        postId: row.postId || null,
        eventType: row.eventType || 'asset_ready',
        durationSeconds: asInt(row.durationSeconds || 0),
        estimatedCostCents: asInt(row.estimatedCostCents || 0),
        isEstimated: true,
        createdAt: toIsoDateSafe(row.createdAt),
      };
    }),
  };

  const reconciliationFindings = (findingsSnap.docs || []).map((d) => {
    const row = d.data() || {};
    return {
      id: d.id,
      code: row.code || d.id,
      severity: row.severity || 'warning',
      status: row.status || 'open',
      message: row.message || '',
      dateKey: row.dateKey || null,
      resolutionNote: row.resolutionNote || '',
      updatedBy: row.updatedBy || null,
      updatedAt: toIsoDateSafe(row.updatedAt),
      resolvedAt: toIsoDateSafe(row.resolvedAt),
    };
  });

  const openPaymentExceptions = payReconSnap
    ? (typeof payReconSnap.data === 'function'
        ? Number(payReconSnap.data()?.count)
        : Number(payReconSnap.size))
    : null;
  const openPaymentExceptionsTruncated = !canAgg && Number(payReconSnap?.size) >= 50;

  return {
    success: true,
    callerRoles,
    measuredWindowRows: revDocs.length,
    measuredWindowTruncated: revDocs.length >= 1000,
    pnl,
    historicalRollup,
    mediaCosts,
    reconciliationFindings,
    liabilities: {
      unspentCoinBackingMinor: asInt(allocData.remainingValueMinor || 0),
      unspentAllocatedCoins: asInt(allocData.remainingCoins || 0),
      totalWalletCoins,
      systemCoinSupplyCoins: asInt(supplyData.totalCoins || 0),
      unallocatedCoins: Math.max(0, totalWalletCoins - asInt(allocData.remainingCoins || 0)),
      maxCreatorShareOnUnspentMinor: Math.round(asInt(allocData.remainingValueMinor || 0) * CREATOR_SHARE_RATE),
      advertiserPrepaidBalancesCents: asInt(adData.balanceCents || 0),
      advertiserReservedCents: asInt(adData.reservedCents || 0),
      advertiserUnreservedCents: Math.max(0, asInt(adData.balanceCents || 0) - asInt(adData.reservedCents || 0)),
      advertiserLifetimeSpendCents: asInt(adData.lifetimeSpendCents || 0),
      advertiserRefundedCents: asInt(adData.refundedCents || 0),
      creatorPendingMinor: asInt(cbData.pendingMinor || 0),
      creatorAvailableMinor: asInt(cbData.availableMinor || 0),
      creatorHeldMinor: asInt(cbData.heldMinor || 0),
      creatorPaidMinor: asInt(cbData.paidMinor || 0),
      creatorLifetimeEarnedMinor: asInt(cbData.lifetimeEarnedMinor || 0),
    },
    risk: {
      openPaymentExceptions: Number.isFinite(openPaymentExceptions) ? openPaymentExceptions : null,
      openPaymentExceptionsTruncated,
      payoutHoldsCount,
      recentFraudFlags: (fraudSnap.docs || []).map((d) => ({
        id: d.id,
        userId: d.data()?.userId || null,
        amount: d.data()?.amount || 0,
        reason: d.data()?.reason || '',
        createdAt: toIsoDateSafe(d.data()?.createdAt),
      })),
      minAdImpressionCents: MIN_AD_IMPRESSION_CENTS,
      stripeDisputeFeeCents: STRIPE_DISPUTE_FEE_CENTS,
      creatorShareRate: CREATOR_SHARE_RATE,
    },
    killSwitches,
    latestReconciliation,
  };
});

exports.adminAdvanceHistoricalPnlRollup = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await checkRateLimit(adminUid, 'adminAdvanceHistoricalPnlRollup', 12, 60000);

  const maxPages = Math.max(1, Math.min(Number(data?.maxPages) || 8, 10));
  const rollup = await advanceHistoricalPnlRollup({ maxPages, pageSize: 250 });

  await writeAudit(
    adminUid,
    'historical_pnl_rollup_advanced',
    HISTORICAL_ROLLUP_DOC_ID,
    {
      processedDelta: rollup.processedDelta,
      processedRowCount: rollup.processedRowCount,
      isComplete: rollup.isComplete,
    },
    'financial_reconciliation'
  );

  return { success: true, rollup };
});

exports.adminRunFinancialReconciliation = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await checkRateLimit(adminUid, 'adminRunFinancialReconciliation', 10, 60000);

  const report = await runFinancialReconciliationInternal({
    triggeredBy: 'admin_manual',
    adminUid,
  });

  await writeAudit(
    adminUid,
    'financial_reconciliation_run',
    report.id,
    { status: report.status, anomalyCount: report.anomalies.length },
    'financial_reconciliation'
  );

  return { success: true, report };
});

exports.adminListFinancialReconciliations = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(adminUid, 'adminListFinancialReconciliations', 30, 60000);

  const limitCount = Math.min(Math.max(Number(data?.limit) || 15, 1), 50);
  const snap = await db.collection('financial_reconciliations')
    .orderBy('createdAt', 'desc')
    .limit(limitCount)
    .get();

  return {
    success: true,
    reports: snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      createdAt: toIsoDateSafe(d.data().createdAt),
    })),
  };
});

exports.adminUpdateReconciliationFinding = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await checkRateLimit(adminUid, 'adminUpdateReconciliationFinding', 30, 60000);

  const findingId = String(data?.findingId || '').trim();
  const status = String(data?.status || '').trim();
  const resolutionNote = String(data?.resolutionNote || '').trim().slice(0, 500);
  if (!findingId) {
    throw new functions.https.HttpsError('invalid-argument', 'findingId is required.');
  }
  if (!['open', 'investigating', 'resolved', 'escalated'].includes(status)) {
    throw new functions.https.HttpsError('invalid-argument', 'status must be open, investigating, resolved, or escalated.');
  }

  const findingRef = db.collection('reconciliation_findings').doc(findingId);
  const snap = await findingRef.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'Reconciliation finding not found.');
  }

  const patch = {
    status,
    resolutionNote,
    updatedBy: adminUid,
    updatedAt: FieldValue.serverTimestamp(),
    ...(status === 'resolved' ? { resolvedAt: FieldValue.serverTimestamp(), resolvedBy: adminUid } : {}),
  };
  await findingRef.set(patch, { merge: true });
  await writeAudit(
    adminUid,
    `reconciliation_finding_${status}`,
    findingId,
    { status, resolutionNote },
    'financial_reconciliation'
  );

  return {
    success: true,
    findingId,
    status,
    resolutionNote,
    updatedAt: new Date().toISOString(),
  };
});

exports.adminInspectUserFinance = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(adminUid, 'adminInspectUserFinance', 30, 60000);

  const targetUid = String(data?.targetUid || '').trim();
  if (!targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'targetUid is required.');
  }

  const [
    userSnap,
    privateSnap,
    creatorBalSnap,
    payoutSettingsSnap,
    taxSnap,
    subSnap,
    allocSnap,
    ordersSnap,
    txSnap,
    payoutsSnap,
    earningsSnap,
  ] = await Promise.all([
    db.collection('users').doc(targetUid).get(),
    db.collection('users_private').doc(targetUid).get(),
    db.collection('creator_balances').doc(targetUid).get(),
    db.collection('payout_settings').doc(targetUid).get(),
    db.collection('creator_tax_profiles').doc(targetUid).get(),
    db.collection('subscriptions').doc(targetUid).get(),
    (async () => {
      const rows = [];
      let cursor = null;
      for (;;) {
        let query = db.collection('coin_allocations').where('uid', '==', targetUid).limit(500);
        if (cursor) query = query.startAfter(cursor);
        const snap = await query.get();
        snap.docs.forEach((d) => rows.push(d));
        if (snap.size < 500) break;
        cursor = snap.docs[snap.docs.length - 1];
      }
      return { docs: rows };
    })(),
    db.collection('payment_orders').where('uid', '==', targetUid).orderBy('createdAt', 'desc').limit(20).get()
      .catch(() => db.collection('payment_orders').where('uid', '==', targetUid).limit(20).get()),
    db.collection('coin_transactions').where('userId', '==', targetUid).orderBy('createdAt', 'desc').limit(20).get()
      .catch(() => db.collection('coin_transactions').where('userId', '==', targetUid).limit(20).get()),
    db.collection('creator_payouts').where('creatorId', '==', targetUid).orderBy('createdAt', 'desc').limit(15).get()
      .catch(() => db.collection('creator_payouts').where('creatorId', '==', targetUid).limit(15).get()),
    db.collection('creator_earnings_ledger').where('creatorId', '==', targetUid).orderBy('createdAt', 'desc').limit(20).get()
      .catch(() => db.collection('creator_earnings_ledger').where('creatorId', '==', targetUid).limit(20).get()),
  ]);

  if (!userSnap.exists && !privateSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'Target user not found.');
  }

  const pub = userSnap.exists ? (userSnap.data() || {}) : {};
  const priv = privateSnap.exists ? (privateSnap.data() || {}) : {};
  const cb = creatorBalSnap.exists ? (creatorBalSnap.data() || {}) : {};
  const ps = payoutSettingsSnap.exists ? (payoutSettingsSnap.data() || {}) : {};
  const tax = taxSnap.exists ? (taxSnap.data() || {}) : null;
  const sub = subSnap.exists ? (subSnap.data() || {}) : null;

  let activeAllocatedCoins = 0;
  let activeAllocatedMinor = 0;
  for (const d of allocSnap.docs || []) {
    const row = d.data() || {};
    const rem = Math.max(0, asInt(row.remainingCoins || 0));
    if (rem > 0) {
      activeAllocatedCoins += rem;
      activeAllocatedMinor += Math.max(0, asInt(row.remainingValueMinor || 0));
    }
  }

  const coins = priv.coins !== undefined ? asInt(priv.coins) : asInt(pub.coins || 0);
  const lockedCoins = priv.lockedCoins !== undefined ? asInt(priv.lockedCoins) : asInt(pub.lockedCoins || 0);

  await writeAudit(adminUid, 'admin_inspect_user_finance', targetUid, {}, 'user_finance');

  return {
    success: true,
    user: {
      uid: targetUid,
      displayName: pub.displayName || null,
      username: pub.username || null,
      isCreator: Boolean(pub.isCreator),
      isVerified: Boolean(pub.isVerified),
      accountStatus: pub.accountStatus || 'active',
    },
    wallet: {
      coins,
      lockedCoins,
      spendableCoins: Math.max(0, coins - lockedCoins),
      activeAllocatedCoins,
      activeAllocatedMinor,
      unallocatedCoins: Math.max(0, coins - activeAllocatedCoins),
      payoutHold: Boolean(priv.payoutHold),
      disputeHoldReason: priv.disputeHoldReason || null,
      payoutHoldSources: Array.isArray(priv.payoutHoldSources) ? priv.payoutHoldSources : [],
    },
    creatorBalance: {
      currency: cb.currency || 'USD',
      pendingMinor: asInt(cb.pendingMinor || 0),
      availableMinor: asInt(cb.availableMinor || 0),
      heldMinor: asInt(cb.heldMinor || 0),
      paidMinor: asInt(cb.paidMinor || 0),
      lifetimeEarnedMinor: asInt(cb.lifetimeEarnedMinor || 0),
    },
    payoutSettings: {
      status: ps.status || 'not_started',
      payoutsEnabled: Boolean(ps.payoutsEnabled),
      countryCode: ps.countryCode || ps.taxCountry || null,
      payoutCurrency: ps.payoutCurrency || null,
      taxDeclarationStatus: ps.taxDeclarationStatus || (tax?.taxFormStatus || 'unverified'),
    },
    taxProfileSummary: tax
      ? {
          taxCountry: tax.taxCountry || null,
          classification: tax.classification || null,
          taxFormStatus: tax.taxFormStatus || 'unverified',
          payoutJurisdictionSupported: Boolean(tax.payoutJurisdictionSupported),
        }
      : null,
    subscription: sub
      ? {
          status: sub.status || 'inactive',
          tier: sub.tier || null,
          cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
          currentPeriodEnd: toIsoDateSafe(sub.currentPeriodEnd),
        }
      : null,
    recentOrders: (ordersSnap.docs || []).map((d) => ({
      id: d.id,
      productId: d.data()?.productId || null,
      amountMinor: asInt(d.data()?.amountMinor || 0),
      currency: d.data()?.currency || 'USD',
      status: d.data()?.status || 'unknown',
      createdAt: toIsoDateSafe(d.data()?.createdAt),
    })),
    recentTransactions: (txSnap.docs || []).map((d) => ({
      id: d.id,
      type: d.data()?.type || null,
      amount: asInt(d.data()?.amount || 0),
      reason: d.data()?.reason || null,
      balanceAfter: d.data()?.balanceAfter ?? null,
      createdAt: toIsoDateSafe(d.data()?.createdAt),
    })),
    recentPayouts: (payoutsSnap.docs || []).map((d) => ({
      id: d.id,
      amountMinor: asInt(d.data()?.amountMinor || 0),
      currency: d.data()?.currency || 'USD',
      status: d.data()?.status || null,
      createdAt: toIsoDateSafe(d.data()?.createdAt),
    })),
    recentEarnings: (earningsSnap.docs || []).map((d) => ({
      id: d.id,
      sourceType: d.data()?.sourceType || null,
      amountMinor: asInt(d.data()?.amountMinor || 0),
      status: d.data()?.status || null,
      createdAt: toIsoDateSafe(d.data()?.createdAt),
    })),
  };
});

exports.adminAdjustCoinBalance = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, ['financial_admin', 'super_admin']);
  await checkRateLimit(adminUid, 'adminAdjustCoinBalance', 20, 60000);

  const targetUid = String(data?.targetUid || '').trim();
  const deltaCoins = Math.round(Number(data?.deltaCoins));
  const reasonCode = String(data?.reasonCode || '').trim().replace(/[^a-z0-9_-]/gi, '_').slice(0, 64);
  const notes = String(data?.notes || '').trim().slice(0, 500);
  const rawKey = String(data?.idempotencyKey || '').trim() || `adj_${targetUid}_${crypto.randomUUID()}`;
  const key = rawKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);

  if (!targetUid) throw new functions.https.HttpsError('invalid-argument', 'targetUid is required.');
  if (!Number.isInteger(deltaCoins) || deltaCoins === 0 || Math.abs(deltaCoins) > 1000000) {
    throw new functions.https.HttpsError('invalid-argument', 'deltaCoins must be a non-zero integer between -1,000,000 and 1,000,000.');
  }
  if (!reasonCode) throw new functions.https.HttpsError('invalid-argument', 'reasonCode is required.');
  if (!notes) throw new functions.https.HttpsError('invalid-argument', 'Adjustment notes are required for auditability.');

  const ledgerRef = db.collection('idempotency_ledger').doc(`admin_adj_${key}`);
  const outcome = await db.runTransaction(async (tx) => {
    const existing = await tx.get(ledgerRef);
    if (existing.exists) {
      return { ...(existing.data()?.result || {}), duplicate: true };
    }

    const userSnap = await tx.get(db.collection('users').doc(targetUid));
    if (!userSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Target user not found.');
    }

    const bal = await readCoinBalance(tx, targetUid, { fallbackToPublic: true });
    const nextCoins = bal.coins + deltaCoins;
    if (nextCoins < 0) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Adjustment would drop coin balance below zero (current: ${bal.coins}, delta: ${deltaCoins}).`
      );
    }
    if (nextCoins < bal.lockedCoins) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Adjustment would drop total coins below lockedCoins (${bal.lockedCoins}).`
      );
    }

    writeCoinBalance(tx, targetUid, { coins: nextCoins });

    const now = FieldValue.serverTimestamp();
    const txRef = db.collection('coin_transactions').doc();
    tx.set(txRef, {
      userId: targetUid,
      type: deltaCoins > 0 ? 'credit' : 'debit',
      amount: Math.abs(deltaCoins),
      reason: `admin_${reasonCode}`,
      isPromotional: deltaCoins > 0,
      adminId: adminUid,
      metadata: { reasonCode, notes, idempotencyKey: key },
      idempotencyKey: key,
      balanceAfter: nextCoins,
      createdAt: now,
      expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    });

    const entryId = crypto.randomUUID();
    const absCoins = Math.abs(deltaCoins);
    const debitAccount = deltaCoins > 0 ? 'system:coin_supply' : `users:${targetUid}`;
    const creditAccount = deltaCoins > 0 ? `users:${targetUid}` : 'system:coin_supply';
    const baseEntry = {
      amount: absCoins,
      transactionId: txRef.id,
      linkedEntryId: entryId,
      metadata: { reason: `admin_${reasonCode}`, adminId: adminUid },
      createdAt: now,
    };
    tx.set(db.collection('ledger_entries').doc(`${entryId}_debit`), {
      ...baseEntry,
      account: debitAccount,
      type: 'debit',
    });
    tx.set(db.collection('ledger_entries').doc(`${entryId}_credit`), {
      ...baseEntry,
      account: creditAccount,
      type: 'credit',
    });

    tx.set(db.collection('system').doc('coin_supply'), {
      totalCoins: FieldValue.increment(deltaCoins),
    }, { merge: true });

    const resultData = {
      success: true,
      targetUid,
      previousCoins: bal.coins,
      deltaCoins,
      newBalance: nextCoins,
      transactionId: txRef.id,
      reasonCode,
    };
    tx.set(ledgerRef, {
      function: 'adminAdjustCoinBalance',
      userId: adminUid,
      targetUid,
      result: resultData,
      processedAt: now,
      expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return resultData;
  });

  if (!outcome.duplicate) {
    await writeAudit(
      adminUid,
      'admin_coin_adjustment',
      targetUid,
      {
        deltaCoins,
        previousCoins: outcome.previousCoins,
        newBalance: outcome.newBalance,
        reasonCode,
        notes,
        transactionId: outcome.transactionId,
      },
      'user_finance'
    );
  }

  return outcome;
});

const ALLOWED_LEDGER_COLLECTIONS = new Set([
  'coin_transactions',
  'platform_revenue',
  'creator_earnings_ledger',
  'ad_billing_ledger',
  'financial_journals',
  'payment_orders',
]);

exports.adminQueryFinancialLedger = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(adminUid, 'adminQueryFinancialLedger', 60, 60000);

  const collection = String(data?.collection || 'platform_revenue').trim();
  if (!ALLOWED_LEDGER_COLLECTIONS.has(collection)) {
    throw new functions.https.HttpsError('invalid-argument', 'Unsupported ledger collection.');
  }
  const limitCount = Math.min(Math.max(Number(data?.limit) || 25, 1), 50);
  const cursorId = typeof data?.cursorId === 'string' && data.cursorId.trim() ? data.cursorId.trim() : null;
  const filterUserId = typeof data?.filterUserId === 'string' && data.filterUserId.trim() ? data.filterUserId.trim() : null;
  const filterStatus = typeof data?.filterStatus === 'string' && data.filterStatus.trim() ? data.filterStatus.trim().toLowerCase() : null;

  let query = db.collection(collection).orderBy('createdAt', 'desc');
  if (cursorId) {
    const cursorSnap = await db.collection(collection).doc(cursorId).get();
    if (cursorSnap.exists) {
      query = query.startAfter(cursorSnap);
    }
  }

  const hasFilter = Boolean(filterUserId || filterStatus);
  const fetchSize = hasFilter ? 150 : limitCount + 1;
  const snap = await query.limit(fetchSize).get();

  const matchesFilter = (docData) => {
    if (filterUserId) {
      const targetFields = [
        docData.userId,
        docData.uid,
        docData.creatorId,
        docData.advertiserId,
        docData.senderId,
        docData.receiverId,
      ];
      if (!targetFields.some((val) => val === filterUserId)) return false;
    }
    if (filterStatus) {
      const statusVal = String(docData.status || docData.type || docData.eventType || docData.reason || '').toLowerCase();
      if (!statusVal.includes(filterStatus)) return false;
    }
    return true;
  };

  const filteredDocs = hasFilter ? snap.docs.filter((d) => matchesFilter(d.data() || {})) : snap.docs;
  const hasMore = hasFilter ? snap.docs.length === fetchSize : filteredDocs.length > limitCount;
  const pageDocs = hasFilter ? filteredDocs.slice(0, limitCount) : filteredDocs.slice(0, limitCount);
  const lastScannedDoc = hasFilter
    ? (snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null)
    : (pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null);

  const entries = pageDocs.map((d) => {
    const raw = d.data() || {};
    return {
      id: d.id,
      ...raw,
      createdAt: toIsoDateSafe(raw.createdAt),
      updatedAt: toIsoDateSafe(raw.updatedAt),
      availableAt: toIsoDateSafe(raw.availableAt),
      verifiedAt: toIsoDateSafe(raw.verifiedAt),
      processedAt: toIsoDateSafe(raw.processedAt),
    };
  });

  return {
    success: true,
    collection,
    entries,
    hasMore,
    nextCursorId: hasMore && lastScannedDoc ? lastScannedDoc.id : null,
  };
});

exports.dailyFinancialReconciliation = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async () => {
    try {
      const report = await runFinancialReconciliationInternal({ triggeredBy: 'scheduler' });
      logger.info('Daily financial reconciliation complete', {
        runId: report.id,
        status: report.status,
        anomalyCount: report.anomalies.length,
      });
    } catch (err) {
      logger.error('Daily financial reconciliation failed', { error: err?.message });
    }
    return null;
  });

exports._test = {
  aggregatePlatformRevenueDocs,
  mergeAggregatedPnl,
  evaluateReconciliationFindings,
  advanceHistoricalPnlRollup,
};
