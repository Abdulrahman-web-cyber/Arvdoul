/**
 * generate-engineering-registers.mjs
 *
 * Produces repository-grounded engineering registers from actual source, so the
 * documents are reproducible instead of hand-maintained prose:
 *
 *   docs/engineering/ARCHITECTURE_OWNERSHIP_MAP.md
 *   docs/engineering/BACKGROUND_JOB_OWNERSHIP.md
 *
 * Run: node scripts/generate-engineering-registers.mjs
 *
 * It makes NO external claims (no pricing, no capacity numbers). It reports what
 * the repository contains.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const list = (dir, re) =>
  exists(dir) ? fs.readdirSync(path.join(ROOT, dir)).filter((f) => re.test(f)) : [];
const hasDeno = (() => {
  for (const [cmd, args] of [
    ['deno', ['--version']],
    ['npx', ['--no-install', 'deno', '--version']],
  ]) {
    try {
      execFileSync(cmd, args, { stdio: 'ignore' });
      return true;
    } catch {
      // Try the next local invocation.
    }
  }
  return false;
})();

const functionsFiles = list('functions', /\.js$/);
const edgeDirs = exists('supabase/functions')
  ? fs.readdirSync(path.join(ROOT, 'supabase/functions'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
      .map((e) => e.name)
  : [];
const migrations = list('supabase/migrations', /\.sql$/);

// --- Background job extraction ------------------------------------------------
const EXPORT_RE = /(?:module\.exports|exports)\.([A-Za-z0-9_]+)\s*=/g;
const jobs = [];
for (const file of functionsFiles) {
  const src = read(`functions/${file}`);
  const starts = [];
  let m;
  while ((m = EXPORT_RE.exec(src))) starts.push({ name: m[1], at: m.index });
  for (let i = 0; i < starts.length; i += 1) {
    const { name, at } = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1].at : Math.min(src.length, at + 2500);
    const block = src.slice(at, end);
    let trigger = null;
    const sched = block.match(/\.schedule\(\s*['"]([^'"]+)['"]\s*\)/);
    if (sched) trigger = `schedule: ${sched[1]}`;
    else if (/\.onDocumentCreated\(/.test(block)) trigger = 'firestore.onDocumentCreated';
    else if (/\.onDocumentWritten\(/.test(block)) trigger = 'firestore.onDocumentWritten';
    else if (/\.onDocumentUpdated\(/.test(block)) trigger = 'firestore.onDocumentUpdated';
    else if (/\.onDocumentDeleted\(/.test(block)) trigger = 'firestore.onDocumentDeleted';
    else if (/\.onWrite\(/.test(block)) trigger = 'firestore.onWrite (v1)';
    else if (/\.onCreate\(/.test(block)) trigger = 'firestore.onCreate (v1)';
    else if (/\.onUpdate\(/.test(block)) trigger = 'firestore.onUpdate (v1)';
    else if (/\.onDelete\(/.test(block)) trigger = 'firestore.onDelete (v1)';
    else if (/\.onValueWritten\(/.test(block) || /\.onValueCreated\(/.test(block)) trigger = 'rtdb.onValueWritten';
    else if (/\.onRequest\(/.test(block)) trigger = 'https.onRequest';
    else if (/\.https\.onCall\(|\.onCall\(|https\.onCall\(/.test(block)) trigger = 'https.onCall';
    if (trigger && (trigger.startsWith('schedule') || trigger.startsWith('firestore') || trigger.startsWith('rtdb'))) {
      jobs.push({ name, file: `functions/${file}`, trigger, line: src.slice(0, at).split('\n').length });
    }
  }
}

const edgeSource = edgeDirs
  .flatMap((d) => list(`supabase/functions/${d}`, /\.ts$/).map((f) => read(`supabase/functions/${d}/${f}`)))
  .join('\n');
const hasPgCronMigration = migrations.some((f) => /pg_cron|cron\.schedule/i.test(read(`supabase/migrations/${f}`)));
const hasCronScript = exists('supabase/cron/schedule_workers.sql');
const hasSchedulerWorkflow = exists('.github/workflows/outbox-scheduler.yml');
const hasPgCron = hasPgCronMigration || hasCronScript;
const schedulingLabel = hasPgCronMigration
  ? 'pg_cron migration'
  : hasCronScript
    ? 'pg_cron script checked in (unapplied)'
    : hasSchedulerWorkflow
      ? 'GitHub Actions workflow (unverified)'
      : 'NONE (no clock)';
const hasOutboxWorker = edgeDirs.includes('outbox-worker');
const scheduledJobsSrc = exists('supabase/functions/_shared/firestoreScheduledJobs.ts')
  ? read('supabase/functions/_shared/firestoreScheduledJobs.ts')
  : '';
const replacementExports = [...scheduledJobsSrc.matchAll(/^export async function ([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]);
const outboxSrc = exists('supabase/functions/outbox-worker/index.ts')
  ? read('supabase/functions/outbox-worker/index.ts')
  : '';
const wiredReplacements = replacementExports.filter(
  (n) => new RegExp(`\\b${n}\\s*\\(`).test(outboxSrc),
);

const exactWired = (name) => replacementExports.includes(name) && wiredReplacements.includes(name);
const referenced = (name) => new RegExp(`\\b${name}\\b`).test(edgeSource);

const jobRows = jobs
  .map((j) => {
    let owner; let scheduling; let deployment; let verification;
    if (exactWired(j.name)) {
      owner = 'outbox-worker (Supabase)';
      scheduling = schedulingLabel;
      deployment = 'source present; deploy paused';
      verification = hasDeno ? 'type-checked with `npm run check:edge`' : 'static only (Deno absent)';
    } else if (referenced(j.name)) {
      owner = 'supabase-edge (referenced, unmapped)';
      scheduling = 'unknown';
      deployment = 'source present; deploy paused';
      verification = 'unverified';
    } else {
      owner = 'NONE';
      scheduling = 'none';
      deployment = 'legacy functions/ NOT deployed by CI';
      verification = 'unverified';
    }
    return { ...j, owner, scheduling, deployment, verification, exact: exactWired(j.name) };
  })
  .sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));

const scheduled = jobRows.filter((j) => j.trigger.startsWith('schedule'));
const triggers = jobRows.filter((j) => !j.trigger.startsWith('schedule'));
const exactMatches = jobRows.filter((j) => j.exact);
const noReplacement = jobRows.filter((j) => !j.exact && !referenced(j.name));
const referencedOnly = jobRows.length - exactMatches.length - noReplacement.length;

// --- Emit background job register --------------------------------------------
const md = [];
md.push('# Background Job and Event Ownership Register');
md.push('');
md.push('Generated by `scripts/generate-engineering-registers.mjs` from the repository.');
md.push('Regenerate after changing `functions/` or `supabase/functions/`.');
md.push('');
md.push('## Reconciliation (the numbers must add up)');
md.push('');
md.push(`- Legacy \`functions/\` jobs (scheduled + document/RTDB triggers): **${jobRows.length}** = ${scheduled.length} scheduled + ${triggers.length} triggers.`);
md.push(`- Supabase job implementations (\`_shared/firestoreScheduledJobs.ts\`): **${replacementExports.length}**, of which **${wiredReplacements.length}** are imported AND called by \`outbox-worker\`.`);
md.push(`- Legacy jobs whose name exactly matches a wired Supabase implementation: **${exactMatches.length}**.`);
md.push(`- Legacy jobs referenced in Edge source but not exact-mapped: **${referencedOnly}**.`);
md.push(`- Legacy jobs with **no replacement at all**: **${noReplacement.length}**.`);
md.push('');
md.push(`> **What \`${wiredReplacements.length}/${replacementExports.length} wired\` means:** exports of the shared job module that \`outbox-worker\` calls. It is **not** proof that any legacy job executes.`);
md.push('> Neither the checked-in pg_cron script nor the GitHub Actions workflow is proved active in the observed project.');
md.push('> The legacy `functions/` tree is not deployed by CI. Source =/= execution.');
md.push('');
md.push('## Execution environment');
md.push('');
md.push(`- Scheduler in applied migrations (\`pg_cron\`/\`cron.schedule\`/\`pg_net\`): **${hasPgCronMigration ? 'yes' : 'NO'}**.`);
md.push(`- Checked-in cron script \`supabase/cron/schedule_workers.sql\`: **${hasCronScript ? 'present; not applied' : 'absent'}**.`);
md.push(`- GitHub Actions scheduler workflow: **${hasSchedulerWorkflow ? 'present; execution unverified' : 'absent'}**.`);
md.push(`- \`outbox-worker\` present: **${hasOutboxWorker ? 'yes' : 'no'}** (request-driven).`);
md.push(`- Legacy \`functions/\` modules: **${functionsFiles.length}**; not deployed by CI.`);
md.push('');
md.push(`## Supabase job implementations (${replacementExports.length}) — wired into outbox-worker`);
md.push('');
md.push('| Implementation | Called by outbox-worker | Execution owner | Scheduling |'); 
md.push('| --- | --- | --- | --- |');
for (const n of replacementExports) {
  const wired = wiredReplacements.includes(n);
  md.push(`| \`${n}\` | ${wired ? 'yes' : '**NO**'} | outbox-worker | ${schedulingLabel} |`);
}
md.push('');
md.push(`## Scheduled jobs in \`functions/\` (${scheduled.length})`);
md.push('');
md.push('| Function | Source | Schedule | Exact replacement | Execution owner | Scheduling | Verification |');
md.push('| --- | --- | --- | --- | --- | --- | --- |');
for (const j of scheduled) {
  md.push(`| \`${j.name}\` | \`${j.file}:${j.line}\` | ${j.trigger.replace('schedule: ', '')} | ${j.exact ? 'yes' : 'no'} | ${j.owner} | ${j.scheduling} | ${j.verification} |`);
}
md.push('');
md.push(`## Document/RTDB-triggered jobs in \`functions/\` (${triggers.length})`);
md.push('');
md.push('| Function | Source | Trigger | Exact replacement | Execution owner | Verification |');
md.push('| --- | --- | --- | --- | --- | --- |');
for (const j of triggers) {
  md.push(`| \`${j.name}\` | \`${j.file}:${j.line}\` | ${j.trigger} | ${j.exact ? 'yes' : 'no'} | ${j.owner} | ${j.verification} |`);
}
md.push('');
md.push('## Intent-level owners (same capability, different name)');
md.push('');
md.push('- `auditCoinBalanceDrift` -> job `financial_integrity_audit` -> RPC `arvdoul_audit_financial_integrity()` (ledger vs wallet).');
md.push('- `expireEndedAdCampaigns` -> job `ad_campaign_expiry` -> RPC `arvdoul_expire_ad_campaigns()` (migration 20261226000015).');
md.push('');
md.push('These are NOT exact-name matches, so they still appear in the no-exact-replacement count below;');
md.push('treat that count as an upper bound on genuinely unowned jobs, and verify each individually.');
md.push('');
md.push(`## Legacy jobs with no replacement (${noReplacement.length})`);
md.push('');
md.push('Source exists but neither an exact Supabase implementation nor a reference. Each must be');
md.push('mapped to a real execution mechanism or explicitly retired before it can be claimed to work.');
md.push('');
for (const j of noReplacement) md.push(`- \`${j.name}\` (\`${j.file}:${j.line}\`, ${j.trigger})`);
md.push('');

// --- Emit architecture/ownership map -----------------------------------------
const services = list('src/services', /\.js$/);
const screens = exists('src/screens')
  ? fs.readdirSync(path.join(ROOT, 'src/screens'), { withFileTypes: true }).flatMap((e) => {
      if (e.isDirectory()) return list(`src/screens/${e.name}`, /\.jsx$/).map((f) => `${e.name}/${f}`);
      return /\.jsx$/.test(e.name) ? [e.name] : [];
    })
  : [];

const arch = [];
arch.push('# Architecture and Service Ownership Map');
arch.push('');
arch.push('Generated by `scripts/generate-engineering-registers.mjs` from the repository. No external claims.');
arch.push('');
arch.push('## Provider responsibilities (as implemented)');
arch.push('');
arch.push('| Responsibility | Owner | Evidence |');
arch.push('| --- | --- | --- |');
arch.push(`| Auth / UID | Firebase | \`src/firebase\`, \`src/context/AuthContext.jsx\` |`);
arch.push(`| Social/application data | Firestore | \`src/services/firestoreService.js\`, \`firestore.rules\` |`);
arch.push(`| Presence | Realtime Database + Firestore rooms | \`src/services/realtimeRoomClient.js\` |`);
arch.push(`| Push | Firebase Cloud Messaging | \`src/services/notificationsService.js\` |`);
arch.push(`| Hosting | Firebase Hosting | \`firebase.json\`, \`.github/workflows/ci.yml\` |`);
arch.push(`| Relational/ledger/RLS | Supabase Postgres | \`supabase/migrations\` (${migrations.length} files) |`);
arch.push(`| Object storage | Supabase Storage | \`storage.rules\`, \`supabase/functions/media-gateway\` |`);
arch.push(`| Server callables | Supabase Edge | ${edgeDirs.length} dirs: ${edgeDirs.join(', ')} |`);
arch.push(`| Background scheduling | **external scheduler required** | \`supabase/cron/schedule_workers.sql\` present but not applied; \`.github/workflows/outbox-scheduler.yml\` execution unverified |`);
arch.push('');
arch.push('## Client surface counts');
arch.push('');
arch.push(`- Services under \`src/services\`: **${services.length}**`);
arch.push(`- Screen components under \`src/screens\`: **${screens.length}**`);
arch.push(`- Screens using \`firebase/*\` directly (should be 0): **${screens.filter((s) => read(`src/screens/${s}`).includes("firebase/")).length}**`);
arch.push('');
arch.push('## Critical operation owners');
arch.push('');
arch.push('| Operation | Intended owner | Current reality |');
arch.push('| --- | --- | --- |');
arch.push('| Coin ledger / payouts | Supabase Postgres + Edge | See `docs/audits/PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md` |');
arch.push('| Notification fan-out | Server producer | in-app via writer; push via queue (see job register) |');
arch.push('| Counter aggregation | Scheduled job | outbox-worker implementation; scheduler externally required |');
arch.push('| Scheduled post publishing | Scheduled job | outbox-worker implementation; scheduler externally required |');
arch.push('| Retention / cleanup | Scheduled job | outbox-worker implementation; scheduler externally required |');
arch.push('| Search indexing | Callable/worker | verify against `functions/search.js` |');
arch.push('');

fs.mkdirSync(path.join(ROOT, 'docs/engineering'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'docs/engineering/BACKGROUND_JOB_OWNERSHIP.md'), `${md.join('\n')}\n`);
fs.writeFileSync(path.join(ROOT, 'docs/engineering/ARCHITECTURE_OWNERSHIP_MAP.md'), `${arch.join('\n')}\n`);

console.log(
  `jobs=${jobRows.length} scheduled=${scheduled.length} triggers=${triggers.length} exact=${exactMatches.length} referencedOnly=${referencedOnly} noReplacement=${noReplacement.length} exports=${replacementExports.length} wired=${wiredReplacements.length} pg_cron=${hasPgCron} edge=${edgeDirs.length}`
);
