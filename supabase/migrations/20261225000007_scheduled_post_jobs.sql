-- Move scheduled post publication and post expiry off Firebase Functions.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('scheduled_post_publisher', '*/5 * * * *', 'outbox-worker', true),
  ('expired_post_archiver', '*/5 * * * *', 'outbox-worker', true),
  ('scheduled_post_notification_dispatch', '* * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = true;
