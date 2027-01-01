#!/usr/bin/env node
// Structural deployment-readiness check.
//
// This proves the deploy *configuration* is present and internally coherent
// WITHOUT reading any production secret. It is safe to run on every PR. A
// missing credential is a configuration problem for the deploy job (reported by
// `validate-build-env --strict`), not a source-code failure.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const notes = [];

const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function requireFile(rel, why) {
  if (!exists(rel)) failures.push(`missing ${rel}${why ? ` (${why})` : ''}`);
}

// --- Firebase (hosting, rules, indexes) -----------------------------------
requireFile('firebase.json', 'Firebase deploy config');
requireFile('firestore.rules', 'Firestore authorization');
requireFile('storage.rules', 'Storage authorization');
requireFile('firestore.indexes.json', 'composite index definitions');
requireFile('supabase/functions/_shared/videoConfig.cjs', 'synced Edge video config');

if (exists('firebase.json')) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
    for (const key of ['hosting', 'firestore', 'storage']) {
      if (!(key in cfg)) failures.push(`firebase.json is missing the "${key}" block`);
    }
    if ('functions' in cfg) {
      notes.push('firebase.json still declares a "functions" block (legacy tree is not deployed by this pipeline).');
    }
  } catch (err) {
    failures.push(`firebase.json is not valid JSON: ${err.message}`);
  }
}

if (exists('firestore.indexes.json')) {
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8'));
    const count = Array.isArray(idx.indexes) ? idx.indexes.length : 0;
    notes.push(`firestore.indexes.json defines ${count} composite index(es).`);
    // Firestore's no-billing ceiling is 200 composite indexes.
    if (count > 200) failures.push(`firestore.indexes.json has ${count} composite indexes, over the 200 no-billing ceiling`);
  } catch (err) {
    failures.push(`firestore.indexes.json is not valid JSON: ${err.message}`);
  }
}

// --- Supabase (migrations + edge functions) ------------------------------
requireFile('supabase/config.toml', 'Supabase CLI config');

const migrationsDir = path.join(ROOT, 'supabase/migrations');
const migrations = exists('supabase/migrations')
  ? fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'))
  : [];
if (migrations.length === 0) failures.push('supabase/migrations contains no .sql migration files');
else notes.push(`${migrations.length} Supabase migration(s) present.`);

const GATEWAYS = [
  'media-gateway',
  'media-lifecycle',
  'outbox-worker',
  'notify-gateway',
  'social-gateway',
  'commerce-gateway',
  'community-events-gateway',
];
for (const fn of GATEWAYS) {
  requireFile(`supabase/functions/${fn}/index.ts`, 'Edge gateway entrypoint');
}
notes.push(`Edge gateways expected: ${GATEWAYS.length}.`);

// Background scheduling ownership: an Edge worker is request-driven, so without a
// clock (pg_cron / external scheduler) the outbox has no owner. Surface it loudly;
// this is a known launch blocker, not a silent assumption.
const migrationText = migrations.map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8')).join('\n');
const hasPgCron = /pg_cron|cron\.schedule|pg_net/i.test(migrationText);
const githubSchedulerPath = '.github/workflows/outbox-scheduler.yml';
const hasGithubScheduler = exists(githubSchedulerPath) &&
  /cron:\s*'\*\/5 \* \* \* \*'/.test(fs.readFileSync(githubSchedulerPath, 'utf8'));
if (hasPgCron && hasGithubScheduler) {
  failures.push('Two background scheduler owners are configured (pg_cron and the GitHub Actions adapter). Pick exactly one.');
} else if (!hasPgCron && !hasGithubScheduler) {
  notes.push(
    'WARNING: no scheduled-job owner found. supabase/functions/outbox-worker is request-driven; ' +
      'queued FCM/push, call expiry and rate-limit cleanup do not run. See docs/runbooks/BACKGROUND_SCHEDULER.md.',
  );
} else if (hasGithubScheduler) {
  notes.push(
    'Background scheduler owner: GitHub Actions adapter (.github/workflows/outbox-scheduler.yml, every 5 minutes). ' +
      'Activation still requires repo secrets SUPABASE_URL and OUTBOX_CRON_SECRET; until a successful run exists, ' +
      'background jobs are NOT running and readiness stays BLOCKED.',
  );
} else {
  notes.push('Background scheduler owner: pg_cron/pg_net migration detected. Verify cron.job is active and worker_runs advances.');
}

// --- Build/deploy helper scripts -----------------------------------------
requireFile('scripts/validate-build-env.mjs', 'pre-build env validation');
requireFile('scripts/validate-build-artifact.mjs', 'post-build artifact validation');
requireFile('.env.example', 'documented environment contract');

// --- Informational: secrets a human must configure before authorising deploy
notes.push(
  'Deploy credentials (configure in repository/environment secrets, never in code): ' +
    'FIREBASE_SERVICE_ACCOUNT_PROD, FIREBASE_PROJECT_ID_PROD, ' +
    'FIREBASE_SERVICE_ACCOUNT_STAGING, FIREBASE_PROJECT_ID_STAGING, ' +
    'SUPABASE_ACCESS_TOKEN, SUPABASE_DB_PASSWORD, SUPABASE_PROJECT_REF.',
);

for (const n of notes) console.log(`[deploy-readiness] ${n}`);

if (failures.length) {
  for (const f of failures) console.error(`[deploy-readiness] ERROR: ${f}`);
  console.error(`[deploy-readiness] ${failures.length} structural problem(s) found.`);
  process.exit(1);
}
console.log('[deploy-readiness] OK: deployment configuration is structurally present (no credentials required).');
