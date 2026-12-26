-- Move live-room transport cleanup and stale stream expiration to Supabase.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('live_room_transport_sweep', '*/5 * * * *', 'outbox-worker', true),
  ('live_stream_expiration', '*/10 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = true;
