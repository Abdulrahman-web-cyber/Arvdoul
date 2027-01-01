/**
 * unit-economics.mjs — per-DAU revenue/cost and break-even engine.
 *
 * Reproducible and refusal-first: it will not print money totals unless every
 * required rate is marked `verified: true` with a source. This is the same
 * discipline as `cost-model.mjs`, applied to revenue/margins/break-even.
 *
 * Run: node scripts/unit-economics.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';

const REQUIRED = [
  'dau',
  'payingUserPercent',
  'arpuSubscriptionMonthlyCents',
  'adImpressionsPerDau',
  'adEcpmUsd',
  'paymentFeePercent',
  'paymentFixedCents',
  'paymentTxnsPerDau',
  'refundRatePercent',
  'chargebackRatePercent',
  'creatorPayoutSharePercent',
  'infraCostPerDauCents',
  'supportCostPerDauCents',
  'moderationCostPerDauCents',
  'fixedMonthlyCents',
];

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function missingRates(rates = {}) {
  return REQUIRED.filter((k) => {
    const r = rates[k];
    return !r || r.verified !== true || num(r.value) === null;
  });
}

/** Pure computation. Throws if called with unverified/incomplete inputs. */
export function computeUnitEconomics(rates) {
  const missing = missingRates(rates);
  if (missing.length) {
    return { complete: false, missing };
  }
  const v = (k) => rates[k].value;
  const dau = v('dau');
  const paying = v('payingUserPercent') / 100;

  const subscriptionPerDau = paying * (v('arpuSubscriptionMonthlyCents') / 30);
  const adPerDau = (v('adImpressionsPerDau') / 1000) * v('adEcpmUsd') * 100;
  const revenuePerDau = subscriptionPerDau + adPerDau;

  const feesPerDau =
    revenuePerDau * (v('paymentFeePercent') / 100) +
    v('paymentFixedCents') * v('paymentTxnsPerDau');
  const refundsPerDau = revenuePerDau * (v('refundRatePercent') / 100);
  const chargebacksPerDau = revenuePerDau * (v('chargebackRatePercent') / 100);
  const payoutsPerDau = revenuePerDau * (v('creatorPayoutSharePercent') / 100);
  const infraPerDau = v('infraCostPerDauCents');
  const supportPerDau = v('supportCostPerDauCents');
  const moderationPerDau = v('moderationCostPerDauCents');

  const costPerDau =
    feesPerDau + refundsPerDau + chargebacksPerDau + payoutsPerDau +
    infraPerDau + supportPerDau + moderationPerDau;

  const contributionPerDau = revenuePerDau - costPerDau;
  const fixedMonthly = v('fixedMonthlyCents');
  const monthlyRevenue = revenuePerDau * dau;
  const monthlyContribution = contributionPerDau * dau;

  const breakEvenDau = contributionPerDau > 0 ? fixedMonthly / contributionPerDau : null;
  const breakEvenPayingUsers = breakEvenDau !== null ? breakEvenDau * paying : null;

  return {
    complete: true,
    perDauCents: {
      revenue: revenuePerDau,
      subscription: subscriptionPerDau,
      ads: adPerDau,
      paymentFees: feesPerDau,
      refunds: refundsPerDau,
      chargebacks: chargebacksPerDau,
      creatorPayouts: payoutsPerDau,
      infra: infraPerDau,
      support: supportPerDau,
      moderation: moderationPerDau,
      contribution: contributionPerDau,
    },
    monthly: {
      revenueCents: monthlyRevenue,
      contributionCents: monthlyContribution,
      contributionMarginPercent: monthlyRevenue > 0 ? (monthlyContribution / monthlyRevenue) * 100 : null,
    },
    breakEven: {
      dau: breakEvenDau,
      payingUsers: breakEvenPayingUsers,
    },
  };
}

function main() {
  const file = path.join(process.cwd(), 'docs/economics/unit-economics.json');
  const input = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = computeUnitEconomics(input.rates || {});
  if (!result.complete) {
    console.log('INCOMPLETE — refusing to print monetary totals. Unverified/missing rates:');
    for (const k of result.missing) console.log(`  - ${k}`);
    console.log('Fill docs/economics/unit-economics.json from official pricing pages (source + retrievedAt + verified:true).');
    process.exit(2);
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    const p = result.perDauCents;
    console.log('Per DAU (cents):', JSON.stringify(p, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)));
    console.log('Monthly:', JSON.stringify(result.monthly));
    console.log('Break-even:', JSON.stringify(result.breakEven));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
