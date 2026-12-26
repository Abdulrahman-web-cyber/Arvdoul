-- Make scheduled_jobs executable coordination state, not passive metadata.
ALTER TABLE public.scheduled_jobs
  ADD COLUMN IF NOT EXISTS lock_token uuid,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
  ON public.scheduled_jobs (next_run_at)
  WHERE enabled = true;

INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('creator_earnings_release', '*/10 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = true;

-- Call initiation enqueues the delayed event; this bounded reconciliation job
-- repairs a missed enqueue after the Firestore call document was created.
INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('stale_call_expiration', '* * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO UPDATE
SET schedule_expr = EXCLUDED.schedule_expr,
    target_function = EXCLUDED.target_function,
    enabled = true,
    updated_at = now();
