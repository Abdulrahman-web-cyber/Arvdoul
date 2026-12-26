-- Spark-safe replacements for the legacy comment retention and rate-limit
-- shard cleanup schedules. These jobs remain disabled until the later,
-- explicitly authorized production scheduler cutover.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('comment_data_retention', '0 3 * * *', 'outbox-worker', true),
  ('rate_limit_shard_prune', '0 */12 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
