// supabase/functions/media-lifecycle/index.ts
//
// Authoritative media metadata & deletion lifecycle Edge Function.
// Verifies Firebase ID tokens before touching `public.media_assets` or queuing
// cross-backend cleanup jobs in `public.cross_backend_outbox`.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  corsHeaders,
  extractBearerToken,
  isVerifiedSessionClaims,
  jsonResponse,
  verifyFirebaseIdToken,
} from '../_shared/firebaseAuth.ts';

const SUPABASE_FREE_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB

const ENTITY_BUCKET_MAP: Record<string, string> = {
  avatars: 'avatar',
  posts: 'post',
  'post-images': 'post',
  videos: 'video',
  'post-videos': 'video',
  'sparks-media': 'video',
  stories: 'story',
  'vibes-media': 'story',
  messages: 'message',
  'chat-attachments': 'message',
  comments: 'comment',
  communities: 'community',
  'group-photos': 'community',
  events: 'event',
  sounds: 'sound',
  'audio-media': 'sound',
  audio_exports: 'audio_export',
  'verification-documents': 'verification',
  'moderation-evidence': 'moderation',
  temp: 'temp',
  users: 'user_doc',
  thumbnails: 'video',
};

const CONVERSATION_BUCKETS = new Set(['messages', 'chat-attachments']);

function normalizeObjectKey(rawKey: string): string {
  return String(rawKey || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
}

function isSafePath(key: string): boolean {
  if (!key || key.length > 512) return false;
  if (key.includes('..') || key.includes('\\')) return false;
  return !key.split('/').some((seg) => !seg || seg === '.' || seg === '..');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ success: false, error: 'Supabase service environment unconfigured' }, 500);
  }

  const token = extractBearerToken(req);
  const caller = await verifyFirebaseIdToken(token);
  if (!caller?.uid) {
    return jsonResponse({ success: false, error: 'Authentication required', code: 'storage/unauthenticated' }, 401);
  }
  if (!isVerifiedSessionClaims(caller.claims)) {
    return jsonResponse({ success: false, error: 'Verified account required', code: 'storage/unauthorized' }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON payload' }, 400);
  }

  const action = String(body.action || '').trim();
  const bucketId = String(body.bucketId || '').trim();
  const objectKey = normalizeObjectKey(String(body.objectKey || ''));

  if (!bucketId || !ENTITY_BUCKET_MAP[bucketId] || !isSafePath(objectKey)) {
    return jsonResponse({ success: false, error: 'Invalid bucketId or objectKey' }, 400);
  }

  const segments = objectKey.split('/');
  const firstSegment = segments[0] || '';
  const isOwnerNamespace = !CONVERSATION_BUCKETS.has(bucketId);
  if (isOwnerNamespace && firstSegment !== caller.uid) {
    return jsonResponse({ success: false, error: 'Forbidden: namespace mismatch', code: 'storage/unauthorized' }, 403);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (action === 'register_upload' || action === 'confirm_upload') {
    const byteSize = body.byteSize !== undefined && body.byteSize !== null ? Number(body.byteSize) : null;
    if (byteSize !== null && (!Number.isFinite(byteSize) || byteSize < 0 || byteSize > SUPABASE_FREE_MAX_BYTES)) {
      return jsonResponse({ success: false, error: 'File size exceeds 50 MiB Supabase ceiling' }, 413);
    }

    const entityType = ENTITY_BUCKET_MAP[bucketId];
    const entityId = typeof body.entityId === 'string' ? body.entityId.slice(0, 128) : null;
    const visibility = typeof body.visibility === 'string' ? body.visibility.toLowerCase() : 'public';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.slice(0, 128) : null;
    const status = action === 'confirm_upload' ? 'active' : 'pending_upload';

    const { data, error } = await supabase
      .from('media_assets')
      .upsert(
        {
          firebase_uid: caller.uid,
          bucket_id: bucketId,
          object_key: objectKey,
          entity_type: entityType,
          entity_id: entityId,
          visibility,
          mime_type: mimeType,
          byte_size: byteSize,
          status,
          expires_at: bucketId === 'temp' ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null,
        },
        { onConflict: 'bucket_id,object_key' },
      )
      .select('id, bucket_id, object_key, storage_path, status, updated_at')
      .single();

    if (error) {
      return jsonResponse({ success: false, error: error.message }, 400);
    }
    return jsonResponse({ success: true, asset: data });
  }

  if (action === 'mark_deleted') {
    const { data: existing, error: fetchErr } = await supabase
      .from('media_assets')
      .select('id, firebase_uid, status')
      .eq('bucket_id', bucketId)
      .eq('object_key', objectKey)
      .maybeSingle();

    if (fetchErr) {
      return jsonResponse({ success: false, error: fetchErr.message }, 400);
    }
    if (existing && existing.firebase_uid !== caller.uid) {
      return jsonResponse({ success: false, error: 'Forbidden: cannot delete another user asset' }, 403);
    }

    if (existing) {
      const { error: updErr } = await supabase
        .from('media_assets')
        .update({ status: 'pending_delete', deleted_at: new Date().toISOString() })
        .eq('id', existing.id)
        .eq('firebase_uid', caller.uid);
      if (updErr) {
        return jsonResponse({ success: false, error: updErr.message }, 400);
      }
    }

    const eventId = `media_delete:${bucketId}:${objectKey}`;
    const { error: outboxErr } = await supabase
      .from('cross_backend_outbox')
      .upsert(
        {
          event_id: eventId,
          aggregate_type: 'media_asset',
          aggregate_id: `${bucketId}/${objectKey}`,
          event_type: 'media.object.delete',
          payload: { bucketId, objectKey, firebaseUid: caller.uid },
          status: 'pending',
        },
        { onConflict: 'event_id', ignoreDuplicates: true },
      );

    if (outboxErr) {
      return jsonResponse({ success: false, error: outboxErr.message }, 500);
    }
    return jsonResponse({ success: true, queued: true, eventId });
  }

  if (action === 'queue_account_deletion') {
    const idempotencyKey = `account_delete:${caller.uid}`;
    const { data: job, error: jobErr } = await supabase
      .from('account_lifecycle_jobs')
      .upsert(
        {
          idempotency_key: idempotencyKey,
          firebase_uid: caller.uid,
          job_type: 'delete',
          status: 'queued',
        },
        { onConflict: 'idempotency_key' },
      )
      .select('id, status, created_at, updated_at')
      .single();

    if (jobErr) {
      return jsonResponse({ success: false, error: jobErr.message }, 400);
    }
    return jsonResponse({ success: true, job });
  }

  return jsonResponse({ success: false, error: `Unsupported action: ${action}` }, 400);
});
