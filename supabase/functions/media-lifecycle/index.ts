// supabase/functions/media-lifecycle/index.ts
//
// Authoritative media metadata & deletion lifecycle Edge Function.
// Verifies Firebase ID tokens before touching `public.media_assets` or queuing
// cross-backend cleanup jobs in `public.cross_backend_outbox`.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  buildCorsHeaders,
  extractBearerToken,
  isVerifiedSessionClaims,
  isFirebaseAppCheckEnforced,
  jsonResponse,
  verifyFirebaseAppCheckToken,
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

async function checkConversationParticipant(
  conversationId: string,
  uid: string,
  callerToken: string,
): Promise<boolean> {
  if (!conversationId || !uid || !callerToken) return false;
  const projectId = Deno.env.get('FIREBASE_PROJECT_ID') || 'arvdoul-8057b';
  const databaseId = Deno.env.get('FIREBASE_DATABASE_ID') || '(default)';
  const endpoint =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/${encodeURIComponent(databaseId)}/documents/conversations/${encodeURIComponent(conversationId)}`;
  try {
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${callerToken}` },
    });
    if (!res.ok) return false;
    const json = (await res.json()) as {
      fields?: { participants?: { arrayValue?: { values?: Array<{ stringValue?: string }> } } };
    };
    const values = json?.fields?.participants?.arrayValue?.values || [];
    return values.some((entry) => entry?.stringValue === uid);
  } catch {
    return false;
  }
}

const ALLOWED_VISIBILITIES = new Set([
  'public', 'followers', 'friends', 'connections', 'close_circle', 'selected', 'only_me', 'private',
]);

