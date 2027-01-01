// supabase/functions/outbox-worker/index.ts
//
// Protected background worker processing durable `cross_backend_outbox` events,
// stale temp/pending_delete media cleanup, and Supabase portions of account
// deletion jobs with idempotent inbox deduplication, stale-lock recovery,
// paginated deletions, strict error checking, and exponential backoff.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  buildCorsHeaders,
  constantTimeEqual,
  extractBearerToken,
  jsonResponse,
} from '../_shared/firebaseAuth.ts';
import {
  firestoreGetDoc,
  firestorePatchDoc,
  getFirebaseAdminAvailability,
  parseTimestampMs,
} from '../_shared/firebaseAdminRest.ts';
import {
  dispatchAuthoritativeNotification,
  drainNotificationPushQueue,
} from '../_shared/notificationPipeline.ts';
import { releaseDueCreatorEarnings } from '../_shared/creatorEarningsRelease.ts';
import { claimScheduledJob, completeScheduledJob } from '../_shared/scheduledJobRunner.ts';
import {
  aggregateUserCounters,
  archiveExpiredPosts,
  dispatchScheduledPostNotifications,
  drainBulkNotificationJobs,
  expireStaleLiveStreams,
  publishDueScheduledPosts,
  processPendingPostFanoutTasks,
  recoverStuckFanoutTasks,
  cleanupAndRetryFanoutTasks,
  dispatchDueScheduledMessages,
  recoverStuckScheduledMessages,
  reconcileCommunityCounters,
  cleanupOldCommentData,
  deleteOldRateLimitShards,
  writeSystemHealthSnapshot,
  reconcileUserFriendCounts,
  aggregatePostCounters,
  aggregateVideoMetrics,
  updateVideoRankingScores,
  cleanupOldShareEvents,
  cleanupOldUserEvents,
  updateFeedRankingScores,
  cleanupExpiredRateLimitDocuments,
  cleanupExpiredAiUsage,
  drainMediaDeletionQueue,
  purgeExpiredSupabaseTemp,
  aggregateStoryStats,
  recoverStuckStoryModerations,
  cleanupOldCalls,
  bridgeLegacyFirestorePushQueue,
  purgeExpiredOperationalRows,
  reconcileExpiredCallsToOutbox,
  reconcileUserPostCounts,
  sweepLiveRoomTransport,
  expireDueAdCampaigns,
} from '../_shared/firestoreScheduledJobs.ts';

const MAX_BATCH_SIZE = 25;
const DELETE_PAGE_SIZE = 100;
const MAX_DELETE_PAGES_PER_RUN = 10;
const STALE_LOCK_MS = 10 * 60 * 1000;

class PermanentOutboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentOutboxError';
  }
}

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
  try {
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
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
    };
  }
}

interface PaginatedUserDeletionResult {
  deletedCount: number;
  failedCount: number;
  remainingLikely: boolean;
  lastError: string | null;
}

type AnySupabaseClient = SupabaseClient<any, any, any>;

