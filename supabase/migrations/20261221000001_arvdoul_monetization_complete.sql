-- =============================================================================
-- Arvdoul Complete Dual-Backend Monetization, Stripe, FIFO Coin Allocations,
-- Creator Cash Ledger, Payouts, Subscriptions & Profitability Migration
-- Idempotent & production-hardened (PostgreSQL + RLS + service_role only)
-- =============================================================================

-- 1. Expand financial_ledger.entry_type constraint cleanly to cover all authoritative monetization flows
DO $$
DECLARE
  v_constraint text;
BEGIN
  SELECT conname INTO v_constraint
  FROM pg_constraint
  WHERE conrelid = 'public.financial_ledger'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%entry_type%';

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.financial_ledger DROP CONSTRAINT %I', v_constraint);
  END IF;
END $$;

ALTER TABLE public.financial_ledger
  ADD CONSTRAINT financial_ledger_entry_type_check CHECK (
    entry_type IN (
      'coin_purchase', 'coin_spend', 'coin_transfer', 'gift',
      'creator_earning', 'creator_tip', 'creator_payout',
      'withdrawal_request', 'withdrawal_settled', 'withdrawal_refund',
      'refund', 'chargeback', 'ad_deposit', 'ad_spend', 'ad_refund',
      'marketplace_purchase', 'pay_per_view', 'subscription_grant',
      'boost_post', 'post_boost', 'affiliate_commission', 'admin_adjustment'
    )
  );

-- Extend wallet_balances with held_minor (for in-review / in-flight creator payouts) and paid_minor
ALTER TABLE public.wallet_balances
  ADD COLUMN IF NOT EXISTS held_minor bigint NOT NULL DEFAULT 0 CHECK (held_minor >= 0),
  ADD COLUMN IF NOT EXISTS paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0);

-- 2. FIFO Purchased / Subscription Coin Allocations
CREATE TABLE IF NOT EXISTS public.coin_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  purchase_id text,
  source_type text NOT NULL DEFAULT 'coin_purchase' CHECK (
    source_type IN ('coin_purchase', 'subscription_grant', 'admin_adjustment')
  ),
  currency text NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  original_coins bigint NOT NULL CHECK (original_coins > 0),
  remaining_coins bigint NOT NULL CHECK (remaining_coins >= 0),
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  stripe_fee_minor bigint NOT NULL DEFAULT 0 CHECK (stripe_fee_minor >= 0),
  reserve_minor bigint NOT NULL DEFAULT 0 CHECK (reserve_minor >= 0),
  eligible_net_value_minor bigint NOT NULL CHECK (eligible_net_value_minor >= 0),
  remaining_value_minor bigint NOT NULL CHECK (remaining_value_minor >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_coin_allocations_fifo
  ON public.coin_allocations (firebase_uid, created_at ASC)
  WHERE remaining_coins > 0;

-- 3. Platform Revenue & Audited Profitability Ledger
CREATE TABLE IF NOT EXISTS public.platform_revenue_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  entry_type text NOT NULL,
  accounting_category text NOT NULL,
  firebase_uid text,
  creator_uid text,
  reference_type text,
  reference_id text,
  currency text NOT NULL DEFAULT 'USD',
  gross_minor bigint NOT NULL DEFAULT 0,
  stripe_fee_minor bigint NOT NULL DEFAULT 0,
  reserve_minor bigint NOT NULL DEFAULT 0,
  coin_liability_minor bigint NOT NULL DEFAULT 0,
  creator_share_minor bigint NOT NULL DEFAULT 0,
  net_revenue_minor bigint NOT NULL DEFAULT 0,
  net_profit_minor bigint NOT NULL DEFAULT 0,
  margin_bps integer NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_revenue_user_time
  ON public.platform_revenue_entries (firebase_uid, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_revenue_type_time
  ON public.platform_revenue_entries (entry_type, created_at DESC);

-- 4. Subscriptions (server-owned entitlement mirror)
CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  firebase_uid text PRIMARY KEY CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  tier text NOT NULL CHECK (tier IN ('basic', 'pro', 'premium')),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'trialing', 'past_due', 'canceled', 'inactive', 'ended', 'incomplete', 'incomplete_expired')
  ),
  stripe_customer_id text,
  stripe_subscription_id text UNIQUE,
  latest_invoice_id text,
  coins_per_month integer NOT NULL DEFAULT 0 CHECK (coins_per_month >= 0),
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  current_period_end timestamptz,
  grace_period_ends_at timestamptz,
  last_payment_failed_at timestamptz,
  last_failed_invoice text,
  canceled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Creator Cash Earnings Entries (with reserve hold windows)
