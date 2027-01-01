-- Ad campaign lifecycle hardening (financial integrity).
--
-- 1) The atomic charge RPC is the server boundary. It already re-checks status
--    and account standing under row locks, but it ignored the campaign schedule
--    window, so a campaign left `active` past `ends_at` could still be charged
--    by any caller that skipped the handler's eligibility read. Add the window.
-- 2) Nothing transitioned an expired `active` campaign out of `active`, so its
--    state (and reporting) stayed wrong forever. `arvdoul_expire_ad_campaigns`
--    is the idempotent, scheduled writer that completes due campaigns.

CREATE OR REPLACE FUNCTION public.arvdoul_charge_ad_delivery(
  p_campaign_id uuid,
  p_event_id uuid,
  p_event_type text,
  p_amount_minor bigint,
  p_idempotency_key text,
  p_revenue_key text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(applied boolean, balance_after bigint, ledger_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_campaign public.ad_campaigns%ROWTYPE;
  v_account public.ad_accounts%ROWTYPE;
  v_ledger_id uuid;
  v_charge bigint := GREATEST(0, COALESCE(p_amount_minor, 0));
  v_remaining bigint;
  v_daily_remaining bigint;
  v_day_spent bigint;
  v_budget_type text;
  v_fee bigint;
  v_reserve bigint;
  v_net_profit bigint;
BEGIN
  IF p_event_type NOT IN ('impression', 'click', 'conversion') THEN
    RAISE EXCEPTION 'invalid event type';
  END IF;
  IF p_revenue_key IS NULL OR char_length(p_revenue_key) < 3 THEN
    RAISE EXCEPTION 'revenue key required';
  END IF;

  SELECT * INTO v_campaign
  FROM public.ad_campaigns
  WHERE id = p_campaign_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'campaign not found';
  END IF;

  SELECT * INTO v_account
  FROM public.ad_accounts
  WHERE id = v_campaign.ad_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ad account not found';
  END IF;

  v_remaining := GREATEST(0, COALESCE(v_campaign.budget_total_minor, 0) - COALESCE(v_campaign.spent_minor, 0));
  -- A handler read can race a pause/suspension. Re-check under the row locks
  -- so a suspended account or paused campaign is never charged.
  IF v_campaign.status <> 'active'
     OR v_account.status IN ('suspended', 'restricted')
     OR (v_campaign.starts_at IS NOT NULL AND v_campaign.starts_at > now())
     OR (v_campaign.ends_at IS NOT NULL AND v_campaign.ends_at <= now()) THEN
    v_charge := 0;
  END IF;
  v_budget_type := lower(COALESCE(v_campaign.creative->>'budgetType', 'daily'));
  IF v_budget_type = 'daily' THEN
    SELECT COALESCE(SUM(amount_minor), 0)::bigint INTO v_day_spent
    FROM public.ad_billing_ledger
    WHERE campaign_id = v_campaign.id
      AND entry_type = 'spend'
      AND status = 'settled'
      AND created_at >= date_trunc('day', now());
    -- A legacy daily campaign may have no daily figure stored; cap it at the
    -- total budget rather than at zero, which would silently stop billing.
    v_daily_remaining := GREATEST(0,
      COALESCE(NULLIF(v_campaign.budget_daily_minor, 0), v_campaign.budget_total_minor, 0) - v_day_spent
    );
  ELSE
    v_daily_remaining := v_charge;
  END IF;

  IF v_charge > 0 AND (
    v_account.balance_minor < v_charge
    OR v_remaining < v_charge
    OR v_daily_remaining < v_charge
  ) THEN
    v_charge := 0;
  END IF;

  IF v_charge > 0 THEN
    INSERT INTO public.ad_billing_ledger (
      idempotency_key, ad_account_id, campaign_id, entry_type, amount_minor,
      currency, status, metadata
    ) VALUES (
      p_idempotency_key, v_account.id, v_campaign.id, 'spend', v_charge,
      v_account.currency, 'settled', COALESCE(p_metadata, '{}'::jsonb)
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_ledger_id;

    IF v_ledger_id IS NULL THEN
      RETURN QUERY SELECT false, v_account.balance_minor, NULL::uuid;
      RETURN;
    END IF;

    UPDATE public.ad_accounts
    SET balance_minor = balance_minor - v_charge,
        total_spent_minor = total_spent_minor + v_charge,
        updated_at = now()
    WHERE id = v_account.id
    RETURNING balance_minor INTO v_account.balance_minor;
  END IF;

  IF p_event_id IS NOT NULL THEN
    UPDATE public.ad_delivery_events
    SET billed_minor = v_charge
    WHERE id = p_event_id AND campaign_id = p_campaign_id;
  END IF;

  IF v_charge > 0 THEN
    v_fee := GREATEST(1, CEIL(v_charge * 0.03)::bigint);
    v_reserve := GREATEST(1, CEIL(v_charge * 0.06)::bigint);
    v_net_profit := GREATEST(0, v_charge - v_fee - v_reserve);
    INSERT INTO public.platform_revenue_entries (
      idempotency_key, entry_type, accounting_category, firebase_uid,
      reference_type, reference_id, currency, gross_minor, stripe_fee_minor,
      reserve_minor, coin_liability_minor, creator_share_minor,
      net_revenue_minor, net_profit_minor, margin_bps, metadata
    ) VALUES (
      p_revenue_key, 'ad_delivery', 'ad_delivery', v_campaign.owner_uid,
      'ad_campaign', v_campaign.id::text, 'USD', v_charge, v_fee,
      v_reserve, 0, 0, v_charge, v_net_profit,
      ROUND(v_net_profit * 10000.0 / v_charge)::integer,
      COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
        'budgetType', v_budget_type,
        'daySpentMinor', v_day_spent
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  UPDATE public.ad_campaigns
  SET spent_minor = COALESCE(spent_minor, 0) + v_charge,
      impressions = COALESCE(impressions, 0) + CASE WHEN p_event_type = 'impression' THEN 1 ELSE 0 END,
      clicks = COALESCE(clicks, 0) + CASE WHEN p_event_type = 'click' THEN 1 ELSE 0 END,
      conversions = COALESCE(conversions, 0) + CASE WHEN p_event_type = 'conversion' THEN 1 ELSE 0 END,
      updated_at = now()
  WHERE id = v_campaign.id;

  RETURN QUERY SELECT v_charge > 0, v_account.balance_minor, v_ledger_id;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_charge_ad_delivery(uuid, uuid, text, bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_charge_ad_delivery(uuid, uuid, text, bigint, text, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.arvdoul_expire_ad_campaigns()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  WITH ended AS (
    UPDATE public.ad_campaigns
    SET status = 'completed',
        updated_at = now()
    WHERE status = 'active'
      AND ends_at IS NOT NULL
      AND ends_at <= now()
    RETURNING id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_ids FROM ended;

  RETURN jsonb_build_object(
    'status', 'ok',
    'ended_count', COALESCE(array_length(v_ids, 1), 0),
    'ended_ids', to_jsonb(v_ids),
    'expired_at', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_expire_ad_campaigns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_expire_ad_campaigns() TO service_role;

INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('ad_campaign_expiry', '*/15 * * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
