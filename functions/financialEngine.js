// functions/financialEngine.js — Authoritative P&L, Liability Separation, Risk Telemetry & Reconciliation
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { assertAdmin } = require('./auth');
const { checkRateLimit } = require('./rateLimit');
const { writeAudit } = require('./admin');
const { logger } = require('./logger');
const {
  CREATOR_SHARE_RATE,
  MIN_AD_IMPRESSION_CENTS,
  STRIPE_DISPUTE_FEE_CENTS,
} = require('./levelConfig.cjs');
const {
  asInt,
  aggregatePlatformRevenueDocs,
  evaluateReconciliationFindings,
} = require('./financialMath.cjs');
const { DEFAULT_FLAGS } = require('./featureFlagRegistry.cjs');

const db = admin.firestore();
const { FieldValue } = admin.firestore;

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
  ] = await Promise.all([
    db.collection('system').doc('coin_supply').get(),
    canAgg ? db.collection('users_private').aggregate({ total: admin.firestore.AggregateField.sum('coins') }).get().catch(() => null) : null,
    canAgg
      ? db.collection('coin_allocations').aggregate({
          coins: admin.firestore.AggregateField.sum('remainingCoins'),
          minor: admin.firestore.AggregateField.sum('remainingValueMinor'),
        }).get().catch(() => null)
      : null,
    db.collection('users_private').where('coins', '<', 0).limit(20).get().catch(() => ({ size: 0, docs: [] })),
    db.collection('ad_accounts').where('balanceCents', '<', 0).limit(20).get().catch(() => ({ size: 0, docs: [] })),
    db.collection('creator_balances').limit(500).get().catch(() => ({ docs: [] })),
    db.collection('ad_accounts').limit(200).get().catch(() => ({ docs: [] })),
    db.collection('payment_reconciliation')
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
  ]);

  const supplyData = supplySnap.exists ? (supplySnap.data() || {}) : {};
  const systemCoinSupplyCoins = asInt(supplyData.totalCoins || 0);
  const totalWalletCoins = walletAgg ? asInt(walletAgg.data()?.total || 0) : systemCoinSupplyCoins;
  const totalAllocatedCoins = allocAgg ? asInt(allocAgg.data()?.coins || 0) : 0;
  const totalAllocatedRemainingMinor = allocAgg ? asInt(allocAgg.data()?.minor || 0) : 0;
  const payoutHoldsCount = payoutHoldsAgg ? asInt(payoutHoldsAgg.data()?.count || 0) : 0;

  let negCreatorBal = 0;
  for (const d of creatorBalSnap.docs || []) {
    const b = d.data() || {};
    if (Number(b.pendingMinor) < 0 || Number(b.availableMinor) < 0 || Number(b.heldMinor) < 0) {
      negCreatorBal += 1;
    }
  }
  const negativeBalanceCount = (negUsersSnap.size || 0) + (negAdsSnap.size || 0) + negCreatorBal;

  // Bounded ad account sanity check: no negative spend/refunded fields
  let adAccountLedgerMismatchCount = 0;
  for (const d of adAccountsSnap.docs || []) {
    const acc = d.data() || {};
    if (Number(acc.balanceCents) < 0 || Number(acc.lifetimeSpendCents) < 0 || Number(acc.refundedCents || 0) < 0) {
      adAccountLedgerMismatchCount += 1;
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
    openPaymentReconciliationCount: payReconSnap.size || 0,
    negativeMarginRowCount: pnl.negativeMarginRowCount,
    adAccountLedgerMismatchCount,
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
  }

  return {
    ...report,
    createdAt: new Date().toISOString(),
  };
}

exports.getFinancialHealthReport = functions.https.onCall(async (data, context) => {
  const adminUid = await assertAdmin(context);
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
    db.collection('payment_reconciliation')
      .where('status', 'in', ['refund_failed', 'rollback_failed', 'unsettled_payment', 'refund_pending'])
      .limit(50)
      .get()
      .catch(() => ({ size: 0, docs: [] })),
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
    flagOverrides[d.id] = d.data()?.enabled;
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
        createdAt: latestReconDoc.data().createdAt?.toDate ? latestReconDoc.data().createdAt.toDate().toISOString() : null,
      }
    : null;

  return {
    success: true,
    measuredWindowRows: revDocs.length,
    measuredWindowTruncated: revDocs.length >= 1000,
    pnl,
    liabilities: {
      unspentCoinBackingMinor: asInt(allocData.remainingValueMinor || 0),
      unspentAllocatedCoins: asInt(allocData.remainingCoins || 0),
      totalWalletCoins,
      systemCoinSupplyCoins: asInt(supplyData.totalCoins || 0),
      unallocatedCoins: Math.max(0, totalWalletCoins - asInt(allocData.remainingCoins || 0)),
      maxCreatorShareOnUnspentMinor: Math.round(asInt(allocData.remainingValueMinor || 0) * CREATOR_SHARE_RATE),
      advertiserPrepaidBalancesCents: asInt(adData.balanceCents || 0),
      advertiserLifetimeSpendCents: asInt(adData.lifetimeSpendCents || 0),
      advertiserRefundedCents: asInt(adData.refundedCents || 0),
      creatorPendingMinor: asInt(cbData.pendingMinor || 0),
      creatorAvailableMinor: asInt(cbData.availableMinor || 0),
      creatorHeldMinor: asInt(cbData.heldMinor || 0),
      creatorPaidMinor: asInt(cbData.paidMinor || 0),
      creatorLifetimeEarnedMinor: asInt(cbData.lifetimeEarnedMinor || 0),
    },
    risk: {
      openPaymentExceptions: payReconSnap.size || 0,
      payoutHoldsCount,
      recentFraudFlags: (fraudSnap.docs || []).map((d) => ({
        id: d.id,
        userId: d.data()?.userId || null,
        amount: d.data()?.amount || 0,
        reason: d.data()?.reason || '',
        createdAt: d.data()?.createdAt?.toDate ? d.data().createdAt.toDate().toISOString() : null,
      })),
      minAdImpressionCents: MIN_AD_IMPRESSION_CENTS,
      stripeDisputeFeeCents: STRIPE_DISPUTE_FEE_CENTS,
      creatorShareRate: CREATOR_SHARE_RATE,
    },
    killSwitches,
    latestReconciliation,
  };
});

exports.adminRunFinancialReconciliation = functions.https.onCall(async (data, context) => {
  const adminUid = await assertAdmin(context);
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

exports.adminListFinancialReconciliations = functions.https.onCall(async (data, context) => {
  const adminUid = await assertAdmin(context);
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
      createdAt: d.data().createdAt?.toDate ? d.data().createdAt.toDate().toISOString() : null,
    })),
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
  evaluateReconciliationFindings,
};
