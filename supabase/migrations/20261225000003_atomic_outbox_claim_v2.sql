-- Atomic outbox claims with a per-attempt fencing token.
-- The worker must complete/fail only the exact lease it claimed.
CREATE OR REPLACE FUNCTION public.arvdoul_claim_outbox_batch_v2(
  p_batch_size integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 600
)
RETURNS TABLE(
  id uuid,
  event_id text,
  aggregate_type text,
  aggregate_id text,
  event_type text,
  payload jsonb,
  attempts integer,
  max_attempts integer,
  lock_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_lease_seconds integer := GREATEST(60, LEAST(3600, COALESCE(p_lease_seconds, 600)));
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT o.id
    FROM public.cross_backend_outbox o
    WHERE (
      o.status IN ('pending', 'failed')
      AND COALESCE(o.next_retry_at, o.created_at) <= v_now
    ) OR (
      o.status = 'processing'
      AND (o.locked_until IS NULL OR o.locked_until <= v_now)
    )
    ORDER BY COALESCE(o.next_retry_at, o.created_at) ASC, o.created_at ASC
    LIMIT GREATEST(1, LEAST(100, COALESCE(p_batch_size, 25)))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.cross_backend_outbox o
  SET status = 'processing',
      locked_at = v_now,
      locked_until = v_now + make_interval(secs => v_lease_seconds),
      lock_token = gen_random_uuid(),
      last_attempt_at = v_now,
      updated_at = v_now
  FROM candidates c
  WHERE o.id = c.id
  RETURNING o.id, o.event_id, o.aggregate_type, o.aggregate_id,
    o.event_type, o.payload, o.attempts, o.max_attempts, o.lock_token;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_claim_outbox_batch_v2(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_claim_outbox_batch_v2(integer, integer) TO service_role;
