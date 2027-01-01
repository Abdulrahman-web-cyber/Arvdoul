// scripts/verify-supabase-backend.mjs
//
// Live read-only verification script for Arvdoul's Supabase backend.
// Never prints secret values. Never mutates production data.

import fs from 'node:fs';
import path from 'node:path';

function loadEnv() {
  const env = { ...process.env };
  for (const file of ['.env', '.env.local']) {
    const full = path.resolve(process.cwd(), file);
    if (!fs.existsSync(full)) continue;
    for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !env[m[1]]) {
        env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
  return env;
}

const EXPECTED_TABLES = [
  'media_assets',
  'cross_backend_outbox',
  'cross_backend_inbox',
  'notification_dispatch_queue',
  'push_device_tokens',
  'account_lifecycle_jobs',
  'api_rate_limits',
  'worker_runs',
  'scheduled_jobs',
  'wallet_balances',
  'financial_ledger',
  'payment_events',
  'ad_accounts',
  'ad_campaigns',
  'ad_delivery_events',
  'ad_billing_ledger',
];

const EXPECTED_RPCS = [
  '/rpc/arvdoul_check_rate_limit',
  '/rpc/arvdoul_claim_outbox_batch',
  '/rpc/arvdoul_claim_outbox_batch_v2',
  '/rpc/arvdoul_claim_notification_batch',
  '/rpc/arvdoul_verify_outbox_cron_secret',
  '/rpc/arvdoul_outbox_cron_secret_configured',
  '/rpc/arvdoul_apply_ledger_entry',
];

const EDGE_FUNCTIONS = [
  { name: 'media-gateway', healthPath: '/health', expectUnauthReject: { path: '/upload-url', method: 'POST' } },
  { name: 'media-lifecycle', healthPath: null, expectUnauthReject: { path: '', method: 'POST' } },
  { name: 'outbox-worker', healthPath: null, expectUnauthReject: { path: '', method: 'POST' } },
  { name: 'notify-gateway', healthPath: '/health', expectUnauthReject: { path: '/rpc/getUserNotifications', method: 'POST' } },
  { name: 'social-gateway', healthPath: '/health', expectUnauthReject: { path: '/rpc/getAdminStatus', method: 'POST' } },
  { name: 'commerce-gateway', healthPath: '/health', expectUnauthReject: { path: '/rpc/getCreatorCashBalance', method: 'POST' } },
  { name: 'community-events-gateway', healthPath: '/health', expectUnauthReject: { path: '/rpc/getUserEventRegistrations', method: 'POST' } },
];

async function main() {
  const env = loadEnv();
  const supabaseUrl = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const secretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl) {
    console.error('MISSING SUPABASE_URL');
    process.exit(1);
  }

  console.log(`Target Supabase: ${supabaseUrl}`);
  const failures = [];
  const summary = { tablesPresent: [], tablesMissing: [], rpcsPresent: [], rpcsMissing: [], buckets: 0, functions: {} };

  if (secretKey) {
    const schemaRes = await fetch(`${supabaseUrl}/rest/v1/`, {
      headers: { apikey: secretKey, Authorization: `Bearer ${secretKey}` },
    });
    if (schemaRes.ok) {
      const spec = await schemaRes.json();
      const defs = Object.keys(spec.definitions || {});
      const rpcs = Object.keys(spec.paths || {}).filter((p) => p.startsWith('/rpc/'));
      summary.tablesPresent = EXPECTED_TABLES.filter((t) => defs.includes(t));
      summary.tablesMissing = EXPECTED_TABLES.filter((t) => !defs.includes(t));
      summary.rpcsPresent = EXPECTED_RPCS.filter((r) => rpcs.includes(r));
      summary.rpcsMissing = EXPECTED_RPCS.filter((r) => !rpcs.includes(r));
      console.log(`Tables present: ${summary.tablesPresent.length}/${EXPECTED_TABLES.length}`);
      if (summary.tablesMissing.length) {
        console.log('Tables missing (migration pending):', summary.tablesMissing.join(', '));
        failures.push(`Missing tables: ${summary.tablesMissing.join(', ')}`);
      }
      console.log(`RPCs present: ${summary.rpcsPresent.length}/${EXPECTED_RPCS.length}`);
      if (summary.rpcsMissing.length) {
        console.log('RPCs missing (migration pending):', summary.rpcsMissing.join(', '));
        failures.push(`Missing RPCs: ${summary.rpcsMissing.join(', ')}`);
      }
    } else {
      console.log(`Schema probe status: ${schemaRes.status}`);
    }

    // Scheduler liveness: a configured scheduler is not "active" until the
    // worker has recorded a recent run. Report a stale/missing heartbeat as a
    // failure instead of inferring it from configuration.
    try {
      const runsRes = await fetch(`${supabaseUrl}/rest/v1/worker_runs?select=started_at,status&worker_name=eq.outbox-worker&order=started_at.desc&limit=1`, {
        headers: { apikey: secretKey, Authorization: `Bearer ${secretKey}` },
      });
      if (runsRes.ok) {
        const rows = await runsRes.json();
        const lastStarted = rows?.[0]?.started_at ? Date.parse(rows[0].started_at) : 0;
        const ageMs = lastStarted ? Date.now() - lastStarted : Infinity;
        summary.scheduler = { lastRunAt: rows?.[0]?.started_at || null, ageMinutes: Number.isFinite(ageMs) ? Math.round(ageMs / 60000) : null };
        if (!lastStarted) failures.push('Background scheduler has never recorded an outbox-worker run (scheduler inactive).');
        else if (ageMs > 15 * 60 * 1000) failures.push(`Background scheduler heartbeat is stale (${Math.round(ageMs / 60000)} minutes).`);
      } else {
        console.log(`Scheduler heartbeat probe status: ${runsRes.status}`);
      }
    } catch (err) {
      console.log(`Scheduler heartbeat probe failed: ${err.message}`);
    }

    const bucketRes = await fetch(`${supabaseUrl}/storage/v1/bucket`, {
      headers: { apikey: secretKey, Authorization: `Bearer ${secretKey}` },
    });
    if (bucketRes.ok) {
      const buckets = await bucketRes.json();
      summary.buckets = buckets.length;
      const pub = buckets.filter((b) => b.public).length;
      const priv = buckets.length - pub;
      console.log(`Storage buckets: ${buckets.length} (${pub} public, ${priv} private)`);
      if (buckets.length !== 22) failures.push(`Expected 22 Storage buckets; found ${buckets.length}`);
    }
  } else {
    console.log('SUPABASE_SECRET_KEY not set — skipping schema/bucket probes.');
  }

  for (const fn of EDGE_FUNCTIONS) {
    const base = `${supabaseUrl}/functions/v1/${fn.name}`;
    const optRes = await fetch(base, { method: 'OPTIONS' }).catch(() => null);
    let healthStatus = null;
    if (fn.healthPath) {
      const hRes = await fetch(`${base}${fn.healthPath}`).catch(() => null);
      healthStatus = hRes ? hRes.status : 0;
    }
    const authRes = await fetch(`${base}${fn.expectUnauthReject.path}`, {
      method: fn.expectUnauthReject.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).catch(() => null);
    const optionsStatus = optRes?.status ?? 0;
    const unauthStatus = authRes?.status ?? 0;
    summary.functions[fn.name] = {
      options: optionsStatus,
      health: healthStatus,
      unauthStatus,
    };
    if (![200, 204].includes(optionsStatus)) failures.push(`${fn.name}: OPTIONS returned ${optionsStatus}`);
    if (fn.healthPath && healthStatus !== 200) failures.push(`${fn.name}: health returned ${healthStatus}`);
    if (![401, 403, 404, 503].includes(unauthStatus)) failures.push(`${fn.name}: unauthenticated request was not rejected (${unauthStatus})`);
    console.log(
      `EdgeFn ${fn.name}: OPTIONS=${optRes?.status ?? 0} HEALTH=${healthStatus ?? 'n/a'} UNAUTH=${authRes?.status ?? 0}`,
    );
  }

  if (failures.length) {
    console.error(`Supabase backend verification failed (${failures.length}):`);
    for (const failure of failures) console.error(` - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log('Supabase backend verification passed for all available probes.');
  }
}

main().catch((err) => {
  console.error('Verification failed:', err.message);
  process.exit(1);
});
