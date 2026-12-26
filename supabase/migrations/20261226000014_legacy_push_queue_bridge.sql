-- Five-minute bridge of legacy Firestore push_queue rows into the Supabase FCM queue.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('legacy_push_queue_bridge', '*/5 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