async function checkFirestoreAccountRestricted(
  uid: string,
  callerToken: string,
): Promise<{ restricted: boolean; unavailable: boolean }> {
  const projectId = Deno.env.get('FIREBASE_PROJECT_ID') || 'arvdoul-8057b';
  const databaseId = Deno.env.get('FIREBASE_DATABASE_ID') || '(default)';
  const endpoint =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(uid)}`;
  try {
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${callerToken}` },
    });
    if (res.status === 404) {
      // Freshly created account without user profile doc yet is allowed.
      return { restricted: false, unavailable: false };
    }
    if (!res.ok) {
      return { restricted: false, unavailable: true };
    }
    const json = (await res.json()) as { fields?: { accountStatus?: { stringValue?: string } } };
    const status = String(json?.fields?.accountStatus?.stringValue || '').toLowerCase();
    return {
      restricted: status === 'banned' || status === 'suspended' || status === 'deleted',
      unavailable: false,
    };
  } catch {
    return { restricted: false, unavailable: true };
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed' }, 405, req);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY');
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ success: false, error: 'Supabase service environment unconfigured' }, 500, req);
  }

  if (isFirebaseAppCheckEnforced()) {
    const appCheckToken = String(req.headers.get('x-firebase-appcheck') || '').trim();
    const appId = await verifyFirebaseAppCheckToken(appCheckToken);
    if (!appId) {
      return jsonResponse({ success: false, error: 'Valid Firebase App Check attestation required', code: 'storage/unauthenticated' }, 401, req);
    }
  }

  const token = extractBearerToken(req);
  const caller = await verifyFirebaseIdToken(token);
  if (!caller?.uid) {
    return jsonResponse({ success: false, error: 'Authentication required', code: 'storage/unauthenticated' }, 401, req);
  }
  if (!isVerifiedSessionClaims(caller.claims)) {
    return jsonResponse({ success: false, error: 'Verified account required', code: 'storage/unauthorized' }, 403, req);
  }
  const accountCheck = await checkFirestoreAccountRestricted(caller.uid, token);
  if (accountCheck.unavailable) {
    return jsonResponse({ success: false, error: 'Unable to verify account status', code: 'storage/unavailable' }, 503, req);
  }
  if (accountCheck.restricted) {
    return jsonResponse({ success: false, error: 'Account is suspended, banned, or deleted', code: 'storage/unauthorized' }, 403, req);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON payload' }, 400, req);
  }

  const action = String(body.action || '').trim();
  const bucketId = String(body.bucketId || '').trim();
  const objectKey = normalizeObjectKey(String(body.objectKey || ''));

  if (!bucketId || !ENTITY_BUCKET_MAP[bucketId] || !isSafePath(objectKey)) {
    return jsonResponse({ success: false, error: 'Invalid bucketId or objectKey' }, 400, req);
  }

  const segments = objectKey.split('/');
  const firstSegment = segments[0] || '';
  const isOwnerNamespace = !CONVERSATION_BUCKETS.has(bucketId);
  if (isOwnerNamespace) {
    if (firstSegment !== caller.uid) {
      return jsonResponse({ success: false, error: 'Forbidden: namespace mismatch', code: 'storage/unauthorized' }, 403, req);
    }
  } else {
    const isParticipant = await checkConversationParticipant(firstSegment, caller.uid, token);
    if (!isParticipant) {
      return jsonResponse({ success: false, error: 'Forbidden: conversation membership required', code: 'storage/unauthorized' }, 403, req);
    }
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (action === 'register_upload' || action === 'confirm_upload') {
    const byteSize = body.byteSize !== undefined && body.byteSize !== null ? Number(body.byteSize) : null;
    if (byteSize !== null && (!Number.isFinite(byteSize) || byteSize < 0 || byteSize > SUPABASE_FREE_MAX_BYTES)) {
      return jsonResponse({ success: false, error: 'File size exceeds 50 MiB Supabase ceiling' }, 413, req);
    }

    const { data: existingRow, error: existingErr } = await supabase
      .from('media_assets')
      .select('firebase_uid')
      .eq('bucket_id', bucketId)
      .eq('object_key', objectKey)
      .maybeSingle();
    if (existingErr) {
      return jsonResponse({ success: false, error: existingErr.message }, 500, req);
    }
    if (existingRow && existingRow.firebase_uid !== caller.uid) {
      return jsonResponse({ success: false, error: 'Forbidden: asset owned by another user', code: 'storage/unauthorized' }, 403, req);
    }

    const entityType = ENTITY_BUCKET_MAP[bucketId];
    const entityId = typeof body.entityId === 'string' ? body.entityId.slice(0, 128) : null;
    const rawVisibility = typeof body.visibility === 'string' ? body.visibility.toLowerCase().trim() : 'public';
    const visibility = ALLOWED_VISIBILITIES.has(rawVisibility) ? rawVisibility : 'public';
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
      return jsonResponse({ success: false, error: error.message }, 400, req);
    }
    return jsonResponse({ success: true, asset: data }, 200, req);
  }

  if (action === 'mark_deleted') {
    const { data: existing, error: fetchErr } = await supabase
      .from('media_assets')
      .select('id, firebase_uid, status')
      .eq('bucket_id', bucketId)
      .eq('object_key', objectKey)
      .maybeSingle();

    if (fetchErr) {
      return jsonResponse({ success: false, error: fetchErr.message }, 400, req);
    }
    if (existing && existing.firebase_uid !== caller.uid) {
      return jsonResponse({ success: false, error: 'Forbidden: cannot delete another user asset' }, 403, req);
    }

    if (existing) {
      const { error: updErr } = await supabase
        .from('media_assets')
        .update({ status: 'pending_delete', deleted_at: new Date().toISOString() })
        .eq('id', existing.id)
        .eq('firebase_uid', caller.uid);
      if (updErr) {
        return jsonResponse({ success: false, error: updErr.message }, 400, req);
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
      return jsonResponse({ success: false, error: outboxErr.message }, 500, req);
    }
    return jsonResponse({ success: true, queued: true, eventId }, 200, req);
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
      return jsonResponse({ success: false, error: jobErr.message }, 400, req);
    }
    return jsonResponse({ success: true, job }, 200, req);
  }

  if (action === 'cleanup_expired_temp') {
    const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: staleTemp, error: qErr } = await supabase
      .from('media_assets')
      .select('id, bucket_id, object_key')
      .eq('firebase_uid', caller.uid)
      .eq('bucket_id', 'temp')
      .neq('status', 'deleted')
      .lt('created_at', cutoffIso)
      .limit(50);

    if (qErr) {
      return jsonResponse({ success: false, error: qErr.message }, 400, req);
    }

    let queuedCount = 0;
    let failedCount = 0;
    for (const item of staleTemp || []) {
      const eventId = `temp_cleanup:${item.bucket_id}:${item.object_key}`;
      const { error: insErr } = await supabase.from('cross_backend_outbox').upsert(
        {
          event_id: eventId,
          aggregate_type: 'media_asset',
          aggregate_id: `${item.bucket_id}/${item.object_key}`,
          event_type: 'temp.expired.cleanup',
          payload: { bucketId: item.bucket_id, objectKey: item.object_key, firebaseUid: caller.uid },
          status: 'pending',
        },
        { onConflict: 'event_id', ignoreDuplicates: true },
      );
      if (insErr) failedCount += 1;
      else queuedCount += 1;
    }
    return jsonResponse({ success: failedCount === 0, queuedCount, failedCount }, failedCount === 0 ? 200 : 500, req);
  }

  return jsonResponse({ success: false, error: `Unsupported action: ${action}` }, 400, req);
});
