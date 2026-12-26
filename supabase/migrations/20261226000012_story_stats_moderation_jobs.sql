-- Vibe story stats and stuck moderation recovery schedules.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('story_stats_aggregation', '0 */30 * * *', 'outbox-worker', true),
  ('story_moderation_recovery', '*/15 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
