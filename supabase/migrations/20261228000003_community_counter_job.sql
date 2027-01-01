-- Community post/event counters were maintained by legacy Firestore triggers
-- that cannot deploy on Spark. The scheduled reconciliation owns them now.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('community_counter_reconciliation', '0 */6 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = EXCLUDED.enabled;
