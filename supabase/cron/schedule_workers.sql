-- supabase/cron/schedule_workers.sql
--
-- Installs the single minute-level dispatcher for durable Supabase workers.
-- The worker owns its own event retries and idempotency; this cron job only
-- invokes it. Periodic workload cadence is controlled inside the worker.
--
-- Prerequisites:
--   1. Apply the Vault verifier migration before enabling this schedule.
--   2. Enable pg_cron, pg_net and supabase_vault.
--   3. Store a dedicated random secret (32+ chars) and the worker URL in Vault:
--        SELECT vault.create_secret('<RANDOM_SECRET_AT_LEAST_32_CHARS>', 'outbox_cron_secret');
--        SELECT vault.create_secret('https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/outbox-worker', 'outbox_worker_url');
--
-- The worker verifies the x-outbox-secret header against Vault through a
-- service-role-only RPC. No duplicate Edge Function secret is required.
-- This script refuses to schedule a job when Vault configuration is missing
-- or points to another endpoint. It never stores a service-role key.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- pg_net stores decrypted request headers in its transient request queue.
-- Keep the Vault-derived cron secret inaccessible to application roles while
-- requests are waiting to be sent. The cron job runs as postgres, which retains
-- owner privileges on the extension objects.
REVOKE ALL ON SCHEMA net FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA net FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA net FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA net FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_worker_url text;
  v_cron_secret text;
  v_existing_job_id bigint;
BEGIN
  SELECT decrypted_secret INTO v_worker_url
  FROM vault.decrypted_secrets
  WHERE name = 'outbox_worker_url'
  LIMIT 1;

  SELECT decrypted_secret INTO v_cron_secret
  FROM vault.decrypted_secrets
  WHERE name = 'outbox_cron_secret'
  LIMIT 1;

  IF v_worker_url IS NULL
     OR v_worker_url <> 'https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/outbox-worker' THEN
    RAISE EXCEPTION 'outbox_worker_url is missing or does not match the expected Arvdoul worker endpoint';
  END IF;

  IF v_cron_secret IS NULL OR char_length(v_cron_secret) < 32 THEN
    RAISE EXCEPTION 'outbox_cron_secret is missing or too short; configure a dedicated random secret of at least 32 characters';
  END IF;

  SELECT jobid INTO v_existing_job_id
  FROM cron.job
  WHERE jobname = 'arvdoul_outbox_worker_every_min'
  LIMIT 1;

  IF v_existing_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing_job_id);
  END IF;

  PERFORM cron.schedule(
    'arvdoul_outbox_worker_every_min',
    '* * * * *',
    $job$
      SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'outbox_worker_url' LIMIT 1),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-outbox-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'outbox_cron_secret' LIMIT 1)
        ),
        body := jsonb_build_object('trigger', 'pg_cron', 'scheduledAt', now())
      ) AS request_id;
    $job$
  );
END;
$$;

-- Verify scheduler registration:
-- SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'arvdoul_outbox_worker_every_min';
-- Verify execution history:
-- SELECT jobid, status, return_message, start_time, end_time
-- FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;
