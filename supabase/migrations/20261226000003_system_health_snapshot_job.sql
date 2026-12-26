-- Spark-safe five-minute operational health snapshot.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('system_health_snapshot', '*/5 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
