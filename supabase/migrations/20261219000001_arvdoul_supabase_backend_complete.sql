-- supabase/migrations/20261219000001_arvdoul_supabase_backend_complete.sql
--
-- Additive, idempotent migration completing Arvdoul's Supabase backend
-- coordination, rate limiting, worker observability, atomic double-entry
-- financial ledger, payment webhook idempotency, and internal advertising
-- campaign/billing tables (strictly distinct from Google AdSense).
--
-- Preserves 20261217000001_arvdoul_dual_backend_core.sql and
-- 20261218000001_grant_service_role_table_privileges.sql untouched.
--
-- Rollback strategy (manual, ONLY if empty/unwanted):
--   Drop newly added functions/tables in reverse dependency order inside a
--   transaction AFTER exporting any financial_ledger/payment_events rows.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Atomic sliding-window API rate limits
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  rate_key text PRIMARY KEY CHECK (char_length(rate_key) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL DEFAULT now(),
  hit_count integer NOT NULL DEFAULT 1 CHECK (hit_count >= 0),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_expires_at
  ON public.api_rate_limits (expires_at);

CREATE OR REPLACE FUNCTION public.arvdoul_check_rate_limit(
  p_key text,
  p_max integer,
  p_window_seconds integer
)
RETURNS TABLE(allowed boolean, current_count integer, reset_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_window interval := make_interval(secs => GREATEST(1, p_window_seconds));
  v_row public.api_rate_limits%ROWTYPE;
BEGIN
  INSERT INTO public.api_rate_limits (rate_key, window_start, hit_count, expires_at, updated_at)
  VALUES (p_key, v_now, 1, v_now + v_window, v_now)
  ON CONFLICT (rate_key) DO UPDATE
    SET hit_count = CASE
          WHEN public.api_rate_limits.expires_at <= v_now THEN 1
          ELSE public.api_rate_limits.hit_count + 1
        END,
        window_start = CASE
          WHEN public.api_rate_limits.expires_at <= v_now THEN v_now
          ELSE public.api_rate_limits.window_start
        END,
        expires_at = CASE
          WHEN public.api_rate_limits.expires_at <= v_now THEN v_now + v_window
          ELSE public.api_rate_limits.expires_at
        END,
        updated_at = v_now
  RETURNING * INTO v_row;

  RETURN QUERY SELECT (v_row.hit_count <= GREATEST(1, p_max)), v_row.hit_count, v_row.expires_at;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Operational worker runs & scheduled jobs registry
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.worker_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_name text NOT NULL CHECK (char_length(worker_name) BETWEEN 1 AND 80),
  status text NOT NULL CHECK (status IN ('ok', 'partial', 'failed', 'skipped')),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_worker_runs_name_time
  ON public.worker_runs (worker_name, started_at DESC);

CREATE TABLE IF NOT EXISTS public.scheduled_jobs (
  job_name text PRIMARY KEY CHECK (char_length(job_name) BETWEEN 1 AND 100),
  schedule_expr text NOT NULL,
  target_function text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text CHECK (last_status IS NULL OR last_status IN ('ok', 'partial', 'failed', 'skipped')),
  last_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_scheduled_jobs_updated_at ON public.scheduled_jobs;
CREATE TRIGGER trg_scheduled_jobs_updated_at
  BEFORE UPDATE ON public.scheduled_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES
  ('outbox_dispatch', '* * * * *', 'outbox-worker', true),
  ('push_notification_drain', '* * * * *', 'outbox-worker', true),
  ('expired_media_cleanup', '*/15 * * * *', 'outbox-worker', true),
  ('stale_call_expiration', '*/5 * * * *', 'outbox-worker', true),
  ('account_lifecycle_cleanup', '*/10 * * * *', 'outbox-worker', true),
  ('rate_limit_prune', '0 3 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Atomic SKIP LOCKED claim RPCs for concurrent workers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arvdoul_claim_outbox_batch(
  p_batch_size integer DEFAULT 25,
  p_stale_lock_seconds integer DEFAULT 600
)
RETURNS TABLE(
  id uuid,
  event_id text,
  aggregate_type text,
  aggregate_id text,
  event_type text,
  payload jsonb,
  attempts integer,
  max_attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_stale_cutoff timestamptz := v_now - make_interval(secs => GREATEST(60, p_stale_lock_seconds));
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT o.id
    FROM public.cross_backend_outbox o
    WHERE (
      o.status IN ('pending', 'failed') AND o.next_retry_at <= v_now
    ) OR (
      o.status = 'processing' AND (o.locked_at IS NULL OR o.locked_at < v_stale_cutoff)
    )
    ORDER BY o.next_retry_at ASC, o.created_at ASC
    LIMIT GREATEST(1, LEAST(100, p_batch_size))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.cross_backend_outbox o
    SET status = 'processing',
        locked_at = v_now,
        updated_at = v_now
  FROM candidates c
  WHERE o.id = c.id
  RETURNING o.id, o.event_id, o.aggregate_type, o.aggregate_id, o.event_type, o.payload, o.attempts, o.max_attempts;
END;
$$;

CREATE OR REPLACE FUNCTION public.arvdoul_claim_notification_batch(
  p_batch_size integer DEFAULT 25
)
RETURNS TABLE(
  id uuid,
  idempotency_key text,
  recipient_uid text,
  notification_id text,
  event_type text,
  channel text,
  payload jsonb,
  attempts integer,
  max_attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_stale_cutoff timestamptz := v_now - interval '5 minutes';
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT n.id
    FROM public.notification_dispatch_queue n
    WHERE (
      n.status IN ('queued', 'failed') AND n.next_retry_at <= v_now
    ) OR (
      n.status = 'processing' AND n.updated_at < v_stale_cutoff
    )
    ORDER BY n.next_retry_at ASC, n.created_at ASC
    LIMIT GREATEST(1, LEAST(100, p_batch_size))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_dispatch_queue n
    SET status = 'processing',
        updated_at = v_now
  FROM candidates c
  WHERE n.id = c.id
  RETURNING n.id, n.idempotency_key, n.recipient_uid, n.notification_id, n.event_type, n.channel, n.payload, n.attempts, n.max_attempts;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Atomic append-only double-entry financial ledger & payment events
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wallet_balances (
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  currency text NOT NULL DEFAULT 'COIN' CHECK (currency IN ('COIN', 'USD_CENTS')),
  available_minor bigint NOT NULL DEFAULT 0 CHECK (available_minor >= 0),
  pending_minor bigint NOT NULL DEFAULT 0 CHECK (pending_minor >= 0),
  lifetime_earned_minor bigint NOT NULL DEFAULT 0 CHECK (lifetime_earned_minor >= 0),
  lifetime_spent_minor bigint NOT NULL DEFAULT 0 CHECK (lifetime_spent_minor >= 0),
  payout_hold boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (firebase_uid, currency)
);

CREATE TABLE IF NOT EXISTS public.financial_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  entry_type text NOT NULL CHECK (
    entry_type IN (
      'coin_purchase', 'coin_spend', 'coin_transfer', 'gift',
      'creator_earning', 'withdrawal_request', 'withdrawal_settled', 'withdrawal_refund',
      'refund', 'chargeback', 'ad_deposit', 'ad_spend', 'ad_refund',
      'marketplace_purchase', 'admin_adjustment'
    )
  ),
  currency text NOT NULL DEFAULT 'COIN' CHECK (currency IN ('COIN', 'USD_CENTS')),
  debit_account text NOT NULL CHECK (char_length(debit_account) BETWEEN 1 AND 140),
  credit_account text NOT NULL CHECK (char_length(credit_account) BETWEEN 1 AND 140),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'settled' CHECK (
    status IN ('pending', 'authorized', 'settled', 'failed', 'refunded', 'disputed')
  ),
  actor_uid text,
  reference_type text,
  reference_id text,
  provider text,
  provider_event_id text UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financial_ledger_debit_time
  ON public.financial_ledger (debit_account, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_financial_ledger_credit_time
  ON public.financial_ledger (credit_account, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_financial_ledger_type_status
  ON public.financial_ledger (entry_type, status, created_at DESC);

-- Prevent UPDATE/DELETE tampering on settled financial ledger rows.
CREATE OR REPLACE FUNCTION public.arvdoul_protect_financial_ledger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'financial_ledger rows are immutable and cannot be deleted';
  END IF;
  IF OLD.status = 'settled' AND NEW.status NOT IN ('refunded', 'disputed') THEN
    RAISE EXCEPTION 'settled financial_ledger rows cannot be altered';
  END IF;
  IF NEW.amount_minor <> OLD.amount_minor
     OR NEW.debit_account <> OLD.debit_account
     OR NEW.credit_account <> OLD.credit_account
     OR NEW.currency <> OLD.currency THEN
    RAISE EXCEPTION 'financial_ledger economic fields are immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_financial_ledger_immutable ON public.financial_ledger;
CREATE TRIGGER trg_financial_ledger_immutable
  BEFORE UPDATE OR DELETE ON public.financial_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_protect_financial_ledger();

CREATE TABLE IF NOT EXISTS public.payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('stripe', 'paystack', 'manual', 'internal')),
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  signature_verified boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'received' CHECK (
    status IN ('initialized', 'received', 'processed', 'ignored', 'failed', 'disputed')
  ),
  firebase_uid text,
  amount_minor bigint,
  currency text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_payment_events_provider_id UNIQUE (provider, provider_event_id)
);

CREATE OR REPLACE FUNCTION public.arvdoul_apply_ledger_entry(
  p_idempotency_key text,
  p_entry_type text,
  p_currency text,
  p_debit_uid text,
  p_credit_uid text,
  p_amount_minor bigint,
  p_actor_uid text DEFAULT NULL,
  p_reference_type text DEFAULT NULL,
  p_reference_id text DEFAULT NULL,
  p_provider text DEFAULT 'internal',
  p_provider_event_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(ledger_id uuid, applied boolean, debit_balance_after bigint, credit_balance_after bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.financial_ledger%ROWTYPE;
  v_debit_bal bigint := NULL;
  v_credit_bal bigint := NULL;
  v_new_id uuid;
  v_is_debit_system boolean := p_debit_uid LIKE 'system:%' OR p_debit_uid LIKE 'provider:%';
  v_is_credit_system boolean := p_credit_uid LIKE 'system:%' OR p_credit_uid LIKE 'provider:%';
BEGIN
  IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN
    RAISE EXCEPTION 'amount_minor must be strictly positive';
  END IF;
  IF p_debit_uid = p_credit_uid THEN
    RAISE EXCEPTION 'debit and credit accounts must differ';
  END IF;

  -- Idempotency check
  SELECT * INTO v_existing
  FROM public.financial_ledger
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT available_minor INTO v_debit_bal
    FROM public.wallet_balances
    WHERE firebase_uid = p_debit_uid AND currency = p_currency;
    SELECT available_minor INTO v_credit_bal
    FROM public.wallet_balances
    WHERE firebase_uid = p_credit_uid AND currency = p_currency;
    RETURN QUERY SELECT v_existing.id, false, v_debit_bal, v_credit_bal;
    RETURN;
  END IF;

  -- Ensure user wallets exist & lock in deterministic order to avoid deadlocks
  IF NOT v_is_debit_system THEN
    INSERT INTO public.wallet_balances (firebase_uid, currency)
    VALUES (p_debit_uid, p_currency)
    ON CONFLICT (firebase_uid, currency) DO NOTHING;
  END IF;
  IF NOT v_is_credit_system THEN
    INSERT INTO public.wallet_balances (firebase_uid, currency)
    VALUES (p_credit_uid, p_currency)
    ON CONFLICT (firebase_uid, currency) DO NOTHING;
  END IF;

  PERFORM 1
  FROM public.wallet_balances
  WHERE currency = p_currency
    AND firebase_uid IN (p_debit_uid, p_credit_uid)
  ORDER BY firebase_uid ASC
  FOR UPDATE;

  IF NOT v_is_debit_system THEN
    SELECT available_minor INTO v_debit_bal
    FROM public.wallet_balances
    WHERE firebase_uid = p_debit_uid AND currency = p_currency;
    IF v_debit_bal IS NULL OR v_debit_bal < p_amount_minor THEN
      RAISE EXCEPTION 'INSUFFICIENT_BALANCE';
    END IF;
    UPDATE public.wallet_balances
    SET available_minor = available_minor - p_amount_minor,
        lifetime_spent_minor = lifetime_spent_minor + p_amount_minor,
        updated_at = now()
    WHERE firebase_uid = p_debit_uid AND currency = p_currency
    RETURNING available_minor INTO v_debit_bal;
  END IF;

  IF NOT v_is_credit_system THEN
    UPDATE public.wallet_balances
    SET available_minor = available_minor + p_amount_minor,
        lifetime_earned_minor = lifetime_earned_minor + p_amount_minor,
        updated_at = now()
    WHERE firebase_uid = p_credit_uid AND currency = p_currency
    RETURNING available_minor INTO v_credit_bal;
  END IF;

  INSERT INTO public.financial_ledger (
    idempotency_key, entry_type, currency, debit_account, credit_account,
    amount_minor, status, actor_uid, reference_type, reference_id,
    provider, provider_event_id, metadata
  ) VALUES (
    p_idempotency_key, p_entry_type, p_currency, p_debit_uid, p_credit_uid,
    p_amount_minor, 'settled', p_actor_uid, p_reference_type, p_reference_id,
    p_provider, p_provider_event_id, COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_new_id;

  RETURN QUERY SELECT v_new_id, true, v_debit_bal, v_credit_bal;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Internal Advertising Center tables (distinct from Google AdSense)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ad_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL UNIQUE CHECK (char_length(owner_uid) BETWEEN 1 AND 128),
  business_name text,
  verification_status text NOT NULL DEFAULT 'unverified' CHECK (
    verification_status IN ('unverified', 'pending', 'verified', 'rejected')
  ),
  currency text NOT NULL DEFAULT 'USD_CENTS' CHECK (currency IN ('USD_CENTS', 'COIN')),
  balance_minor bigint NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  total_deposited_minor bigint NOT NULL DEFAULT 0 CHECK (total_deposited_minor >= 0),
  total_spent_minor bigint NOT NULL DEFAULT 0 CHECK (total_spent_minor >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'restricted', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_ad_accounts_updated_at ON public.ad_accounts;
CREATE TRIGGER trg_ad_accounts_updated_at
  BEFORE UPDATE ON public.ad_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

CREATE TABLE IF NOT EXISTS public.ad_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ad_account_id uuid NOT NULL REFERENCES public.ad_accounts(id) ON DELETE RESTRICT,
  owner_uid text NOT NULL CHECK (char_length(owner_uid) BETWEEN 1 AND 128),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  objective text NOT NULL CHECK (objective IN ('awareness', 'traffic', 'engagement', 'conversion', 'post_boost')),
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'pending_review', 'approved', 'active', 'paused', 'rejected', 'completed', 'cancelled')
  ),
  budget_total_minor bigint NOT NULL CHECK (budget_total_minor >= 0),
  budget_daily_minor bigint NOT NULL DEFAULT 0 CHECK (budget_daily_minor >= 0),
  spent_minor bigint NOT NULL DEFAULT 0 CHECK (spent_minor >= 0),
  bid_cpm_minor bigint NOT NULL DEFAULT 500 CHECK (bid_cpm_minor >= 0),
  impressions bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  conversions bigint NOT NULL DEFAULT 0 CHECK (conversions >= 0),
  targeting jsonb NOT NULL DEFAULT '{}'::jsonb,
  creative jsonb NOT NULL DEFAULT '{}'::jsonb,
  starts_at timestamptz,
  ends_at timestamptz,
  moderation_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ad_campaigns_eligible
  ON public.ad_campaigns (status, starts_at, ends_at)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_ad_campaigns_owner
  ON public.ad_campaigns (owner_uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_ad_campaigns_updated_at ON public.ad_campaigns;
CREATE TRIGGER trg_ad_campaigns_updated_at
  BEFORE UPDATE ON public.ad_campaigns
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

CREATE TABLE IF NOT EXISTS public.ad_delivery_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  campaign_id uuid NOT NULL REFERENCES public.ad_campaigns(id) ON DELETE RESTRICT,
  viewer_uid text,
  event_type text NOT NULL CHECK (event_type IN ('impression', 'click', 'conversion')),
  placement text NOT NULL DEFAULT 'feed',
  billed_minor bigint NOT NULL DEFAULT 0 CHECK (billed_minor >= 0),
  fraud_flagged boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ad_delivery_campaign_time
  ON public.ad_delivery_events (campaign_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.ad_billing_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  ad_account_id uuid NOT NULL REFERENCES public.ad_accounts(id) ON DELETE RESTRICT,
  campaign_id uuid REFERENCES public.ad_campaigns(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('deposit', 'spend', 'refund', 'dispute_hold', 'adjustment')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'USD_CENTS' CHECK (currency IN ('USD_CENTS', 'COIN')),
  status text NOT NULL DEFAULT 'settled' CHECK (status IN ('pending', 'settled', 'failed', 'refunded', 'disputed')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ad_billing_account_time
  ON public.ad_billing_ledger (ad_account_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 6. Strict RLS + Least Privilege (service_role only)
-- ---------------------------------------------------------------------------
ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_delivery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_billing_ledger ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.api_rate_limits,
  public.worker_runs,
  public.scheduled_jobs,
  public.wallet_balances,
  public.financial_ledger,
  public.payment_events,
  public.ad_accounts,
  public.ad_campaigns,
  public.ad_delivery_events,
  public.ad_billing_ledger
FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION
  public.arvdoul_check_rate_limit(text, integer, integer),
  public.arvdoul_claim_outbox_batch(integer, integer),
  public.arvdoul_claim_notification_batch(integer),
  public.arvdoul_apply_ledger_entry(text, text, text, text, text, bigint, text, text, text, text, text, jsonb)
FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'api_rate_limits',
    'worker_runs',
    'scheduled_jobs',
    'wallet_balances',
    'financial_ledger',
    'payment_events',
    'ad_accounts',
    'ad_campaigns',
    'ad_delivery_events',
    'ad_billing_ledger'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_service_role', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
      t || '_service_role',
      t
    );
    EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', t);
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION
  public.arvdoul_check_rate_limit(text, integer, integer),
  public.arvdoul_claim_outbox_batch(integer, integer),
  public.arvdoul_claim_notification_batch(integer),
  public.arvdoul_apply_ledger_entry(text, text, text, text, text, bigint, text, text, text, text, text, jsonb)
TO service_role;

COMMIT;
