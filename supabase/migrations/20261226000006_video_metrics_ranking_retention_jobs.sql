-- Spark-safe video metrics, ranking, and share-event retention schedules.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('video_metrics_aggregation', '*/5 * * * *', 'outbox-worker', true),
  ('video_ranking_scores', '*/15 * * * *', 'outbox-worker', true),
  ('video_share_event_retention', '0 4 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
