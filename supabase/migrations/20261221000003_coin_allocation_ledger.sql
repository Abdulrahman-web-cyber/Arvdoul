-- Platform audit phase 2: canonical gateway coin allocations and payment orders.
--
-- Gateway purchases now create an immutable payment order, a coin allocation
-- backed by the net cash received, and a double-entry ledger row in one
-- transaction. Gateway spending consumes those allocations FIFO before it can
-- move the balance. This closes the gap where a gateway purchase was mirrored
-- to Firestore but could never be spent through the allocation-backed legacy
-- path.

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_key text NOT NULL UNIQUE CHECK (char_length(order_key) BETWEEN 3 AND 180),
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  provider text NOT NULL CHECK (provider IN ('stripe', 'paystack', 'manual', 'internal')),
  provider_payment_id text,
  provider_customer_id text,
  product_type text NOT NULL,
  product_id text,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  coins bigint NOT NULL DEFAULT 0 CHECK (coins >= 0),
  currency text NOT NULL DEFAULT 'USD_CENTS',
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded', 'disputed', 'canceled')
  ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  fulfilled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_orders_provider_payment
  ON public.payment_orders (provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_orders_uid_time
  ON public.payment_orders (firebase_uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_payment_orders_updated_at ON public.payment_orders;
CREATE TRIGGER trg_payment_orders_updated_at
  BEFORE UPDATE ON public.payment_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

CREATE TABLE IF NOT EXISTS public.coin_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_key text NOT NULL UNIQUE CHECK (char_length(allocation_key) BETWEEN 3 AND 180),
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  payment_order_id uuid REFERENCES public.payment_orders(id) ON DELETE RESTRICT,
  source_type text NOT NULL,
  source_id text,
  coins_original bigint NOT NULL CHECK (coins_original > 0),
  coins_remaining bigint NOT NULL CHECK (coins_remaining >= 0 AND coins_remaining <= coins_original),
  eligible_value_minor bigint NOT NULL CHECK (eligible_value_minor >= 0),
  remaining_value_minor bigint NOT NULL CHECK (remaining_value_minor >= 0 AND remaining_value_minor <= eligible_value_minor),
  currency text NOT NULL DEFAULT 'USD',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_coin_allocations_uid_fifo
  ON public.coin_allocations (firebase_uid, created_at ASC)
  WHERE coins_remaining > 0;

CREATE TABLE IF NOT EXISTS public.coin_spend_requests (
  idempotency_key text PRIMARY KEY CHECK (char_length(idempotency_key) BETWEEN 3 AND 180),
  firebase_uid text NOT NULL,
  coins_spent bigint NOT NULL CHECK (coins_spent > 0),
  value_minor bigint NOT NULL CHECK (value_minor >= 0),
  ledger_id uuid NOT NULL REFERENCES public.financial_ledger(id) ON DELETE RESTRICT,
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coin_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coin_spend_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_orders, public.coin_allocations, public.coin_spend_requests FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.payment_orders, public.coin_allocations, public.coin_spend_requests TO service_role;

DROP POLICY IF EXISTS payment_orders_service_role ON public.payment_orders;
CREATE POLICY payment_orders_service_role
  ON public.payment_orders FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS coin_allocations_service_role ON public.coin_allocations;
CREATE POLICY coin_allocations_service_role
  ON public.coin_allocations FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS coin_spend_requests_service_role ON public.coin_spend_requests;
CREATE POLICY coin_spend_requests_service_role
  ON public.coin_spend_requests FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Credit a purchase and create the allocation in one transaction. The generic
-- ledger RPC cannot do this: a crash between ledger and allocation would credit
-- a balance with no purchased backing.
CREATE OR REPLACE FUNCTION public.arvdoul_apply_coin_purchase(
  p_idempotency_key text,
  p_uid text,
  p_coins bigint,
  p_eligible_value_minor bigint,
  p_source_type text,
  p_source_id text,
  p_provider_payment_id text DEFAULT NULL,
  p_provider_event_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(ledger_id uuid, allocation_id uuid, applied boolean, balance_after bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.financial_ledger%ROWTYPE;
  v_balance bigint;
  v_ledger_id uuid;
  v_allocation_id uuid;
BEGIN
  IF p_coins IS NULL OR p_coins <= 0 THEN
    RAISE EXCEPTION 'coins must be strictly positive';
  END IF;
  IF p_eligible_value_minor IS NULL OR p_eligible_value_minor < 0 THEN
    RAISE EXCEPTION 'eligible value must be non-negative';
  END IF;
  IF p_idempotency_key IS NULL OR char_length(p_idempotency_key) < 3 THEN
    RAISE EXCEPTION 'idempotency key is required';
  END IF;

  SELECT * INTO v_existing
  FROM public.financial_ledger
  WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT available_minor INTO v_balance
    FROM public.wallet_balances
    WHERE firebase_uid = p_uid AND currency = 'COIN';
    SELECT id INTO v_allocation_id
    FROM public.coin_allocations
    WHERE allocation_key = p_idempotency_key;
    RETURN QUERY SELECT v_existing.id, v_allocation_id, false, v_balance;
    RETURN;
  END IF;

  INSERT INTO public.wallet_balances (firebase_uid, currency)
  VALUES (p_uid, 'COIN')
  ON CONFLICT (firebase_uid, currency) DO NOTHING;

  PERFORM 1 FROM public.wallet_balances
  WHERE firebase_uid = p_uid AND currency = 'COIN'
  FOR UPDATE;

  UPDATE public.wallet_balances
  SET available_minor = available_minor + p_coins,
      lifetime_earned_minor = lifetime_earned_minor + p_coins,
      updated_at = now()
  WHERE firebase_uid = p_uid AND currency = 'COIN'
  RETURNING available_minor INTO v_balance;

  INSERT INTO public.financial_ledger (
    idempotency_key, entry_type, currency, debit_account, credit_account,
    amount_minor, status, actor_uid, reference_type, reference_id,
    provider, provider_event_id, metadata
  ) VALUES (
    p_idempotency_key, 'coin_purchase', 'COIN', 'system:coin_issuance', p_uid,
    p_coins, 'settled', p_uid, p_source_type, p_source_id,
    'internal', p_provider_event_id,
    COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'eligibleValueMinor', p_eligible_value_minor,
      'providerPaymentId', p_provider_payment_id
    )
  )
  RETURNING id INTO v_ledger_id;

  INSERT INTO public.coin_allocations (
    allocation_key, firebase_uid, source_type, source_id,
    coins_original, coins_remaining, eligible_value_minor,
    remaining_value_minor, currency
  ) VALUES (
    p_idempotency_key, p_uid, p_source_type, p_source_id,
    p_coins, p_coins, p_eligible_value_minor,
    p_eligible_value_minor, 'USD'
  )
  RETURNING id INTO v_allocation_id;

  RETURN QUERY SELECT v_ledger_id, v_allocation_id, true, v_balance;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_apply_coin_purchase(text, text, bigint, bigint, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_apply_coin_purchase(text, text, bigint, bigint, text, text, text, text, jsonb) TO service_role;

-- Spend purchased allocations FIFO, debit the wallet, and write the ledger in
-- one transaction. A repeated idempotency key returns the original result.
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
  v_balance bigint;
  v_ledger_id uuid;
  v_alloc record;
  v_remaining bigint := p_coins;
  v_value_minor bigint := 0;
  v_take bigint;
  v_take_value bigint;
  v_parts jsonb := '[]'::jsonb;
BEGIN
  IF p_coins IS NULL OR p_coins <= 0 THEN
    RAISE EXCEPTION 'coins must be strictly positive';
  END IF;
  IF p_uid IS NULL OR p_credit_uid IS NULL OR p_uid = p_credit_uid THEN
    RAISE EXCEPTION 'valid distinct debit and credit accounts are required';
  END IF;

  SELECT * INTO v_existing
  FROM public.coin_spend_requests
  WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT available_minor INTO v_balance
    FROM public.wallet_balances
    WHERE firebase_uid = p_uid AND currency = 'COIN';
    RETURN QUERY SELECT v_existing.ledger_id, false, v_balance,
      v_existing.value_minor, v_existing.allocations;
    RETURN;
  END IF;

  -- A system/escrow refund is not a purchased spend. It credits the buyer's
  -- wallet and records the reversal, but it deliberately creates no purchased
  -- allocation: only the original spend's allocation restore can make those
  -- coins spendable again.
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

CREATE TABLE IF NOT EXISTS public.coin_reversal_requests (
  reversal_key text PRIMARY KEY CHECK (char_length(reversal_key) BETWEEN 3 AND 180),
  order_id uuid NOT NULL REFERENCES public.payment_orders(id) ON DELETE RESTRICT,
  reversal_amount_minor bigint NOT NULL CHECK (reversal_amount_minor > 0),
  coins_clawed bigint NOT NULL DEFAULT 0 CHECK (coins_clawed >= 0),
  unrecovered_coins bigint NOT NULL DEFAULT 0 CHECK (unrecovered_coins >= 0),
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
  restored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.coin_reversal_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coin_reversal_requests FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.coin_reversal_requests TO service_role;
DROP POLICY IF EXISTS coin_reversal_requests_service_role ON public.coin_reversal_requests;
CREATE POLICY coin_reversal_requests_service_role
  ON public.coin_reversal_requests FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.arvdoul_reverse_coin_purchase(
  p_provider text,
  p_provider_payment_id text,
  p_reversal_key text,
  p_reversal_amount_minor bigint,
  p_is_dispute boolean DEFAULT false,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(order_id uuid, coins_clawed bigint, unrecovered_coins bigint, applied boolean, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.payment_orders%ROWTYPE;
  v_existing public.coin_reversal_requests%ROWTYPE;
  v_requested bigint;
  v_available bigint;
  v_claw bigint;
  v_remaining bigint;
  v_take bigint;
  v_take_value bigint;
  v_alloc record;
  v_ledger_id uuid;
  v_status text;
  v_parts jsonb := '[]'::jsonb;
BEGIN
  IF p_reversal_amount_minor IS NULL OR p_reversal_amount_minor <= 0 THEN
    RAISE EXCEPTION 'reversal amount must be strictly positive';
  END IF;

  SELECT * INTO v_existing
  FROM public.coin_reversal_requests
  WHERE reversal_key = p_reversal_key;
  IF FOUND THEN
    SELECT status INTO v_status FROM public.payment_orders WHERE id = v_existing.order_id;
    RETURN QUERY SELECT v_existing.order_id, v_existing.coins_clawed,
      v_existing.unrecovered_coins, false, v_status;
    RETURN;
  END IF;

  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider = p_provider
    AND provider_payment_id = p_provider_payment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_ORDER_NOT_FOUND';
  END IF;

  v_requested := LEAST(
    v_order.coins,
    floor((v_order.coins::numeric * p_reversal_amount_minor) / GREATEST(1, v_order.amount_minor))::bigint
  );

  INSERT INTO public.wallet_balances (firebase_uid, currency)
  VALUES (v_order.firebase_uid, 'COIN')
  ON CONFLICT (firebase_uid, currency) DO NOTHING;
  PERFORM 1 FROM public.wallet_balances
  WHERE firebase_uid = v_order.firebase_uid AND currency = 'COIN'
  FOR UPDATE;
  SELECT available_minor INTO v_available
  FROM public.wallet_balances
  WHERE firebase_uid = v_order.firebase_uid AND currency = 'COIN';
  v_available := GREATEST(0, COALESCE(v_available, 0));
  v_claw := LEAST(v_available, v_requested);
  v_remaining := v_claw;

  IF v_claw > 0 THEN
    UPDATE public.wallet_balances
    SET available_minor = available_minor - v_claw,
        updated_at = now()
    WHERE firebase_uid = v_order.firebase_uid AND currency = 'COIN';
  END IF;

  -- Consume the same purchased lots this order created. A partially spent lot
  -- cannot be clawed back twice: only its remaining units are available.
  FOR v_alloc IN
    SELECT id, coins_remaining, remaining_value_minor
    FROM public.coin_allocations
    WHERE firebase_uid = v_order.firebase_uid
      AND source_id = p_provider_payment_id
      AND coins_remaining > 0
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_alloc.coins_remaining, v_remaining);
    v_take_value := floor((v_alloc.remaining_value_minor::numeric * v_take) / v_alloc.coins_remaining)::bigint;
    UPDATE public.coin_allocations
    SET coins_remaining = coins_remaining - v_take,
        remaining_value_minor = GREATEST(0, remaining_value_minor - v_take_value),
        updated_at = now()
    WHERE id = v_alloc.id;
    v_parts := v_parts || jsonb_build_array(jsonb_build_object(
      'allocationId', v_alloc.id,
      'coins', v_take,
      'valueMinor', v_take_value
    ));
    v_remaining := v_remaining - v_take;
  END LOOP;

  IF v_claw > 0 THEN
    INSERT INTO public.financial_ledger (
      idempotency_key, entry_type, currency, debit_account, credit_account,
      amount_minor, status, actor_uid, reference_type, reference_id,
      provider, provider_event_id, metadata
    ) VALUES (
      p_reversal_key, CASE WHEN p_is_dispute THEN 'chargeback' ELSE 'refund' END,
      'COIN', v_order.firebase_uid, 'system:chargeback', v_claw, 'settled',
      v_order.firebase_uid, 'payment_reversal', p_provider_payment_id,
      p_provider, p_reversal_key,
      COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
        'orderId', v_order.id,
        'requestedCoins', v_requested
      )
    ) RETURNING id INTO v_ledger_id;
  END IF;

  v_status := CASE
    WHEN p_is_dispute THEN 'disputed'
    WHEN v_order.refunded_minor + p_reversal_amount_minor >= v_order.amount_minor THEN 'refunded'
    ELSE 'partially_refunded'
  END;

  UPDATE public.payment_orders
  SET refunded_minor = refunded_minor + p_reversal_amount_minor,
      status = v_status,
      updated_at = now()
  WHERE id = v_order.id;

  INSERT INTO public.coin_reversal_requests (
    reversal_key, order_id, reversal_amount_minor, coins_clawed, unrecovered_coins, allocations
  ) VALUES (
    p_reversal_key, v_order.id, p_reversal_amount_minor, v_claw,
    GREATEST(0, v_requested - v_claw), v_parts
  );

  RETURN QUERY SELECT v_order.id, v_claw, GREATEST(0, v_requested - v_claw), true, v_status;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_reverse_coin_purchase(text, text, text, bigint, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_reverse_coin_purchase(text, text, text, bigint, boolean, jsonb) TO service_role;

-- A won dispute is a full reversal of the temporary clawback. Restore the
-- wallet and the exact allocation units removed by the dispute; without the
-- allocation restore the returned coins would be unspendable.
CREATE OR REPLACE FUNCTION public.arvdoul_restore_coin_reversal(
  p_reversal_key text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(restored boolean, coins_restored bigint, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rev public.coin_reversal_requests%ROWTYPE;
  v_order public.payment_orders%ROWTYPE;
  v_part jsonb;
  v_alloc_id uuid;
  v_coins bigint;
  v_value bigint;
  v_status text;
BEGIN
  SELECT * INTO v_rev
  FROM public.coin_reversal_requests
  WHERE reversal_key = p_reversal_key
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0::bigint, 'not_found'::text;
    RETURN;
  END IF;
  IF v_rev.restored_at IS NOT NULL THEN
    SELECT p.status INTO v_status FROM public.payment_orders p WHERE p.id = v_rev.order_id;
    RETURN QUERY SELECT false, 0::bigint, v_status;
    RETURN;
  END IF;

  IF v_rev.coins_clawed > 0 THEN
    UPDATE public.wallet_balances
    SET available_minor = available_minor + v_rev.coins_clawed,
        updated_at = now()
    WHERE firebase_uid = (SELECT firebase_uid FROM public.payment_orders WHERE id = v_rev.order_id)
      AND currency = 'COIN';
    INSERT INTO public.financial_ledger (
      idempotency_key, entry_type, currency, debit_account, credit_account,
      amount_minor, status, actor_uid, reference_type, reference_id,
      provider, metadata
    ) VALUES (
      p_reversal_key || ':restore', 'admin_adjustment', 'COIN', 'system:chargeback',
      (SELECT firebase_uid FROM public.payment_orders WHERE id = v_rev.order_id),
      v_rev.coins_clawed, 'settled',
      (SELECT firebase_uid FROM public.payment_orders WHERE id = v_rev.order_id),
      'payment_reversal_restore', v_rev.reversal_key, 'internal',
      COALESCE(p_metadata, '{}'::jsonb)
    );
  END IF;

  FOR v_part IN SELECT * FROM jsonb_array_elements(v_rev.allocations)
  LOOP
    v_alloc_id := (v_part->>'allocationId')::uuid;
    v_coins := GREATEST(0, COALESCE((v_part->>'coins')::bigint, 0));
    v_value := GREATEST(0, COALESCE((v_part->>'valueMinor')::bigint, 0));
    IF v_coins > 0 THEN
      UPDATE public.coin_allocations
      SET coins_remaining = LEAST(coins_original, coins_remaining + v_coins),
          remaining_value_minor = LEAST(eligible_value_minor, remaining_value_minor + v_value),
          updated_at = now()
      WHERE id = v_alloc_id;
    END IF;
  END LOOP;

  UPDATE public.coin_reversal_requests
  SET restored_at = now()
  WHERE reversal_key = p_reversal_key;
  UPDATE public.payment_orders
  SET status = 'succeeded', refunded_minor = GREATEST(0, refunded_minor - v_rev.reversal_amount_minor), updated_at = now()
  WHERE id = v_rev.order_id
  RETURNING * INTO v_order;

  RETURN QUERY SELECT true, v_rev.coins_clawed, v_order.status;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_restore_coin_reversal(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_restore_coin_reversal(text, jsonb) TO service_role;
