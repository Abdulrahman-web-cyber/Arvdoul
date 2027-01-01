/**
 * deploy-readiness-report.mjs — phase-gated deployment readiness from repo
 * evidence only (offline, deterministic). It never claims a cloud/credential
 * gate passed: those are reported UNKNOWN with the exact reason.
 *
 * Run: node scripts/deploy-readiness-report.mjs
 * Exit 1 if a Phase-1 technical constraint FAILS.
 */
import fs from 'node:fs';
import path from 'node:path';
import costAnalyzer from './firebaseCostAnalyzer.cjs';
import { analyze as analyzeEdge } from './edgeCostAnalyzer.mjs';
import { missingRates } from './unit-economics.mjs';

const root = process.cwd();
const read = (rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);
const gates = [];
const gate = (phase, id, status, evidence) => gates.push({ phase, id, status, evidence });

// ---- Phase 1: technical correctness blockers (in our control) ----
let indexCount = null;
try {
  const idx = JSON.parse(read('firestore.indexes.json') || '{}');
  const seen = new Set();
  for (const c of idx.indexes || []) {
    seen.add(`${c.collectionGroup}|${c.queryScope}|${JSON.stringify((c.fields || []).map((f) => [f.fieldPath, f.arrayConfig, f.order]))}`);
  }
  indexCount = seen.size;
  gate(1, 'firestore-index-budget', indexCount <= 200 ? 'PASS' : 'FAIL', `${indexCount} unique composites (cap 200 without billing)`);
} catch (e) {
  gate(1, 'firestore-index-budget', 'UNKNOWN', `unreadable indexes.json: ${e.message}`);
}

try {
  const client = costAnalyzer.analyze(root);
  const nb = Object.values(client.unboundedReads).reduce((s, n) => s + n, 0);
  gate(1, 'client-unbounded-reads', nb === 0 ? 'PASS' : 'FAIL', `${nb} unbounded getDocs in src`);
} catch (e) {
  gate(1, 'client-unbounded-reads', 'UNKNOWN', e.message);
}

try {
  const edge = analyzeEdge(root);
  const nb = Object.values(edge.unboundedReads).reduce((s, n) => s + n, 0);
  gate(1, 'server-unbounded-reads', nb === 0 ? 'PASS' : 'FAIL', `${nb} unbounded firestoreRunQuery`);
} catch (e) {
  gate(1, 'server-unbounded-reads', 'UNKNOWN', e.message);
}

const migrations = (() => {
  const dir = path.join(root, 'supabase/migrations');
  if (!fs.existsSync(dir)) return '';
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
})();
const hasPgCron = /pg_cron|cron\.schedule|\bpg_net\b/.test(migrations);
const cronWfPath = path.join(root, '.github/workflows/outbox-scheduler.yml');
const hasCronWorkflow = fs.existsSync(cronWfPath) && /cron:/.test(fs.readFileSync(cronWfPath, 'utf8'));
gate(1, 'scheduler-mechanism', hasPgCron || hasCronWorkflow ? 'PASS' : 'FAIL', hasPgCron ? 'pg_cron in migrations' : (hasCronWorkflow ? 'GitHub Actions cron workflow present' : 'no scheduler mechanism'));
gate(1, 'scheduler-active', 'BLOCK', 'execution needs SUPABASE_URL + OUTBOX_CRON_SECRET and an active repo; not verified here');

