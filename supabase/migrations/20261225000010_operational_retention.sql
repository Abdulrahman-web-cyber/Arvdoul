-- Move daily operational Firestore retention off Firebase Functions.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('operational_retention', '0 2 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = true;
