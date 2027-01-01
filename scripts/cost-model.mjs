/**
 * cost-model.mjs — deterministic infrastructure cost calculator.
 *
 * It prints NOTHING monetary unless every required rate is marked verified, so
 * the repository can never present invented provider pricing as fact. Fill
 * docs/economics/rates.json from the provider's own pricing page (record
 * source URL + retrieval date), flip `verified` to true, then run this.
 *
 *   node scripts/cost-model.mjs --formulas   # print the equations
 *   node scripts/cost-model.mjs              # compute, or refuse if unverified
 *
 * Inputs (docs/economics/model.json): DAU, actions per DAU per day, ops per action.
 * Rates (docs/economics/rates.json): { "<key>": { value, unit, verified, source, retrievedAt } }
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const p = (f) => path.join(ROOT, 'docs/economics', f);
const load = (f, fallback) => (fs.existsSync(p(f)) ? JSON.parse(fs.readFileSync(p(f), 'utf8')) : fallback);

const model = load('model.json', null);
const rates = load('rates.json', {});
const formulasOnly = process.argv.includes('--formulas');

const FORMULAS = [
  'firestore_reads_day   = DAU * feed_refreshes * reads_per_feed + DAU * profile_views * reads_per_profile',
  'firestore_writes_day  = DAU * posts * writes_per_post + DAU * messages * writes_per_message',
  'edge_invocations_day  = DAU * (calls_per_user + messages * message_route_share)',
  'storage_gb           = total_media_uploads_month * avg_media_mb / 1024',
  'egress_gb_month      = DAU * media_views_day * avg_media_mb / 1024 * 30',
  'cost_month           = sum(op_count_month * rate_per_op)',
];

if (formulasOnly) {
  console.log(FORMULAS.join('\n'));
  process.exit(0);
}

if (!model) {
  console.error('Missing docs/economics/model.json — see docs/economics/INFRASTRUCTURE_COST_MODEL.md');
  process.exit(2);
}

const REQUIRED = [
  'firestore_read_usd', 'firestore_write_usd', 'edge_invocation_usd',
  'storage_gb_month_usd', 'egress_gb_usd',
];
const missing = REQUIRED.filter((k) => !rates[k] || rates[k].verified !== true);
if (missing.length) {
  console.error('REFUSING to print monetary totals: unverified/missing rates:');
  for (const k of missing) console.error(`  - ${k}`);
  console.error('Fill docs/economics/rates.json from official provider pricing (source + retrievedAt) and set verified:true.');
  console.error('\nFormulas (no $ printed):');
  console.error(FORMULAS.join('\n'));
  process.exit(1);
}

const users = model.populations || [];
const perUser = model.operations_per_dau_per_day || {};
const opFor = (k) => Number(perUser[k] || 0);

const rows = [];
for (const dau of users) {
  const readsDay = dau * (opFor('feed_refreshes') * opFor('reads_per_feed') + opFor('profile_views') * opFor('reads_per_profile'));
  const writesDay = dau * (opFor('posts') * opFor('writes_per_post') + opFor('messages') * opFor('writes_per_message'));
  const edgeDay = dau * (opFor('calls_per_user') + opFor('messages') * opFor('message_route_share'));
  const egressGb = (dau * opFor('media_views_per_day') * opFor('avg_media_mb')) / 1024 * 30;
  const storageGb = (dau * opFor('uploads_per_dau_per_month') * opFor('avg_media_mb')) / 1024;
  const cost =
    readsDay * 30 * rates.firestore_read_usd.value +
    writesDay * 30 * rates.firestore_write_usd.value +
    edgeDay * 30 * rates.edge_invocation_usd.value +
    storageGb * rates.storage_gb_month_usd.value +
    egressGb * rates.egress_gb_usd.value;
  rows.push({ dau, readsDay, writesDay, edgeDay, storageGb, egressGb, cost });
}

console.log(`Scenario: ${model.scenario || '(unnamed)'} — rates verified ${new Date().toISOString().slice(0, 10)}`);
for (const r of rows) {
  console.log(
    `DAU ${String(r.dau).padStart(9)}  reads/day ${Math.round(r.readsDay).toLocaleString().padStart(14)}` +
    `  writes/day ${Math.round(r.writesDay).toLocaleString().padStart(13)}` +
    `  edge/day ${Math.round(r.edgeDay).toLocaleString().padStart(12)}` +
    `  storage ${r.storageGb.toFixed(1)}GB  egress ${r.egressGb.toFixed(0)}GB/mo` +
    `  cost $${r.cost.toFixed(0)}/mo`
  );
}