CREATE TABLE IF NOT EXISTS public.creator_earnings_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  creator_uid text NOT NULL CHECK (char_length(creator_uid) BETWEEN 1 AND 128),
  sender_uid text,
  source_type text NOT NULL,
  source_id text,
  currency text NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD')),
  gross_value_minor bigint NOT NULL CHECK (gross_value_minor >= 0),
  eligible_net_value_minor bigint NOT NULL CHECK (eligible_net_value_minor >= 0),
  creator_share_rate numeric(6,4) NOT NULL DEFAULT 0.8000,
  creator_amount_minor bigint NOT NULL CHECK (creator_amount_minor >= 0),
  platform_amount_minor bigint NOT NULL CHECK (platform_amount_minor >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'available', 'reversed')),
  hold_days integer NOT NULL DEFAULT 7,
  reserve_reason text NOT NULL DEFAULT 'standard_settlement_window',
  available_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  released_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_creator_earnings_due
  ON public.creator_earnings_entries (creator_uid, available_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_creator_earnings_creator_time
  ON public.creator_earnings_entries (creator_uid, created_at DESC);

-- 6. Creator Payout Settings, Tax Profiles & Payout Requests
CREATE TABLE IF NOT EXISTS public.payout_settings (
  firebase_uid text PRIMARY KEY CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  stripe_account_id text,
  stripe_customer_id text,
  country_code text,
  payout_currency text,
  rails_label text,
  status text NOT NULL DEFAULT 'unconfigured' CHECK (
    status IN ('unconfigured', 'onboarding', 'ready', 'restricted', 'disconnected')
  ),
  payouts_enabled boolean NOT NULL DEFAULT false,
  charges_enabled boolean NOT NULL DEFAULT false,
  details_submitted boolean NOT NULL DEFAULT false,
  onboarding_url text,
  tax_country text,
  tax_classification text,
  tax_declaration_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.creator_tax_profiles (
  firebase_uid text PRIMARY KEY CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  tax_country text NOT NULL CHECK (char_length(tax_country) = 2),
  classification text NOT NULL CHECK (
    classification IN ('individual_us', 'business_us', 'non_us_individual', 'non_us_entity')
  ),
  tax_form_status text NOT NULL DEFAULT 'declared' CHECK (
    tax_form_status IN ('unverified', 'declared', 'w9_confirmed', 'w8ben_confirmed', 'rejected')
  ),
  legal_entity_name text NOT NULL DEFAULT '',
  payout_jurisdiction_supported boolean NOT NULL DEFAULT false,
  payout_currency text,
  jurisdiction_guidance text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.creator_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  creator_uid text NOT NULL CHECK (char_length(creator_uid) BETWEEN 1 AND 128),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD')),
  status text NOT NULL DEFAULT 'pending_review' CHECK (
    status IN ('pending', 'pending_review', 'processing', 'paid', 'rejected', 'reversed')
  ),
  provider text NOT NULL DEFAULT 'stripe',
  destination_account_id text NOT NULL,
  provider_transfer_id text,
  approved_by text,
  rejected_by text,
  rejection_reason text,
  processing_by text,
  processing_started_at timestamptz,
  processing_error text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_creator_payouts_creator_time
  ON public.creator_payouts (creator_uid, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_creator_payouts_status_time
  ON public.creator_payouts (status, created_at DESC);

-- 7. Affiliates, Promo Codes, PPV Unlocks & Marketplace Orders
CREATE TABLE IF NOT EXISTS public.affiliate_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_uid text NOT NULL CHECK (char_length(creator_uid) BETWEEN 1 AND 128),
  post_id text,
  label text NOT NULL DEFAULT 'Featured product',
  destination_url text NOT NULL,
  commission_rate_pct numeric(5,2) NOT NULL DEFAULT 10.00 CHECK (commission_rate_pct >= 0 AND commission_rate_pct <= 80),
  clicks bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  conversions bigint NOT NULL DEFAULT 0 CHECK (conversions >= 0),
  is_active boolean NOT NULL DEFAULT true,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_affiliate_links_creator_time
  ON public.affiliate_links (creator_uid, created_at DESC);

CREATE TABLE IF NOT EXISTS public.promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_uid text NOT NULL CHECK (char_length(creator_uid) BETWEEN 1 AND 128),
  code text NOT NULL,
  discount_text text NOT NULL DEFAULT '',
  expires_at text,
  redemptions bigint NOT NULL DEFAULT 0 CHECK (redemptions >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_promo_codes_creator_time
  ON public.promo_codes (creator_uid, created_at DESC);

CREATE TABLE IF NOT EXISTS public.affiliate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key text NOT NULL UNIQUE CHECK (char_length(dedupe_key) BETWEEN 3 AND 200),
  link_id uuid NOT NULL REFERENCES public.affiliate_links(id) ON DELETE CASCADE,
  creator_uid text NOT NULL,
  viewer_uid text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('click', 'conversion')),
  date_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ppv_unlocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  viewer_uid text NOT NULL,
  creator_uid text NOT NULL,
  target_id text NOT NULL,
  coins_paid bigint NOT NULL DEFAULT 0 CHECK (coins_paid >= 0),
  value_minor bigint NOT NULL DEFAULT 0 CHECK (value_minor >= 0),
  creator_earnings_minor bigint NOT NULL DEFAULT 0 CHECK (creator_earnings_minor >= 0),
  platform_revenue_minor bigint NOT NULL DEFAULT 0 CHECK (platform_revenue_minor >= 0),
  currency text NOT NULL DEFAULT 'USD',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ppv_viewer_target UNIQUE (viewer_uid, target_id)
);

CREATE TABLE IF NOT EXISTS public.marketplace_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  product_id text NOT NULL,
  product_title text NOT NULL DEFAULT '',
  buyer_uid text NOT NULL,
  seller_uid text NOT NULL,
  coins_paid bigint NOT NULL CHECK (coins_paid > 0),
  amount_paid_minor bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  seller_earnings_minor bigint NOT NULL DEFAULT 0 CHECK (seller_earnings_minor >= 0),
  platform_revenue_minor bigint NOT NULL DEFAULT 0 CHECK (platform_revenue_minor >= 0),
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'Completed',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Atomic FIFO Purchased-Coin Consumption + Double-Entry Ledger RPC
CREATE OR REPLACE FUNCTION public.arvdoul_spend_purchased_coins(
  p_idempotency_key text,
  p_sender_uid text,
  p_coin_units bigint,
  p_source_type text,
  p_source_id text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(
  ledger_id uuid,
  applied boolean,
  new_coin_balance bigint,
  consumed_value_minor bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.financial_ledger%ROWTYPE;
  v_avail bigint;
  v_remaining bigint;
  v_total_value bigint := 0;
  v_alloc RECORD;
  v_take bigint;
  v_take_val bigint;
  v_ledger_id uuid;
BEGIN
  IF p_coin_units IS NULL OR p_coin_units <= 0 THEN
    RAISE EXCEPTION 'A positive coin spend is required';
  END IF;

  SELECT * INTO v_existing
  FROM public.financial_ledger
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT available_minor INTO v_avail
    FROM public.wallet_balances
    WHERE firebase_uid = p_sender_uid AND currency = 'COIN';
    RETURN QUERY SELECT
      v_existing.id,
      false,
      COALESCE(v_avail, 0),
      COALESCE((v_existing.metadata->>'consumed_value_minor')::bigint, 0);
    RETURN;
  END IF;

  INSERT INTO public.wallet_balances (firebase_uid, currency)
  VALUES (p_sender_uid, 'COIN')
  ON CONFLICT (firebase_uid, currency) DO NOTHING;

  SELECT available_minor INTO v_avail
  FROM public.wallet_balances
  WHERE firebase_uid = p_sender_uid AND currency = 'COIN'
  FOR UPDATE;

  IF v_avail IS NULL OR v_avail < p_coin_units THEN
    RAISE EXCEPTION 'INSUFFICIENT_BALANCE';
  END IF;

  v_remaining := p_coin_units;

  FOR v_alloc IN
    SELECT id, remaining_coins, remaining_value_minor
    FROM public.coin_allocations
    WHERE firebase_uid = p_sender_uid
      AND remaining_coins > 0
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_alloc.remaining_coins, v_remaining);
    IF v_take = v_alloc.remaining_coins THEN
      v_take_val := v_alloc.remaining_value_minor;
    ELSE
      v_take_val := FLOOR((v_alloc.remaining_value_minor::numeric * v_take::numeric) / v_alloc.remaining_coins::numeric)::bigint;
    END IF;

    UPDATE public.coin_allocations
      SET remaining_coins = remaining_coins - v_take,
          remaining_value_minor = GREATEST(0, remaining_value_minor - v_take_val),
          updated_at = now()
      WHERE id = v_alloc.id;

    v_total_value := v_total_value + GREATEST(0, v_take_val);
    v_remaining := v_remaining - v_take;
  END LOOP;

  IF v_remaining > 0 THEN
    RAISE EXCEPTION 'NO_PURCHASED_ALLOCATION';
  END IF;

  UPDATE public.wallet_balances
    SET available_minor = available_minor - p_coin_units,
        lifetime_spent_minor = lifetime_spent_minor + p_coin_units,
        updated_at = now()
    WHERE firebase_uid = p_sender_uid AND currency = 'COIN'
    RETURNING available_minor INTO v_avail;

  INSERT INTO public.financial_ledger (
    idempotency_key, entry_type, currency, debit_account, credit_account,
    amount_minor, status, actor_uid, reference_type, reference_id,
    provider, metadata
  ) VALUES (
    p_idempotency_key, p_source_type, 'COIN', p_sender_uid, 'system:coin_burn',
    p_coin_units, 'settled', p_sender_uid, p_source_type, p_source_id,
    'internal', COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('consumed_value_minor', v_total_value)
  )
  RETURNING id INTO v_ledger_id;

  RETURN QUERY SELECT v_ledger_id, true, v_avail, v_total_value;
END;
$$;

-- 9. Release matured pending creator earnings into available USD_CENTS balance atomically
CREATE OR REPLACE FUNCTION public.arvdoul_release_due_creator_earnings(
  p_creator_uid text DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row RECORD;
  v_count integer := 0;
BEGIN
  FOR v_row IN
    SELECT id, creator_uid, creator_amount_minor
    FROM public.creator_earnings_entries
    WHERE status = 'pending'
      AND available_at <= now()
      AND (p_creator_uid IS NULL OR creator_uid = p_creator_uid)
    ORDER BY available_at ASC
    LIMIT GREATEST(1, LEAST(200, COALESCE(p_limit, 50)))
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO public.wallet_balances (firebase_uid, currency)
    VALUES (v_row.creator_uid, 'USD_CENTS')
    ON CONFLICT (firebase_uid, currency) DO NOTHING;

    UPDATE public.wallet_balances
      SET pending_minor = GREATEST(0, pending_minor - v_row.creator_amount_minor),
          available_minor = available_minor + v_row.creator_amount_minor,
          updated_at = now()
      WHERE firebase_uid = v_row.creator_uid AND currency = 'USD_CENTS';

    UPDATE public.creator_earnings_entries
      SET status = 'available',
          released_at = now(),
          updated_at = now()
      WHERE id = v_row.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

-- 10. Strict service_role-only RLS & privilege lockdown
ALTER TABLE public.coin_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_revenue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creator_earnings_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creator_tax_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creator_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ppv_unlocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.coin_allocations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_revenue_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.creator_earnings_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payout_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.creator_tax_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.creator_payouts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.affiliate_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.promo_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.affiliate_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ppv_unlocks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_orders FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.coin_allocations TO service_role;
GRANT ALL ON TABLE public.platform_revenue_entries TO service_role;
GRANT ALL ON TABLE public.user_subscriptions TO service_role;
GRANT ALL ON TABLE public.creator_earnings_entries TO service_role;
GRANT ALL ON TABLE public.payout_settings TO service_role;
GRANT ALL ON TABLE public.creator_tax_profiles TO service_role;
GRANT ALL ON TABLE public.creator_payouts TO service_role;
GRANT ALL ON TABLE public.affiliate_links TO service_role;
GRANT ALL ON TABLE public.promo_codes TO service_role;
GRANT ALL ON TABLE public.affiliate_events TO service_role;
GRANT ALL ON TABLE public.ppv_unlocks TO service_role;
GRANT ALL ON TABLE public.marketplace_orders TO service_role;

REVOKE ALL ON FUNCTION public.arvdoul_spend_purchased_coins(text, text, bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.arvdoul_release_due_creator_earnings(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_spend_purchased_coins(text, text, bigint, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.arvdoul_release_due_creator_earnings(text, integer) TO service_role;
