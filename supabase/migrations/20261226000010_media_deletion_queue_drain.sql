-- Hourly durable drain for Firestore account media deletion tasks backed by Supabase Storage.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('media_deletion_queue_drain', '0 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
