-- ============================================================================
-- Migration: 20261218000001_grant_service_role_table_privileges.sql
-- Purpose: Ensure `service_role` retains explicit schema/table/sequence/function
--          privileges on Arvdoul's dual-backend PostgreSQL tables after
--          `REVOKE ALL ... FROM PUBLIC, anon, authenticated`.
-- ============================================================================

begin;

grant usage on schema public to service_role;

grant all privileges on table public.media_assets to service_role;
grant all privileges on table public.cross_backend_outbox to service_role;
grant all privileges on table public.cross_backend_inbox to service_role;
grant all privileges on table public.notification_dispatch_queue to service_role;
grant all privileges on table public.push_device_tokens to service_role;
grant all privileges on table public.account_lifecycle_jobs to service_role;

grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

commit;
