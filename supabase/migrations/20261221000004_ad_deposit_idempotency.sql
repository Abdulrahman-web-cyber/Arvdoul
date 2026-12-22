-- Keep ad deposits idempotent on BOTH keys. `stripe_payment_intent_id` has its
-- own unique partial index, so a retry with a new idempotency key raised
-- unique_violation instead of returning applied=false.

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

  IF p_stripe_payment_intent_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.ad_billing_ledger
    WHERE stripe_payment_intent_id = p_stripe_payment_intent_id
  ) THEN
    SELECT balance_minor INTO v_balance
    FROM public.ad_accounts WHERE id = v_account.id;
    RETURN QUERY SELECT v_account.id, NULL::uuid, false, v_balance;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO public.ad_billing_ledger (
      idempotency_key, ad_account_id, entry_type, amount_minor, currency,
      status, stripe_payment_intent_id, metadata
    ) VALUES (
      p_idempotency_key, v_account.id, 'deposit', p_amount_minor, 'USD_CENTS',
      'settled', p_stripe_payment_intent_id, COALESCE(p_metadata, '{}'::jsonb)
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_ledger_id;
  EXCEPTION WHEN unique_violation THEN
    v_ledger_id := NULL;
  END;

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