// outbox wiring
try {
  const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts') || '';
  const worker = read('supabase/functions/outbox-worker/index.ts') || '';
  const exports = [...jobs.matchAll(/^export async function ([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]);
  const unwired = exports.filter((n) => !new RegExp(`\\b${n}\\s*\\(`).test(worker));
  // NOTE: this is EXPORT wiring into outbox-worker, not legacy-job ownership.
  const legacy = (() => {
    try {
      const reg = read('docs/engineering/BACKGROUND_JOB_OWNERSHIP.md') || '';
      const m = reg.match(/no replacement at all\*\*: \*\*(\d+)\*\*/);
      return m ? Number(m[1]) : null;
    } catch { return null; }
  })();
  gate(1, 'scheduled-job-export-wiring', exports.length > 0 && unwired.length === 0 ? 'PASS' : 'FAIL', `${exports.length - unwired.length}/${exports.length} Supabase exports called by outbox-worker (NOT legacy-job ownership)${unwired.length ? `; unwired: ${unwired.join(',')}` : ''}`);
  gate(1, 'legacy-job-replacement', legacy === null ? 'UNKNOWN' : (legacy === 0 ? 'PASS' : 'BLOCK'), legacy === null ? 'could not read register' : `${legacy} legacy jobs have no replacement (see job register)`);
} catch (e) {
  gate(1, 'scheduled-job-wiring', 'UNKNOWN', e.message);
}

const envExample = read('.env.example') || '';
const requiredEnv = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_VAPID_KEY'];
const missingEnv = requiredEnv.filter((k) => !envExample.includes(k));
gate(1, 'env-template', missingEnv.length === 0 ? 'PASS' : 'FAIL', missingEnv.length ? `missing: ${missingEnv.join(',')}` : 'required VITE_* present');
gate(1, 'secret-scan-script', fs.existsSync(path.join(root, 'scripts/scan-secrets.mjs')) ? 'PASS' : 'UNKNOWN', 'scripts/scan-secrets.mjs');

// ---- Phase 2: cost safety ----
try {
  const ue = JSON.parse(read('docs/economics/unit-economics.json') || '{}');
  const missing = missingRates(ue.rates || {});
  gate(2, 'verified-rates', missing.length === 0 ? 'PASS' : 'BLOCKED', `${missing.length} unverified rate(s) — cost/profit totals intentionally withheld`);
} catch (e) {
  gate(2, 'verified-rates', 'UNKNOWN', e.message);
}
gate(2, 'billing-alert', 'UNKNOWN', 'provider-side budget alert not visible from repo; configure in console');
gate(2, 'app-check-enforcement', 'UNKNOWN', 'ENFORCE_APP_CHECK must be set at deploy (opt-in)');

// ---- Phase 3: revenue ----
const flags = read('src/shared/featureFlagRegistry.cjs') || '';
const coinOn = /'monetization\.coin_purchases'[\s\S]{0,120}?defaultValue:\s*true/.test(flags);
gate(3, 'coin-purchase-rail', coinOn ? 'PASS' : 'BLOCKED', coinOn ? 'enabled by default' : 'default OFF (kill switch) — no paid coin/subscription rail live');
gate(3, 'payment-provider-config', 'UNKNOWN', 'Stripe keys/webhook not visible from repo');
gate(3, 'ledger-reconciliation', 'BLOCKED', 'no Supabase replacement for auditCoinBalanceDrift');

// ---- Phase 4/5 ----
gate(4, 'load-test-script', fs.existsSync(path.join(root, 'tests/load/k6-health.js')) ? 'PASS' : 'UNKNOWN', 'tests/load/k6-health.js (not executed)');
gate(5, 'i18n-scope', 'BLOCKED', 'i18n catalog is small (not a localized product)');

const order = [1, 2, 3, 4, 5];
const label = { PASS: 'PASS ', FAIL: 'FAIL ', BLOCK: 'BLOCK', BLOCKED: 'BLOCK', UNKNOWN: '?    ' };
console.log('DEPLOYMENT READINESS (repo evidence only; UNKNOWN = not verifiable here)\n');
for (const ph of order) {
  console.log(`Phase ${ph}`);
  for (const g of gates.filter((x) => x.phase === ph)) {
    console.log(`  [${label[g.status]}] ${g.id}: ${g.evidence}`);
  }
}
const phase1Fail = gates.some((g) => g.phase === 1 && g.status === 'FAIL');
const phase1Block = gates.some((g) => g.phase === 1 && g.status === 'BLOCK');
const unknown = gates.filter((g) => g.status === 'UNKNOWN').length;
const noGo = phase1Fail || phase1Block;
console.log(`\nUnresolved verification gates (UNKNOWN, not passed): ${unknown}`);
console.log(`Phase 1 gate: ${noGo ? 'NO-GO (FAIL or BLOCK above; UNKNOWNs still unresolved)' : (unknown ? 'CONDITIONAL (no FAIL/BLOCK, but UNKNOWNs unresolved)' : 'GO')}`);
process.exit(noGo ? 1 : 0);
