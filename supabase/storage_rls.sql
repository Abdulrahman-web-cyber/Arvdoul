-- Arvdoul Supabase Storage Buckets & Row-Level Security (RLS) Migration
--
-- Architecture:
--   - Firebase Authentication UID is Arvdoul's canonical universal identity.
--   - Privileged storage operations (minting signed upload URLs, minting
--     short-lived signed download URLs for private media, overwriting, and
--     deleting objects) are authenticated via Firebase ID tokens and
--     authorized against Firestore rules semantics in Arvdoul's Node server
--     (`server/mediaAuth.ts` & `server/supabaseStorage.ts`) using the server-
--     only `SUPABASE_SECRET_KEY`.
--   - Direct anonymous/publishable-key client INSERT, UPDATE, DELETE, and
--     private-bucket SELECT/LIST against `storage.objects` are explicitly
--     denied so no client can bypass Firebase token verification, upload
--     malicious files (e.g. SVG/HTML/executables), overwrite existing media,
--     or tamper with another user's objects.

-- 1. Provision / normalize all Arvdoul buckets (idempotent)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  -- Public-read CDN buckets (writes/deletes strictly server-authorized via signed upload URLs)
  ('avatars', 'avatars', true, 10485760, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif'
  ]),
  ('posts', 'posts', true, 52428800, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif',
    'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/x-msvideo',
    'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/flac', 'audio/opus'
  ]),
  ('videos', 'videos', true, 52428800, ARRAY[
    'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/x-msvideo'
  ]),
  ('thumbnails', 'thumbnails', true, 10485760, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'
  ]),
  ('sounds', 'sounds', true, 26214400, ARRAY[
    'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/flac', 'audio/opus'
  ]),
  ('comments', 'comments', true, 26214400, ARRAY[
    'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/opus'
  ]),
  ('events', 'events', true, 26214400, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif'
  ]),

  -- Private buckets (public = false; read strictly via short-lived server-authorized signed URLs)
  ('stories', 'stories', false, 52428800, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif',
    'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime',
    'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/opus'
  ]),
  ('messages', 'messages', false, 26214400, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif',
    'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/x-msvideo',
    'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/opus',
    'application/pdf', 'text/plain', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/rtf',
    'application/zip', 'application/x-rar-compressed', 'application/x-7z-compressed', 'application/x-tar', 'application/gzip'
  ]),
  ('communities', 'communities', false, 26214400, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif'
  ]),
  ('group-photos', 'group-photos', false, 10485760, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif'
  ]),
  ('audio_exports', 'audio_exports', false, 52428800, ARRAY[
    'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a', 'audio/m4a', 'audio/flac', 'audio/opus'
  ]),
  ('temp', 'temp', false, 52428800, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
    'video/mp4', 'video/webm', 'video/quicktime',
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm',
    'application/pdf', 'text/plain'
  ]),
  ('users', 'users', false, 52428800, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif',
    'video/mp4', 'video/webm', 'video/quicktime',
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm',
    'application/pdf'
  ]),
  -- Private visibility buckets for non-public posts/videos, verification & moderation
  ('post-images', 'post-images', false, 26214400, ARRAY[
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/bmp'
  ]),
  ('post-videos', 'post-videos', false, 52428800, ARRAY[
    'video/mp4', 'video/webm', 'video/quicktime'
  ]),
  ('vibes-media', 'vibes-media', false, 52428800, ARRAY[
    'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime'
  ]),
  ('sparks-media', 'sparks-media', false, 52428800, ARRAY[
    'video/mp4', 'video/webm', 'video/quicktime'
  ]),
  ('audio-media', 'audio-media', false, 20971520, ARRAY[
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a'
  ]),
  ('chat-attachments', 'chat-attachments', false, 26214400, ARRAY[
    'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif',
    'video/mp4', 'video/webm', 'video/quicktime',
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm',
    'application/pdf', 'text/plain'
  ]),
  ('verification-documents', 'verification-documents', false, 10485760, ARRAY[
    'image/jpeg', 'image/png', 'image/webp', 'application/pdf'
  ]),
  ('moderation-evidence', 'moderation-evidence', false, 20971520, ARRAY[
    'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif',
    'video/mp4', 'video/webm', 'video/quicktime', 'application/pdf'
  ])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Enforce strict Storage RLS on `storage.objects`
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "arvdoul_public_buckets_select" ON storage.objects;
DROP POLICY IF EXISTS "arvdoul_service_role_all_objects" ON storage.objects;
DROP POLICY IF EXISTS "arvdoul_deny_direct_client_insert" ON storage.objects;
DROP POLICY IF EXISTS "arvdoul_deny_direct_client_update" ON storage.objects;
DROP POLICY IF EXISTS "arvdoul_deny_direct_client_delete" ON storage.objects;

-- Only public CDN buckets are directly readable via public object URLs.
-- Private buckets return 403/400 on direct object access and require a
-- short-lived signed URL minted after Firebase + Firestore authorization.
CREATE POLICY "arvdoul_public_buckets_select"
  ON storage.objects
  FOR SELECT
  TO public
  USING (
    bucket_id IN ('avatars', 'posts', 'videos', 'thumbnails', 'sounds', 'comments', 'events')
  );

-- Service-role full management (used exclusively server-side with SUPABASE_SECRET_KEY)
CREATE POLICY "arvdoul_service_role_all_objects"
  ON storage.objects
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Explicitly block all direct client writes/mutations (anon & Supabase authenticated)
-- so every upload, replace, and delete must pass Firebase ID token verification.
CREATE POLICY "arvdoul_deny_direct_client_insert"
  ON storage.objects
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (false);

CREATE POLICY "arvdoul_deny_direct_client_update"
  ON storage.objects
  FOR UPDATE
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY "arvdoul_deny_direct_client_delete"
  ON storage.objects
  FOR DELETE
  TO anon, authenticated
  USING (false);
