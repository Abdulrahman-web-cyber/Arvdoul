-- supabase/cron/schedule_workers.sql
--
-- Configures Supabase Cron (`pg_cron` + `pg_net` + `vault`) to invoke the
-- protected `outbox-worker` Edge Function every minute using a dedicated
-- `OUTBOX_CRON_SECRET` stored in Supabase Vault.
--
-- PREREQUISITES (run in Supabase SQL Editor on project pnwyyaqgmghlwkyxrgsu):
--   1. Deploy `outbox-worker` Edge Function and set `OUTBOX_CRON_SECRET` secret.
--   2. Enable `pg_cron` and `pg_net` extensions in Dashboard -> Database -> Extensions.
--   3. Store the exact same secret value in Vault (replace placeholder manually):
--        SELECT vault.create_secret('<YOUR_DEDICATED_RANDOM_SECRET>', 'outbox_cron_secret');
--        SELECT vault.create_secret('https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/outbox-worker', 'outbox_worker_url');
--
-- SECURITY:
--   - NEVER store SUPABASE_SERVICE_ROLE_KEY in `outbox_cron_secret`.
--   - NEVER commit real secret values into SQL files.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

DO $$
BEGIN
  PERFORM cron.unschedule('arvdoul_outbox_worker_every_min');
EXCEPTION
  WHEN OTHERS THEN
    NULL;
END;
$$;

SELECT cron.schedule(
  'arvdoul_outbox_worker_every_min',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'outbox_worker_url' LIMIT 1),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-outbox-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'outbox_cron_secret' LIMIT 1)
    ),
    body := jsonb_build_object('trigger', 'pg_cron', 'scheduledAt', now())
  ) AS request_id;
  $$
);

-- Verify schedule registration:
-- SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'arvdoul_outbox_worker_every_min';
-- Verify execution history:
-- SELECT jobid, status, return_message, start_time, end_time FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;
