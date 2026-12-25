-- Durable worker lease metadata.
-- Prevents an expired worker from acknowledging or overwriting a job reclaimed
-- by another worker. Side-effect handlers must still remain idempotent.
ALTER TABLE public.cross_backend_outbox
  ADD COLUMN IF NOT EXISTS lock_token uuid,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz;

-- Upgrade in-flight rows created before lease tokens existed. They remain
-- recoverable by the existing stale-lock sweep.
UPDATE public.cross_backend_outbox
SET locked_until = locked_at + interval '10 minutes'
WHERE status = 'processing'
  AND locked_at IS NOT NULL
  AND locked_until IS NULL;

CREATE INDEX IF NOT EXISTS idx_cross_backend_outbox_due
  ON public.cross_backend_outbox (next_retry_at, created_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_cross_backend_outbox_expired_lease
  ON public.cross_backend_outbox (locked_until)
  WHERE status = 'processing';

COMMENT ON COLUMN public.cross_backend_outbox.lock_token IS
  'Per-claim fencing token; only the worker holding this token may complete or fail the event.';
COMMENT ON COLUMN public.cross_backend_outbox.locked_until IS
  'Lease expiration timestamp used by stale-worker recovery.';
COMMENT ON COLUMN public.cross_backend_outbox.last_attempt_at IS
  'Timestamp of the most recent successful processing claim.';
