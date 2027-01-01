-- Scheduled message dispatch and stuck-claim recovery.
-- The legacy Firebase pubsub jobs could not deploy on Spark; these rows are
-- claimed by the authenticated outbox-worker on the GitHub cron tick.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('scheduled_message_dispatch', '* * * * *', 'outbox-worker', true),
  ('scheduled_message_recovery', '*/15 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = EXCLUDED.enabled;
