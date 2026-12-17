-- supabase/migrations/20261217000001_arvdoul_dual_backend_core.sql
--
-- Additive, idempotent PostgreSQL core schema for Arvdoul's dual-backend
-- coordination layer (Firebase Spark Auth/Firestore/RTDB + Supabase Free Storage/SQL).
-- Target Supabase project: pnwyyaqgmghlwkyxrgsu (West EU - Paris).
-- Target Firebase project: arvdoul-8057b (Spark / us-central1).
--
-- Design boundary:
-- - Firebase Auth owns identity & ID tokens; Firestore remains authoritative
--   for social graph, user profiles, feeds, messages, moderation, and coin ledger.
-- - PostgreSQL here owns durable media asset metadata, cross-backend outbox/inbox
--   idempotency, notification push retry/dead-letter queues, push device token
--   hygiene, and cross-provider account export/deletion lifecycle tracking.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Trigger helper (locked search_path per PostgreSQL security best practice)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arvdoul_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Media assets registry (tracks Supabase Storage objects owned by Firebase UIDs)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  bucket_id text NOT NULL CHECK (char_length(bucket_id) BETWEEN 1 AND 64),
  object_key text NOT NULL CHECK (char_length(object_key) BETWEEN 1 AND 512),
  storage_path text GENERATED ALWAYS AS (bucket_id || '/' || object_key) STORED,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'avatar', 'post', 'video', 'story', 'message', 'comment',
      'community', 'event', 'sound', 'audio_export', 'verification',
      'moderation', 'temp', 'user_doc'
    )
  ),
  entity_id text,
  visibility text NOT NULL DEFAULT 'public' CHECK (
    visibility IN (
      'public', 'followers', 'friends', 'connections',
      'close_circle', 'selected', 'only_me', 'private'
    )
  ),
  mime_type text,
  byte_size bigint CHECK (byte_size IS NULL OR (byte_size >= 0 AND byte_size <= 52428800)),
  moderation_status text NOT NULL DEFAULT 'pending' CHECK (
    moderation_status IN ('pending', 'approved', 'flagged', 'rejected', 'removed')
  ),
  status text NOT NULL DEFAULT 'pending_upload' CHECK (
    status IN ('pending_upload', 'active', 'pending_delete', 'deleted', 'orphaned')
  ),
  expires_at timestamptz,
  deleted_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_media_assets_bucket_key UNIQUE (bucket_id, object_key)
);

CREATE INDEX IF NOT EXISTS idx_media_assets_owner_status_created
  ON public.media_assets (firebase_uid, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_media_assets_entity
  ON public.media_assets (entity_type, entity_id)
  WHERE entity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_media_assets_cleanup
  ON public.media_assets (status, expires_at)
  WHERE status IN ('pending_upload', 'pending_delete', 'orphaned');

DROP TRIGGER IF EXISTS trg_media_assets_updated_at ON public.media_assets;
CREATE TRIGGER trg_media_assets_updated_at
  BEFORE UPDATE ON public.media_assets
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Durable cross-backend outbox & idempotent inbox
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cross_backend_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  event_type text NOT NULL,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cross_backend_outbox_dispatch
  ON public.cross_backend_outbox (status, next_retry_at, created_at)
  WHERE status IN ('pending', 'failed');

DROP TRIGGER IF EXISTS trg_cross_backend_outbox_updated_at ON public.cross_backend_outbox;
CREATE TRIGGER trg_cross_backend_outbox_updated_at
  BEFORE UPDATE ON public.cross_backend_outbox
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

CREATE TABLE IF NOT EXISTS public.cross_backend_inbox (
  event_id text PRIMARY KEY,
  consumer_name text NOT NULL,
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cross_backend_inbox_consumer_time
  ON public.cross_backend_inbox (consumer_name, processed_at DESC);

-- ---------------------------------------------------------------------------
-- 3. Notification delivery queue & device push token hygiene
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_dispatch_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  recipient_uid text NOT NULL CHECK (char_length(recipient_uid) BETWEEN 1 AND 128),
  notification_id text,
  event_type text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('in_app', 'fcm', 'web_push')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'processing', 'sent', 'failed', 'dead_letter', 'skipped')
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_dispatch_pending
  ON public.notification_dispatch_queue (status, next_retry_at)
  WHERE status IN ('queued', 'failed');

CREATE INDEX IF NOT EXISTS idx_notification_dispatch_recipient
  ON public.notification_dispatch_queue (recipient_uid, created_at DESC);

DROP TRIGGER IF EXISTS trg_notification_dispatch_queue_updated_at ON public.notification_dispatch_queue;
CREATE TRIGGER trg_notification_dispatch_queue_updated_at
  BEFORE UPDATE ON public.notification_dispatch_queue
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

CREATE TABLE IF NOT EXISTS public.push_device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  device_id text NOT NULL CHECK (char_length(device_id) BETWEEN 1 AND 128),
  platform text NOT NULL CHECK (platform IN ('web', 'ios', 'android')),
  token_hash text NOT NULL,
  token_value text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_push_device_tokens_owner_device UNIQUE (firebase_uid, device_id)
);

