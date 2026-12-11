// src/shared/financialMath.cjs
//
// Canonical P&L separation and financial reconciliation math shared across
// Cloud Functions (`functions/financialEngine.js`) and deterministic tests.
// Run `npm run sync:shared` after editing.

const {
  CREATOR_SHARE_RATE,
  MODELED_INFRA_UNIT_COSTS_CENTS,
  coinsToUsdCents,
  estimateModeledInfraCostCents,
} = require('./levelConfig.cjs');

function asInt(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/**
 * Pure P&L aggregator across `platform_revenue` documents without double-counting
 * coin cash inflows alongside coin spend/settlement.
 */
function aggregatePlatformRevenueDocs(docs = []) {
  const summary = {
    rowCount: 0,
    // 1. Gross Cash Inflow & Payment Processing
    cashInflowGrossCents: 0,
    coinPurchasesGrossCents: 0,
    subscriptionGrossCents: 0,
    adDepositsGrossCents: 0,
    stripeProcessingFeesCents: 0,
    taxCollectedCents: 0,
    riskReservesAllocatedCents: 0,
    // 2. Recognized Platform Revenue (earned upon service/consumption, never double-counted with coin top-up)
    recognizedPlatformRevenueCents: 0,
    recognizedAdGrossCents: 0,
    recognizedAdPlatformNetCents: 0,
    recognizedCreatorSettlementPlatformFeeCents: 0,
    recognizedCoinServiceRedemptionCents: 0,
    recognizedSubscriptionMarginCents: 0,
    // 3. Creator Payables Generated
    creatorShareAccruedCents: 0,
    creatorShareFromCoinsCents: 0,
    creatorShareFromAdsCents: 0,
    // 4. Refunds, Chargebacks & Dispute Fees
    reversalsGrossCents: 0,
    disputeFeesIncurredCents: 0,
    disputeRecoveredGrossCents: 0,
    disputeFeesRecoveredCents: 0,
    // 5. Event counters & safety flags
    adEventCount: 0,
    monetizationOpCount: 0,
    negativeMarginRowCount: 0,
    negativeMarginSampleIds: [],
    // 6. Per-stream revenue & unit-margin breakdown
    streams: {
      ads: {
        grossCents: 0,
        recognizedNetCents: 0,
        creatorShareCents: 0,
        count: 0,
      },
      creatorSettlements: {
        grossValueMinor: 0,
        recognizedPlatformFeeCents: 0,
        creatorShareCents: 0,
        count: 0,
      },
      coinServiceRedemptions: {
        recognizedCents: 0,
        count: 0,
      },
      subscriptions: {
        grossCents: 0,
        recognizedMarginCents: 0,
        stripeFeeCents: 0,
        reserveCents: 0,
        taxCents: 0,
        count: 0,
      },
      reversals: {
        grossLostCents: 0,
        disputeFeesCents: 0,
        grossRecoveredCents: 0,
        disputeFeesRecoveredCents: 0,
        count: 0,
      },
    },
  };

  for (const raw of docs) {
    if (!raw || typeof raw !== 'object') continue;
    summary.rowCount += 1;
    const type = String(raw.type || '');
    const cat = String(raw.accountingCategory || '');
    const gross = asInt(raw.grossCents || raw.grossValueMinor || 0);
    const stripeFee = Math.max(0, asInt(raw.stripeFeeCents || raw.amortizedProcessingCents || 0));
    const reserve = Math.max(0, asInt(raw.reserveCents || raw.servingReserveCents || raw.servingCostCents || 0));

    // Reversals & Recoveries
    if (cat === 'reversal' || type === 'charge_reversal' || type === 'charge_dispute' || type === 'ad_dispute_refund') {
      const lost = Math.abs(gross);
      const dispFee = Math.max(0, asInt(raw.disputeFeeCents || 0));
      summary.reversalsGrossCents += lost;
      summary.disputeFeesIncurredCents += dispFee;
      summary.streams.reversals.grossLostCents += lost;
      summary.streams.reversals.disputeFeesCents += dispFee;
      summary.streams.reversals.count += 1;
      summary.monetizationOpCount += 1;
      continue;
    }
    if (cat === 'reversal_recovery' || type === 'charge_dispute_won') {
      const recovered = Math.max(0, gross);
      const dispFeeRec = Math.max(0, asInt(raw.disputeFeeCents || 0));
      summary.disputeRecoveredGrossCents += recovered;
      summary.disputeFeesRecoveredCents += dispFeeRec;
      summary.streams.reversals.grossRecoveredCents += recovered;
      summary.streams.reversals.disputeFeesRecoveredCents += dispFeeRec;
      summary.streams.reversals.count += 1;
      summary.monetizationOpCount += 1;
      continue;
    }

    // Coin purchases: Deferred Liability cash inflow (NOT recognized P&L profit until redeemed)
    if (type === 'coin_purchase' || cat === 'deferred_coin_inflow') {
      summary.cashInflowGrossCents += Math.max(0, gross);
      summary.coinPurchasesGrossCents += Math.max(0, gross);
      summary.stripeProcessingFeesCents += stripeFee;
      summary.riskReservesAllocatedCents += reserve;
      summary.monetizationOpCount += 1;
      continue;
    }

    // Ad Account Deposits: Deferred Advertiser Balance (NOT recognized revenue until ad delivery)
    if (type === 'ad_account_deposit' || cat === 'deferred_deposit') {
      summary.cashInflowGrossCents += Math.max(0, gross);
      summary.adDepositsGrossCents += Math.max(0, gross);
      summary.stripeProcessingFeesCents += stripeFee;
      summary.riskReservesAllocatedCents += reserve;
      summary.monetizationOpCount += 1;
      continue;
    }

    // Subscriptions: Cash inflow + net margin above backed coin allocation liability
    if (type === 'subscription_invoice' || cat === 'recognized_subscription_margin') {
      const subGross = Math.max(0, gross);
      const subTax = Math.max(0, asInt(raw.taxCents || 0));
      summary.cashInflowGrossCents += subGross;
      summary.subscriptionGrossCents += subGross;
      summary.stripeProcessingFeesCents += stripeFee;
      summary.taxCollectedCents += subTax;
      summary.riskReservesAllocatedCents += reserve;
      const allocLiability = raw.allocatedCoinLiabilityMinor != null
        ? Math.max(0, asInt(raw.allocatedCoinLiabilityMinor))
        : Math.max(0, Math.round(Math.max(0, subGross - stripeFee - reserve) * CREATOR_SHARE_RATE));
      const subMargin = Math.max(0, subGross - stripeFee - reserve - allocLiability);
      summary.recognizedSubscriptionMarginCents += subMargin;
      summary.recognizedPlatformRevenueCents += subMargin;
      summary.streams.subscriptions.grossCents += subGross;
      summary.streams.subscriptions.recognizedMarginCents += subMargin;
      summary.streams.subscriptions.stripeFeeCents += stripeFee;
      summary.streams.subscriptions.reserveCents += reserve;
      summary.streams.subscriptions.taxCents += subTax;
      summary.streams.subscriptions.count += 1;
      summary.monetizationOpCount += 1;
      if (asInt(raw.netProfitCents) < 0) {
        summary.negativeMarginRowCount += 1;
        if (raw.id && summary.negativeMarginSampleIds.length < 10) summary.negativeMarginSampleIds.push(raw.id);
      }
      continue;
    }

    // Ad delivery & rewarded video events: Recognized revenue on delivery
    if (type === 'ad_delivery' || type === 'ad_reward_non_cash' || cat === 'ad_delivery') {
      const adGross = Math.max(0, gross);
      const creatorShare = Math.max(0, asInt(raw.creatorShareCents || 0));
      const netPlatform = raw.netPlatformCents != null ? Math.max(0, asInt(raw.netPlatformCents)) : Math.max(0, adGross - creatorShare);
      summary.recognizedAdGrossCents += adGross;
      summary.recognizedAdPlatformNetCents += netPlatform;
      summary.recognizedPlatformRevenueCents += netPlatform;
      summary.creatorShareFromAdsCents += creatorShare;
      summary.creatorShareAccruedCents += creatorShare;
      summary.streams.ads.grossCents += adGross;
      summary.streams.ads.recognizedNetCents += netPlatform;
      summary.streams.ads.creatorShareCents += creatorShare;
      summary.streams.ads.count += 1;
      summary.adEventCount += 1;
      if (asInt(raw.netProfitCents) < 0) {
        summary.negativeMarginRowCount += 1;
        if (raw.id && summary.negativeMarginSampleIds.length < 10) summary.negativeMarginSampleIds.push(raw.id);
      }
      continue;
    }

    // Creator coin settlement (gifts, tips, PPV, marketplace): Platform commission recognized on spend
    if (cat === 'creator_revenue') {
      const grossVal = Math.max(0, asInt(raw.grossValueMinor ?? gross));
      const platformFee = Math.max(0, asInt(raw.platformAmountMinor ?? raw.platformFeeMinor ?? 0));
      const creatorShare = Math.max(0, asInt(raw.creatorAmountMinor ?? raw.creatorShareMinor ?? 0));
      summary.recognizedCreatorSettlementPlatformFeeCents += platformFee;
      summary.recognizedPlatformRevenueCents += platformFee;
      summary.creatorShareFromCoinsCents += creatorShare;
      summary.creatorShareAccruedCents += creatorShare;
      summary.streams.creatorSettlements.grossValueMinor += grossVal;
      summary.streams.creatorSettlements.recognizedPlatformFeeCents += platformFee;
      summary.streams.creatorSettlements.creatorShareCents += creatorShare;
      summary.streams.creatorSettlements.count += 1;
      summary.monetizationOpCount += 1;
      continue;
    }

    // Service coin redemptions (boosts, virtual goods with 100% platform capture)
    if (cat === 'coin_redemption_service' || cat === 'recognized_deferred_revenue' || type === 'coin_spend' || type.endsWith('_boost')) {
      const svcGross = Math.max(0, asInt(raw.grossValueMinor || gross));
      summary.recognizedCoinServiceRedemptionCents += svcGross;
      summary.recognizedPlatformRevenueCents += svcGross;
      summary.streams.coinServiceRedemptions.recognizedCents += svcGross;
      summary.streams.coinServiceRedemptions.count += 1;
      summary.monetizationOpCount += 1;
      if (asInt(raw.netProfitCents) < 0) {
        summary.negativeMarginRowCount += 1;
        if (raw.id && summary.negativeMarginSampleIds.length < 10) summary.negativeMarginSampleIds.push(raw.id);
      }
    }
  }

  const netDisputeLossCents = Math.max(0, summary.reversalsGrossCents - summary.disputeRecoveredGrossCents);
  const netDisputeFeesCents = Math.max(0, summary.disputeFeesIncurredCents - summary.disputeFeesRecoveredCents);
  const modeledInfraCostCents = estimateModeledInfraCostCents({
    adEvents: summary.adEventCount,
    monetizationOps: summary.monetizationOpCount,
  });

  const contributionMarginCents =
    summary.recognizedPlatformRevenueCents - netDisputeLossCents - netDisputeFeesCents;
  const estimatedNetOperatingProfitCents = contributionMarginCents - modeledInfraCostCents;

  return {
    ...summary,
    netDisputeLossCents,
    netDisputeFeesCents,
    modeledInfraCostCents,
    modeledInfraAssumptions: MODELED_INFRA_UNIT_COSTS_CENTS,
    contributionMarginCents,
    estimatedNetOperatingProfitCents,
  };
}

/**
 * Pure reconciliation validator used both in scheduled automated jobs and unit tests.
 */
function evaluateReconciliationFindings({
  systemCoinSupplyCoins = 0,
  totalWalletCoins = 0,
  totalAllocatedCoins = 0,
  totalAllocatedRemainingMinor = 0,
  negativeBalanceCount = 0,
  openPaymentReconciliationCount = 0,
  negativeMarginRowCount = 0,
  adAccountLedgerMismatchCount = 0,
  payoutHoldsCount = 0,
} = {}) {
  const anomalies = [];
  const supplyDiff = asInt(totalWalletCoins) - asInt(systemCoinSupplyCoins);
  if (supplyDiff !== 0) {
    anomalies.push({
      code: 'COIN_SUPPLY_DRIFT',
      severity: Math.abs(supplyDiff) >= 1000 ? 'critical' : 'warning',
      message: `Wallet coin sum (${totalWalletCoins}) differs from system/coin_supply (${systemCoinSupplyCoins}) by ${supplyDiff} coins.`,
      deltaCoins: supplyDiff,
    });
  }

  const unallocatedCoins = Math.max(0, asInt(totalWalletCoins) - asInt(totalAllocatedCoins));
  const maxCreatorPayoutExposureMinor = Math.round(asInt(totalAllocatedRemainingMinor) * CREATOR_SHARE_RATE);

  if (negativeBalanceCount > 0) {
    anomalies.push({
      code: 'NEGATIVE_BALANCE_DETECTED',
      severity: 'critical',
      message: `${negativeBalanceCount} wallet, ad, or creator balance document(s) carry negative balances.`,
      count: negativeBalanceCount,
    });
  }

  if (openPaymentReconciliationCount > 0) {
    anomalies.push({
      code: 'OPEN_PAYMENT_RECONCILIATION_EXCEPTIONS',
      severity: 'critical',
      message: `${openPaymentReconciliationCount} payment reconciliation record(s) require manual resolution (refund/rollback failure or unsettled charge).`,
      count: openPaymentReconciliationCount,
    });
  }

  if (negativeMarginRowCount > 0) {
    anomalies.push({
      code: 'NEGATIVE_UNIT_ECONOMICS_ROW',
      severity: 'warning',
      message: `${negativeMarginRowCount} non-reversal platform revenue record(s) posted negative net profit.`,
      count: negativeMarginRowCount,
    });
  }

  if (adAccountLedgerMismatchCount > 0) {
    anomalies.push({
      code: 'AD_LEDGER_PARITY_MISMATCH',
      severity: 'warning',
      message: `${adAccountLedgerMismatchCount} ad account balance(s) did not match sampled ledger net.`,
      count: adAccountLedgerMismatchCount,
    });
  }

  const hasCritical = anomalies.some((a) => a.severity === 'critical');
  const status = hasCritical ? 'critical' : (anomalies.length > 0 ? 'warning' : 'healthy');

  return {
    status,
    anomalies,
    metrics: {
      systemCoinSupplyCoins: asInt(systemCoinSupplyCoins),
      totalWalletCoins: asInt(totalWalletCoins),
      totalAllocatedCoins: asInt(totalAllocatedCoins),
      unallocatedPromotionalOrLegacyCoins: unallocatedCoins,
      unallocatedCoinsFaceUsdCents: coinsToUsdCents(unallocatedCoins),
      totalAllocatedRemainingMinor: asInt(totalAllocatedRemainingMinor),
      maxCreatorPayoutExposureMinor,
      negativeBalanceCount,
      openPaymentReconciliationCount,
      negativeMarginRowCount,
      adAccountLedgerMismatchCount,
      payoutHoldsCount: asInt(payoutHoldsCount),
    },
  };
}

module.exports = {
  asInt,
  aggregatePlatformRevenueDocs,
  evaluateReconciliationFindings,
};
