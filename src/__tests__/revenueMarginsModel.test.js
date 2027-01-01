/**
 * Revenue waterfall must be computed, not hand-done. Pins the corrected
 * after-fee figures (the previous doc had $1.35/$6.46/$13.36, which were wrong).
 */
import { describe, expect, it } from '@jest/globals';
import cfg from '../../src/shared/levelConfig.cjs';
import { computeMargins } from '../../scripts/revenue-margins.mjs';

const { COIN_PACKAGES, SUBSCRIPTION_TIERS } = cfg;
const FEE = { feePercent: 2.9, feeFixedCents: 30 };
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

describe('revenue margins (computed)', () => {
  const { packages, tiers } = computeMargins(COIN_PACKAGES, SUBSCRIPTION_TIERS, FEE);
  const pkg = byId(packages);
  const tier = byId(tiers);

  it('correct after-fee net for each coin package', () => {
    expect(pkg.coins_100.netAfterFeesCents).toBeCloseTo(16.129, 3);
    expect(pkg.coins_500.netAfterFeesCents).toBeCloseTo(185.109, 3);
    expect(pkg.coins_1200.netAfterFeesCents).toBeCloseTo(340.029, 3);
    expect(pkg.coins_2500.netAfterFeesCents).toBeCloseTo(661.029, 3);
    expect(pkg.coins_5000.netAfterFeesCents).toBeCloseTo(1353.029, 3);
  });

  it('correct after-fee net for each subscription tier', () => {
    expect(tier.basic.netAfterFeesCents).toBeCloseTo(254.529, 3);
    expect(tier.pro.netAfterFeesCents).toBeCloseTo(340.029, 3);
    expect(tier.premium.netAfterFeesCents).toBeCloseTo(411.029, 3);
  });

  it('keeps the anti-arbitrage invariant: a grant is worth less than its price', () => {
    for (const t of tiers) {
      expect(t.redeemableCents).toBeLessThan(t.priceCents);
    }
  });

  it('deducts creator/refund/chargeback/tax/infra from contribution', () => {
    const r = computeMargins(
      [{ id: 'x', priceUsdCents: 1000, coins: 1000 }],
      {},
      { feePercent: 0, feeFixedCents: 0, creatorPct: 10, refundPct: 2, chargebackPct: 1, taxPct: 5, infraCents: 7 },
    ).packages[0];
    // price 1000, redeemable 500; variable 18% of 1000 = 180; infra 7
    expect(r.netAfterFeesCents).toBeCloseTo(500, 6);
    expect(r.contributionCents).toBeCloseTo(500 - 180 - 7, 6);
  });
});
