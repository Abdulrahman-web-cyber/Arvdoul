-- Atomic ad-dispute resolution. The handler read the account balance, added
-- the refund in JavaScript and wrote an absolute balance. A delivery event
-- charging the same account between that read and write was silently lost.
-- Claiming the dispute row also has to happen in the same transaction as the
-- refund, or a second admin can pass the pre-check.

CREATE OR REPLACE FUNCTION public.arvdoul_resolve_ad_dispute(
  p_dispute_id uuid,
  p_decision text,
  p_resolution_notes text,
  p_admin_uid text
)
RETURNS TABLE(applied boolean, refund_minor bigint, balance_after bigint, account_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dispute public.ad_billing_ledger%ROWTYPE;
  v_account public.ad_accounts%ROWTYPE;
  v_campaign public.ad_campaigns%ROWTYPE;
  v_max_refund bigint;
  v_campaign_refunded bigint := 0;
  v_refund bigint := 0;
  v_refund_id uuid;
BEGIN
  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid decision';
  END IF;

  SELECT * INTO v_dispute
  FROM public.ad_billing_ledger
  WHERE id = p_dispute_id AND entry_type = 'dispute_hold'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DISPUTE_NOT_FOUND';
  END IF;
  IF v_dispute.status <> 'disputed' THEN
    RAISE EXCEPTION 'DISPUTE_ALREADY_RESOLVED';
  END IF;

  -- Lock order matches arvdoul_charge_ad_delivery: campaign, then account.
  IF v_dispute.campaign_id IS NOT NULL THEN
    SELECT * INTO v_campaign
    FROM public.ad_campaigns
    WHERE id = v_dispute.campaign_id
    FOR UPDATE;
  END IF;

  SELECT * INTO v_account
  FROM public.ad_accounts
  WHERE id = v_dispute.ad_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AD_ACCOUNT_NOT_FOUND';
  END IF;

  v_max_refund := LEAST(
    GREATEST(0, v_dispute.amount_minor),
    GREATEST(0, v_account.total_spent_minor)
  );
  IF v_dispute.campaign_id IS NOT NULL THEN
    -- `campaign.spent_minor` is lifetime spend and is not reduced by a refund.
    -- Subtract every prior refund for this campaign so repeated disputes cannot
    -- refund the same spend again.
    SELECT COALESCE(SUM(amount_minor), 0)::bigint INTO v_campaign_refunded
    FROM public.ad_billing_ledger
    WHERE campaign_id = v_dispute.campaign_id
      AND entry_type = 'refund'
      AND status IN ('refunded', 'disputed');
    v_max_refund := LEAST(
      v_max_refund,
      GREATEST(0, COALESCE(v_campaign.spent_minor, 0) - v_campaign_refunded)
    );
  END IF;

  IF p_decision = 'approved' THEN
    v_refund := GREATEST(0, v_max_refund);
    IF v_refund > 0 THEN
      INSERT INTO public.ad_billing_ledger (
        idempotency_key, ad_account_id, campaign_id, entry_type, amount_minor,
        currency, status, metadata
      ) VALUES (
        'ad_refund_' || p_dispute_id::text, v_account.id, v_dispute.campaign_id,
        'refund', v_refund, v_account.currency, 'refunded',
        jsonb_build_object('disputeId', p_dispute_id, 'resolvedBy', p_admin_uid)
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id INTO v_refund_id;

      IF v_refund_id IS NULL THEN
        RAISE EXCEPTION 'REFUND_ALREADY_RECORDED';
      END IF;

      UPDATE public.ad_accounts
      SET balance_minor = balance_minor + v_refund,
          total_spent_minor = GREATEST(0, total_spent_minor - v_refund),
          updated_at = now()
      WHERE id = v_account.id
      RETURNING * INTO v_account;
    END IF;
  END IF;

  UPDATE public.ad_billing_ledger
  SET status = CASE WHEN p_decision = 'approved' THEN 'refunded' ELSE 'settled' END,
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'disputeStatus', p_decision,
        'resolutionNotes', COALESCE(p_resolution_notes, ''),
        'resolvedBy', p_admin_uid,
        'resolvedAt', now(),
        'refundMinor', v_refund
      )
  WHERE id = v_dispute.id;

  RETURN QUERY SELECT true, v_refund, v_account.balance_minor, v_account.id;
END;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_resolve_ad_dispute(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_resolve_ad_dispute(uuid, text, text, text) TO service_role;
