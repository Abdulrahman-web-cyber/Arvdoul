-- Ad deposits are funded by Stripe but were not written to `payment_orders`,
-- so the refund/dispute clawback path returned PAYMENT_ORDER_NOT_FOUND and was
-- ignored: an advertiser could spend the balance, charge back the deposit and
-- keep the account. Reverse the remaining balance atomically, restrict the
-- account on a shortfall, and record the reversal even when there was nothing
-- left to claw (otherwise a later deposit could be clawed by an event retry).

ALTER TABLE public.ad_accounts
  ADD COLUMN IF NOT EXISTS total_refunded_minor bigint NOT NULL DEFAULT 0
  CHECK (total_refunded_minor >= 0);

-- Backfill from the ledger for accounts that already have refunds. A restored
-- dispute has a `settled` refund row and must not count as refunded.
UPDATE public.ad_accounts a
SET total_refunded_minor = COALESCE((
  SELECT SUM(l.amount_minor)
  FROM public.ad_billing_ledger l
  WHERE l.ad_account_id = a.id
    AND l.entry_type = 'refund'
    AND l.status IN ('refunded', 'disputed')
), 0);

CREATE TABLE IF NOT EXISTS public.ad_deposit_reversals (
  reversal_key text PRIMARY KEY CHECK (char_length(reversal_key) BETWEEN 3 AND 180),
  deposit_id uuid NOT NULL REFERENCES public.ad_billing_ledger(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES public.ad_accounts(id) ON DELETE RESTRICT,
  provider_payment_id text NOT NULL,
  requested_minor bigint NOT NULL CHECK (requested_minor > 0),
  clawed_minor bigint NOT NULL DEFAULT 0 CHECK (clawed_minor >= 0),
  unrecovered_minor bigint NOT NULL DEFAULT 0 CHECK (unrecovered_minor >= 0),
  is_dispute boolean NOT NULL DEFAULT false,
  restored_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ad_deposit_reversals_account
  ON public.ad_deposit_reversals (account_id, created_at DESC);

ALTER TABLE public.ad_deposit_reversals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ad_deposit_reversals FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.ad_deposit_reversals TO service_role;

DROP POLICY IF EXISTS ad_deposit_reversals_service_role ON public.ad_deposit_reversals;
CREATE POLICY ad_deposit_reversals_service_role
  ON public.ad_deposit_reversals FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.arvdoul_reverse_ad_deposit(
  p_provider text,
  p_provider_payment_id text,
  p_reversal_key text,
  p_reversal_amount_minor bigint,
  p_is_dispute boolean,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(deposit_id uuid, account_id uuid, clawed_minor bigint, unrecovered_minor bigint, applied boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.ad_deposit_reversals%ROWTYPE;
  v_deposit public.ad_billing_ledger%ROWTYPE;
  v_account public.ad_accounts%ROWTYPE;
  v_requested bigint;
  v_claw bigint;
  v_unrecovered bigint;
BEGIN
  IF p_reversal_amount_minor IS NULL OR p_reversal_amount_minor <= 0 THEN
    RAISE EXCEPTION 'reversal amount must be strictly positive';
  END IF;
  IF p_reversal_key IS NULL OR char_length(p_reversal_key) < 3 THEN
    RAISE EXCEPTION 'reversal key is required';
  END IF;

  SELECT * INTO v_existing
  FROM public.ad_deposit_reversals
  WHERE reversal_key = p_reversal_key;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.deposit_id, v_existing.account_id,
      v_existing.clawed_minor, v_existing.unrecovered_minor, false;
    RETURN;
  END IF;

  SELECT * INTO v_deposit
  FROM public.ad_billing_ledger
  WHERE entry_type = 'deposit'
    AND stripe_payment_intent_id = p_provider_payment_id
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AD_DEPOSIT_NOT_FOUND';
  END IF;

  SELECT * INTO v_account
  FROM public.ad_accounts
  WHERE id = v_deposit.ad_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AD_ACCOUNT_NOT_FOUND';
  END IF;

  v_requested := LEAST(v_deposit.amount_minor, p_reversal_amount_minor);
  v_claw := LEAST(GREATEST(0, v_account.balance_minor), v_requested);
  v_unrecovered := GREATEST(0, v_requested - v_claw);

  IF v_claw > 0 THEN
    INSERT INTO public.ad_billing_ledger (
      idempotency_key, ad_account_id, campaign_id, entry_type, amount_minor,
      currency, status, stripe_payment_intent_id, metadata
    ) VALUES (
      p_reversal_key, v_account.id, NULL, 'refund', v_claw,
      v_account.currency, CASE WHEN p_is_dispute THEN 'disputed' ELSE 'refunded' END,
      -- `ad_billing_ledger` has a unique index on stripe_payment_intent_id, so a
      -- refund row cannot repeat the deposit's id. The reversal record and
      -- metadata carry the link instead.
      NULL,
      COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
        'depositId', v_deposit.id,
        'providerPaymentId', p_provider_payment_id,
        'requestedMinor', v_requested,
        'unrecoveredMinor', v_unrecovered,
        'provider', p_provider
      )
    );

    UPDATE public.ad_accounts
    SET balance_minor = GREATEST(0, balance_minor - v_claw),
        total_refunded_minor = total_refunded_minor + v_claw,
        status = CASE WHEN p_is_dispute OR v_unrecovered > 0 THEN 'restricted' ELSE status END,
        updated_at = now()
    WHERE id = v_account.id
    RETURNING * INTO v_account;
  ELSIF p_is_dispute OR v_unrecovered > 0 THEN
    UPDATE public.ad_accounts
    SET status = 'restricted', updated_at = now()
    WHERE id = v_account.id
    RETURNING * INTO v_account;
  END IF;

  INSERT INTO public.ad_deposit_reversals (
    reversal_key, deposit_id, account_id, provider_payment_id,
    requested_minor, clawed_minor, unrecovered_minor, is_dispute, metadata
  ) VALUES (
    p_reversal_key, v_deposit.id, v_account.id, p_provider_payment_id,
    v_requested, v_claw, v_unrecovered, p_is_dispute, COALESCE(p_metadata, '{}'::jsonb)
  );

  UPDATE public.ad_billing_ledger
  SET status = CASE
        WHEN p_is_dispute AND v_unrecovered = 0 THEN 'disputed'
        WHEN v_unrecovered = 0 AND v_claw = v_deposit.amount_minor THEN 'refunded'
        ELSE status
      END,
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'lastReversalKey', p_reversal_key,
        'lastReversalMinor', v_requested,
        'lastUnrecoveredMinor', v_unrecovered,
        'lastReversalAt', now()
      )
  WHERE id = v_deposit.id;

  RETURN QUERY SELECT v_deposit.id, v_account.id, v_claw, v_unrecovered, true;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_reverse_ad_deposit(text, text, text, bigint, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_reverse_ad_deposit(text, text, text, bigint, boolean, jsonb) TO service_role;

-- A won chargeback must put the clawed ad balance back. Without this the
-- advertiser stays restricted and loses the remaining balance even though the
-- dispute was decided in their favour.
CREATE OR REPLACE FUNCTION public.arvdoul_restore_ad_deposit_reversal(
  p_reversal_key text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(account_id uuid, restored_minor bigint, applied boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reversal public.ad_deposit_reversals%ROWTYPE;
  v_account public.ad_accounts%ROWTYPE;
  v_open_disputes bigint;
BEGIN
  SELECT * INTO v_reversal
  FROM public.ad_deposit_reversals
  WHERE reversal_key = p_reversal_key
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AD_REVERSAL_NOT_FOUND';
  END IF;
  IF v_reversal.restored_at IS NOT NULL THEN
    RETURN QUERY SELECT v_reversal.account_id, 0::bigint, false;
    RETURN;
  END IF;

  SELECT * INTO v_account
  FROM public.ad_accounts
  WHERE id = v_reversal.account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AD_ACCOUNT_NOT_FOUND';
  END IF;

  IF v_reversal.clawed_minor > 0 THEN
    UPDATE public.ad_accounts
    SET balance_minor = balance_minor + v_reversal.clawed_minor,
        total_refunded_minor = GREATEST(0, total_refunded_minor - v_reversal.clawed_minor),
        updated_at = now()
    WHERE id = v_account.id
    RETURNING * INTO v_account;
  END IF;

  UPDATE public.ad_billing_ledger
  SET status = 'settled',
      metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
        'restoredAt', now(),
        'restoredMinor', v_reversal.clawed_minor
      )
  WHERE idempotency_key = p_reversal_key;

  UPDATE public.ad_deposit_reversals
  SET restored_at = now(),
      metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb)
  WHERE reversal_key = p_reversal_key;

  SELECT COUNT(*) INTO v_open_disputes
  FROM public.ad_deposit_reversals
  WHERE account_id = v_account.id AND is_dispute AND restored_at IS NULL;

  IF v_open_disputes = 0 AND v_account.status = 'restricted' THEN
    UPDATE public.ad_accounts
    SET status = 'active', updated_at = now()
    WHERE id = v_account.id
    RETURNING * INTO v_account;
  END IF;

  RETURN QUERY SELECT v_account.id, v_reversal.clawed_minor, true;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_restore_ad_deposit_reversal(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_restore_ad_deposit_reversal(text, jsonb) TO service_role;
