// src/shared/financialMath.cjs
//
// Canonical P&L separation and financial reconciliation math shared across
// Cloud Functions (`functions/financialEngine.js`) and deterministic tests.
// Run `npm run sync:shared` after editing.

const {
  CREATOR_SHARE_RATE,
  STRIPE_DISPUTE_FEE_CENTS,
  PLATFORM_RESERVE_BPS,
  MODELED_INFRA_UNIT_COSTS_CENTS,
  coinsToUsdCents,
  estimateStripeFeeCents,
  estimateModeledInfraCostCents,
} = require('./levelConfig.cjs');

function asInt(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function createEmptyPnlSummary() {
  return {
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
    netDisputeLossCents: 0,
    netDisputeFeesCents: 0,
    modeledInfraCostCents: 0,
    modeledInfraAssumptions: MODELED_INFRA_UNIT_COSTS_CENTS,
    contributionMarginCents: 0,
    estimatedNetOperatingProfitCents: 0,
  };
}

/**
 * Pure P&L aggregator across `platform_revenue` documents without double-counting
 * coin cash inflows alongside coin spend/settlement.
 */
function aggregatePlatformRevenueDocs(docs = []) {
  const summary = createEmptyPnlSummary();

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
  adReservationMismatchCount = 0,
  staleProcessingPayoutCount = 0,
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

  if (adReservationMismatchCount > 0) {
    anomalies.push({
      code: 'AD_RESERVATION_INVARIANT_MISMATCH',
      severity: 'critical',
      message: `${adReservationMismatchCount} ad account(s) have invalid budget reservations (negative or exceeding prepaid balance).`,
      count: adReservationMismatchCount,
    });
  }

  if (staleProcessingPayoutCount > 0) {
    anomalies.push({
      code: 'STALE_PROCESSING_CREATOR_PAYOUTS',
      severity: 'warning',
      message: `${staleProcessingPayoutCount} creator payout(s) have remained in processing state for over 15 minutes and require review.`,
      count: staleProcessingPayoutCount,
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
      adReservationMismatchCount: asInt(adReservationMismatchCount),
      staleProcessingPayoutCount: asInt(staleProcessingPayoutCount),
      payoutHoldsCount: asInt(payoutHoldsCount),
    },
  };
}

/**
 * Merge two P&L summary snapshots cleanly for incremental checkpointed rollups.
 */
function mergeAggregatedPnl(baseInput = null, deltaInput = null) {
  const empty = createEmptyPnlSummary();
  const a = baseInput && typeof baseInput === 'object' ? baseInput : empty;
  const b = deltaInput && typeof deltaInput === 'object' ? deltaInput : empty;
  const merged = createEmptyPnlSummary();

  const scalarKeys = [
    'rowCount',
    'cashInflowGrossCents',
    'coinPurchasesGrossCents',
    'subscriptionGrossCents',
    'adDepositsGrossCents',
    'stripeProcessingFeesCents',
    'taxCollectedCents',
    'riskReservesAllocatedCents',
    'recognizedPlatformRevenueCents',
    'recognizedAdGrossCents',
    'recognizedAdPlatformNetCents',
    'recognizedCreatorSettlementPlatformFeeCents',
    'recognizedCoinServiceRedemptionCents',
    'recognizedSubscriptionMarginCents',
    'creatorShareAccruedCents',
    'creatorShareFromCoinsCents',
    'creatorShareFromAdsCents',
    'reversalsGrossCents',
    'disputeFeesIncurredCents',
    'disputeRecoveredGrossCents',
    'disputeFeesRecoveredCents',
    'adEventCount',
    'monetizationOpCount',
    'negativeMarginRowCount',
  ];
  for (const k of scalarKeys) {
    merged[k] = asInt(a[k]) + asInt(b[k]);
  }

  const combinedSamples = new Set([
    ...(Array.isArray(a.negativeMarginSampleIds) ? a.negativeMarginSampleIds : []),
    ...(Array.isArray(b.negativeMarginSampleIds) ? b.negativeMarginSampleIds : []),
  ]);
  merged.negativeMarginSampleIds = Array.from(combinedSamples).slice(0, 10);

  for (const streamKey of Object.keys(merged.streams)) {
    const sa = a.streams?.[streamKey] || {};
    const sb = b.streams?.[streamKey] || {};
    for (const field of Object.keys(merged.streams[streamKey])) {
      merged.streams[streamKey][field] = asInt(sa[field]) + asInt(sb[field]);
    }
  }

  merged.netDisputeLossCents = Math.max(0, merged.reversalsGrossCents - merged.disputeRecoveredGrossCents);
  merged.netDisputeFeesCents = Math.max(0, merged.disputeFeesIncurredCents - merged.disputeFeesRecoveredCents);
  merged.modeledInfraCostCents = estimateModeledInfraCostCents({
    adEvents: merged.adEventCount,
    monetizationOps: merged.monetizationOpCount,
  });
  merged.contributionMarginCents =
    merged.recognizedPlatformRevenueCents - merged.netDisputeLossCents - merged.netDisputeFeesCents;
  merged.estimatedNetOperatingProfitCents = merged.contributionMarginCents - merged.modeledInfraCostCents;
  return merged;
}

const DEFAULT_SIMULATION_INPUTS = Object.freeze({
  mau: 50000,
  dauToMauRatio: 0.25,
  coinBuyerRate: 0.025,
  avgMonthlyCoinSpendCents: 1200,
  coinRedemptionRate: 0.85,
  creatorShareOnRedemptionRate: CREATOR_SHARE_RATE,
  subscriptionConversionRate: 0.015,
  avgSubscriptionPriceCents: 999,
  subscriptionRetentionRate: 0.88,
  monthlyImpressionsPerDau: 120,
  validAdImpressionRate: 0.88,
  adFillRate: 0.65,
  adCtrRate: 0.012,
  effectiveCpmCents: 350,
  effectiveCpcCents: 25,
  adCreatorShareBps: 2000,
  marketplaceGtvCents: 400000,
  refundRate: 0.012,
  chargebackRate: 0.0025,
  disputeFeeCents: STRIPE_DISPUTE_FEE_CENTS,
  monthlyFixedInfraCents: 150000,
});

const SIMULATION_POLICY_PRESETS = Object.freeze({
  live: Object.freeze({
    id: 'live',
    label: 'Current Live Split (80/20 Redemption · up to 35/65 Creator Ad Share)',
    creatorShareOnRedemptionRate: CREATOR_SHARE_RATE,
    adCreatorShareBps: DEFAULT_SIMULATION_INPUTS.adCreatorShareBps,
  }),
  directive_proposal: Object.freeze({
    id: 'directive_proposal',
    label: '§6.1 Target Comparison (70/30 Redemption · 45/55 Creator Ad Share — Hypothetical)',
    creatorShareOnRedemptionRate: 0.70,
    adCreatorShareBps: 4500,
  }),
});

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function runSingleScenario(inputs, { volumeMultiplier = 1, yieldMultiplier = 1, riskMultiplier = 1 } = {}) {
  const mau = Math.round(clampNum(inputs.mau, 0, 500_000_000, DEFAULT_SIMULATION_INPUTS.mau) * volumeMultiplier);
  const dauToMauRatio = clampNum(inputs.dauToMauRatio, 0, 1, DEFAULT_SIMULATION_INPUTS.dauToMauRatio);
  const dau = Math.round(mau * dauToMauRatio);

  const coinBuyerRate = clampNum(inputs.coinBuyerRate, 0, 1, DEFAULT_SIMULATION_INPUTS.coinBuyerRate);
  const avgMonthlyCoinSpendCents = Math.round(clampNum(inputs.avgMonthlyCoinSpendCents, 0, 1000000, DEFAULT_SIMULATION_INPUTS.avgMonthlyCoinSpendCents));
  const coinRedemptionRate = clampNum(inputs.coinRedemptionRate, 0, 1, DEFAULT_SIMULATION_INPUTS.coinRedemptionRate);
  const creatorShareRate = clampNum(inputs.creatorShareOnRedemptionRate, 0, 0.85, DEFAULT_SIMULATION_INPUTS.creatorShareOnRedemptionRate);

  const subConvRate = clampNum(inputs.subscriptionConversionRate, 0, 1, DEFAULT_SIMULATION_INPUTS.subscriptionConversionRate);
  const avgSubPriceCents = Math.round(clampNum(inputs.avgSubscriptionPriceCents, 0, 500000, DEFAULT_SIMULATION_INPUTS.avgSubscriptionPriceCents));
  const subRetention = clampNum(inputs.subscriptionRetentionRate, 0, 1, DEFAULT_SIMULATION_INPUTS.subscriptionRetentionRate);

  const impPerDau = clampNum(inputs.monthlyImpressionsPerDau, 0, 10000, DEFAULT_SIMULATION_INPUTS.monthlyImpressionsPerDau);
  const validRate = clampNum(inputs.validAdImpressionRate, 0, 1, DEFAULT_SIMULATION_INPUTS.validAdImpressionRate);
  const fillRate = clampNum(inputs.adFillRate, 0, 1, DEFAULT_SIMULATION_INPUTS.adFillRate);
  const ctrRate = clampNum(inputs.adCtrRate, 0, 0.5, DEFAULT_SIMULATION_INPUTS.adCtrRate);
  const ecpmCents = Math.round(clampNum(inputs.effectiveCpmCents, 0, 50000, DEFAULT_SIMULATION_INPUTS.effectiveCpmCents) * yieldMultiplier);
  const ecpcCents = Math.round(clampNum(inputs.effectiveCpcCents, 0, 5000, DEFAULT_SIMULATION_INPUTS.effectiveCpcCents) * yieldMultiplier);
  const adCreatorBps = clampNum(inputs.adCreatorShareBps, 0, 5000, DEFAULT_SIMULATION_INPUTS.adCreatorShareBps);

  const marketplaceGtvCents = Math.round(clampNum(inputs.marketplaceGtvCents, 0, 100_000_000_000, DEFAULT_SIMULATION_INPUTS.marketplaceGtvCents) * volumeMultiplier);
  const refundRate = clampNum(inputs.refundRate, 0, 0.5, DEFAULT_SIMULATION_INPUTS.refundRate) * riskMultiplier;
  const chargebackRate = clampNum(inputs.chargebackRate, 0, 0.2, DEFAULT_SIMULATION_INPUTS.chargebackRate) * riskMultiplier;
  const disputeFeeCents = Math.round(clampNum(inputs.disputeFeeCents, 0, 10000, DEFAULT_SIMULATION_INPUTS.disputeFeeCents));
  const fixedInfraCents = Math.round(clampNum(inputs.monthlyFixedInfraCents, 0, 100_000_000, DEFAULT_SIMULATION_INPUTS.monthlyFixedInfraCents));

  const coinBuyers = Math.round(mau * coinBuyerRate);
  const coinCashReceiptsCents = coinBuyers * avgMonthlyCoinSpendCents;
  const avgCoinTxCount = coinBuyers; // monthly checkout events
  const coinStripeFeesCents = coinBuyers > 0 ? coinBuyers * estimateStripeFeeCents(avgMonthlyCoinSpendCents) : 0;
  const coinReserveCents = Math.ceil((coinCashReceiptsCents * PLATFORM_RESERVE_BPS) / 10000);
  const eligibleCoinBackingCents = Math.max(0, coinCashReceiptsCents - coinStripeFeesCents - coinReserveCents);
  const redeemedCoinValueCents = Math.round(eligibleCoinBackingCents * coinRedemptionRate);
  const creatorCoinPayablesCents = Math.floor(redeemedCoinValueCents * creatorShareRate);
  const recognizedCoinFeeRevenueCents = Math.max(0, redeemedCoinValueCents - creatorCoinPayablesCents);
  const unredeemedCoinLiabilityCents = Math.max(0, eligibleCoinBackingCents - redeemedCoinValueCents);

  const subscribers = Math.round(mau * subConvRate * subRetention);
  const subscriptionCashReceiptsCents = subscribers * avgSubPriceCents;
  const subStripeFeesCents = subscribers > 0 ? subscribers * estimateStripeFeeCents(avgSubPriceCents) : 0;
  const subReserveCents = Math.ceil((subscriptionCashReceiptsCents * PLATFORM_RESERVE_BPS) / 10000);
  const subAllocatedCoinBackingCents = Math.round(Math.max(0, subscriptionCashReceiptsCents - subStripeFeesCents - subReserveCents) * 0.5);
  const recognizedSubscriptionMarginCents = Math.max(
    0,
    subscriptionCashReceiptsCents - subStripeFeesCents - subReserveCents - subAllocatedCoinBackingCents
  );

  const rawAdOpportunities = Math.round(dau * impPerDau);
  const billableAdImpressions = Math.round(rawAdOpportunities * validRate * fillRate);
  const billableAdClicks = Math.round(billableAdImpressions * ctrRate);
  const adImpressionGrossCents = Math.round((billableAdImpressions / 1000) * ecpmCents);
  const adClickGrossCents = billableAdClicks * ecpcCents;
  const adGrossSpendCents = adImpressionGrossCents + adClickGrossCents;
  const adCreatorShareCents = Math.floor((adGrossSpendCents * adCreatorBps) / 10000);
  const adProcessingAndReserveCents = Math.ceil(adGrossSpendCents * 0.09);
  const recognizedAdPlatformNetCents = Math.max(0, adGrossSpendCents - adCreatorShareCents);

  const recognizedMarketplaceFeeCents = Math.round(marketplaceGtvCents * (1 - creatorShareRate));
  const creatorMarketplacePayablesCents = Math.max(0, marketplaceGtvCents - recognizedMarketplaceFeeCents);

  const grossCashReceiptsCents = coinCashReceiptsCents + subscriptionCashReceiptsCents + adGrossSpendCents;
  const grossTransactionVolumeCents = grossCashReceiptsCents + marketplaceGtvCents;
  const recognizedPlatformRevenueCents =
    recognizedCoinFeeRevenueCents +
    recognizedSubscriptionMarginCents +
    recognizedAdPlatformNetCents +
    recognizedMarketplaceFeeCents;

  const creatorPayablesCents =
    creatorCoinPayablesCents + adCreatorShareCents + creatorMarketplacePayablesCents;

  const stripeProcessingFeesCents = coinStripeFeesCents + subStripeFeesCents + Math.ceil(adGrossSpendCents * 0.03);
  const refundAndChargebackLossCents = Math.round(grossCashReceiptsCents * (refundRate + chargebackRate));
  const disputeCount = Math.round((coinBuyers + subscribers) * chargebackRate);
  const disputeFeesCents = disputeCount * disputeFeeCents;

  const variableInfraCostCents = estimateModeledInfraCostCents({
    adEvents: billableAdImpressions + billableAdClicks,
    monetizationOps: avgCoinTxCount + subscribers + Math.round(billableAdClicks),
    searchQueries: Math.round(dau * 2 * 30),
  });
  const totalOperatingCostCents =
    stripeProcessingFeesCents +
    adProcessingAndReserveCents +
    refundAndChargebackLossCents +
    disputeFeesCents +
    variableInfraCostCents +
    fixedInfraCents;

  const contributionMarginCents =
    recognizedPlatformRevenueCents -
    adProcessingAndReserveCents -
    refundAndChargebackLossCents -
    disputeFeesCents -
    variableInfraCostCents;
  const netOperatingProfitCents = contributionMarginCents - fixedInfraCents;
  const operatingMarginBps = recognizedPlatformRevenueCents > 0
    ? Math.round((netOperatingProfitCents * 10000) / recognizedPlatformRevenueCents)
    : 0;
  const contributionPerMauCents = mau > 0 ? contributionMarginCents / mau : 0;
  const breakEvenMau = contributionPerMauCents > 0
    ? Math.ceil(fixedInfraCents / contributionPerMauCents)
    : null;

  return {
    mau,
    dau,
    coinBuyers,
    subscribers,
    billableAdImpressions,
    billableAdClicks,
    grossTransactionVolumeCents,
    grossCashReceiptsCents,
    recognizedPlatformRevenueCents,
    streams: {
      coinFeeRevenueCents: recognizedCoinFeeRevenueCents,
      subscriptionMarginCents: recognizedSubscriptionMarginCents,
      adPlatformNetCents: recognizedAdPlatformNetCents,
      marketplaceFeeCents: recognizedMarketplaceFeeCents,
    },
    creatorPayablesCents,
    unredeemedCoinLiabilityCents: unredeemedCoinLiabilityCents + subAllocatedCoinBackingCents,
    stripeProcessingFeesCents,
    refundAndChargebackLossCents,
    disputeFeesCents,
    variableInfraCostCents,
    fixedInfraCostCents: fixedInfraCents,
    totalOperatingCostCents,
    contributionMarginCents,
    netOperatingProfitCents,
    operatingMarginBps,
    breakEvenMau,
  };
}

/**
 * Deterministic financial scenario & sensitivity simulator (Low / Base / High).
 * Explicitly tagged as a hypothetical planning model, never live measured profit.
 */
function simulateFinancialScenarios(customInputs = {}, options = {}) {
  const presetKey = options?.policyPreset && SIMULATION_POLICY_PRESETS[options.policyPreset]
    ? options.policyPreset
    : 'live';
  const preset = SIMULATION_POLICY_PRESETS[presetKey];
  const baseInputs = {
    ...DEFAULT_SIMULATION_INPUTS,
    ...(customInputs || {}),
  };
  const inputs = presetKey === 'directive_proposal'
    ? {
        ...baseInputs,
        creatorShareOnRedemptionRate: preset.creatorShareOnRedemptionRate,
        adCreatorShareBps: preset.adCreatorShareBps,
      }
    : baseInputs;
  const low = runSingleScenario(inputs, { volumeMultiplier: 0.70, yieldMultiplier: 0.85, riskMultiplier: 1.50 });
  const base = runSingleScenario(inputs, { volumeMultiplier: 1.00, yieldMultiplier: 1.00, riskMultiplier: 1.00 });
  const high = runSingleScenario(inputs, { volumeMultiplier: 1.35, yieldMultiplier: 1.15, riskMultiplier: 0.85 });

  const plus10AdYield = runSingleScenario({
    ...inputs,
    effectiveCpmCents: Math.round((Number(inputs.effectiveCpmCents) || 0) * 1.1),
    effectiveCpcCents: Math.round((Number(inputs.effectiveCpcCents) || 0) * 1.1),
  });
  const plus10CoinConv = runSingleScenario({
    ...inputs,
    coinBuyerRate: (Number(inputs.coinBuyerRate) || 0) * 1.1,
  });
  const chargebackShock = runSingleScenario({
    ...inputs,
    chargebackRate: (Number(inputs.chargebackRate) || 0) + 0.01,
  });

  const sensitivity = [
    {
      id: 'ad_yield_plus_10pct',
      label: '+10% Ad eCPM & CPC',
      profitDeltaCents: plus10AdYield.netOperatingProfitCents - base.netOperatingProfitCents,
      revenueDeltaCents: plus10AdYield.recognizedPlatformRevenueCents - base.recognizedPlatformRevenueCents,
    },
    {
      id: 'coin_conversion_plus_10pct',
      label: '+10% Paying Coin Conversion',
      profitDeltaCents: plus10CoinConv.netOperatingProfitCents - base.netOperatingProfitCents,
      revenueDeltaCents: plus10CoinConv.recognizedPlatformRevenueCents - base.recognizedPlatformRevenueCents,
    },
    {
      id: 'chargeback_shock_plus_100bps',
      label: '+1.00% Chargeback Shock',
      profitDeltaCents: chargebackShock.netOperatingProfitCents - base.netOperatingProfitCents,
      revenueDeltaCents: chargebackShock.recognizedPlatformRevenueCents - base.recognizedPlatformRevenueCents,
    },
  ];

  return {
    isHypotheticalModel: true,
    policyPreset: preset.id,
    policyPresetLabel: preset.label,
    inputs,
    scenarios: { low, base, high },
    sensitivity,
  };
}

const APPROX_USD_PER_MAJOR_UNIT = Object.freeze({
  USD: 1.0,
  EUR: 1.08,
  GBP: 1.27,
  CAD: 0.73,
  AUD: 0.65,
  NZD: 0.60,
  CHF: 1.13,
  SGD: 0.74,
  JPY: 0.0067,
  SEK: 0.095,
  DKK: 0.145,
  NOK: 0.094,
  MXN: 0.055,
  BRL: 0.19,
  AED: 0.272,
  HKD: 0.128,
  MYR: 0.22,
  THB: 0.029,
  PLN: 0.25,
  CZK: 0.043,
  NGN: 0.00065,
});

const ZERO_DECIMAL_CURRENCIES = Object.freeze(new Set(['JPY', 'KRW', 'VND', 'CLP', 'UGX', 'RWF']));

function normalizeCurrencyCode(raw, fallback = 'USD') {
  const code = String(raw || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : fallback;
}

function convertMinorAmountToUsdCents(amountMinor, currency = 'USD') {
  const val = asInt(amountMinor);
  const code = normalizeCurrencyCode(currency, 'USD');
  if (code === 'USD') return val;
  const fx = APPROX_USD_PER_MAJOR_UNIT[code];
  if (!fx) return val;
  if (ZERO_DECIMAL_CURRENCIES.has(code)) {
    return Math.round(val * fx * 100);
  }
  return Math.round(val * fx);
}

module.exports = {
  asInt,
  createEmptyPnlSummary,
  aggregatePlatformRevenueDocs,
  mergeAggregatedPnl,
  evaluateReconciliationFindings,
  DEFAULT_SIMULATION_INPUTS,
  SIMULATION_POLICY_PRESETS,
  simulateFinancialScenarios,
  APPROX_USD_PER_MAJOR_UNIT,
  ZERO_DECIMAL_CURRENCIES,
  normalizeCurrencyCode,
  convertMinorAmountToUsdCents,
};
