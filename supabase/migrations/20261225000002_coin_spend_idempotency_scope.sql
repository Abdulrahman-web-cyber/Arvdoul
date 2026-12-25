-- Scope coin-spend idempotency keys to the original actor and request.
-- A reused key must never allow another account or a different spend request to
-- receive a false successful response.
CREATE OR REPLACE FUNCTION public.arvdoul_spend_coin_allocations(
  p_idempotency_key text,
  p_uid text,
  p_credit_uid text,
  p_coins bigint,
  p_entry_type text,
  p_reference_type text,
  p_reference_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(ledger_id uuid, applied boolean, new_balance bigint, value_minor bigint, allocations jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.coin_spend_requests%ROWTYPE;
  v_existing_ledger public.financial_ledger%ROWTYPE;
  v_balance bigint;
  v_ledger_id uuid;
  v_alloc record;
  v_remaining bigint := p_coins;
  v_value_minor bigint := 0;
  v_take bigint;
  v_take_value bigint;
  v_parts jsonb := '[]'::jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR char_length(p_idempotency_key) NOT BETWEEN 3 AND 180 THEN
    RAISE EXCEPTION 'A valid idempotency key is required';
  END IF;
  IF p_coins IS NULL OR p_coins <= 0 THEN
    RAISE EXCEPTION 'coins must be strictly positive';
  END IF;
  IF p_uid IS NULL OR char_length(p_uid) NOT BETWEEN 1 AND 128
     OR p_credit_uid IS NULL OR char_length(p_credit_uid) NOT BETWEEN 1 AND 140
     OR p_uid = p_credit_uid THEN
    RAISE EXCEPTION 'valid distinct debit and credit accounts are required';
  END IF;

  SELECT * INTO v_existing
  FROM public.coin_spend_requests
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.firebase_uid <> p_uid OR v_existing.coins_spent <> p_coins THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT';
    END IF;

    SELECT * INTO v_existing_ledger
    FROM public.financial_ledger
    WHERE id = v_existing.ledger_id;

    IF NOT FOUND
       OR v_existing_ledger.debit_account <> p_uid
       OR v_existing_ledger.credit_account <> p_credit_uid
       OR v_existing_ledger.entry_type <> p_entry_type
       OR v_existing_ledger.reference_type IS DISTINCT FROM p_reference_type
       OR v_existing_ledger.reference_id IS DISTINCT FROM p_reference_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT';
    END IF;

    SELECT available_minor INTO v_balance
    FROM public.wallet_balances
    WHERE firebase_uid = p_uid AND currency = 'COIN';

    RETURN QUERY SELECT v_existing.ledger_id, false, COALESCE(v_balance, 0),
      v_existing.value_minor, v_existing.allocations;
    RETURN;
  END IF;

  -- System/provider reversals restore the buyer wallet without creating a new
  -- purchased allocation. Only the linked original reversal can restore lots.
  IF p_uid LIKE 'system:%' OR p_uid LIKE 'provider:%' THEN
    INSERT INTO public.wallet_balances (firebase_uid, currency)
    VALUES (p_credit_uid, 'COIN')
    ON CONFLICT (firebase_uid, currency) DO NOTHING;

    PERFORM 1 FROM public.wallet_balances
    WHERE firebase_uid = p_credit_uid AND currency = 'COIN'
    FOR UPDATE;

    UPDATE public.wallet_balances
    SET available_minor = available_minor + p_coins,
        updated_at = now()
    WHERE firebase_uid = p_credit_uid AND currency = 'COIN'
    RETURNING available_minor INTO v_balance;

    INSERT INTO public.financial_ledger (
      idempotency_key, entry_type, currency, debit_account, credit_account,
      amount_minor, status, actor_uid, reference_type, reference_id,
      provider, metadata
    ) VALUES (
      p_idempotency_key, p_entry_type, 'COIN', p_uid, p_credit_uid,
      p_coins, 'settled', p_uid, p_reference_type, p_reference_id,
      'internal', COALESCE(p_metadata, '{}'::jsonb)
    ) RETURNING id INTO v_ledger_id;

    INSERT INTO public.coin_spend_requests (
      idempotency_key, firebase_uid, coins_spent, value_minor, ledger_id, allocations
    ) VALUES (
      p_idempotency_key, p_uid, p_coins, 0, v_ledger_id, '[]'::jsonb
    );

    RETURN QUERY SELECT v_ledger_id, true, v_balance, 0::bigint, '[]'::jsonb;
    RETURN;
  END IF;

  INSERT INTO public.wallet_balances (firebase_uid, currency)
  VALUES (p_uid, 'COIN')
  ON CONFLICT (firebase_uid, currency) DO NOTHING;

  PERFORM 1 FROM public.wallet_balances
  WHERE firebase_uid = p_uid AND currency = 'COIN'
  FOR UPDATE;

  SELECT available_minor INTO v_balance
  FROM public.wallet_balances
  WHERE firebase_uid = p_uid AND currency = 'COIN';

  IF v_balance IS NULL OR v_balance < p_coins THEN
    RAISE EXCEPTION 'INSUFFICIENT_BALANCE';
  END IF;

  FOR v_alloc IN
    SELECT id, coins_remaining, remaining_value_minor
    FROM public.coin_allocations
    WHERE firebase_uid = p_uid AND coins_remaining > 0
    ORDER BY created_at ASC, id ASC
    LIMIT 500
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_alloc.coins_remaining, v_remaining);
    v_take_value := CASE
      WHEN v_take = v_alloc.coins_remaining THEN v_alloc.remaining_value_minor
      ELSE floor((v_alloc.remaining_value_minor::numeric * v_take) / v_alloc.coins_remaining)::bigint
    END;

    UPDATE public.coin_allocations
    SET coins_remaining = coins_remaining - v_take,
        remaining_value_minor = remaining_value_minor - v_take_value,
        updated_at = now()
    WHERE id = v_alloc.id;

    v_parts := v_parts || jsonb_build_array(jsonb_build_object(
      'allocationId', v_alloc.id,
      'coins', v_take,
      'valueMinor', v_take_value
    ));
    v_value_minor := v_value_minor + v_take_value;
    v_remaining := v_remaining - v_take;
  END LOOP;

  IF v_remaining > 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_PURCHASED_ALLOCATIONS';
  END IF;

  UPDATE public.wallet_balances
  SET available_minor = available_minor - p_coins,
      lifetime_spent_minor = lifetime_spent_minor + p_coins,
      updated_at = now()
  WHERE firebase_uid = p_uid AND currency = 'COIN'
  RETURNING available_minor INTO v_balance;

  INSERT INTO public.financial_ledger (
    idempotency_key, entry_type, currency, debit_account, credit_account,
    amount_minor, status, actor_uid, reference_type, reference_id,
    provider, metadata
  ) VALUES (
    p_idempotency_key, p_entry_type, 'COIN', p_uid, p_credit_uid,
    p_coins, 'settled', p_uid, p_reference_type, p_reference_id,
    'internal', COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'valueMinor', v_value_minor,
      'allocations', v_parts
    )
  )
  RETURNING id INTO v_ledger_id;

  INSERT INTO public.coin_spend_requests (
    idempotency_key, firebase_uid, coins_spent, value_minor, ledger_id, allocations
  ) VALUES (
    p_idempotency_key, p_uid, p_coins, v_value_minor, v_ledger_id, v_parts
  );

  RETURN QUERY SELECT v_ledger_id, true, v_balance, v_value_minor, v_parts;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_spend_coin_allocations(text, text, text, bigint, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_spend_coin_allocations(text, text, text, bigint, text, text, text, jsonb) TO service_role;
