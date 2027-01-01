/**
 * revenue-margins.mjs — compute the coin/subscription revenue waterfall from
 * the code's authoritative price constants. Never hand-compute these again
 * (hand math produced wrong "after fee" figures in the doc).
 *
 * Fee is an ASSUMPTION unless verified: default Stripe US card 2.9% + 30c.
 * Coin redeemable value uses COINS_PER_DOLLAR (a coin is a cash liability at
 * the payout rate). Creator obligations / refunds / chargebacks / tax / infra
 * default to 0 and must be supplied to model real contribution.
 *
 * Run: node scripts/revenue-margins.mjs [--fee-percent 2.9 --fee-fixed 30]
 *      [--creator-pct N --refund-pct N --chargeback-pct N --tax-pct N --infra-cents N] [--json]
 */
import cfg from '../src/shared/levelConfig.cjs';

const { COIN_PACKAGES = [], SUBSCRIPTION_TIERS = {}, COINS_PER_DOLLAR = 200 } = cfg || {};

export function computeMargins(packages, tiers, opts = {}) {
  const feePercent = Number.isFinite(opts.feePercent) ? opts.feePercent : 2.9;
  const feeFixedCents = Number.isFinite(opts.feeFixedCents) ? opts.feeFixedCents : 30;
  const creatorPct = opts.creatorPct || 0;
  const refundPct = opts.refundPct || 0;
  const chargebackPct = opts.chargebackPct || 0;
  const taxPct = opts.taxPct || 0;
  const infraCents = opts.infraCents || 0;

  const row = (priceCents, coins) => {
    const redeemableCents = (coins * 100) / COINS_PER_DOLLAR;
    const feeCents = (priceCents * feePercent) / 100 + feeFixedCents;
    const grossSpreadCents = priceCents - redeemableCents;
    const variablePct = creatorPct + refundPct + chargebackPct + taxPct;
    const variableCents = (priceCents * variablePct) / 100;
    const netAfterFeesCents = priceCents - feeCents - redeemableCents;
    const contributionCents = netAfterFeesCents - variableCents - infraCents;
    return {
      priceCents,
      coins,
      redeemableCents,
      feeCents,
      grossSpreadCents,
      netAfterFeesCents,
      contributionCents,
    };
  };

  return {
    assumptions: { feePercent, feeFixedCents, creatorPct, refundPct, chargebackPct, taxPct, infraCents },
    packages: packages.map((p) => ({ id: p.id, ...row(p.priceUsdCents, p.coins) })),
    tiers: Object.entries(tiers).map(([id, t]) => ({ id, ...row(t.priceUsdCents, t.coinsPerMonth) })),
  };
}

const usd = (c) => `$${(c / 100).toFixed(2)}`;

function main() {
  const arg = (k, d) => {
    const i = process.argv.indexOf(`--${k}`);
    return i !== -1 ? Number(process.argv[i + 1]) : d;
  };
  const result = computeMargins(COIN_PACKAGES, SUBSCRIPTION_TIERS, {
    feePercent: arg('fee-percent', 2.9),
    feeFixedCents: arg('fee-fixed', 30),
    creatorPct: arg('creator-pct', 0),
    refundPct: arg('refund-pct', 0),
    chargebackPct: arg('chargeback-pct', 0),
    taxPct: arg('tax-pct', 0),
    infraCents: arg('infra-cents', 0),
  });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`Fee assumption: ${result.assumptions.feePercent}% + ${usd(result.assumptions.feeFixedCents)} (VERIFY; not earned profit)`);
  const line = (r) => `${r.id.padEnd(12)} price ${usd(r.priceCents).padStart(7)}  redeem ${usd(r.redeemableCents).padStart(7)}  gross ${usd(r.grossSpreadCents).padStart(7)}  fee ${usd(r.feeCents).padStart(6)}  net ${usd(r.netAfterFeesCents).padStart(7)}  contribution ${usd(r.contributionCents).padStart(7)}`;
  console.log('\nCoin packages');
  for (const r of result.packages) console.log('  ' + line(r));
  console.log('\nSubscription tiers');
  for (const r of result.tiers) console.log('  ' + line(r));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
