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

-- Call expiration is scheduled as a durable delayed call.expire outbox event
-- when a call is initiated. A second polling schedule would duplicate ownership.
UPDATE public.scheduled_jobs
SET enabled = false,
    last_status = 'skipped',
    last_summary = jsonb_build_object(
      'reason', 'Call expiry is driven by delayed call.expire outbox events at call initiation.'
    ),
    updated_at = now()
WHERE job_name = 'stale_call_expiration';
