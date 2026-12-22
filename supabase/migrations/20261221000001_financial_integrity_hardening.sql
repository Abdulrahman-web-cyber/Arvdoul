-- Arvdoul financial integrity hardening (2026-12-21)
--
-- The Edge handlers referenced columns and tables that the earlier migrations
-- never created, so PostgREST rejected the writes and the handlers ignored the
-- error.  Ad funding credited `ad_accounts.balance_minor` without writing any
-- ledger row, and subscription webhooks updated a non-existent table.
--
-- This migration is additive and idempotent.  It also adds the atomic ad-deposit
-- RPC used by both the RPC handler and the Stripe webhook so a duplicate delivery
-- cannot credit the same deposit twice.

-- ---------------------------------------------------------------------------
-- 1. ad_billing_ledger: columns the handlers already write
-- ---------------------------------------------------------------------------
ALTER TABLE public.ad_billing_ledger
  ADD COLUMN IF NOT EXISTS external_ref text,
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ad_billing_external_ref
  ON public.ad_billing_ledger (external_ref)
  WHERE external_ref IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ad_billing_stripe_pi
  ON public.ad_billing_ledger (stripe_payment_intent_id)
  WHERE stripe_payment_intent_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. platform_revenue_entries: read by the financial health report and written
--    by ad delivery / subscription margin accounting.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_revenue_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  entry_type text NOT NULL,
  accounting_category text,
  firebase_uid text,
  reference_type text,
  reference_id text,
  currency text NOT NULL DEFAULT 'USD',
  gross_minor bigint NOT NULL DEFAULT 0 CHECK (gross_minor >= 0),
  stripe_fee_minor bigint NOT NULL DEFAULT 0 CHECK (stripe_fee_minor >= 0),
  reserve_minor bigint NOT NULL DEFAULT 0 CHECK (reserve_minor >= 0),
  coin_liability_minor bigint NOT NULL DEFAULT 0 CHECK (coin_liability_minor >= 0),
  creator_share_minor bigint NOT NULL DEFAULT 0 CHECK (creator_share_minor >= 0),
  net_revenue_minor bigint NOT NULL DEFAULT 0,
  net_profit_minor bigint NOT NULL DEFAULT 0,
  margin_bps integer,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_revenue_created
  ON public.platform_revenue_entries (created_at DESC);

ALTER TABLE public.platform_revenue_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_revenue_entries FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.platform_revenue_entries TO service_role;

DROP POLICY IF EXISTS platform_revenue_entries_service_role ON public.platform_revenue_entries;
CREATE POLICY platform_revenue_entries_service_role
  ON public.platform_revenue_entries FOR ALL TO service_role USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- 3. Atomic, idempotent ad-account deposit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arvdoul_apply_ad_deposit(
  p_owner_uid text,
  p_amount_minor bigint,
  p_idempotency_key text,
  p_stripe_payment_intent_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(account_id uuid, ledger_id uuid, applied boolean, balance_after bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account public.ad_accounts%ROWTYPE;
  v_ledger_id uuid;
  v_balance bigint;
BEGIN
  IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN
    RAISE EXCEPTION 'amount_minor must be strictly positive';
  END IF;
  IF p_idempotency_key IS NULL OR char_length(p_idempotency_key) < 3 THEN
    RAISE EXCEPTION 'idempotency key is required';
  END IF;

  INSERT INTO public.ad_accounts (owner_uid, currency, verification_status)
  VALUES (p_owner_uid, 'USD_CENTS', 'unverified')
  ON CONFLICT (owner_uid) DO NOTHING;

  SELECT * INTO v_account
  FROM public.ad_accounts
  WHERE owner_uid = p_owner_uid
  FOR UPDATE;

  IF v_account.status <> 'active' THEN
    RAISE EXCEPTION 'ad account is not active';
  END IF;

  INSERT INTO public.ad_billing_ledger (
    idempotency_key, ad_account_id, entry_type, amount_minor, currency,
    status, stripe_payment_intent_id, metadata
  ) VALUES (
    p_idempotency_key, v_account.id, 'deposit', p_amount_minor, 'USD_CENTS',
    'settled', p_stripe_payment_intent_id, COALESCE(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_ledger_id;

  IF v_ledger_id IS NULL THEN
    SELECT balance_minor INTO v_balance
    FROM public.ad_accounts WHERE id = v_account.id;
    RETURN QUERY SELECT v_account.id, NULL::uuid, false, v_balance;
    RETURN;
  END IF;

  UPDATE public.ad_accounts
  SET balance_minor = balance_minor + p_amount_minor,
      total_deposited_minor = total_deposited_minor + p_amount_minor,
      updated_at = now()
  WHERE id = v_account.id
  RETURNING balance_minor INTO v_balance;

  RETURN QUERY SELECT v_account.id, v_ledger_id, true, v_balance;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_apply_ad_deposit(text, bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_apply_ad_deposit(text, bigint, text, text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Exact revenue totals (never present a 500-row sample as a total)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arvdoul_financial_totals()
RETURNS TABLE(gross_minor bigint, net_profit_minor bigint, entry_count bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(SUM(gross_minor), 0)::bigint,
         COALESCE(SUM(net_profit_minor), 0)::bigint,
         COUNT(*)::bigint
  FROM public.platform_revenue_entries;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_financial_totals() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_financial_totals() TO service_role;
