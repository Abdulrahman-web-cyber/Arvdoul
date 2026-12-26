-- Daily bounded cleanup of ended calls and their signaling subcollections.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('call_history_cleanup', '0 6 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
