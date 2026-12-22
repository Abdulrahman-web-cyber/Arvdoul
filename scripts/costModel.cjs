#!/usr/bin/env node
/**
 * Arvdoul unit-economics calculator.
 *
 * This is a model, not a bill. Every rate is an explicit input so finance can
 * replace the defaults with the current provider list price / invoice rate.
 * Run `node scripts/costModel.cjs --dau 1000000 --arpu 1.20`.
 */
const DEFAULTS = {
  dau: 1_000_000,
  mauMultiple: 3,
  arpuUsd: 1.2,
  // Firestore list-price assumptions (USD).
  firestoreReadPer100k: 0.06,
  firestoreWritePer100k: 0.18,
  firestoreDeletePer100k: 0.02,
  firestoreStoragePerGiB: 0.18,
  firestoreEgressPerGiB: 0.12,
  // Per-DAU daily activity assumptions.
  readsPerDauDay: 250,
  writesPerDauDay: 40,
  deletesPerDauDay: 2,
  listenerMinutesPerDauDay: 30,
  firestoreGiBPerDau: 0.00002,
  firestoreEgressGiBPerDauDay: 0.0005,
  // Supabase / object storage.
  supabasePlatformUsd: 25,
  supabaseDbGiBIncluded: 8,
  supabaseEgressGiBIncluded: 250,
  supabaseExtraDbPerGiB: 0.125,
  supabaseExtraEgressPerGiB: 0.09,
  mediaGiBPerDau: 0.0005,
  mediaEgressGiBPerDauDay: 0.002,
  objectStoragePerGiB: 0.021,
  objectEgressPerGiB: 0.09,
  // Hosting + compute.
  hostingEgressGiBPerDauDay: 0.0008,
  hostingEgressPerGiB: 0.15,
  edgeInvocationsPerDauDay: 12,
  edgeCostPerMillionInvocations: 2.0,
  edgeGbSecondsPerDauDay: 0.02,
  edgeCostPerGbSecond: 0.000024,
  // Payments.
  paidConversion: 0.03,
  stripePercent: 0.029,
  stripeFixedUsd: 0.3,
  // AI (optional).
  aiRequestsPerDauDay: 0.2,
  aiCostPerRequestUsd: 0.002,
  fixedMonthlyUsd: 5000,
};

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) {
      out[key] = true;
      continue;
    }
    out[key] = Number(value);
    i += 1;
  }
  return out;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
}

function compute(rawInput = {}) {
  const input = { ...rawInput };
  if (input.arpu != null && input.arpuUsd == null) input.arpuUsd = input.arpu;
  delete input.arpu;
  const c = { ...DEFAULTS, ...input };
  const dau = Math.max(0, c.dau);
  const days = 30;

  const firestoreReads = dau * c.readsPerDauDay * days;
  const firestoreWrites = dau * c.writesPerDauDay * days;
  const firestoreDeletes = dau * c.deletesPerDauDay * days;
  const firestoreReadUsd = (firestoreReads / 100_000) * c.firestoreReadPer100k;
  const firestoreWriteUsd = (firestoreWrites / 100_000) * c.firestoreWritePer100k;
  const firestoreDeleteUsd = (firestoreDeletes / 100_000) * c.firestoreDeletePer100k;
  const firestoreStorageGiB = dau * c.firestoreGiBPerDau;
  const firestoreStorageUsd = Math.max(0, firestoreStorageGiB - 1) * c.firestoreStoragePerGiB;
  const firestoreEgressGiB = dau * c.firestoreEgressGiBPerDauDay * days;
  const firestoreEgressUsd = Math.max(0, firestoreEgressGiB - 10) * c.firestoreEgressPerGiB;

  const mediaGiB = dau * c.mediaGiBPerDau;
  const mediaStorageUsd = mediaGiB * c.objectStoragePerGiB;
  const mediaEgressGiB = dau * c.mediaEgressGiBPerDauDay * days;
  const mediaEgressUsd = mediaEgressGiB * c.objectEgressPerGiB;

  const hostingEgressGiB = dau * c.hostingEgressGiBPerDauDay * days;
  const hostingUsd = Math.max(0, hostingEgressGiB - 10) * c.hostingEgressPerGiB;
  const edgeInvocations = dau * c.edgeInvocationsPerDauDay * days;
  const edgeInvocationUsd = (edgeInvocations / 1_000_000) * c.edgeCostPerMillionInvocations;
  const edgeGbSeconds = dau * c.edgeGbSecondsPerDauDay * days;
  const edgeComputeUsd = edgeGbSeconds * c.edgeCostPerGbSecond;

  const supabaseDbGiB = mediaGiB * 0.05 + firestoreStorageGiB * 0.1;
  const supabaseDbUsd = Math.max(0, supabaseDbGiB - c.supabaseDbGiBIncluded) * c.supabaseExtraDbPerGiB;
  const supabaseEgressUsd = Math.max(0, mediaEgressGiB - c.supabaseEgressGiBIncluded) * c.supabaseExtraEgressPerGiB;

  const paidUsers = dau * c.paidConversion;
  const grossRevenue = dau * c.arpu;
  const paymentFees = paidUsers * (c.stripeFixedUsd + (c.arpu / c.paidConversion) * c.stripePercent);
  const aiUsd = dau * c.aiRequestsPerDauDay * days * c.aiCostPerRequestUsd;

  const variableUsd = firestoreReadUsd + firestoreWriteUsd + firestoreDeleteUsd
    + firestoreStorageUsd + firestoreEgressUsd
    + mediaStorageUsd + mediaEgressUsd
    + hostingUsd + edgeInvocationUsd + edgeComputeUsd
    + c.supabasePlatformUsd + supabaseDbUsd + supabaseEgressUsd
    + paymentFees + aiUsd;
  const totalUsd = variableUsd + c.fixedMonthlyUsd;
  const grossMarginUsd = grossRevenue - totalUsd;

  return {
    assumptions: c,
    monthly: {
      dau,
      grossRevenueUsd: round(grossRevenue),
      variableCostUsd: round(variableUsd),
      fixedCostUsd: round(c.fixedMonthlyUsd),
      totalCostUsd: round(totalUsd),
      grossMarginUsd: round(grossMarginUsd),
      grossMarginPercent: grossRevenue > 0 ? round((grossMarginUsd / grossRevenue) * 100, 1) : null,
      costPerDauUsd: dau > 0 ? round(totalUsd / dau, 4) : null,
    },
    breakdownUsd: {
      firestoreReads: round(firestoreReadUsd),
      firestoreWrites: round(firestoreWriteUsd),
      firestoreDeletes: round(firestoreDeleteUsd),
      firestoreStorage: round(firestoreStorageUsd),
      firestoreEgress: round(firestoreEgressUsd),
      mediaStorage: round(mediaStorageUsd),
      mediaEgress: round(mediaEgressUsd),
      hosting: round(hostingUsd),
      edgeInvocations: round(edgeInvocationUsd),
      edgeCompute: round(edgeComputeUsd),
      supabasePlatform: round(c.supabasePlatformUsd),
      supabaseDb: round(supabaseDbUsd),
      supabaseEgress: round(supabaseEgressUsd),
      paymentFees: round(paymentFees),
      ai: round(aiUsd),
    },
  };
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  const input = Object.fromEntries(Object.entries(args).filter(([, value]) => typeof value === 'number'));
  console.log(JSON.stringify(compute(input), null, 2));
}

module.exports = { DEFAULTS, compute };
