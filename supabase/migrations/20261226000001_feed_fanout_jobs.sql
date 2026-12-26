-- Spark-safe feed fan-out task execution through the Supabase outbox worker.
-- The Firebase onCreate trigger remains compatible during the eventual cutover:
-- both paths claim fanout_tasks with Firestore updateTime CAS + processingToken.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('feed_fanout_dispatch', '* * * * *', 'outbox-worker', true),
  ('feed_fanout_recovery', '*/5 * * * *', 'outbox-worker', true),
  ('feed_fanout_cleanup', '*/15 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
