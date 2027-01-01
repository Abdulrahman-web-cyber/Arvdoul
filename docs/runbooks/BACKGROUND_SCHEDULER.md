# Runbook — Assign an owner to background jobs (scheduler)

> Status: **code owner selected, activation BLOCKED on operator secrets**.
> The repository's designated owner is the GitHub Actions adapter
> (`outbox-scheduler.yml`). It is not "active" until `SUPABASE_URL` and
> `OUTBOX_CRON_SECRET` exist and one successful run is recorded. Do not use pg_cron
> at the same time; readiness fails if both are configured.

## The problem (evidence)

- `supabase/functions/outbox-worker/index.ts` is a **request-driven** endpoint. It
  drains the durable outbox (queued push/FCM), expires stale calls and prunes rate
  limit shards when it receives `POST` with the `x-outbox-secret` header.
- Nothing invokes it on a clock. `supabase/migrations/` contains **no** `pg_cron`,
  `cron.schedule` or `pg_net` usage (`node scripts/generate-engineering-registers.mjs`
  reports `pg_cron=false`).
- The legacy `functions/` tree contains 50 `.schedule(...)` jobs and 29
  document-trigger jobs, but CI deploys **only** Supabase functions, so those jobs
  do not execute. See `docs/engineering/BACKGROUND_JOB_OWNERSHIP.md`.

Net: queued push delivery, call expiry and rate-limit cleanup have **no owner**.

## Fix (apply with authorisation)

`pg_cron` runs inside Postgres; `pg_net` makes the outbound HTTPS call. The worker
verifies the secret against the `arvdoul_verify_outbox_cron_secret` RPC using the
same value stored in Supabase Vault.

```sql
-- Run once, with authorisation, against the target project (NOT a migration file,
-- so it is never auto-applied by `supabase db push`).
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- Store the shared secret in Vault (re-use the value the worker checks).
-- select vault.create_secret('<rotated-random-value>', 'outbox_cron_secret');

select cron.schedule(
  'arvdoul-outbox-worker',
  '* * * * *',   -- every minute
  $$
  select net.http_post(
    url     := 'https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/outbox-worker',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-outbox-secret', (select decrypted_secret
                          from vault.decrypted_secrets
                          where name = 'outbox_cron_secret' limit 1)
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);
```

Rotate `outbox_cron_secret` in Vault and on the worker together; never commit the
value.

## Verification (do not claim success without this)

```sql
select jobid, schedule, jobname, active from cron.job where jobname = 'arvdoul-outbox-worker';
select status, return_message, start_time from cron.job_run_details
order by start_time desc limit 5;
-- and, in the app schema, the worker's own run log:
-- select * from worker_runs order by started_at desc limit 5;
```

Pass criteria: `cron.job.active = true`; `cron.job_run_details.status = 'succeeded'`
for the last several minutes; `worker_runs` rows advance and `outbox` rows drain.

## Rollback

```sql
select cron.unschedule('arvdoul-outbox-worker');
```

## Still unowned after this runbook

`pg_cron` only calls the worker. The 50 legacy `.schedule(...)` jobs and 29 document
triggers (counter aggregation, search indexing, scheduled posts, retention,
progression) remain unowned unless they are either (a) re-implemented as outbox
consumers the worker drains, or (b) shipped with an authorised Cloud Functions deploy
on Blaze. Do not mark those jobs "working" until one of those paths is verified.

## Approved execution owner: GitHub Actions cron adapter (free, no Firebase Functions)

Since Firebase Spark cannot deploy Cloud Functions and no paid scheduler is
authorised, `.github/workflows/outbox-scheduler.yml` is the execution owner. It
runs every 5 minutes (and on manual dispatch) and POSTs to the authenticated,
idempotent `outbox-worker`.

- Auth: header `x-outbox-secret`, verified in Supabase Vault via
  `arvdoul_verify_outbox_cron_secret` (no duplicate env secret).
- Overlap: workflow `concurrency` + `scheduled_jobs.lock_token/locked_until`
  lease (claim/complete) prevents double execution.
- Retries: `curl --retry 3`; non-2xx fails the job.
- Observability: GitHub run history + step summary, and the worker writes
  `scheduled_jobs.last_status/last_summary/last_error`.
- Required secrets (operator, not in repo): `SUPABASE_URL`,
  `OUTBOX_CRON_SECRET`. Until set, the job warns and background jobs do NOT run
  (the readiness report stays BLOCKED on `scheduler-active`).
- Caveat: GitHub disables scheduled workflows after ~60 days of repo
  inactivity; a heartbeat commit or manual dispatch keeps it active.
- Swap path: replace this adapter with Supabase `pg_cron` later without touching
  the worker (same authenticated endpoint), if a plan that supports it is
  authorised.
