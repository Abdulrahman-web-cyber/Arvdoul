import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

describe('Firebase Functions to Supabase migration guards', () => {
  test('the client callable migration baseline is empty', () => {
    const baseline = JSON.parse(read('scripts/callableRoutingBaseline.json'));
    expect(baseline.keys).toEqual([]);
  });

  test('spendCoins is routed to the PostgreSQL purchased-allocation pipeline', () => {
    const routes = read('src/services/supabaseEdgeClient.js');
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    const handlers = read('supabase/functions/_shared/stripeAndMonetization.ts');

    expect(routes).toMatch(/spendCoins:\s*\{\s*fn:\s*'commerce-gateway',\s*path:\s*'\/rpc\/spendCoins'/);
    expect(gateway).toContain("rpc === 'spendCoins'");
    expect(gateway).toContain('handleSpendCoins');
    expect(handlers).toContain('export async function handleSpendCoins');
    expect(handlers).toContain("entryType: 'coin_spend'");
    expect(handlers).toContain('senderUid: caller.uid');
    expect(handlers).toContain('applyInternalCoinSpend(supabase');
  });

  test('call expiration cannot be acknowledged without Firebase Admin', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain("throw new Error('Firebase Admin is required to process call.expire')");
    expect(worker).not.toContain("skippedReason: 'firebase_admin_unconfigured'");
  });

  test('feed fan-out has a durable Supabase dispatcher, recovery, and cleanup schedule', () => {
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const migration = read('supabase/migrations/20261226000001_feed_fanout_jobs.sql');
    expect(jobs).toContain('processPendingPostFanoutTasks');
    expect(jobs).toContain('recoverStuckFanoutTasks');
    expect(jobs).toContain('cleanupAndRetryFanoutTasks');
    expect(jobs).toContain('processingToken');
    expect(jobs).toContain('FANOUT_THRESHOLD = 10_000');
    expect(worker).toContain("claimScheduledJob(supabase, 'feed_fanout_dispatch')");
    expect(worker).toContain("claimScheduledJob(supabase, 'feed_fanout_recovery')");
    expect(worker).toContain("claimScheduledJob(supabase, 'feed_fanout_cleanup')");
    expect(migration).toContain("'feed_fanout_dispatch'");
    expect(migration).toContain("'feed_fanout_recovery'");
    expect(migration).toContain("'feed_fanout_cleanup'");
  });

  test('scheduled post publication creates its fanout task atomically in Supabase', () => {
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const feed = read('functions/feed.js');
    expect(jobs).toContain('const fanoutTaskPath = fanoutEligible ? `fanout_tasks/${id}_${authorId}` : \'\';');
    expect(jobs).toContain("status: 'pending'");
    expect(jobs).toContain('currentDocument: { exists: false }');
    expect(feed).toContain('if (existing.exists) return;');
    expect(feed).toContain('t.create(taskRef,');
  });

  test('Firebase and Supabase feed fanout share a fenced task-claim contract', () => {
    const firebaseFeed = read('functions/feed.js');
    const edgeJobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    expect(firebaseFeed).toContain('const processingToken = crypto.randomUUID()');
    expect(firebaseFeed).toContain('current.data()?.processingToken !== processingToken');
    expect(firebaseFeed).toContain('processingToken: null');
    expect(edgeJobs).toContain('claimed.processingToken !== token');
    expect(edgeJobs).toContain('current.processingToken !== token');
    expect(edgeJobs).toContain('currentDocument');
  });

  test('unknown outbox event types are dead-lettered instead of silently acknowledged', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain('class PermanentOutboxError extends Error');
    expect(worker).toContain('Unsupported outbox event type:');
    expect(worker).toContain('const isPermanent = err instanceof PermanentOutboxError');
    expect(worker).toContain('const isDead = isPermanent || nextAttempts >= maxAttempts');
    expect(worker).toContain('throw new PermanentOutboxError');
  });

  test('outbox claims use fencing tokens and only the claimant can acknowledge', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const migration = read('supabase/migrations/20261225000001_outbox_worker_leases.sql');

    expect(migration).toContain('ADD COLUMN IF NOT EXISTS lock_token uuid');
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS locked_until timestamptz');
    expect(worker).toContain('lock_token: claimToken');
    expect(worker).toContain(".eq('lock_token', claimToken)");
    expect(worker).toContain('locked_until: null');
  });

  test('cron setup refuses missing or incorrect Vault secrets', () => {
    const schedule = read('supabase/cron/schedule_workers.sql');
    expect(schedule).toContain("WHERE name = 'outbox_worker_url'");
    expect(schedule).toContain("WHERE name = 'outbox_cron_secret'");
    expect(schedule).toContain('char_length(v_cron_secret) < 32');
    expect(schedule).toContain('does not match the expected Arvdoul worker endpoint');
    expect(schedule).toContain('REVOKE ALL ON SCHEMA net FROM PUBLIC, anon, authenticated');
    expect(schedule).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA net FROM PUBLIC, anon, authenticated');
  });

  test('coin spend idempotency is bound to actor and immutable request shape', () => {
    const migration = read('supabase/migrations/20261225000002_coin_spend_idempotency_scope.sql');
    expect(migration).toContain("v_existing.firebase_uid <> p_uid");
    expect(migration).toContain("v_existing.coins_spent <> p_coins");
    expect(migration).toContain("RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT'");
    expect(migration).toContain('v_existing_ledger.credit_account <> p_credit_uid');
  });

  test('coin allocation projection failures are not swallowed', () => {
    const handlers = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(handlers).toContain('One or more PostgreSQL coin allocations could not be resolved');
    expect(handlers).toContain('Firestore coin allocation projection is missing');
    expect(handlers).not.toContain('buildFirestoreAllocationSpendWrites(\n      supabase,\n      { idempotencyKey: params.idempotencyKey },\n      allocations,\n    ).catch(() => [])');
  });

  test('scheduled background work uses persisted cadence and fenced claims', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const runner = read('supabase/functions/_shared/scheduledJobRunner.ts');
    const migration = read('supabase/migrations/20261225000004_scheduled_job_leases.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'outbox_dispatch')");
    expect(worker).toContain("claimScheduledJob(supabase, 'expired_media_cleanup')");
    expect(worker).toContain("claimScheduledJob(supabase, 'account_lifecycle_cleanup')");
    expect(worker).toContain("claimScheduledJob(supabase, 'push_notification_drain')");
    expect(worker).toContain("claimScheduledJob(supabase, 'rate_limit_prune')");
    expect(worker).toContain("claimScheduledJob(supabase, 'creator_earnings_release')");
    expect(runner).toContain("update.lte('locked_until', now.toISOString())");
    expect(runner).toContain(".eq('lock_token', claim.claimToken)");
    expect(migration).toContain("('creator_earnings_release', '*/10 * * * *'");
  });

  test('outbox worker uses the atomic SKIP LOCKED claim RPC', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const migration = read('supabase/migrations/20261225000003_atomic_outbox_claim_v2.sql');
    expect(worker).toContain("'arvdoul_claim_outbox_batch_v2'");
    expect(worker).not.toContain(".from('cross_backend_outbox')\n    .select('id, event_id, event_type, payload, attempts, max_attempts')");
    expect(migration).toContain('FOR UPDATE SKIP LOCKED');
    expect(migration).toContain('lock_token = gen_random_uuid()');
  });

  test('bulk notification jobs are paginated, idempotent, preference-aware, and recoverable', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261225000012_bulk_notification_drain.sql');
    const indexes = JSON.parse(read('firestore.indexes.json')).indexes;

    expect(worker).toContain("claimScheduledJob(supabase, 'bulk_notification_drain')");
    expect(jobs).toContain('processOneBulkNotificationJob');
    expect(jobs).toContain('bulk_\u0024{jobId}_\u0024{recipientId}');
    expect(jobs).toContain('BULK_NOTIFICATION_STALE_MS');
    expect(jobs).toContain('nextCursor ? \'pending\' : \'completed\'');
    expect(jobs).toContain('enqueuePush: false');
    expect(migration).toContain("'*/5 * * * *'");
    expect(indexes.some((index) =>
      index.collectionGroup === 'bulk_notification_jobs' &&
      index.fields.some((field) => field.fieldPath === 'processingAt')
    )).toBe(true);
  });

  test('live room transport and stale stream schedules run in Supabase', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261225000011_live_room_jobs.sql');
    expect(worker).toContain("claimScheduledJob(supabase, 'live_room_transport_sweep')");
    expect(worker).toContain("claimScheduledJob(supabase, 'live_stream_expiration')");
    expect(jobs).toContain("sweepLiveRoomSubcollection(roomPath, 'signals'");
    expect(jobs).toContain("sweepLiveRoomSubcollection(roomPath, 'participants'");
    expect(jobs).toContain("sweepLiveRoomSubcollection(roomPath, 'room_events'");
    expect(jobs).toContain("endedReason: 'stale_timeout'");
    expect(migration).toContain("'*/5 * * * *'");
    expect(migration).toContain("'*/10 * * * *'");
  });

  test('operational retention is bounded and preserves active notification queue entries', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261225000010_operational_retention.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'operational_retention')");
    expect(jobs).toContain('RETENTION_MAX_PAGES = 10');
    expect(jobs).toContain("status === 'pending' || status === 'processing'");
    expect(jobs).toContain('PUSH_DEAD_TTL_MS');
    expect(migration).toContain("'0 2 * * *'");
  });

  test('sharded follower/following counters are reconciled from authoritative follow edges', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const runner = read('supabase/functions/_shared/scheduledJobRunner.ts');
    const migration = read('supabase/migrations/20261225000009_user_counter_aggregation.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'user_counter_aggregation')");
    expect(jobs).toContain('function counterShardHash');
    expect(jobs).toContain('counterShardPath');
    expect(jobs).toContain("fieldPath: 'followingId'");
    expect(jobs).toContain("fieldPath: 'followerId'");
    expect(jobs).toContain('firestoreBatchGetDocs');
    expect(runner).toContain("scheduleExpr === '0 * * * *'");
    expect(migration).toContain("'*/15 * * * *'");
  });

  test('hourly post-count reconciliation uses Firestore aggregation and a durable cursor', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const rest = read('supabase/functions/_shared/firebaseAdminRest.ts');
    const migration = read('supabase/migrations/20261225000008_user_post_count_reconciliation.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'user_post_count_reconciliation')");
    expect(jobs).toContain('firestoreRunAggregationQuery');
    expect(jobs).toContain("fieldPath: 'isDeleted'");
    expect(jobs).toContain('user_post_count_cursor');
    expect(rest).toContain('export async function firestoreRunAggregationQuery');
    expect(migration).toContain("'0 * * * *'");
  });

  test('scheduled post publication, expiry, and notification delivery run through Supabase', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261225000007_scheduled_post_jobs.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'scheduled_post_publisher')");
    expect(worker).toContain("claimScheduledJob(supabase, 'expired_post_archiver')");
    expect(worker).toContain("claimScheduledJob(supabase, 'scheduled_post_notification_dispatch')");
    expect(jobs).toContain('scheduled_post_events');
    expect(jobs).toContain('currentDocument: updateTime ? { updateTime } : { exists: true }');
    expect(jobs).toContain('shouldDeliverNotification(authorId, \'system\', \'inApp\')');
    expect(jobs).toContain('dispatchAuthoritativeNotification');
    expect(jobs).toContain("postCount', increment: { integerValue: '-1' }");
    expect(jobs).toContain('FIREBASE_SERVICE_ACCOUNT_UNCONFIGURED');
    expect(migration).toContain("('scheduled_post_publisher', '*/5 * * * *'");
    expect(migration).toContain("('scheduled_post_notification_dispatch', '* * * * *'");
  });

  test('account lifecycle jobs have recoverable fenced leases and bounded retries', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const migration = read('supabase/migrations/20261225000005_account_lifecycle_job_leases.sql');
    expect(worker).toContain(".eq('status', 'in_progress')");
    expect(worker).toContain('locked_until.is.null,locked_until.lte.');
    expect(worker).toContain(".eq('lock_token', claimToken)");
    expect(worker).toContain("status: terminal ? 'failed' : 'partial'");
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS lock_token uuid');
    expect(migration).toContain('max_attempts BETWEEN 1 AND 20');
  });

  test('outbox completion and retry writes verify that the worker still owns its lease', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain("if (!completedOutbox)");
    expect(worker).toContain("if (!acknowledged)");
    expect(worker).toContain("if (failUpdErr || !failedOutbox)");
    expect(worker).toContain(".eq('lock_token', claimToken)\n        .select('id')\n        .maybeSingle()");
  });

  test('call expiry has a bounded repair sweep and an explicit legacy-owner cutover gate', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261225000004_scheduled_job_leases.sql');
    const firebaseCalls = read('functions/calls.js');
    const socialGateway = read('supabase/functions/social-gateway/index.ts');

    expect(worker).toContain("claimScheduledJob(supabase, 'stale_call_expiration')");
    expect(worker).toContain("Deno.env.get('SUPABASE_CALL_EXPIRY_ENABLED') === 'true'");
    expect(worker).toContain('reconcileExpiredCallsToOutbox(supabase)');
    expect(jobs).toContain("from: [{ collectionId: 'calls' }]");
    expect(jobs).toContain("event_type: 'call.expire'");
    expect(jobs).toContain("{ onConflict: 'event_id', ignoreDuplicates: true }");
    expect(migration).toContain("('stale_call_expiration', '* * * * *'");
    expect(migration).not.toContain("SET enabled = false");
    expect(firebaseCalls).toContain("exports.expireStaleCalls = functions.pubsub.schedule('every 1 minutes')");
    expect(socialGateway).toContain('authoritative Firestore service is not configured');
    expect(socialGateway).toContain('call_expiry_enqueue_failed');
    expect(socialGateway).toContain("Deno.env.get('SUPABASE_CALL_EXPIRY_ENABLED') === 'true'");
    expect(read('.env.example')).toContain('SUPABASE_CALL_EXPIRY_ENABLED=false');
  });


  test('scheduled job runner supports the 12-hour cron cadence used by migrated retention', () => {
    const runner = read('supabase/functions/_shared/scheduledJobRunner.ts');
    const migration = read('supabase/migrations/20261226000002_comment_rate_limit_retention_jobs.sql');
    expect(runner).toContain('const hourInterval = scheduleExpr.match');
    expect(runner).toContain('Unsupported scheduled job hour interval');
    expect(migration).toContain("'0 */12 * * *'");
  });

  test('comment history and rate-limit shard retention are cursor-bounded Supabase jobs', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000002_comment_rate_limit_retention_jobs.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'comment_data_retention')");
    expect(worker).toContain("claimScheduledJob(supabase, 'rate_limit_shard_prune')");
    expect(jobs).toContain('export async function cleanupOldCommentData');
    expect(jobs).toContain('export async function deleteOldRateLimitShards');
    expect(jobs).toContain('comment_retention_cursor');
    expect(jobs).toContain('rate_limit_shard_cursor');
    expect(jobs).toContain("collectionId: 'shards', allDescendants: true");
    expect(jobs).toContain('currentDocument: { updateTime: row.__updateTime }');
    expect(migration).toContain("('comment_data_retention', '0 3 * * *'");
    expect(migration).toContain("('rate_limit_shard_prune', '0 */12 * * *'");
  });



  test('system health snapshot uses bounded Firestore aggregation probes', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000003_system_health_snapshot_job.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'system_health_snapshot')");
    expect(jobs).toContain('export async function writeSystemHealthSnapshot');
    expect(jobs).toContain("collectionId: 'push_queue', status: 'pending'");
    expect(jobs).toContain("collectionId: 'user_reports', status: 'pending'");
    expect(jobs).toContain("collectionId: 'creator_payouts', status: 'pending'");
    expect(jobs).toContain('probeFailures');
    expect(migration).toContain("('system_health_snapshot', '*/5 * * * *'");
  });



  test('mutual friend count reconciliation preserves reciprocal-edge backfill semantics', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000004_user_friend_count_reconciliation.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'user_friend_count_reconciliation')");
    expect(jobs).toContain('export async function reconcileUserFriendCounts');
    expect(jobs).toContain("collectionId: 'friend_pairs'");
    expect(jobs).toContain("op: 'ARRAY_CONTAINS'");
    expect(jobs).toContain("op: 'IN'");
    expect(jobs).toContain('user_friend_count_cursor');
    expect(jobs).toContain('const participants = [uid, otherId].sort()');
    expect(migration).toContain("('user_friend_count_reconciliation', '0 * * * *'");
  });



  test('post engagement counter aggregation mirrors canonical counts and repairs shards', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000005_post_counter_aggregation.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'post_counter_aggregation')");
    expect(jobs).toContain('export async function aggregatePostCounters');
    expect(jobs).toContain("const POST_COUNTER_FIELDS = ['likes', 'comments', 'shares', 'saves', 'views']");
    expect(jobs).toContain("op: 'ARRAY_CONTAINS'");
    expect(jobs).toContain("alias: 'total'");
    expect(jobs).toContain('post_counters_cursor');
    expect(jobs).toContain("fieldPaths = [...Object.keys(statsPatch).map((field) => `stats.${field}`), 'updatedAt']");
    expect(migration).toContain("('post_counter_aggregation', '*/5 * * * *'");
  });



  test('video metrics, ranking, and share-event retention have bounded Supabase workers', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000006_video_metrics_ranking_retention_jobs.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'video_metrics_aggregation')");
    expect(worker).toContain("claimScheduledJob(supabase, 'video_ranking_scores')");
    expect(worker).toContain("claimScheduledJob(supabase, 'video_share_event_retention')");
    expect(jobs).toContain('export async function aggregateVideoMetrics');
    expect(jobs).toContain('export async function updateVideoRankingScores');
    expect(jobs).toContain('export async function cleanupOldShareEvents');
    expect(jobs).toContain('Math.max(storedViews, viewShards)');
    expect(jobs).toContain('if (likeShards !== storedLikes) patch.likes = likeShards;');
    expect(jobs).toContain('video_metrics_cursor');
    expect(jobs).toContain('video_ranking_cursor');
    expect(migration).toContain("('video_metrics_aggregation', '*/5 * * * *'");
    expect(migration).toContain("('video_ranking_scores', '*/15 * * * *'");
  });



  test('feed ranking updates both score projections with a stable document-name cursor', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000007_feed_ranking_scores.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'feed_ranking_scores')");
    expect(jobs).toContain('export async function updateFeedRankingScores');
    expect(jobs).toContain('feed_score_cursor');
    expect(jobs).toContain('deterministicFeedRandom(postId, \'pers\')');
    expect(jobs).toContain('deterministicFeedRandom(postId, \'trend\')');
    expect(jobs).toContain('personalizationScore');
    expect(jobs).toContain('trendingScore');
    expect(jobs).toContain('orderBy: [{ field: { fieldPath: \'__name__\' }, direction: \'ASCENDING\' }]');
    expect(migration).toContain("('feed_ranking_scores', '*/15 * * * *'");
  });



  test('flat rate-limit parents and AI usage collections receive bounded TTL cleanup', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000008_rate_limit_ai_usage_retention.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'rate_limit_parent_cleanup')");
    expect(worker).toContain("claimScheduledJob(supabase, 'ai_usage_retention')");
    expect(jobs).toContain('export async function cleanupExpiredRateLimitDocuments');
    expect(jobs).toContain('export async function cleanupExpiredAiUsage');
    expect(jobs).toContain("for (const fieldPath of ['expireAt', 'expiresAt'])");
    expect(jobs).toContain("const collections = ['ai_rate_limits', 'ai_usage_daily', 'ai_usage_logs']");
    expect(jobs).toContain('childPagesRemaining');
    expect(migration).toContain("('rate_limit_parent_cleanup', '0 2 * * *'");
    expect(migration).toContain("('ai_usage_retention', '0 5 * * *'");
  });



  test('financial reconciliation audits PostgreSQL ledger and wallet projections only', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const migration = read('supabase/migrations/20261226000009_financial_integrity_audit.sql');
    const legacy = read('functions/ledgerReconciliation.js');

    expect(worker).toContain("claimScheduledJob(supabase, 'financial_integrity_audit')");
    expect(worker).toContain("supabase.rpc('arvdoul_audit_financial_integrity')");
    expect(migration).toContain('public.financial_ledger');
    expect(migration).toContain('public.wallet_balances');
    expect(migration).toContain('expected_lifetime_earned_minor');
    expect(migration).toContain('expected_lifetime_spent_minor');
    expect(migration).toContain("('financial_integrity_audit', '0 */12 * * *'");
    expect(legacy).toContain("db.collection('ledger_entries')");
    expect(migration).not.toContain("FROM public.ledger_entries");
  });



  test('media deletion queue uses fenced leases and Supabase Storage idempotent cleanup', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000010_media_deletion_queue_drain.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'media_deletion_queue_drain')");
    expect(jobs).toContain('export async function drainMediaDeletionQueue');
    expect(jobs).toContain('MEDIA_DELETION_LEASE_MS');
    expect(jobs).toContain('finalizeMediaDeletionTask');
    expect(jobs).toContain("supabase.storage.from(bucket).remove(batch)");
    expect(jobs).toContain("collectionId: 'media_deletion_queue'");
    expect(jobs).toContain("status: failures.length === 0 ? 'completed' : terminal ? 'failed' : 'pending'");
    expect(migration).toContain("('media_deletion_queue_drain', '0 * * * *'");
  });



  test('outbox worker never reports unconditional success when scheduled work is partial', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain('const workerPartial = warnings.length > 0');
    expect(worker).toContain('success: !workerPartial');
    expect(worker).toContain("status: workerPartial ? 'partial' : 'ok'");
    expect(worker).toContain('scheduledJobFailures');
    expect(worker).not.toContain('const summaryPayload = {\n    success: true');
  });



  test('Supabase temp storage retention is bounded and does not claim Firebase legacy cleanup', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000011_supabase_temp_storage_retention.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'supabase_temp_storage_retention')");
    expect(jobs).toContain('export async function purgeExpiredSupabaseTemp');
    expect(jobs).toContain("supabase.storage.from('temp').list");
    expect(jobs).toContain("supabase.storage.from('temp').remove");
    expect(jobs).toContain(".from('media_assets')");
    expect(jobs).toContain("return status === undefined || status === 'deleted'");
    expect(jobs).toContain('remainingLikely');
    expect(migration).toContain("('supabase_temp_storage_retention', '0 */6 * * *'");
  });



  test('Vibe story stats and moderation recovery preserve Firestore-owned projections', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000012_story_stats_moderation_jobs.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'story_stats_aggregation')");
    expect(worker).toContain("claimScheduledJob(supabase, 'story_moderation_recovery')");
    expect(jobs).toContain('export async function aggregateStoryStats');
    expect(jobs).toContain('export async function recoverStuckStoryModerations');
    expect(jobs).toContain("collectionId: 'view_shards'");
    expect(jobs).toContain("collectionId: 'analytics_shards'");
    expect(jobs).toContain("collectionId: 'views'");
    expect(jobs).toContain('story_stats_cursor');
    expect(jobs).toContain('Automatically recovered from stuck moderation');
    expect(migration).toContain("('story_stats_aggregation', '*/30 * * * *'");
    expect(migration).toContain("('story_moderation_recovery', '*/15 * * *'");
  });



  test('terminal call cleanup removes signals before calls with bounded CAS batches', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000013_call_history_cleanup.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'call_history_cleanup')");
    expect(jobs).toContain('export async function cleanupOldCalls');
    expect(jobs).toContain("collectionId: 'signals'");
    expect(jobs).toContain("op: 'IN'");
    expect(jobs).toContain("currentDocument: { updateTime: call.__updateTime }");
    expect(jobs).toContain('maxSignalPagesPerCall');
    expect(migration).toContain("('call_history_cleanup', '0 6 * * *'");
  });



  test('legacy Firestore push tasks are bridged idempotently into Supabase FCM dispatch', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const jobs = read('supabase/functions/_shared/firestoreScheduledJobs.ts');
    const migration = read('supabase/migrations/20261226000014_legacy_push_queue_bridge.sql');

    expect(worker).toContain("claimScheduledJob(supabase, 'legacy_push_queue_bridge')");
    expect(jobs).toContain('export async function bridgeLegacyFirestorePushQueue');
    expect(jobs).toContain("collectionId: 'push_queue'");
    expect(jobs).toContain("idempotency_key: `fcm:legacy:${String(path.split('/').pop())}`");
    expect(jobs).toContain("from('notification_dispatch_queue')");
    expect(jobs).toContain('bridgedToSupabase: !isDead');
    expect(jobs).toContain('finalizeMediaDeletionTask(path, claimToken');
    expect(migration).toContain("('legacy_push_queue_bridge', '*/5 * * * *'");
  });


});
