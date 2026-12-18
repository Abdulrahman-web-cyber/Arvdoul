// supabase/functions/outbox-worker/index.ts
//
// Protected background worker processing durable `cross_backend_outbox` events,
// stale temp/pending_delete media cleanup, and Supabase portions of account
// deletion jobs with idempotent inbox deduplication and exponential backoff.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  buildCorsHeaders,
  constantTimeEqual,
  extractBearerToken,
  jsonResponse,
} from '../_shared/firebaseAuth.ts';

const MAX_BATCH_SIZE = 25;

function computeNextRetryIso(attempts: number): string {
  const backoffSec = Math.min(3600, Math.pow(2, Math.max(1, attempts)) * 15);
  return new Date(Date.now() + backoffSec * 1000).toISOString();
}

async function deleteStorageObjectViaRest(
  supabaseUrl: string,
  serviceKey: string,
  bucketId: string,
  objectKey: string,
): Promise<{ ok: boolean; status: number; message?: string }> {
  const encodedKey = objectKey
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
  const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucketId)}/${encodedKey}`;
  const res = await fetch(endpoint, {
    method: 'DELETE',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
  });
  if (res.ok || res.status === 404) {
    return { ok: true, status: res.status };
  }
  const errText = await res.text().catch(() => '');
  return { ok: false, status: res.status, message: errText.slice(0, 300) };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed' }, 405, req);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const cronSecret = Deno.env.get('OUTBOX_CRON_SECRET') || serviceKey || '';

  if (!supabaseUrl || !serviceKey || !cronSecret) {
    return jsonResponse({ success: false, error: 'Worker environment unconfigured' }, 500, req);
  }

  const bearer = extractBearerToken(req);
  const headerSecret = req.headers.get('x-outbox-secret') || bearer;
  if (!headerSecret || !constantTimeEqual(headerSecret, cronSecret)) {
    return jsonResponse({ success: false, error: 'Unauthorized worker invocation' }, 401, req);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const nowIso = new Date().toISOString();
  const staleLockIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  await supabase
    .from('cross_backend_outbox')
    .update({ status: 'failed', next_retry_at: nowIso, last_error: 'Recovered stale processing lock' })
    .eq('status', 'processing')
    .lt('locked_at', staleLockIso);

  const { data: pendingEvents, error: queryErr } = await supabase
    .from('cross_backend_outbox')
    .select('id, event_id, event_type, payload, attempts, max_attempts')
    .in('status', ['pending', 'failed'])
    .lte('next_retry_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(MAX_BATCH_SIZE);

  if (queryErr) {
    return jsonResponse({ success: false, error: queryErr.message }, 500, req);
  }

  let completed = 0;
  let skipped = 0;
  let retried = 0;
  let deadLettered = 0;

  for (const row of pendingEvents || []) {
    // Optimistically claim the event
    const { data: claimed } = await supabase
      .from('cross_backend_outbox')
      .update({ status: 'processing', locked_at: new Date().toISOString() })
      .eq('id', row.id)
      .in('status', ['pending', 'failed'])
      .select('id')
      .maybeSingle();

    if (!claimed) {
      skipped += 1;
      continue;
    }

    // Idempotency guard via cross_backend_inbox
    const { data: alreadyProcessed } = await supabase
      .from('cross_backend_inbox')
      .select('event_id')
      .eq('event_id', row.event_id)
      .maybeSingle();

    if (alreadyProcessed) {
      await supabase
        .from('cross_backend_outbox')
        .update({ status: 'completed', processed_at: new Date().toISOString() })
        .eq('id', row.id);
      skipped += 1;
      continue;
    }

    try {
      const payload = (row.payload || {}) as Record<string, unknown>;
      if (
        row.event_type === 'media.object.delete' ||
        row.event_type === 'temp.expired.cleanup' ||
        row.event_type === 'vibe.expired.cleanup'
      ) {
        const bucketId = String(payload.bucketId || '');
        const objectKey = String(payload.objectKey || '');
        if (!bucketId || !objectKey) {
          throw new Error(`Malformed ${row.event_type} payload`);
        }
        const delRes = await deleteStorageObjectViaRest(supabaseUrl, serviceKey, bucketId, objectKey);
        if (!delRes.ok) {
          throw new Error(`Storage delete failed (${delRes.status}): ${delRes.message || 'unknown'}`);
        }
        await supabase
          .from('media_assets')
          .update({ status: 'deleted', deleted_at: new Date().toISOString() })
          .eq('bucket_id', bucketId)
          .eq('object_key', objectKey);
      } else if (row.event_type === 'account.delete') {
        const targetUid = String(payload.firebaseUid || '');
        if (!targetUid) throw new Error('Malformed account.delete payload');
        const { data: userAssets } = await supabase
          .from('media_assets')
          .select('id, bucket_id, object_key')
          .eq('firebase_uid', targetUid)
          .neq('status', 'deleted')
          .limit(200);
        for (const asset of userAssets || []) {
          await deleteStorageObjectViaRest(supabaseUrl, serviceKey, asset.bucket_id, asset.object_key);
          await supabase
            .from('media_assets')
            .update({ status: 'deleted', deleted_at: new Date().toISOString() })
            .eq('id', asset.id);
        }
        await supabase
          .from('push_device_tokens')
          .update({ is_active: false })
          .eq('firebase_uid', targetUid);
      }

      await supabase.from('cross_backend_inbox').insert({
        event_id: row.event_id,
        consumer_name: 'outbox-worker',
        result_summary: { event_type: row.event_type },
      });

      await supabase
        .from('cross_backend_outbox')
        .update({ status: 'completed', processed_at: new Date().toISOString(), last_error: null })
        .eq('id', row.id);

      completed += 1;
    } catch (err) {
      const nextAttempts = Number(row.attempts || 0) + 1;
      const maxAttempts = Number(row.max_attempts || 5);
      const isDead = nextAttempts >= maxAttempts;
      const errorMsg = err instanceof Error ? err.message : String(err);

      await supabase
        .from('cross_backend_outbox')
        .update({
          status: isDead ? 'dead_letter' : 'failed',
          attempts: nextAttempts,
          next_retry_at: isDead ? nowIso : computeNextRetryIso(nextAttempts),
          last_error: errorMsg.slice(0, 500),
        })
        .eq('id', row.id);

      if (isDead) deadLettered += 1;
      else retried += 1;
    }
  }

  // Sweep expired temp uploads & stale pending_upload rows
  let expiredTempSwept = 0;
  try {
    const stalePendingCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: expiredAssets } = await supabase
      .from('media_assets')
      .select('id, bucket_id, object_key')
      .or(`and(expires_at.not.is.null,expires_at.lt.${nowIso}),and(status.eq.pending_upload,created_at.lt.${stalePendingCutoff})`)
      .neq('status', 'deleted')
      .limit(20);
    for (const asset of expiredAssets || []) {
      const delRes = await deleteStorageObjectViaRest(supabaseUrl, serviceKey, asset.bucket_id, asset.object_key);
      if (delRes.ok) {
        await supabase
          .from('media_assets')
          .update({ status: 'deleted', deleted_at: new Date().toISOString() })
          .eq('id', asset.id);
        expiredTempSwept += 1;
      }
    }
  } catch {
    // Non-fatal sweep failure
  }

  // Process queued account deletion lifecycle jobs
  let lifecycleJobsCompleted = 0;
  try {
    const { data: jobs } = await supabase
      .from('account_lifecycle_jobs')
      .select('id, firebase_uid, job_type')
      .eq('status', 'queued')
      .eq('job_type', 'delete')
      .limit(10);
    for (const job of jobs || []) {
      const { data: assets } = await supabase
        .from('media_assets')
        .select('id, bucket_id, object_key')
        .eq('firebase_uid', job.firebase_uid)
        .neq('status', 'deleted')
        .limit(200);
      for (const asset of assets || []) {
        await deleteStorageObjectViaRest(supabaseUrl, serviceKey, asset.bucket_id, asset.object_key);
        await supabase
          .from('media_assets')
          .update({ status: 'deleted', deleted_at: new Date().toISOString() })
          .eq('id', asset.id);
      }
      await supabase
        .from('push_device_tokens')
        .update({ is_active: false })
        .eq('firebase_uid', job.firebase_uid);
      await supabase
        .from('account_lifecycle_jobs')
        .update({ status: 'completed', updated_at: new Date().toISOString() })
        .eq('id', job.id);
      lifecycleJobsCompleted += 1;
    }
  } catch {
    // Non-fatal lifecycle sweep
  }

  // Clean up old completed notification dispatch queue entries (> 7 days)
  try {
    const notifCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    await supabase
      .from('notification_dispatch_queue')
      .delete()
      .eq('status', 'dispatched')
      .lt('created_at', notifCutoff);
  } catch {
    // Optional table may not be provisioned yet
  }

  return jsonResponse({
    success: true,
    processed: (pendingEvents || []).length,
    completed,
    skipped,
    retried,
    deadLettered,
    expiredTempSwept,
    lifecycleJobsCompleted,
  }, 200, req);
});
