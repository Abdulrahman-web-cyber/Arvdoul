-- Five-minute repair and mirror of post engagement counter shards.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('post_counter_aggregation', '*/5 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
