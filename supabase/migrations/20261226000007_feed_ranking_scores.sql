-- Fifteen-minute stable-cursor refresh of public feed ranking scores.
-- Trending and personalization scores are computed together to avoid the two
-- legacy schedules racing over one shared score cursor.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('feed_ranking_scores', '*/15 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