CREATE INDEX IF NOT EXISTS idx_push_device_tokens_active_uid
  ON public.push_device_tokens (firebase_uid, is_active)
  WHERE is_active = true;

DROP TRIGGER IF EXISTS trg_push_device_tokens_updated_at ON public.push_device_tokens;
CREATE TRIGGER trg_push_device_tokens_updated_at
  BEFORE UPDATE ON public.push_device_tokens
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Account lifecycle coordination (GDPR export & cross-backend deletion)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_lifecycle_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  firebase_uid text NOT NULL CHECK (char_length(firebase_uid) BETWEEN 1 AND 128),
  job_type text NOT NULL CHECK (job_type IN ('export', 'delete')),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'in_progress', 'partial', 'completed', 'failed')
  ),
  firebase_cleaned boolean NOT NULL DEFAULT false,
  supabase_media_cleaned boolean NOT NULL DEFAULT false,
  deleted_object_count integer NOT NULL DEFAULT 0 CHECK (deleted_object_count >= 0),
  last_error text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_account_lifecycle_jobs_uid_status
  ON public.account_lifecycle_jobs (firebase_uid, job_type, status);

DROP TRIGGER IF EXISTS trg_account_lifecycle_jobs_updated_at ON public.account_lifecycle_jobs;
CREATE TRIGGER trg_account_lifecycle_jobs_updated_at
  BEFORE UPDATE ON public.account_lifecycle_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.arvdoul_touch_updated_at();

-- ---------------------------------------------------------------------------
-- 5. Strict Row-Level Security (fail-closed for browser anon/authenticated;
--    all writes & cross-backend reads flow through verified Edge Functions / Express
--    using Supabase service_role).
-- ---------------------------------------------------------------------------
ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cross_backend_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cross_backend_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_dispatch_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_device_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_lifecycle_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.media_assets,
  public.cross_backend_outbox,
  public.cross_backend_inbox,
  public.notification_dispatch_queue,
  public.push_device_tokens,
  public.account_lifecycle_jobs
FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS media_assets_service_role ON public.media_assets;
CREATE POLICY media_assets_service_role
  ON public.media_assets
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS cross_backend_outbox_service_role ON public.cross_backend_outbox;
CREATE POLICY cross_backend_outbox_service_role
  ON public.cross_backend_outbox
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS cross_backend_inbox_service_role ON public.cross_backend_inbox;
CREATE POLICY cross_backend_inbox_service_role
  ON public.cross_backend_inbox
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS notification_dispatch_queue_service_role ON public.notification_dispatch_queue;
CREATE POLICY notification_dispatch_queue_service_role
  ON public.notification_dispatch_queue
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS push_device_tokens_service_role ON public.push_device_tokens;
CREATE POLICY push_device_tokens_service_role
  ON public.push_device_tokens
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS account_lifecycle_jobs_service_role ON public.account_lifecycle_jobs;
CREATE POLICY account_lifecycle_jobs_service_role
  ON public.account_lifecycle_jobs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
