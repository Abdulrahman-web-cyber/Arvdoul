-- Recoverable, fenced leases for account lifecycle media cleanup.
ALTER TABLE public.account_lifecycle_jobs
  ADD COLUMN IF NOT EXISTS lock_token uuid,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 8,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz;

ALTER TABLE public.account_lifecycle_jobs
  DROP CONSTRAINT IF EXISTS account_lifecycle_jobs_attempts_check;
ALTER TABLE public.account_lifecycle_jobs
  ADD CONSTRAINT account_lifecycle_jobs_attempts_check
  CHECK (attempts >= 0 AND max_attempts BETWEEN 1 AND 20);

CREATE INDEX IF NOT EXISTS idx_account_lifecycle_jobs_recoverable
  ON public.account_lifecycle_jobs (status, locked_until, updated_at)
  WHERE job_type = 'delete' AND status IN ('queued', 'partial', 'in_progress');
