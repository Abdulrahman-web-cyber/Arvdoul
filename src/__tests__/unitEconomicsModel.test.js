/**
 * Unit-economics engine: the math must be correct, and the engine must refuse
 * to produce money totals from unverified rates (no fabricated profitability).
 */
import { describe, expect, it } from '@jest/globals';
import { computeUnitEconomics, missingRates } from '../../scripts/unit-economics.mjs';

const verified = (value) => ({ value, verified: true, source: 'test' });

function fullRates(overrides = {}) {
  return {
    dau: verified(10000),
    payingUserPercent: verified(2),
    arpuSubscriptionMonthlyCents: verified(1500),
    adImpressionsPerDau: verified(40),
    adEcpmUsd: verified(5),
    paymentFeePercent: verified(3),
    paymentFixedCents: verified(30),
    paymentTxnsPerDau: verified(0.001),
    refundRatePercent: verified(1),
    chargebackRatePercent: verified(0.5),
    creatorPayoutSharePercent: verified(10),
    infraCostPerDauCents: verified(2),
    supportCostPerDauCents: verified(0.5),
    moderationCostPerDauCents: verified(0.5),
    fixedMonthlyCents: verified(100000),
    ...overrides,
  };
}

describe('unit economics engine', () => {
  it('refuses to compute when rates are unverified', () => {
    const rates = fullRates({ adEcpmUsd: { value: null, verified: false } });
    const result = computeUnitEconomics(rates);
    expect(result.complete).toBe(false);
    expect(result.missing).toContain('adEcpmUsd');
    expect(missingRates({})).toHaveLength(15);
  });

  it('computes per-DAU revenue, cost, contribution and break-even', () => {
    const r = computeUnitEconomics(fullRates());
    expect(r.complete).toBe(true);
    const p = r.perDauCents;
    // revenue = subscription (2% * 1500/30 = 1) + ads (40/1000*500 = 20) = 21
    expect(p.subscription).toBeCloseTo(1, 6);
    expect(p.ads).toBeCloseTo(20, 6);
    expect(p.revenue).toBeCloseTo(21, 6);
    // fees = 21*3% + 30*0.001 = 0.63 + 0.03 = 0.66
    expect(p.paymentFees).toBeCloseTo(0.66, 6);
    // cost = 0.66 + refund 0.21 + cb 0.105 + payout 2.1 + infra 2 + support 0.5 + mod 0.5
    const expectedCost = 0.66 + 0.21 + 0.105 + 2.1 + 2 + 0.5 + 0.5;
    expect(p.revenue - p.contribution).toBeCloseTo(expectedCost, 6);
    expect(p.contribution).toBeCloseTo(21 - expectedCost, 6);
    // monthly
    expect(r.monthly.revenueCents).toBeCloseTo(210000, 3);
    expect(r.monthly.contributionMarginPercent).toBeCloseTo(((21 - expectedCost) / 21) * 100, 6);
    // break-even
    expect(r.breakEven.dau).toBeCloseTo(100000 / (21 - expectedCost), 6);
    expect(r.breakEven.payingUsers).toBeCloseTo((100000 / (21 - expectedCost)) * 0.02, 6);
  });

  it('reports no break-even (null) when contribution per DAU is negative', () => {
    const r = computeUnitEconomics(fullRates({ infraCostPerDauCents: verified(1000) }));
    expect(r.complete).toBe(true);
    expect(r.perDauCents.contribution).toBeLessThan(0);
    expect(r.breakEven.dau).toBeNull();
    expect(r.breakEven.payingUsers).toBeNull();
  });
});
