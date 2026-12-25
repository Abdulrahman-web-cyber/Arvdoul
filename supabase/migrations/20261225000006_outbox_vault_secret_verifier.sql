-- Verify the worker invocation secret against Supabase Vault.
-- The secret is never exposed to the browser or returned by this RPC.
CREATE OR REPLACE FUNCTION public.arvdoul_verify_outbox_cron_secret(p_secret text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, vault, pg_temp
AS $$
  SELECT COALESCE(
    EXISTS (
      SELECT 1
      FROM vault.decrypted_secrets
      WHERE name = 'outbox_cron_secret'
        AND char_length(decrypted_secret) >= 32
        AND decrypted_secret = p_secret
    ),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.arvdoul_verify_outbox_cron_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_verify_outbox_cron_secret(text) TO service_role;

CREATE OR REPLACE FUNCTION public.arvdoul_outbox_cron_secret_configured()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, vault, pg_temp
AS $$
  SELECT COALESCE(
    EXISTS (
      SELECT 1
      FROM vault.decrypted_secrets
      WHERE name = 'outbox_cron_secret'
        AND char_length(decrypted_secret) >= 32
    ),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.arvdoul_outbox_cron_secret_configured() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arvdoul_outbox_cron_secret_configured() TO service_role;
