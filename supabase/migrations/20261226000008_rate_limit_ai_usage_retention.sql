-- Daily bounded cleanup for flat rate-limit parents and expired AI quota rows.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('rate_limit_parent_cleanup', '0 2 * * *', 'outbox-worker', true),
  ('ai_usage_retention', '0 5 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
