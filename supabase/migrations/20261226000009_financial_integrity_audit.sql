-- Financial integrity audit reads only the authoritative PostgreSQL ledger.
-- It compares each user wallet projection and lifetime totals to immutable
-- settled ledger movements; it never repairs balances or mutates ledger rows.
CREATE OR REPLACE FUNCTION public.arvdoul_audit_financial_integrity()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH applied_entries AS (
    SELECT id, currency, debit_account, credit_account, amount_minor
    FROM public.financial_ledger
    WHERE status IN ('settled', 'refunded', 'disputed')
  ),
  movements AS (
    SELECT
      credit_account AS firebase_uid,
      currency,
      amount_minor::numeric AS delta_minor,
      amount_minor::numeric AS earned_minor,
      0::numeric AS spent_minor
    FROM applied_entries
    WHERE credit_account NOT LIKE 'system:%'
      AND credit_account NOT LIKE 'provider:%'
    UNION ALL
    SELECT
      debit_account AS firebase_uid,
      currency,
      -amount_minor::numeric AS delta_minor,
      0::numeric AS earned_minor,
      amount_minor::numeric AS spent_minor
    FROM applied_entries
    WHERE debit_account NOT LIKE 'system:%'
      AND debit_account NOT LIKE 'provider:%'
  ),
  expected AS (
    SELECT
      firebase_uid,
      currency,
      SUM(delta_minor)::bigint AS expected_available_minor,
      SUM(earned_minor)::bigint AS expected_lifetime_earned_minor,
      SUM(spent_minor)::bigint AS expected_lifetime_spent_minor
    FROM movements
    GROUP BY firebase_uid, currency
  ),
  account_keys AS (
    SELECT firebase_uid, currency FROM expected
    UNION
    SELECT firebase_uid, currency FROM public.wallet_balances
  ),
  comparison AS (
    SELECT
      keys.firebase_uid,
      keys.currency,
      COALESCE(expected.expected_available_minor, 0) AS expected_available_minor,
      COALESCE(expected.expected_lifetime_earned_minor, 0) AS expected_lifetime_earned_minor,
      COALESCE(expected.expected_lifetime_spent_minor, 0) AS expected_lifetime_spent_minor,
      COALESCE(wallet.available_minor, 0) AS actual_available_minor,
      COALESCE(wallet.lifetime_earned_minor, 0) AS actual_lifetime_earned_minor,
      COALESCE(wallet.lifetime_spent_minor, 0) AS actual_lifetime_spent_minor,
      wallet.firebase_uid IS NULL AS missing_wallet
    FROM account_keys AS keys
    LEFT JOIN expected
      ON expected.firebase_uid = keys.firebase_uid
     AND expected.currency = keys.currency
    LEFT JOIN public.wallet_balances AS wallet
      ON wallet.firebase_uid = keys.firebase_uid
     AND wallet.currency = keys.currency
  ),
  anomalies AS (
    SELECT *
    FROM comparison
    WHERE missing_wallet
       OR expected_available_minor <> actual_available_minor
       OR expected_lifetime_earned_minor <> actual_lifetime_earned_minor
       OR expected_lifetime_spent_minor <> actual_lifetime_spent_minor
  )
  SELECT jsonb_build_object(
    'status', CASE WHEN (SELECT COUNT(*) FROM anomalies) = 0 THEN 'clean' ELSE 'anomaly' END,
    'ledger_entries_scanned', (SELECT COUNT(*) FROM applied_entries),
    'wallets_checked', (SELECT COUNT(*) FROM comparison),
    'anomaly_count', (SELECT COUNT(*) FROM anomalies),
    'sample', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'firebase_uid', firebase_uid,
        'currency', currency,
        'expected_available_minor', expected_available_minor,
        'actual_available_minor', actual_available_minor,
        'expected_lifetime_earned_minor', expected_lifetime_earned_minor,
        'actual_lifetime_earned_minor', actual_lifetime_earned_minor,
        'expected_lifetime_spent_minor', expected_lifetime_spent_minor,
        'actual_lifetime_spent_minor', actual_lifetime_spent_minor,
        'missing_wallet', missing_wallet
      ))
      FROM (SELECT * FROM anomalies ORDER BY firebase_uid, currency LIMIT 25) AS sample_rows
    ), '[]'::jsonb),
    'audited_at', now()
  );
$$;

REVOKE ALL ON FUNCTION public.arvdoul_audit_financial_integrity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_audit_financial_integrity() TO service_role;

INSERT INTO public.scheduled_jobs (job_name, schedule_expr, target_function, enabled)
VALUES ('financial_integrity_audit', '0 */12 * * *', 'outbox-worker', true)
ON CONFLICT (job_name) DO NOTHING;
