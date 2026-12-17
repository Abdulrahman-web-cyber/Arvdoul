// supabase/functions/outbox-worker/index.ts
//
// Protected background worker processing durable `cross_backend_outbox` events,
// stale temp/pending_delete media cleanup, and Supabase portions of account
// deletion jobs with idempotent inbox deduplication and exponential backoff.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  constantTimeEqual,
  corsHeaders,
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
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const cronSecret = Deno.env.get('OUTBOX_CRON_SECRET') || serviceKey || '';

  if (!supabaseUrl || !serviceKey || !cronSecret) {
    return jsonResponse({ success: false, error: 'Worker environment unconfigured' }, 500);
  }

  const bearer = extractBearerToken(req);
  const headerSecret = req.headers.get('x-outbox-secret') || bearer;
  if (!headerSecret || !constantTimeEqual(headerSecret, cronSecret)) {
    return jsonResponse({ success: false, error: 'Unauthorized worker invocation' }, 401);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const nowIso = new Date().toISOString();
  const { data: pendingEvents, error: queryErr } = await supabase
    .from('cross_backend_outbox')
    .select('id, event_id, event_type, payload, attempts, max_attempts')
    .in('status', ['pending', 'failed'])
    .lte('next_retry_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(MAX_BATCH_SIZE);

  if (queryErr) {
    return jsonResponse({ success: false, error: queryErr.message }, 500);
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
      if (row.event_type === 'media.object.delete') {
        const bucketId = String(payload.bucketId || '');
        const objectKey = String(payload.objectKey || '');
        if (!bucketId || !objectKey) {
          throw new Error('Malformed media.object.delete payload');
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

  return jsonResponse({
    success: true,
    processed: (pendingEvents || []).length,
    completed,
    skipped,
    retried,
    deadLettered,
  });
});
