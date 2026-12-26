-- Hourly repair of the denormalized mutual-friend count projection.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('user_friend_count_reconciliation', '0 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
