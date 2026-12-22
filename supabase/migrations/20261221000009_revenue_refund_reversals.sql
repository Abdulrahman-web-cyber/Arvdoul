-- Refunds and chargebacks must reduce reported revenue. Refund rows are stored
-- positive (the schema checks gross_minor >= 0) and identified by entry_type,
-- so the totals function subtracts them instead of adding them.
--
-- `arvdoul_reverse_coin_purchase` / `arvdoul_restore_coin_reversal` cannot write
-- these rows themselves without duplicating the original-entry lookup; the
-- commerce webhook writes `revenue_refund_*` and `revenue_restore_*` next to the
-- ledger reversal. This function is the single reader.

CREATE OR REPLACE FUNCTION public.arvdoul_financial_totals()
RETURNS TABLE(gross_minor bigint, net_profit_minor bigint, entry_count bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    COALESCE(SUM(
      CASE
        WHEN entry_type IN ('refund', 'chargeback') THEN -gross_minor
        ELSE gross_minor
      END
    ), 0)::bigint,
    COALESCE(SUM(net_profit_minor), 0)::bigint,
    COUNT(*)::bigint
  FROM public.platform_revenue_entries;
$$;

REVOKE ALL ON FUNCTION public.arvdoul_financial_totals() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_financial_totals() TO service_role;
