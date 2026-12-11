/**
 * src/__tests__/financialSustainability.test.js
 *
 * Verifies Arvdoul's financial control architecture:
 *  - Positive unit economics on ad impressions & clicks (`computeAdEventEconomics`)
 *  - Zero double-counting between deferred coin top-up cash and coin spend/settlement
 *  - Modeled infra cost separation & $15 Stripe dispute fee tracking
 *  - Reconciliation anomaly detection (`evaluateReconciliationFindings`)
 *  - Atomic single-tx Spark PPV/Tip settlement, cached subscription prices,
 *    search monetization kill switches, and truthful marketplace fee copy
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import levelConfig from '../shared/levelConfig.cjs';
import financialMath from '../shared/financialMath.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { aggregatePlatformRevenueDocs, evaluateReconciliationFindings } = financialMath;

describe('financial unit economics & cost modeling', () => {
  const {
    MIN_AD_IMPRESSION_CENTS,
    MIN_AD_CLICK_CENTS,
    STRIPE_DISPUTE_FEE_CENTS,
    computeAdEventEconomics,
    computeAllocationEligibleNetMinor,
    estimateModeledInfraCostCents,
  } = levelConfig;

  test('ad impression and click floors guarantee positive net profit per billed event', () => {
    expect(MIN_AD_IMPRESSION_CENTS).toBe(3);
    const impNoCreator = computeAdEventEconomics({
      grossCents: MIN_AD_IMPRESSION_CENTS,
      hasCreatorShare: false,
    });
    expect(impNoCreator.netProfitCents).toBeGreaterThanOrEqual(1);
    expect(impNoCreator.amortizedProcessingCents).toBeGreaterThanOrEqual(1);
    expect(impNoCreator.servingReserveCents).toBeGreaterThanOrEqual(1);

    const impWithCreator = computeAdEventEconomics({
      grossCents: MIN_AD_IMPRESSION_CENTS,
      hasCreatorShare: true,
    });
    expect(impWithCreator.netProfitCents).toBeGreaterThanOrEqual(1);
    expect(impWithCreator.creatorShareCents).toBeLessThanOrEqual(
      MIN_AD_IMPRESSION_CENTS - impWithCreator.amortizedProcessingCents - impWithCreator.servingReserveCents
    );

    const clkWithCreator = computeAdEventEconomics({
      grossCents: MIN_AD_CLICK_CENTS,
      hasCreatorShare: true,
    });
    expect(clkWithCreator.netProfitCents).toBeGreaterThanOrEqual(1);
    expect(clkWithCreator.creatorShareCents).toBeGreaterThan(0);
  });

  test('allocation-eligible net minor deducts Stripe fee and reserve before coin backing', () => {
    const eligible = computeAllocationEligibleNetMinor(999);
    expect(eligible).toBeGreaterThan(0);
    expect(eligible).toBeLessThan(999);
    expect(STRIPE_DISPUTE_FEE_CENTS).toBe(1500);
    expect(estimateModeledInfraCostCents({ adEvents: 1000, monetizationOps: 500 })).toBeGreaterThan(0);
  });
});

describe('P&L separation without double-counting', () => {
  test('separates deferred coin/ad inflows from recognized platform revenue and dispute losses', () => {
    const summary = aggregatePlatformRevenueDocs([
      // 1. User buys $10.00 coin pack -> Gross cash inflow ONLY (deferred liability)
      {
        id: 'coin_1',
        type: 'coin_purchase',
        accountingCategory: 'deferred_coin_inflow',
        grossCents: 1000,
        stripeFeeCents: 59,
        reserveCents: 30,
        eligibleNetValueMinor: 911,
      },
      // 2. User tips creator -> 20% platform fee recognized, 80% creator payable accrued
      {
        id: 'gift_1',
        type: 'gift_settlement',
        accountingCategory: 'creator_revenue',
        grossValueMinor: 500,
        platformFeeMinor: 100,
        creatorShareMinor: 400,
      },
      // 3. User boosts a post -> 100% recognized coin service redemption
      {
        id: 'boost_1',
        type: 'post_boost',
        accountingCategory: 'coin_redemption_service',
        grossCents: 200,
        netProfitCents: 200,
      },
      // 4. Advertiser deposits $50.00 -> Deferred advertiser deposit ONLY
      {
        id: 'dep_1',
        type: 'ad_account_deposit',
        accountingCategory: 'deferred_deposit',
        grossCents: 5000,
        stripeFeeCents: 175,
        reserveCents: 150,
      },
      // 5. Ad click billed at $0.30 -> Recognized ad delivery revenue (with creator share)
      {
        id: 'ad_1',
        type: 'ad_delivery',
        accountingCategory: 'ad_delivery',
        grossCents: 30,
        creatorShareCents: 10,
        netPlatformCents: 20,
        netProfitCents: 17,
      },
      // 6. Chargeback lost on $10.00 + $15.00 dispute fee
      {
        id: 'disp_1',
        type: 'charge_dispute',
        accountingCategory: 'reversal',
        grossCents: 1000,
        disputeFeeCents: 1500,
      },
    ]);

    expect(summary.cashInflowGrossCents).toBe(6000);
    // Recognized platform revenue = 100 (gift fee) + 200 (boost) + 20 (ad net) = 320
    // Critically does NOT include the 1000 coin top-up or 5000 ad deposit!
    expect(summary.recognizedPlatformRevenueCents).toBe(320);
    expect(summary.creatorShareAccruedCents).toBe(410);
    expect(summary.netDisputeLossCents).toBe(1000);
    expect(summary.netDisputeFeesCents).toBe(1500);
    expect(summary.contributionMarginCents).toBe(320 - 1000 - 1500);
    expect(summary.modeledInfraCostCents).toBeGreaterThan(0);
    expect(summary.estimatedNetOperatingProfitCents).toBe(
      summary.contributionMarginCents - summary.modeledInfraCostCents
    );
  });
});

describe('automated financial reconciliation anomaly checks', () => {
  test('returns healthy when all balances reconcile and no anomalies exist', () => {
    const res = evaluateReconciliationFindings({
      systemCoinSupplyCoins: 5000,
      totalWalletCoins: 5000,
      totalAllocatedCoins: 4500,
      totalAllocatedRemainingMinor: 40000,
      negativeBalanceCount: 0,
      openPaymentReconciliationCount: 0,
      negativeMarginRowCount: 0,
      adAccountLedgerMismatchCount: 0,
    });
    expect(res.status).toBe('healthy');
    expect(res.anomalies).toEqual([]);
    expect(res.metrics.maxCreatorPayoutExposureMinor).toBe(32000);
  });

  test('flags supply drift, negative balances, and open payment exceptions', () => {
    const res = evaluateReconciliationFindings({
      systemCoinSupplyCoins: 5000,
      totalWalletCoins: 6500,
      totalAllocatedCoins: 4000,
      totalAllocatedRemainingMinor: 30000,
      negativeBalanceCount: 2,
      openPaymentReconciliationCount: 1,
      negativeMarginRowCount: 3,
    });
    expect(res.status).toBe('critical');
    const codes = res.anomalies.map((a) => a.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'COIN_SUPPLY_DRIFT',
        'NEGATIVE_BALANCE_DETECTED',
        'OPEN_PAYMENT_RECONCILIATION_EXCEPTIONS',
        'NEGATIVE_UNIT_ECONOMICS_ROW',
      ])
    );
  });
});

describe('monetization & search architecture wiring guards', () => {
  test('Spark payPerView and sendTip run in single atomic Firestore transactions with kill switch', () => {
    const videoFn = read('functions/video.js');
    expect(videoFn).toMatch(/isFlagEnabled\('monetization\.pay_per_view'\)/);
    expect(videoFn).toMatch(/exports\.payPerView[\s\S]*db\.runTransaction[\s\S]*settlePurchasedGift\([\s\S]*transaction/);
    expect(videoFn).toMatch(/exports\.sendTip[\s\S]*db\.runTransaction[\s\S]*settlePurchasedGift\([\s\S]*transaction/);
  });

  test('monetization.js caches Stripe Price IDs, tracks $15 dispute fees, and separates deferred coin inflows', () => {
    const monFn = read('functions/monetization.js');
    expect(monFn).toMatch(/system'\)\.doc\('stripe_prices'\)|collection\('system'\)\.doc\('stripe_prices'\)/);
    expect(monFn).toMatch(/STRIPE_DISPUTE_FEE_CENTS/);
    expect(monFn).toMatch(/accountingCategory:\s*'deferred_coin_inflow'/);
    expect(monFn).toMatch(/isFlagEnabled\('monetization\.coin_purchases'\)/);
    expect(monFn).toMatch(/isFlagEnabled\('search\.sponsored_ads'\)/);
  });

  test('advertising.js enforces burst throttling, balance exhaustion auto-pause, and search keyword scoring', () => {
    const adFn = read('functions/advertising.js');
    expect(adFn).toMatch(/isFlagEnabled\('ads\.campaign_delivery'\)/);
    expect(adFn).toMatch(/computeAdEventEconomics/);
    expect(adFn).toMatch(/pauseReason\s*[:=]\s*'balance_exhausted'/);
    expect(adFn).toMatch(/targeting\.keywords|keywords/);
  });

  test('MarketplaceScreen accurately states the 80/20 fee split instead of 0% platform fees', () => {
    const marketplace = read('src/screens/Marketplace/MarketplaceScreen.jsx');
    expect(marketplace).not.toMatch(/0% platform fees/i);
    expect(marketplace).toMatch(/80%/);
  });

  test('Search, Coins, Payouts, CampaignBuilder, and AdminEconomy consume the financial controls', () => {
    const coins = read('src/screens/CoinsScreen.jsx');
    const payouts = read('src/screens/CreatorPayoutScreen.jsx');
    const searchScreen = read('src/screens/SearchScreen.jsx');
    const searchSvc = read('src/services/searchService.js');
    const campBuilder = read('src/screens/Advertising/CampaignBuilderScreen.jsx');
    const adminEcon = read('src/screens/Admin/AdminEconomyScreen.jsx');

    expect(coins).toMatch(/useFeatureFlag\('monetization\.coin_purchases'\)/);
    expect(payouts).toMatch(/useFeatureFlag\('monetization\.creator_payouts'\)/);
    expect(searchScreen).toMatch(/useFeatureFlag\('search\.sponsored_ads'\)/);
    expect(searchSvc).toMatch(/featureFlagService\.isEnabled\('search\.sponsored_ads'\)/);
    expect(campBuilder).toMatch(/camp-search-keywords/);
    expect(adminEcon).toMatch(/GET_FINANCIAL_HEALTH_REPORT/);
    expect(adminEcon).toMatch(/ADMIN_RUN_FINANCIAL_RECONCILIATION/);
    expect(adminEcon).toMatch(/SET_FEATURE_FLAG_OVERRIDE/);
    expect(adminEcon).toMatch(/Recognized Revenue by Stream/);
    expect(adminEcon).toMatch(/Active Payout Holds/);
  });

  test('aggregatePlatformRevenueDocs reads canonical creator_revenue fields (platformAmountMinor / creatorAmountMinor) and computes streams', () => {
    const summary = aggregatePlatformRevenueDocs([
      {
        id: 'creator_share_gift_g1',
        type: 'creator_share',
        accountingCategory: 'creator_revenue',
        grossValueMinor: 1000,
        platformAmountMinor: 200,
        creatorAmountMinor: 800,
      },
      {
        id: 'sub_inv_1',
        type: 'subscription_invoice',
        accountingCategory: 'recognized_subscription_margin',
        grossCents: 499,
        stripeFeeCents: 45,
        reserveCents: 30,
        // 100% of coin backing placed into coin_allocations (424c) -> 0c upfront subscription margin, no 20% double-count
        allocatedCoinLiabilityMinor: 424,
        netProfitCents: 0,
      },
    ]);

    expect(summary.recognizedCreatorSettlementPlatformFeeCents).toBe(200);
    expect(summary.creatorShareFromCoinsCents).toBe(800);
    expect(summary.recognizedSubscriptionMarginCents).toBe(0);
    expect(summary.recognizedPlatformRevenueCents).toBe(200);
    expect(summary.streams.creatorSettlements).toEqual({
      grossValueMinor: 1000,
      recognizedPlatformFeeCents: 200,
      creatorShareCents: 800,
      count: 1,
    });
    expect(summary.streams.subscriptions.count).toBe(1);
    expect(summary.streams.subscriptions.grossCents).toBe(499);
    expect(summary.streams.subscriptions.recognizedMarginCents).toBe(0);
  });

  test('evaluateReconciliationFindings carries payoutHoldsCount metric without altering healthy status when balanced', () => {
    const res = evaluateReconciliationFindings({
      systemCoinSupplyCoins: 1000,
      totalWalletCoins: 1000,
      totalAllocatedCoins: 1000,
      totalAllocatedRemainingMinor: 900,
      payoutHoldsCount: 3,
    });
    expect(res.status).toBe('healthy');
    expect(res.metrics.payoutHoldsCount).toBe(3);
  });

  test('subscription webhook handles $0 coupon invoices honestly, preserves trialing status, and matches coin allocation backing', () => {
    const monFn = read('functions/monetization.js');
    expect(monFn).toMatch(/actualPaidTotalCents\s*=\s*Math\.max\(0,\s*Math\.round\(Number\(invoice\.amount_paid \|\| 0\)\)\)/);
    expect(monFn).not.toMatch(/rawStatus === 'trialing' \? 'active' : rawStatus/);
    expect(monFn).toMatch(/allocatedCoinLiabilityMinor\s*=\s*invoicePaid && coinAmount > 0 \? eligibleNetMinor : 0/);
    expect(monFn).toMatch(/allocatedCoinLiabilityMinor\s*=\s*tierCfg\.coinsPerMonth > 0 \? eligibleNetMinor : 0/);
    expect(monFn).not.toMatch(/billingReason === 'subscription_create'/);
    expect(monFn).toMatch(/billingReason === 'subscription_cycle'/);
  });

  test('watchAd never clamps negative margin rows to zero or fabricates 1c revenue, and legacy ad endpoints rate-limit callers', () => {
    const monFn = read('functions/monetization.js');
    expect(monFn).not.toMatch(/netProfitCents:\s*Math\.max\(0,\s*adEcon\.netProfitCents\)/);
    expect(monFn).toMatch(/exports\.recordAdImpression[\s\S]*checkRateLimit\(uid,\s*'recordAdImpression'/);
    expect(monFn).toMatch(/exports\.getSponsoredSearchResult[\s\S]*checkRateLimit\(uid,\s*'getSponsoredSearchResult'/);
  });

  test('ad delivery filters placements in Firestore with matching composite index and deduplicates conversions daily', () => {
    const adFn = read('functions/advertising.js');
    const indexes = JSON.parse(read('firestore.indexes.json'));
    expect(adFn).toMatch(/\.where\('placements',\s*'array-contains',\s*placement\)/);
    expect(adFn).toMatch(/const key = `\$\{viewerId\}_\$\{campaignId\.trim\(\)\}_\$\{safeType\}_\$\{dateKey\}`;/);

    const hasPlacementIndex = (indexes.indexes || []).some(
      (idx) => idx.collectionGroup === 'ad_campaigns'
        && Array.isArray(idx.fields)
        && idx.fields.some((f) => f.fieldPath === 'placements' && f.arrayConfig === 'CONTAINS')
        && idx.fields.some((f) => f.fieldPath === 'status')
        && idx.fields.some((f) => f.fieldPath === 'reviewStatus')
    );
    expect(hasPlacementIndex).toBe(true);
  });

  test('creator earnings release paginates, marketplace blocks inactive listings, Spark stores financial breakdown, and signed URLs are owner-scoped', () => {
    const creatorFn = read('functions/creatorFinance.js');
    const monFn = read('functions/monetization.js');
    const videoFn = read('functions/video.js');
    const indexFn = read('functions/index.js');

    expect(creatorFn).toMatch(/for\s*\(let page = 0; page < 10; page \+= 1\)/);
    expect(creatorFn).toMatch(/if\s*\(platformShare > 0 \|\| creatorShare > 0\)/);
    expect(monFn).toMatch(/product\.isDeleted === true \|\| product\.status === 'deleted' \|\| product\.isActive === false/);
    expect(videoFn).toMatch(/exports\.sendTip[\s\S]*db\.runTransaction[\s\S]*assertGiftPolicyAllowed\(ownerId,\s*uid,\s*\{\s*transaction:\s*t\s*\}\)/);
    expect(videoFn).toMatch(/allocatedValueMinor:\s*settlement\.eligibleValueMinor/);
    expect(indexFn).toMatch(/exports\.generateSignedUrl[\s\S]*checkRateLimit\(uid,\s*'generateSignedUrl'[\s\S]*checkIsAdmin\(context\)/);
    expect(indexFn).toMatch(/normalizedPath\.includes\('\.\.'\)/);
  });
});

describe('Master Blueprint extensions: commission policies, payout reversal, historical rollup & scenario simulator', () => {
  const {
    COMMISSION_POLICIES,
    MAX_CREATOR_COMMISSION_RATE,
    CREATOR_PAYOUT_HOLD_DAYS,
    EXTENDED_CREATOR_HOLD_DAYS,
    resolveCommissionPolicy,
    computeRiskAdjustedHoldDays,
  } = levelConfig;
  const {
    mergeAggregatedPnl,
    simulateFinancialScenarios,
    DEFAULT_SIMULATION_INPUTS,
  } = financialMath;

  test('commission policies cover every category, enforce safe bounds, and snapshot onto creator ledger', () => {
    expect(COMMISSION_POLICIES.post_gift.creatorRate).toBe(0.8);
    expect(COMMISSION_POLICIES.post_gift.calculationBase).toBe('eligible_net_settlement');
    expect(COMMISSION_POLICIES.marketplace_sale.creatorRate).toBe(0.8);
    expect(COMMISSION_POLICIES.ad_share.creatorRate).toBe(0.35);

    const clamped = resolveCommissionPolicy('post_gift', { creatorRate: 0.99 });
    expect(clamped.creatorRate).toBe(MAX_CREATOR_COMMISSION_RATE);
    expect(clamped.platformRate).toBeCloseTo(1 - MAX_CREATOR_COMMISSION_RATE, 4);

    const creatorFn = read('functions/creatorFinance.js');
    const adFn = read('functions/advertising.js');
    expect(creatorFn).toMatch(/resolveCommissionPolicy\(sourceType/);
    expect(creatorFn).toMatch(/commissionPolicySnapshot/);
    expect(adFn).toMatch(/resolveCommissionPolicy\('ad_share'\)/);
    expect(adFn).toMatch(/accountingCategory:\s*'ad_delivery'/);
  });

  test('risk-adjusted creator hold extends from 7 to 14 days for holds, disputes, or high-value txs', () => {
    const std = computeRiskAdjustedHoldDays({ amountMinor: 1500 });
    expect(std.holdDays).toBe(CREATOR_PAYOUT_HOLD_DAYS);
    expect(std.reserveReason).toBe('standard_settlement_window');

    const held = computeRiskAdjustedHoldDays({ hasPayoutHold: true, amountMinor: 500 });
    expect(held.holdDays).toBe(EXTENDED_CREATOR_HOLD_DAYS);
    expect(held.reserveReason).toBe('active_payout_hold');

    const highVal = computeRiskAdjustedHoldDays({ amountMinor: 30000 });
    expect(highVal.holdDays).toBe(EXTENDED_CREATOR_HOLD_DAYS);
    expect(highVal.reserveReason).toBe('high_value_transaction');
  });

  test('Stripe Connect transfer.reversed reconciles creator_payouts, holds reversed amount, and logs audit alert', () => {
    const creatorFn = read('functions/creatorFinance.js');
    const monFn = read('functions/monetization.js');
    expect(creatorFn).toMatch(/async function reverseCreatorPayoutTransfer/);
    expect(creatorFn).toMatch(/status:\s*'reversed'/);
    expect(creatorFn).toMatch(/eventType:\s*'creator_payout_transfer_reversed'/);
    expect(monFn).toMatch(/case 'transfer\.reversed':/);
    expect(monFn).toMatch(/reverseCreatorPayoutTransfer\(/);
    // Partial refund loop and dispute win restoration stay intact
    expect(monFn).toMatch(/for\s*\(const refund of refunds\)/);
    expect(monFn).toMatch(/restoreDisputeClawback\(dispute\)/);
  });

  test('mergeAggregatedPnl accumulates checkpointed batches identically to single-pass aggregation', () => {
    const docs = [
      { id: 'c1', type: 'coin_purchase', accountingCategory: 'deferred_coin_inflow', grossCents: 2000, stripeFeeCents: 88, reserveCents: 120 },
      { id: 'g1', type: 'creator_share', accountingCategory: 'creator_revenue', grossValueMinor: 1000, platformAmountMinor: 200, creatorAmountMinor: 800 },
      { id: 'a1', type: 'ad_delivery', accountingCategory: 'ad_delivery', grossCents: 50, creatorShareCents: 15, netPlatformCents: 35, netProfitCents: 29 },
      { id: 's1', type: 'subscription_invoice', accountingCategory: 'recognized_subscription_margin', grossCents: 999, stripeFeeCents: 59, reserveCents: 60, allocatedCoinLiabilityMinor: 880, netProfitCents: 0 },
      { id: 'd1', type: 'charge_dispute', accountingCategory: 'reversal', grossCents: 500, disputeFeeCents: 1500 },
    ];
    const singlePass = aggregatePlatformRevenueDocs(docs);
    const batch1 = aggregatePlatformRevenueDocs(docs.slice(0, 2));
    const batch2 = aggregatePlatformRevenueDocs(docs.slice(2));
    const merged = mergeAggregatedPnl(batch1, batch2);

    expect(merged.rowCount).toBe(singlePass.rowCount);
    expect(merged.cashInflowGrossCents).toBe(singlePass.cashInflowGrossCents);
    expect(merged.recognizedPlatformRevenueCents).toBe(singlePass.recognizedPlatformRevenueCents);
    expect(merged.creatorShareAccruedCents).toBe(singlePass.creatorShareAccruedCents);
    expect(merged.netDisputeLossCents).toBe(singlePass.netDisputeLossCents);
    expect(merged.netDisputeFeesCents).toBe(singlePass.netDisputeFeesCents);
    expect(merged.modeledInfraCostCents).toBe(singlePass.modeledInfraCostCents);
    expect(merged.estimatedNetOperatingProfitCents).toBe(singlePass.estimatedNetOperatingProfitCents);
    expect(merged.streams).toEqual(singlePass.streams);

    const finEngine = read('functions/financialEngine.js');
    expect(finEngine).toMatch(/advanceHistoricalPnlRollup/);
    expect(finEngine).toMatch(/HISTORICAL_ROLLUP_DOC_ID = 'financial_pnl_rollup'/);
    expect(finEngine).toMatch(/exports\.adminAdvanceHistoricalPnlRollup/);
  });

  test('simulateFinancialScenarios models Low/Base/High monotonicity and sensitivity shocks truthfully', () => {
    const sim = simulateFinancialScenarios(DEFAULT_SIMULATION_INPUTS);
    expect(sim.isHypotheticalModel).toBe(true);
    expect(sim.scenarios.high.recognizedPlatformRevenueCents).toBeGreaterThan(sim.scenarios.base.recognizedPlatformRevenueCents);
    expect(sim.scenarios.base.recognizedPlatformRevenueCents).toBeGreaterThan(sim.scenarios.low.recognizedPlatformRevenueCents);
    expect(sim.scenarios.high.netOperatingProfitCents).toBeGreaterThan(sim.scenarios.low.netOperatingProfitCents);

    const chargebackShock = sim.sensitivity.find((s) => s.id === 'chargeback_shock_plus_100bps');
    const adYieldBoost = sim.sensitivity.find((s) => s.id === 'ad_yield_plus_10pct');
    expect(chargebackShock.profitDeltaCents).toBeLessThan(0);
    expect(adYieldBoost.profitDeltaCents).toBeGreaterThan(0);
  });

  test('gifts/tips and marketplace kill switches guard both server endpoints and UI surfaces', () => {
    const monFn = read('functions/monetization.js');
    const videoFn = read('functions/video.js');
    const creatorFn = read('functions/creatorFinance.js');
    const marketUi = read('src/screens/Marketplace/MarketplaceScreen.jsx');
    const adminEcon = read('src/screens/Admin/AdminEconomyScreen.jsx');

    expect(monFn).toMatch(/exports\.sendGift[\s\S]*isFlagEnabled\('monetization\.gifts_and_tips'\)/);
    expect(monFn).toMatch(/exports\.purchaseMarketplaceItem[\s\S]*isFlagEnabled\('monetization\.marketplace'\)/);
    expect(videoFn).toMatch(/exports\.sendTip[\s\S]*isFlagEnabled\('monetization\.gifts_and_tips'\)/);
    expect(creatorFn).toMatch(/sendCreatorTip[\s\S]*isFlagEnabled\('monetization\.gifts_and_tips'\)/);
    expect(marketUi).toMatch(/useFeatureFlag\('monetization\.marketplace'\)/);
    expect(adminEcon).toMatch(/ADMIN_ADVANCE_HISTORICAL_PNL_ROLLUP/);
    expect(adminEcon).toMatch(/Hypothetical Financial Scenario/);
  });
});