async function deleteUserMediaAssetsPaginated(
  supabase: AnySupabaseClient,
  supabaseUrl: string,
  serviceKey: string,
  targetUid: string,
): Promise<PaginatedUserDeletionResult> {
  let deletedCount = 0;
  let failedCount = 0;
  let lastError: string | null = null;
  let remainingLikely = false;
  const failedIds = new Set<string>();

  for (let page = 0; page < MAX_DELETE_PAGES_PER_RUN; page += 1) {
    const { data: userAssets, error: queryErr } = await supabase
      .from('media_assets')
      .select('id, bucket_id, object_key')
      .eq('firebase_uid', targetUid)
      .neq('status', 'deleted')
      .order('id', { ascending: true })
      .limit(DELETE_PAGE_SIZE);

    if (queryErr) {
      throw new Error(`Failed querying media_assets for account deletion: ${queryErr.message}`);
    }

    const batch = (userAssets || []).filter((asset) => !failedIds.has(String(asset.id)));
    if (batch.length === 0) {
      remainingLikely = (userAssets || []).length > 0 && failedIds.size > 0;
      break;
    }

    let madeProgress = false;
    for (const asset of batch) {
      const delRes = await deleteStorageObjectViaRest(
        supabaseUrl,
        serviceKey,
        String(asset.bucket_id),
        String(asset.object_key),
      );
      if (!delRes.ok) {
        failedCount += 1;
        failedIds.add(String(asset.id));
        lastError = `Storage delete failed (${delRes.status}) for ${asset.bucket_id}/${asset.object_key}: ${delRes.message || 'unknown'}`;
        continue;
      }

      const { error: updErr } = await supabase
        .from('media_assets')
        .update({ status: 'deleted', deleted_at: new Date().toISOString() })
        .eq('id', String(asset.id));

      if (updErr) {
        failedCount += 1;
        failedIds.add(String(asset.id));
        lastError = `media_assets update failed for ${asset.id}: ${updErr.message}`;
        continue;
      }

      deletedCount += 1;
      madeProgress = true;
    }

    if ((userAssets || []).length < DELETE_PAGE_SIZE) {
      remainingLikely = failedIds.size > 0;
      break;
    }

    if (!madeProgress) {
      remainingLikely = true;
      break;
    }

    if (page === MAX_DELETE_PAGES_PER_RUN - 1) {
      const { data: probe, error: probeErr } = await supabase
        .from('media_assets')
        .select('id')
        .eq('firebase_uid', targetUid)
        .neq('status', 'deleted')
        .limit(1);
      if (probeErr) {
        throw new Error(`Failed probing remaining media_assets: ${probeErr.message}`);
      }
      remainingLikely = (probe || []).length > 0;
    }
  }

  return { deletedCount, failedCount, remainingLikely, lastError };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed' }, 405, req);
  }

  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim();
  const serviceKey = String(
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '',
  ).trim();
  // The cron secret is stored only in Supabase Vault. The Edge Function
  // does not need a duplicate OUTBOX_CRON_SECRET environment variable.
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ success: false, error: 'Worker Supabase environment unconfigured' }, 503, req);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const bearer = extractBearerToken(req);
  const headerSecret = (req.headers.get('x-outbox-secret') || bearer).trim();
  if (!headerSecret || constantTimeEqual(headerSecret, serviceKey)) {
    return jsonResponse({ success: false, error: 'Unauthorized worker invocation' }, 401, req);
  }

  const { data: cronAuthorized, error: cronAuthError } = await supabase.rpc(
    'arvdoul_verify_outbox_cron_secret',
    { p_secret: headerSecret },
  );
  if (cronAuthError) {
    return jsonResponse({ success: false, error: 'Worker secret verification is not configured' }, 503, req);
  }
  if (cronAuthorized !== true) {
    return jsonResponse({ success: false, error: 'Unauthorized worker invocation' }, 401, req);
  }

  const runStartedMs = Date.now();
  const nowIso = new Date().toISOString();
  const staleLockIso = new Date(Date.now() - STALE_LOCK_MS).toISOString();
  const warnings: string[] = [];

  // Recover stale processing claims (including rows missing locked_at) and
  // enforce max_attempts so chronically crashing events move to dead_letter.
  let staleRecovered = 0;
  let staleDeadLettered = 0;
  const outboxDispatchClaim = await claimScheduledJob(supabase, 'outbox_dispatch');
  let staleRows: Array<Record<string, unknown>> = [];
  let staleQueryErr: { message: string } | null = null;
  if (outboxDispatchClaim) {
    const staleScan = await supabase
      .from('cross_backend_outbox')
      .select('id, attempts, max_attempts, lock_token, locked_at, locked_until')
      .eq('status', 'processing')
      .or(`locked_until.lt.${staleLockIso},and(locked_until.is.null,locked_at.lt.${staleLockIso}),and(locked_until.is.null,locked_at.is.null)`)
      .limit(50);
    staleRows = (staleScan.data || []) as Array<Record<string, unknown>>;
    staleQueryErr = staleScan.error;
  }

  if (staleQueryErr) {
    warnings.push(`Stale lock scan failed: ${staleQueryErr.message}`);
  } else {
    for (const stale of staleRows || []) {
      const nextAttempts = Number(stale.attempts || 0) + 1;
      const maxAttempts = Number(stale.max_attempts || 5);
      const isDead = nextAttempts >= maxAttempts;
      const recoverQuery = supabase
        .from('cross_backend_outbox')
        .update({
          status: isDead ? 'dead_letter' : 'failed',
          attempts: nextAttempts,
          next_retry_at: isDead ? nowIso : computeNextRetryIso(nextAttempts),
          locked_at: null,
          locked_until: null,
          lock_token: null,
          last_error: isDead
            ? 'Dead-lettered after repeated stale processing locks'
            : 'Recovered stale processing lock',
        })
        .eq('id', stale.id)
        .eq('status', 'processing');
      const guardedRecoverQuery = stale.lock_token
        ? recoverQuery.eq('lock_token', stale.lock_token)
        : recoverQuery.is('lock_token', null);
      const { error: recoverErr } = await guardedRecoverQuery;

      if (recoverErr) {
        warnings.push(`Stale lock recovery failed for ${stale.id}: ${recoverErr.message}`);
      } else if (isDead) {
        staleDeadLettered += 1;
      } else {
        staleRecovered += 1;
      }
    }
  }

  let pendingEvents: Array<Record<string, unknown>> = [];
  let queryErr: { message: string } | null = null;
  if (outboxDispatchClaim) {
    const batch = await supabase.rpc(
      'arvdoul_claim_outbox_batch_v2',
      { p_batch_size: MAX_BATCH_SIZE, p_lease_seconds: Math.floor(STALE_LOCK_MS / 1000) },
    );
    pendingEvents = (batch.data || []) as Array<Record<string, unknown>>;
    queryErr = batch.error;
  }

  if (queryErr) {
    return jsonResponse({ success: false, error: queryErr.message }, 500, req);
  }

  let completed = 0;
  let skipped = 0;
  let retried = 0;
  let deadLettered = staleDeadLettered;

  for (const row of pendingEvents || []) {
    // The SQL claim RPC uses FOR UPDATE SKIP LOCKED and returns a fencing token.
    const claimToken = String(row.lock_token || '');
    if (!claimToken) {
      warnings.push(`Claim RPC returned no lease token for ${row.id}`);
      skipped += 1;
      continue;
    }

    // Idempotency guard via cross_backend_inbox
    const { data: alreadyProcessed, error: inboxLookupErr } = await supabase
      .from('cross_backend_inbox')
      .select('event_id')
      .eq('event_id', row.event_id)
      .maybeSingle();

    if (inboxLookupErr) {
      const nextAttempts = Number(row.attempts || 0) + 1;
      const maxAttempts = Number(row.max_attempts || 5);
      const isDead = nextAttempts >= maxAttempts;
      const { data: failedLookupOutbox, error: failLookupWriteErr } = await supabase
        .from('cross_backend_outbox')
        .update({
          status: isDead ? 'dead_letter' : 'failed',
          attempts: nextAttempts,
          next_retry_at: isDead ? nowIso : computeNextRetryIso(nextAttempts),
          locked_at: null,
          locked_until: null,
          lock_token: null,
          last_error: `Inbox lookup failed: ${inboxLookupErr.message}`.slice(0, 500),
        })
        .eq('id', row.id)
        .eq('lock_token', claimToken)
        .select('id')
        .maybeSingle();
      if (failLookupWriteErr || !failedLookupOutbox) {
        warnings.push(`Inbox lookup failure state update failed for ${row.id}: ${failLookupWriteErr?.message || 'lease lost'}`);
      } else if (isDead) {
        deadLettered += 1;
      } else {
        retried += 1;
      }
      continue;
    }

    if (alreadyProcessed) {
      const { data: acknowledged, error: ackErr } = await supabase
        .from('cross_backend_outbox')
        .update({
          status: 'completed',
          processed_at: new Date().toISOString(),
          locked_at: null,
          locked_until: null,
          lock_token: null,
        })
        .eq('id', row.id)
        .eq('lock_token', claimToken)
        .select('id')
        .maybeSingle();
      if (ackErr) {
        warnings.push(`Idempotent ack failed for ${row.id}: ${ackErr.message}`);
      } else if (!acknowledged) {
        warnings.push(`Idempotent ack lease was lost for ${row.id}`);
      } else {
        skipped += 1;
      }
      continue;
    }

    try {
      const payload = (row.payload || {}) as Record<string, unknown>;
      let resultSummary: Record<string, unknown> = { event_type: row.event_type };

      if (
        row.event_type === 'media.object.delete' ||
        row.event_type === 'temp.expired.cleanup' ||
        row.event_type === 'vibe.expired.cleanup'
      ) {
        const bucketId = String(payload.bucketId || '').trim();
        const objectKey = String(payload.objectKey || '').trim();
        if (!bucketId || !objectKey) {
          throw new Error(`Malformed ${row.event_type} payload`);
        }
        const delRes = await deleteStorageObjectViaRest(supabaseUrl, serviceKey, bucketId, objectKey);
        if (!delRes.ok) {
          throw new Error(`Storage delete failed (${delRes.status}): ${delRes.message || 'unknown'}`);
        }
        const { error: updErr } = await supabase
          .from('media_assets')
          .update({ status: 'deleted', deleted_at: new Date().toISOString() })
          .eq('bucket_id', bucketId)
          .eq('object_key', objectKey);
        if (updErr) {
          throw new Error(`media_assets update failed: ${updErr.message}`);
        }
        resultSummary = { ...resultSummary, bucketId, objectKey };
      } else if (row.event_type === 'account.delete') {
        const targetUid = String(payload.firebaseUid || '').trim();
        if (!targetUid) throw new Error('Malformed account.delete payload');

        const delResult = await deleteUserMediaAssetsPaginated(
          supabase,
          supabaseUrl,
          serviceKey,
          targetUid,
        );

        const { error: tokErr } = await supabase
          .from('push_device_tokens')
          .update({ is_active: false, invalidated_at: new Date().toISOString() })
          .eq('firebase_uid', targetUid)
          .eq('is_active', true);

        if (tokErr) {
          throw new Error(`push_device_tokens deactivation failed: ${tokErr.message}`);
        }

        if (delResult.failedCount > 0 || delResult.remainingLikely) {
          throw new Error(
            `Account delete incomplete (deleted=${delResult.deletedCount}, failed=${delResult.failedCount}, remaining=${delResult.remainingLikely}): ${delResult.lastError || 'more pages pending'}`,
          );
        }

        resultSummary = {
          ...resultSummary,
          firebaseUid: targetUid,
          deletedCount: delResult.deletedCount,
        };
      } else if (row.event_type === 'call.expire') {
        const callId = String(payload.callId || '').trim();
        if (!callId) throw new Error('Malformed call.expire payload');
        if (getFirebaseAdminAvailability().configured) {
          const callDoc = await firestoreGetDoc(`calls/${callId}`, { useAdmin: true, requireAuth: true });
          const status = String(callDoc?.status || '').toLowerCase();
          const expiresAtMs = callDoc?.expiresAt ? parseTimestampMs(callDoc.expiresAt) : NaN;
          const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
          const stillRingable = callDoc != null
            && !callDoc.connectedAt
            && expired
            && (status === 'ringing' || status === 'initiated');
          // A previous run may have committed `timed_out` and then failed while
          // delivering notifications. Retry the (idempotent) notification step
          // for an already-timed-out call instead of silently losing it.
          const needsNotificationRetry = callDoc != null
            && !callDoc.connectedAt
            && status === 'timed_out';
          if (stillRingable) {
            const callUpdateTime = String(callDoc.__updateTime || '');
            if (!callUpdateTime) {
              throw new Error(`Call ${callId} is missing Firestore updateTime; refusing an unconditional timeout write`);
            }
            await firestorePatchDoc(
              `calls/${callId}`,
              { status: 'timed_out', endedAt: new Date(), updatedAt: new Date() },
              {
                useAdmin: true,
                fieldPaths: ['status', 'endedAt', 'updatedAt'],
                updateTime: callUpdateTime,
              },
            );
          }
          if (callDoc && (stillRingable || needsNotificationRetry)) {
            const callees = Array.isArray(callDoc.calleeIds) ? callDoc.calleeIds : [];
            for (const calleeId of callees) {
              if (typeof calleeId !== 'string' || !calleeId) continue;
              await dispatchAuthoritativeNotification(supabase, {
                recipientId: calleeId,
                type: 'missed_call',
                title: 'Missed call',
                message: `You missed a ${callDoc.callType === 'video' ? 'video' : 'voice'} call from ${String(callDoc.callerName || 'A member')}`,
                senderId: typeof callDoc.callerId === 'string' ? callDoc.callerId : null,
                senderName: String(callDoc.callerName || 'A member'),
                actionUrl: `/messages/${String(callDoc.conversationId || callId)}`,
                metadata: { callId, conversationId: String(callDoc.conversationId || callId), callType: String(callDoc.callType || 'audio') },
                priority: 'high',
                idempotencyKey: `missed_call_${callId}_${calleeId}`,
              });
            }
            resultSummary = {
              ...resultSummary,
              callId,
              expired: stillRingable,
              notificationsRetried: needsNotificationRetry,
            };
          } else {
            resultSummary = { ...resultSummary, callId, expired: false, status };
          }
        } else {
          // A call-expiration event is not complete unless the authoritative
          // Firestore transition and notification eligibility were checked.
          // Retrying is safer than acknowledging work we could not execute.
          throw new Error('Firebase Admin is required to process call.expire');
        }
      } else {
        // Never acknowledge an event whose side effect has no registered handler.
        // Unsupported event types are permanent contract errors and go directly
        // to the dead-letter queue for operator inspection/replay after a fix.
        throw new PermanentOutboxError(`Unsupported outbox event type: ${String(row.event_type || 'missing')}`);
      }

      const { error: inboxErr } = await supabase.from('cross_backend_inbox').insert({
        event_id: row.event_id,
        consumer_name: 'outbox-worker',
        result_summary: resultSummary,
      });

      if (inboxErr && inboxErr.code !== '23505') {
        throw new Error(`cross_backend_inbox insert failed: ${inboxErr.message}`);
      }

      const { data: completedOutbox, error: doneErr } = await supabase
        .from('cross_backend_outbox')
        .update({
          status: 'completed',
          processed_at: new Date().toISOString(),
          locked_at: null,
          locked_until: null,
          lock_token: null,
          last_error: null,
        })
        .eq('id', row.id)
        .eq('lock_token', claimToken)
        .select('id')
        .maybeSingle();

      if (doneErr) {
        throw new Error(`cross_backend_outbox completion update failed: ${doneErr.message}`);
      }
      if (!completedOutbox) {
        throw new Error('Outbox lease was lost before completion acknowledgement');
      }

      completed += 1;
    } catch (err) {
      const nextAttempts = Number(row.attempts || 0) + 1;
      const maxAttempts = Number(row.max_attempts || 5);
      const isPermanent = err instanceof PermanentOutboxError;
      const isDead = isPermanent || nextAttempts >= maxAttempts;
      const errorMsg = err instanceof Error ? err.message : String(err);

      const { data: failedOutbox, error: failUpdErr } = await supabase
        .from('cross_backend_outbox')
        .update({
          status: isDead ? 'dead_letter' : 'failed',
          attempts: nextAttempts,
          next_retry_at: isDead ? nowIso : computeNextRetryIso(nextAttempts),
          locked_at: null,
          locked_until: null,
          lock_token: null,
          last_error: errorMsg.slice(0, 500),
        })
        .eq('id', row.id)
        .eq('lock_token', claimToken)
        .select('id')
        .maybeSingle();

      if (failUpdErr || !failedOutbox) {
        warnings.push(`Retry state update failed for ${row.id}: ${failUpdErr?.message || 'lease lost'}`);
      }

      if (isDead) deadLettered += 1;
      else retried += 1;
    }
  }

  if (outboxDispatchClaim) {
    await completeScheduledJob(
      supabase,
      outboxDispatchClaim,
      warnings.length > 0 ? 'partial' : 'ok',
      { staleRecovered, processed: (pendingEvents || []).length, completed, skipped, retried, deadLettered },
    );
  }

  // Sweep expired temp uploads & stale pending_upload rows on the configured cadence.
  const mediaCleanupClaim = await claimScheduledJob(supabase, 'expired_media_cleanup');
  let expiredTempSwept = 0;
  let expiredTempFailed = 0;
  if (mediaCleanupClaim) {
    const stalePendingCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: expiredAssets, error: expiredQueryErr } = await supabase
      .from('media_assets')
      .select('id, bucket_id, object_key')
      .or(
        `and(expires_at.not.is.null,expires_at.lt.${nowIso}),and(status.eq.pending_upload,created_at.lt.${stalePendingCutoff})`,
      )
      .neq('status', 'deleted')
      .limit(20);

    if (expiredQueryErr) {
      warnings.push(`Expired temp scan failed: ${expiredQueryErr.message}`);
    } else {
      for (const asset of expiredAssets || []) {
        const delRes = await deleteStorageObjectViaRest(
          supabaseUrl,
          serviceKey,
          asset.bucket_id,
          asset.object_key,
        );
        if (!delRes.ok) {
          expiredTempFailed += 1;
          warnings.push(`Expired asset delete failed (${delRes.status}) for ${asset.id}`);
          continue;
        }
        const { error: updErr } = await supabase
          .from('media_assets')
          .update({ status: 'deleted', deleted_at: new Date().toISOString() })
          .eq('id', asset.id);
        if (updErr) {
          expiredTempFailed += 1;
          warnings.push(`Expired asset DB update failed for ${asset.id}: ${updErr.message}`);
          continue;
        }
        expiredTempSwept += 1;
      }
    }
    await completeScheduledJob(
      supabase,
      mediaCleanupClaim,
      expiredTempFailed > 0 ? 'partial' : 'ok',
      { expiredTempSwept, expiredTempFailed },
    );
  }

  // Process account deletion jobs only when their scheduled cadence is due.
  const lifecycleClaim = await claimScheduledJob(supabase, 'account_lifecycle_cleanup');
  let lifecycleJobsCompleted = 0;
  let lifecycleJobsPartial = 0;
  let lifecycleJobsFailed = 0;
  if (lifecycleClaim) {
    const now = new Date();
    const nowIso = now.toISOString();
    const leaseUntil = new Date(now.getTime() + STALE_LOCK_MS).toISOString();
    const [queuedResult, staleResult] = await Promise.all([
      supabase
        .from('account_lifecycle_jobs')
        .select('id, firebase_uid, job_type, status, deleted_object_count, attempts, max_attempts, locked_until')
        .in('status', ['queued', 'partial'])
        .eq('job_type', 'delete')
        .order('updated_at', { ascending: true })
        .limit(10),
      supabase
        .from('account_lifecycle_jobs')
        .select('id, firebase_uid, job_type, status, deleted_object_count, attempts, max_attempts, locked_until')
        .eq('status', 'in_progress')
        .eq('job_type', 'delete')
        .or(`locked_until.is.null,locked_until.lte.${nowIso}`)
        .order('locked_until', { ascending: true, nullsFirst: true })
        .limit(10),
    ]);

    const jobsQueryErr = queuedResult.error || staleResult.error;
    const jobsById = new Map<string, Record<string, unknown>>();
    for (const job of [...(queuedResult.data || []), ...(staleResult.data || [])]) {
      jobsById.set(String(job.id), job as Record<string, unknown>);
    }
    const jobs = Array.from(jobsById.values()).slice(0, 10);

    if (jobsQueryErr) {
      warnings.push(`account_lifecycle_jobs scan failed: ${jobsQueryErr.message}`);
      lifecycleJobsFailed += 1;
    } else {
      for (const job of jobs) {
        const claimToken = crypto.randomUUID();
        const wasStale = job.status === 'in_progress';
        let claimQuery = supabase
          .from('account_lifecycle_jobs')
          .update({
            status: 'in_progress',
            lock_token: claimToken,
            locked_until: leaseUntil,
            attempts: Number(job.attempts || 0) + 1,
            last_attempt_at: nowIso,
            last_error: null,
          })
          .eq('id', job.id);

        claimQuery = wasStale
          ? claimQuery.eq('status', 'in_progress').or(`locked_until.is.null,locked_until.lte.${nowIso}`)
          : claimQuery.in('status', ['queued', 'partial']);

        const { data: claimedJob, error: jobClaimErr } = await claimQuery
          .select('id, deleted_object_count, attempts, max_attempts')
          .maybeSingle();

        if (jobClaimErr) {
          warnings.push(`Lifecycle job claim failed for ${job.id}: ${jobClaimErr.message}`);
          lifecycleJobsFailed += 1;
          continue;
        }
        if (!claimedJob) continue;

        try {
          const delResult = await deleteUserMediaAssetsPaginated(
            supabase,
            supabaseUrl,
            serviceKey,
            String(job.firebase_uid),
          );

          const { error: tokErr } = await supabase
            .from('push_device_tokens')
            .update({ is_active: false, invalidated_at: new Date().toISOString() })
            .eq('firebase_uid', job.firebase_uid)
            .eq('is_active', true);

          const totalDeleted = Number(claimedJob.deleted_object_count || 0) + delResult.deletedCount;
          const fullyCleaned =
            delResult.failedCount === 0 && !delResult.remainingLikely && !tokErr;
          const combinedError = tokErr
            ? `push_device_tokens update failed: ${tokErr.message}`
            : delResult.lastError;

          const { data: completedJob, error: jobUpdErr } = await supabase
            .from('account_lifecycle_jobs')
            .update({
              status: fullyCleaned ? 'completed' : 'partial',
              supabase_media_cleaned: fullyCleaned,
              deleted_object_count: totalDeleted,
              last_error: fullyCleaned ? null : (combinedError || 'Additional pages pending').slice(0, 500),
              completed_at: fullyCleaned ? new Date().toISOString() : null,
              lock_token: null,
              locked_until: null,
            })
            .eq('id', job.id)
            .eq('lock_token', claimToken)
            .select('id')
            .maybeSingle();

          if (jobUpdErr) throw new Error(`Lifecycle job status update failed: ${jobUpdErr.message}`);
          if (!completedJob) throw new Error('Lifecycle job lease was lost before completion');

          if (fullyCleaned) lifecycleJobsCompleted += 1;
          else lifecycleJobsPartial += 1;
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          const attempts = Number(claimedJob.attempts || 1);
          const maxAttempts = Number(claimedJob.max_attempts || 8);
          const terminal = attempts >= maxAttempts;
          const { data: failedJob, error: failErr } = await supabase
            .from('account_lifecycle_jobs')
            .update({
              status: terminal ? 'failed' : 'partial',
              supabase_media_cleaned: false,
              last_error: errorMsg.slice(0, 500),
              lock_token: null,
              locked_until: null,
              completed_at: null,
            })
            .eq('id', job.id)
            .eq('lock_token', claimToken)
            .select('id')
            .maybeSingle();

          if (failErr || !failedJob) {
            warnings.push(`Lifecycle failure state could not be persisted for ${job.id}: ${failErr?.message || 'lease lost'}`);
          }
          lifecycleJobsFailed += 1;
        }
      }
    }
    await completeScheduledJob(
      supabase,
      lifecycleClaim,
      lifecycleJobsFailed > 0 || lifecycleJobsPartial > 0 ? 'partial' : 'ok',
      { lifecycleJobsCompleted, lifecycleJobsPartial, lifecycleJobsFailed },
    );
  }

  // Drain FCM every minute, independently from daily retention pruning.
  const pushDrainClaim = await claimScheduledJob(supabase, 'push_notification_drain');
  let pushDrain = {
    claimed: 0, sent: 0, skipped: 0, retried: 0, deadLettered: 0, invalidTokensDeactivated: 0,
  };
  if (pushDrainClaim) {
    pushDrain = await drainNotificationPushQueue(supabase, MAX_BATCH_SIZE).catch((err) => {
      warnings.push(`push drain failed: ${err instanceof Error ? err.message : String(err)}`);
      return { claimed: 0, sent: 0, skipped: 0, retried: 0, deadLettered: 0, invalidTokensDeactivated: 0 };
    });
    await completeScheduledJob(
      supabase,
      pushDrainClaim,
      pushDrain.retried > 0 || pushDrain.deadLettered > 0 ? 'partial' : 'ok',
      pushDrain,
    );
  }

  // Retention and rate-limit pruning are daily jobs, not minute-level scans.
  const rateLimitPruneClaim = await claimScheduledJob(supabase, 'rate_limit_prune');
  let notificationsPruned = false;
  if (rateLimitPruneClaim) {
    const notifCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { error: pruneErr } = await supabase
      .from('notification_dispatch_queue')
      .delete()
      .in('status', ['sent', 'skipped'])
      .lt('created_at', notifCutoff);

    if (pruneErr) {
      warnings.push(`notification_dispatch_queue cleanup failed: ${pruneErr.message}`);
    } else {
      notificationsPruned = true;
    }

    const { error: rlErr } = await supabase
      .from('api_rate_limits')
      .delete()
      .lt('expires_at', nowIso);
    if (rlErr) warnings.push(`api_rate_limits prune skipped: ${rlErr.message}`);

    await completeScheduledJob(
      supabase,
      rateLimitPruneClaim,
      pruneErr || rlErr ? 'partial' : 'ok',
      { notificationsPruned, rateLimitsPruned: !rlErr },
    );
  }

  const creatorEarningsClaim = await claimScheduledJob(supabase, 'creator_earnings_release');
  let creatorEarningsRelease = { released: 0, skipped: 0, failed: 0 };
  if (creatorEarningsClaim) {
    creatorEarningsRelease = await releaseDueCreatorEarnings().catch((err) => {
      warnings.push(`creator earnings release failed: ${err instanceof Error ? err.message : String(err)}`);
      return { released: 0, skipped: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      creatorEarningsClaim,
      creatorEarningsRelease.failed > 0 ? 'partial' : 'ok',
      creatorEarningsRelease,
    );
  }

  const callExpiryEnabled = Deno.env.get('SUPABASE_CALL_EXPIRY_ENABLED') === 'true';
  const staleCallReconciliationClaim = callExpiryEnabled
    ? await claimScheduledJob(supabase, 'stale_call_expiration')
    : null;
  let staleCallReconciliation = { scanned: 0, enqueued: 0 };
  if (staleCallReconciliationClaim) {
    staleCallReconciliation = await reconcileExpiredCallsToOutbox(supabase).catch((err) => {
      warnings.push(`stale call reconciliation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, enqueued: 0 };
    });
    await completeScheduledJob(
      supabase,
      staleCallReconciliationClaim,
      warnings.some((warning) => warning.includes('stale call reconciliation failed')) ? 'partial' : 'ok',
      staleCallReconciliation,
    );
  }

  const feedFanoutDispatchClaim = await claimScheduledJob(supabase, 'feed_fanout_dispatch');
  let feedFanoutDispatch = { scanned: 0, completed: 0, failed: 0, continued: 0, skipped: 0 };
  if (feedFanoutDispatchClaim) {
    feedFanoutDispatch = await processPendingPostFanoutTasks().catch((err) => {
      warnings.push(`feed fan-out dispatch failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, completed: 0, failed: 1, continued: 0, skipped: 0 };
    });
    await completeScheduledJob(
      supabase,
      feedFanoutDispatchClaim,
      feedFanoutDispatch.failed > 0 ? 'partial' : 'ok',
      feedFanoutDispatch,
    );
  }

  const feedFanoutRecoveryClaim = await claimScheduledJob(supabase, 'feed_fanout_recovery');
  let feedFanoutRecovery = { scanned: 0, recovered: 0, skipped: 0 };
  if (feedFanoutRecoveryClaim) {
    feedFanoutRecovery = await recoverStuckFanoutTasks().catch((err) => {
      warnings.push(`feed fan-out recovery failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, recovered: 0, skipped: 0 };
    });
    await completeScheduledJob(
      supabase,
      feedFanoutRecoveryClaim,
      warnings.some((warning) => warning.includes('feed fan-out recovery failed')) ? 'partial' : 'ok',
      feedFanoutRecovery,
    );
  }

  const feedFanoutCleanupClaim = await claimScheduledJob(supabase, 'feed_fanout_cleanup');
  let feedFanoutCleanup = { deleted: 0, cleanupRemainingLikely: false, retried: 0, completed: 0, failed: 0, continued: 0, skipped: 0 };
  if (feedFanoutCleanupClaim) {
    feedFanoutCleanup = await cleanupAndRetryFanoutTasks().catch((err) => {
      warnings.push(`feed fan-out cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
      return { deleted: 0, cleanupRemainingLikely: false, retried: 0, completed: 0, failed: 1, continued: 0, skipped: 0 };
    });
    await completeScheduledJob(
      supabase,
      feedFanoutCleanupClaim,
      feedFanoutCleanup.failed > 0 || feedFanoutCleanup.cleanupRemainingLikely ? 'partial' : 'ok',
      feedFanoutCleanup,
    );
  }

  const scheduledPostPublishClaim = await claimScheduledJob(supabase, 'scheduled_post_publisher');
  let scheduledPostPublish = { scanned: 0, published: 0, skipped: 0, failed: 0 };
  if (scheduledPostPublishClaim) {
    scheduledPostPublish = await publishDueScheduledPosts().catch((err) => {
      warnings.push(`scheduled post publisher failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, published: 0, skipped: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      scheduledPostPublishClaim,
      scheduledPostPublish.failed > 0 ? 'partial' : 'ok',
      scheduledPostPublish,
    );
  }

  const expiredPostArchiveClaim = await claimScheduledJob(supabase, 'expired_post_archiver');
  let expiredPostArchive = { scanned: 0, archived: 0, skipped: 0, failed: 0 };
  if (expiredPostArchiveClaim) {
    expiredPostArchive = await archiveExpiredPosts().catch((err) => {
      warnings.push(`expired post archiver failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, archived: 0, skipped: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      expiredPostArchiveClaim,
      expiredPostArchive.failed > 0 ? 'partial' : 'ok',
      expiredPostArchive,
    );
  }

  const bulkNotificationDrainClaim = await claimScheduledJob(supabase, 'bulk_notification_drain');
  let bulkNotificationDrain = { jobsScanned: 0, recipientsProcessed: 0, delivered: 0, skipped: 0, failed: 0 };
  if (bulkNotificationDrainClaim) {
    bulkNotificationDrain = await drainBulkNotificationJobs(supabase).catch((err) => {
      warnings.push(`bulk notification drain failed: ${err instanceof Error ? err.message : String(err)}`);
      return { jobsScanned: 0, recipientsProcessed: 0, delivered: 0, skipped: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      bulkNotificationDrainClaim,
      bulkNotificationDrain.failed > 0 ? 'partial' : 'ok',
      bulkNotificationDrain,
    );
  }

  const liveRoomSweepClaim = await claimScheduledJob(supabase, 'live_room_transport_sweep');
  let liveRoomSweep = { roomsScanned: 0, roomsDeleted: 0, rowsDeleted: 0, failures: 0 };
  if (liveRoomSweepClaim) {
    liveRoomSweep = await sweepLiveRoomTransport().catch((err) => {
      warnings.push(`live room transport sweep failed: ${err instanceof Error ? err.message : String(err)}`);
      return { roomsScanned: 0, roomsDeleted: 0, rowsDeleted: 0, failures: 1 };
    });
    await completeScheduledJob(
      supabase,
      liveRoomSweepClaim,
      liveRoomSweep.failures > 0 ? 'partial' : 'ok',
      liveRoomSweep,
    );
  }

  const liveStreamExpiryClaim = await claimScheduledJob(supabase, 'live_stream_expiration');
  let liveStreamExpiry = { scanned: 0, ended: 0, skipped: 0, failed: 0 };
  if (liveStreamExpiryClaim) {
    liveStreamExpiry = await expireStaleLiveStreams().catch((err) => {
      warnings.push(`stale live stream expiry failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, ended: 0, skipped: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      liveStreamExpiryClaim,
      liveStreamExpiry.failed > 0 ? 'partial' : 'ok',
      liveStreamExpiry,
    );
  }

  const operationalRetentionClaim = await claimScheduledJob(supabase, 'operational_retention');
  let operationalRetention = {
    pushQueue: 0, notificationDedupe: 0, systemLoadShards: 0, answerIdempotency: 0, total: 0,
  };
  if (operationalRetentionClaim) {
    operationalRetention = await purgeExpiredOperationalRows().catch((err) => {
      warnings.push(`operational retention cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
      return { pushQueue: 0, notificationDedupe: 0, systemLoadShards: 0, answerIdempotency: 0, total: 0 };
    });
    await completeScheduledJob(
      supabase,
      operationalRetentionClaim,
      warnings.some((warning) => warning.includes('operational retention cleanup failed')) ? 'partial' : 'ok',
      operationalRetention,
    );
  }

  const systemHealthSnapshotClaim = await claimScheduledJob(supabase, 'system_health_snapshot');
  let systemHealthSnapshot = {
    pushQueuePending: 0,
    pushQueueDeadLetter: 0,
    moderationReportsOpen: 0,
    payoutsPending: 0,
    probeFailures: 0,
    probeLatencyMs: 0,
  };
  if (systemHealthSnapshotClaim) {
    systemHealthSnapshot = await writeSystemHealthSnapshot().catch((err) => {
      warnings.push(`system health snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
      return { ...systemHealthSnapshot, probeFailures: 4 };
    });
    await completeScheduledJob(
      supabase,
      systemHealthSnapshotClaim,
      systemHealthSnapshot.probeFailures > 0 ? 'partial' : 'ok',
      systemHealthSnapshot,
    );
  }

  const commentRetentionClaim = await claimScheduledJob(supabase, 'comment_data_retention');
  let commentRetention = { commentsScanned: 0, childRowsScanned: 0, childRowsDeleted: 0, failed: 0, nextCursor: null as string | null };
  if (commentRetentionClaim) {
    commentRetention = await cleanupOldCommentData().catch((err) => {
      warnings.push(`comment retention failed: ${err instanceof Error ? err.message : String(err)}`);
      return { commentsScanned: 0, childRowsScanned: 0, childRowsDeleted: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      commentRetentionClaim,
      commentRetention.failed > 0 ? 'partial' : 'ok',
      commentRetention,
    );
  }

  const rateLimitShardPruneClaim = await claimScheduledJob(supabase, 'rate_limit_shard_prune');
  let rateLimitShardPrune = { scanned: 0, deleted: 0, failed: 0, nextCursor: null as string | null };
  if (rateLimitShardPruneClaim) {
    rateLimitShardPrune = await deleteOldRateLimitShards().catch((err) => {
      warnings.push(`rate-limit shard prune failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, deleted: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      rateLimitShardPruneClaim,
      rateLimitShardPrune.failed > 0 ? 'partial' : 'ok',
      rateLimitShardPrune,
    );
  }

  const userCounterAggregationClaim = await claimScheduledJob(supabase, 'user_counter_aggregation');
  let userCounterAggregation = { processed: 0, mirrored: 0, shardsReconciled: 0, nextCursor: null as string | null };
  if (userCounterAggregationClaim) {
    userCounterAggregation = await aggregateUserCounters().catch((err) => {
      warnings.push(`user counter aggregation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, mirrored: 0, shardsReconciled: 0, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      userCounterAggregationClaim,
      warnings.some((warning) => warning.includes('user counter aggregation failed')) ? 'partial' : 'ok',
      userCounterAggregation,
    );
  }

  const legacyPushQueueBridgeClaim = await claimScheduledJob(supabase, 'legacy_push_queue_bridge');
  let legacyPushQueueBridge = { scanned: 0, bridged: 0, retried: 0, deadLettered: 0, failed: 0 };
  if (legacyPushQueueBridgeClaim) {
    legacyPushQueueBridge = await bridgeLegacyFirestorePushQueue(supabase).catch((err) => {
      warnings.push(`legacy Firestore push queue bridge failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, bridged: 0, retried: 0, deadLettered: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      legacyPushQueueBridgeClaim,
      legacyPushQueueBridge.failed > 0 || legacyPushQueueBridge.retried > 0 || legacyPushQueueBridge.deadLettered > 0 ? 'partial' : 'ok',
      legacyPushQueueBridge,
    );
  }

  const callHistoryCleanupClaim = await claimScheduledJob(supabase, 'call_history_cleanup');
  let callHistoryCleanup = { scanned: 0, deletedCalls: 0, deletedSignals: 0, failed: 0, remainingLikely: false };
  if (callHistoryCleanupClaim) {
    callHistoryCleanup = await cleanupOldCalls().catch((err) => {
      warnings.push(`call history cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, deletedCalls: 0, deletedSignals: 0, failed: 1, remainingLikely: true };
    });
    await completeScheduledJob(
      supabase,
      callHistoryCleanupClaim,
      callHistoryCleanup.failed > 0 || callHistoryCleanup.remainingLikely ? 'partial' : 'ok',
      callHistoryCleanup,
    );
  }

  const storyStatsClaim = await claimScheduledJob(supabase, 'story_stats_aggregation');
  let storyStats = { processed: 0, aggregated: 0, failed: 0, nextCursor: null as string | null };
  if (storyStatsClaim) {
    storyStats = await aggregateStoryStats().catch((err) => {
      warnings.push(`story stats aggregation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, aggregated: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      storyStatsClaim,
      storyStats.failed > 0 ? 'partial' : 'ok',
      storyStats,
    );
  }

  const storyModerationRecoveryClaim = await claimScheduledJob(supabase, 'story_moderation_recovery');
  let storyModerationRecovery = { scanned: 0, recovered: 0, failed: 0 };
  if (storyModerationRecoveryClaim) {
    storyModerationRecovery = await recoverStuckStoryModerations().catch((err) => {
      warnings.push(`story moderation recovery failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, recovered: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      storyModerationRecoveryClaim,
      storyModerationRecovery.failed > 0 ? 'partial' : 'ok',
      storyModerationRecovery,
    );
  }

  const supabaseTempRetentionClaim = await claimScheduledJob(supabase, 'supabase_temp_storage_retention');
  let supabaseTempRetention = { scanned: 0, deleted: 0, failed: 0, remainingLikely: false };
  if (supabaseTempRetentionClaim) {
    supabaseTempRetention = await purgeExpiredSupabaseTemp(supabase).catch((err) => {
      warnings.push(`Supabase temp storage retention failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, deleted: 0, failed: 1, remainingLikely: true };
    });
    await completeScheduledJob(
      supabase,
      supabaseTempRetentionClaim,
      supabaseTempRetention.failed > 0 || supabaseTempRetention.remainingLikely ? 'partial' : 'ok',
      supabaseTempRetention,
    );
  }

  const mediaDeletionQueueClaim = await claimScheduledJob(supabase, 'media_deletion_queue_drain');
  let mediaDeletionQueue = { scanned: 0, completed: 0, retried: 0, failed: 0, deletedObjects: 0 };
  if (mediaDeletionQueueClaim) {
    mediaDeletionQueue = await drainMediaDeletionQueue(supabase).catch((err) => {
      warnings.push(`media deletion queue failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, completed: 0, retried: 0, failed: 1, deletedObjects: 0 };
    });
    await completeScheduledJob(
      supabase,
      mediaDeletionQueueClaim,
      mediaDeletionQueue.failed > 0 || mediaDeletionQueue.retried > 0 ? 'partial' : 'ok',
      mediaDeletionQueue,
    );
  }

  const financialIntegrityClaim = await claimScheduledJob(supabase, 'financial_integrity_audit');
  let financialIntegrity: Record<string, unknown> = { status: 'not_run', anomaly_count: 0 };
  if (financialIntegrityClaim) {
    const { data, error } = await supabase.rpc('arvdoul_audit_financial_integrity');
    if (error) {
      warnings.push(`financial integrity audit failed: ${error.message}`);
      financialIntegrity = { status: 'failed', anomaly_count: 0, error: error.message.slice(0, 300) };
      await completeScheduledJob(supabase, financialIntegrityClaim, 'failed', financialIntegrity, error.message);
    } else {
      financialIntegrity = data && typeof data === 'object'
        ? data as Record<string, unknown>
        : { status: 'failed', anomaly_count: 0 };
      const anomalyCount = Math.max(0, Number(financialIntegrity.anomaly_count) || 0);
      if (financialIntegrity.status === 'failed' || !data || typeof data !== 'object') {
        warnings.push('financial integrity audit returned an invalid result');
        await completeScheduledJob(supabase, financialIntegrityClaim, 'failed', financialIntegrity, 'Invalid audit result');
      } else if (anomalyCount > 0) {
        warnings.push(`financial integrity audit detected ${anomalyCount} wallet/ledger anomalies`);
        await completeScheduledJob(
          supabase,
          financialIntegrityClaim,
          'failed',
          financialIntegrity,
          `${anomalyCount} financial integrity anomalies detected`,
        );
      } else {
        await completeScheduledJob(supabase, financialIntegrityClaim, 'ok', financialIntegrity);
      }
    }
  }

  const adCampaignExpiryClaim = await claimScheduledJob(supabase, 'ad_campaign_expiry');
  let adCampaignExpiry: Record<string, unknown> = { status: 'not_run', ended: 0 };
  if (adCampaignExpiryClaim) {
    try {
      adCampaignExpiry = await expireDueAdCampaigns(supabase);
      await completeScheduledJob(supabase, adCampaignExpiryClaim, 'ok', adCampaignExpiry);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      warnings.push(`ad campaign expiry failed: ${message}`);
      adCampaignExpiry = { status: 'failed', ended: 0, error: message.slice(0, 300) };
      await completeScheduledJob(supabase, adCampaignExpiryClaim, 'failed', adCampaignExpiry, message);
    }
  }

  const rateLimitParentCleanupClaim = await claimScheduledJob(supabase, 'rate_limit_parent_cleanup');
  let rateLimitParentCleanup = { parentsDeleted: 0, shardsDeleted: 0, failed: 0, remainingLikely: false };
  if (rateLimitParentCleanupClaim) {
    rateLimitParentCleanup = await cleanupExpiredRateLimitDocuments().catch((err) => {
      warnings.push(`rate-limit parent cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
      return { parentsDeleted: 0, shardsDeleted: 0, failed: 1, remainingLikely: true };
    });
    await completeScheduledJob(
      supabase,
      rateLimitParentCleanupClaim,
      rateLimitParentCleanup.failed > 0 || rateLimitParentCleanup.remainingLikely ? 'partial' : 'ok',
      rateLimitParentCleanup,
    );
  }

  const aiUsageRetentionClaim = await claimScheduledJob(supabase, 'ai_usage_retention');
  let aiUsageRetention = { scanned: 0, deleted: 0, failed: 0, remainingLikely: false };
  if (aiUsageRetentionClaim) {
    aiUsageRetention = await cleanupExpiredAiUsage().catch((err) => {
      warnings.push(`AI usage retention failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, deleted: 0, failed: 1, remainingLikely: true };
    });
    await completeScheduledJob(
      supabase,
      aiUsageRetentionClaim,
      aiUsageRetention.failed > 0 || aiUsageRetention.remainingLikely ? 'partial' : 'ok',
      aiUsageRetention,
    );
  }

  const feedRankingClaim = await claimScheduledJob(supabase, 'feed_ranking_scores');
  let feedRanking = { processed: 0, updated: 0, nextCursor: null as string | null };
  if (feedRankingClaim) {
    feedRanking = await updateFeedRankingScores().catch((err) => {
      warnings.push(`feed ranking update failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, updated: 0, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      feedRankingClaim,
      warnings.some((warning) => warning.includes('feed ranking update failed')) ? 'partial' : 'ok',
      feedRanking,
    );
  }

  const videoMetricsClaim = await claimScheduledJob(supabase, 'video_metrics_aggregation');
  let videoMetrics = { processed: 0, mirrored: 0, failed: 0, nextCursor: null as string | null };
  if (videoMetricsClaim) {
    videoMetrics = await aggregateVideoMetrics().catch((err) => {
      warnings.push(`video metrics aggregation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, mirrored: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      videoMetricsClaim,
      videoMetrics.failed > 0 ? 'partial' : 'ok',
      videoMetrics,
    );
  }

  const videoRankingClaim = await claimScheduledJob(supabase, 'video_ranking_scores');
  let videoRanking = { processed: 0, updated: 0, failed: 0, nextCursor: null as string | null };
  if (videoRankingClaim) {
    videoRanking = await updateVideoRankingScores().catch((err) => {
      warnings.push(`video ranking update failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, updated: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      videoRankingClaim,
      videoRanking.failed > 0 ? 'partial' : 'ok',
      videoRanking,
    );
  }

  const shareEventRetentionClaim = await claimScheduledJob(supabase, 'video_share_event_retention');
  let shareEventRetention = { scanned: 0, deleted: 0, failed: 0, remainingLikely: false };
  if (shareEventRetentionClaim) {
    shareEventRetention = await cleanupOldShareEvents().catch((err) => {
      warnings.push(`video share-event retention failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, deleted: 0, failed: 1, remainingLikely: true };
    });
    await completeScheduledJob(
      supabase,
      shareEventRetentionClaim,
      shareEventRetention.failed > 0 || shareEventRetention.remainingLikely ? 'partial' : 'ok',
      shareEventRetention,
    );
  }

  const userEventRetentionClaim = await claimScheduledJob(supabase, 'user_event_retention');
  let userEventRetention = { scanned: 0, deleted: 0, failed: 0, remainingLikely: false };
  if (userEventRetentionClaim) {
    userEventRetention = await cleanupOldUserEvents().catch((err) => {
      warnings.push(`user event retention failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, deleted: 0, failed: 1, remainingLikely: true };
    });
    await completeScheduledJob(
      supabase,
      userEventRetentionClaim,
      userEventRetention.failed > 0 || userEventRetention.remainingLikely ? 'partial' : 'ok',
      userEventRetention,
    );
  }

  const productAnalyticsClaim = await claimScheduledJob(supabase, 'product_analytics_aggregation');
  const productAnalytics = { daily: 0, lifecycle: 0, cohorts: 0, metrics: 0, failed: 0 };
  if (productAnalyticsClaim) {
    const steps = [
      ['daily', 'arvdoul_refresh_product_daily', { p_days: 30 }],
      ['lifecycle', 'arvdoul_refresh_product_lifecycle', { p_days: 400 }],
      ['cohorts', 'arvdoul_refresh_product_cohorts', { p_days: 90 }],
      ['metrics', 'arvdoul_refresh_product_metrics', { p_days: 90 }],
    ] as const;
    for (const [key, fn, args] of steps) {
      const { data, error } = await supabase.rpc(fn, args);
      if (error) {
        productAnalytics.failed += 1;
        warnings.push(`product analytics ${key} failed: ${error.message.slice(0, 200)}`);
      } else {
        productAnalytics[key] = Number(data) || 0;
      }
    }
    await completeScheduledJob(
      supabase,
      productAnalyticsClaim,
      productAnalytics.failed > 0 ? 'partial' : 'ok',
      productAnalytics,
    );
  }

  const postCounterAggregationClaim = await claimScheduledJob(supabase, 'post_counter_aggregation');
  let postCounterAggregation = { processed: 0, mirrored: 0, shardsReconciled: 0, failed: 0, nextCursor: null as string | null };
  if (postCounterAggregationClaim) {
    postCounterAggregation = await aggregatePostCounters().catch((err) => {
      warnings.push(`post counter aggregation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, mirrored: 0, shardsReconciled: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      postCounterAggregationClaim,
      postCounterAggregation.failed > 0 ? 'partial' : 'ok',
      postCounterAggregation,
    );
  }

  const friendCountReconciliationClaim = await claimScheduledJob(supabase, 'user_friend_count_reconciliation');
  let friendCountReconciliation = { processed: 0, reconciled: 0, pairsBackfilled: 0, failed: 0, nextCursor: null as string | null };
  if (friendCountReconciliationClaim) {
    friendCountReconciliation = await reconcileUserFriendCounts().catch((err) => {
      warnings.push(`friend count reconciliation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, reconciled: 0, pairsBackfilled: 0, failed: 1, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      friendCountReconciliationClaim,
      friendCountReconciliation.failed > 0 ? 'partial' : 'ok',
      friendCountReconciliation,
    );
  }

  const userPostCountClaim = await claimScheduledJob(supabase, 'user_post_count_reconciliation');
  let userPostCountReconciliation = { processed: 0, reconciled: 0, nextCursor: null as string | null };
  if (userPostCountClaim) {
    userPostCountReconciliation = await reconcileUserPostCounts().catch((err) => {
      warnings.push(`user post count reconciliation failed: ${err instanceof Error ? err.message : String(err)}`);
      return { processed: 0, reconciled: 0, nextCursor: null };
    });
    await completeScheduledJob(
      supabase,
      userPostCountClaim,
      warnings.some((warning) => warning.includes('user post count reconciliation failed')) ? 'partial' : 'ok',
      userPostCountReconciliation,
    );
  }

  const communityCounterClaim = await claimScheduledJob(supabase, 'community_counter_reconciliation');
  if (communityCounterClaim) {
    try {
      const result = await reconcileCommunityCounters();
      await completeScheduledJob(supabase, communityCounterClaim, 'ok', result);
    } catch (error) {
      await completeScheduledJob(supabase, communityCounterClaim, 'failed', {}, error instanceof Error ? error.message : String(error));
    }
  }

  const scheduledMessageDispatchClaim = await claimScheduledJob(supabase, 'scheduled_message_dispatch');
  if (scheduledMessageDispatchClaim) {
    try {
      const result = await dispatchDueScheduledMessages(supabase);
      await completeScheduledJob(supabase, scheduledMessageDispatchClaim, 'ok', result);
    } catch (error) {
      await completeScheduledJob(supabase, scheduledMessageDispatchClaim, 'failed', {}, error instanceof Error ? error.message : String(error));
    }
  }

  const scheduledMessageRecoveryClaim = await claimScheduledJob(supabase, 'scheduled_message_recovery');
  if (scheduledMessageRecoveryClaim) {
    try {
      const result = await recoverStuckScheduledMessages();
      await completeScheduledJob(supabase, scheduledMessageRecoveryClaim, 'ok', result);
    } catch (error) {
      await completeScheduledJob(supabase, scheduledMessageRecoveryClaim, 'failed', {}, error instanceof Error ? error.message : String(error));
    }
  }

  const scheduledPostNotificationClaim = await claimScheduledJob(supabase, 'scheduled_post_notification_dispatch');
  let scheduledPostNotifications = { scanned: 0, completed: 0, skipped: 0, failed: 0 };
  if (scheduledPostNotificationClaim) {
    scheduledPostNotifications = await dispatchScheduledPostNotifications(supabase).catch((err) => {
      warnings.push(`scheduled post notification dispatch failed: ${err instanceof Error ? err.message : String(err)}`);
      return { scanned: 0, completed: 0, skipped: 0, failed: 1 };
    });
    await completeScheduledJob(
      supabase,
      scheduledPostNotificationClaim,
      scheduledPostNotifications.failed > 0 ? 'partial' : 'ok',
      scheduledPostNotifications,
    );
  }

  const durationMs = Math.max(0, Date.now() - runStartedMs);
  const scheduledJobResults: unknown[] = [
    creatorEarningsRelease,
    staleCallReconciliation,
    scheduledPostPublish,
    expiredPostArchive,
    scheduledPostNotifications,
    userPostCountReconciliation,
    userCounterAggregation,
    friendCountReconciliation,
    postCounterAggregation,
    legacyPushQueueBridge,
    callHistoryCleanup,
    storyStats,
    storyModerationRecovery,
    supabaseTempRetention,
    mediaDeletionQueue,
    rateLimitParentCleanup,
    aiUsageRetention,
    feedRanking,
    videoMetrics,
    videoRanking,
    shareEventRetention,
    operationalRetention,
    liveRoomSweep,
    liveStreamExpiry,
    bulkNotificationDrain,
    feedFanoutDispatch,
    feedFanoutRecovery,
    feedFanoutCleanup,
    commentRetention,
    rateLimitShardPrune,
    systemHealthSnapshot,
    pushDrain,
  ];
  const scheduledJobFailures = scheduledJobResults.reduce<number>((total, result) => {
    if (!result || typeof result !== 'object') return total;
    const failed = Number((result as Record<string, unknown>).failed || 0);
    return total + (Number.isFinite(failed) ? Math.max(0, failed) : 0);
  }, 0) +
    mediaDeletionQueue.retried +
    legacyPushQueueBridge.retried +
    legacyPushQueueBridge.deadLettered +
    (callHistoryCleanup.remainingLikely ? 1 : 0) +
    systemHealthSnapshot.probeFailures +
    (supabaseTempRetention.remainingLikely ? 1 : 0) +
    (shareEventRetention.remainingLikely ? 1 : 0) +
    (rateLimitParentCleanup.remainingLikely ? 1 : 0) +
    (aiUsageRetention.remainingLikely ? 1 : 0) +
    (financialIntegrity.status === 'failed' || Number(financialIntegrity.anomaly_count || 0) > 0 ? 1 : 0) +
    (adCampaignExpiry.status === 'failed' ? 1 : 0);
  const workerPartial = warnings.length > 0 ||
    scheduledJobFailures > 0 ||
    deadLettered > 0 ||
    expiredTempFailed > 0 ||
    lifecycleJobsPartial > 0 ||
    lifecycleJobsFailed > 0;
  const summaryPayload = {
    success: !workerPartial,
    status: workerPartial ? 'partial' : 'ok',
    scheduledJobFailures,
    staleRecovered,
    processed: (pendingEvents || []).length,
    completed,
    skipped,
    retried,
    deadLettered,
    expiredTempSwept,
    expiredTempFailed,
    lifecycleJobsCompleted,
    lifecycleJobsPartial,
    lifecycleJobsFailed,
    notificationsPruned,
    creatorEarningsRelease,
    staleCallReconciliation,
    scheduledPostPublish,
    expiredPostArchive,
    scheduledPostNotifications,
    userPostCountReconciliation,
    userCounterAggregation,
    friendCountReconciliation,
    postCounterAggregation,
    legacyPushQueueBridge,
    callHistoryCleanup,
    storyStats,
    storyModerationRecovery,
    supabaseTempRetention,
    mediaDeletionQueue,
    financialIntegrity,
    adCampaignExpiry,
    rateLimitParentCleanup,
    aiUsageRetention,
    feedRanking,
    videoMetrics,
    videoRanking,
    shareEventRetention,
    operationalRetention,
    liveRoomSweep,
    liveStreamExpiry,
    bulkNotificationDrain,
    feedFanoutDispatch,
    feedFanoutRecovery,
    feedFanoutCleanup,
    commentRetention,
    rateLimitShardPrune,
    systemHealthSnapshot,
    pushDrain,
    durationMs,
    warningsCount: warnings.length,
    warnings: warnings.slice(0, 10),
  };

  // Best-effort worker run telemetry (does not fail worker if migration pending).
  await supabase.from('worker_runs').insert({
    worker_name: 'outbox-worker',
    status: warnings.length > 0 ? 'partial' : 'ok',
    duration_ms: durationMs,
    summary: summaryPayload,
    warnings: warnings.slice(0, 10),
  }).then(() => null, () => null);

  return jsonResponse(summaryPayload, 200, req);
});
