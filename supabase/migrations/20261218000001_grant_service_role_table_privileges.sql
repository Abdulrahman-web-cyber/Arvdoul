-- =============================================================================
-- ARVDOUL — GRANT SERVICE_ROLE PRIVILEGES ON DUAL-BACKEND CORE TABLES
-- Resolves PostgreSQL 42501 ("permission denied for table media_assets")
-- after initial REVOKE ALL FROM PUBLIC, anon, authenticated in 20261217000001.
-- =============================================================================

GRANT USAGE ON SCHEMA public TO service_role;

GRANT ALL PRIVILEGES ON TABLE
  public.media_assets,
  public.cross_backend_outbox,
  public.cross_backend_inbox,
  public.notification_dispatch_queue,
  public.push_device_tokens,
  public.account_lifecycle_jobs
TO service_role;

GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
