# Firebase Background Trigger Migration Matrix

**Status:** Step 2 is not complete. This document is a repository-side engineering inventory, not deployment authorization. Do not add secrets, enable extensions, apply migrations, deploy Edge Functions, disable Firebase triggers, or change production configuration until the project owner explicitly declares deployment readiness.

## Completion rules

A Firebase trigger is migrated only when all of the following are true:

1. Its Supabase replacement preserves the business behavior and data contract.
2. Work is durably claimed with an atomic lease/fencing token and bounded retries.
3. Every side effect is idempotent across a crash between the side effect and acknowledgement.
4. The replacement has automated behavior tests, not only source-text guards.
5. Exactly one production owner is selected; overlapping Firebase and Supabase execution is prevented.
6. The scheduler/trigger has health, lag, failure, and dead-letter observability.
7. The legacy export is not removed or disabled until replacement evidence and an authorized cutover exist.

A callable route registration is not proof that a background trigger has been migrated. A row in `scheduled_jobs` is not proof that a scheduler executes it.

## Supabase worker jobs present in repository source

The current `outbox-worker` claims and runs these jobs:

| Supabase job | Current implementation | Cutover status |
| --- | --- | --- |
| `outbox_dispatch` | Durable cross-backend outbox dispatcher | Code exists; production scheduler/configuration not active |
| `push_notification_drain` | FCM queue drain | Code exists; production scheduler/configuration not active |
| `legacy_push_queue_bridge` | Fenced bridge from Firestore `push_queue` to idempotent Supabase `notification_dispatch_queue` rows | Repository implementation added; pending CI and single-owner cutover |
| `expired_media_cleanup` | Supabase media lifecycle cleanup | Code exists; production scheduler/configuration not active |
| `account_lifecycle_cleanup` | Supabase media-asset deletion and push-token invalidation | Partial only; does not yet replace the complete Firebase account-deletion cascade |
| `rate_limit_prune` | Supabase rate-limit and notification retention pruning | Partial; does not replace every Firebase rate-limit cleanup |
| `creator_earnings_release` | PostgreSQL creator-earnings release | Code exists; reconcile legacy Firebase ownership before cutover |
| `stale_call_expiration` | Reconciles expired Firestore calls into the outbox; gated by `SUPABASE_CALL_EXPIRY_ENABLED` | Code exists; explicit single-owner cutover still required |
| `scheduled_post_publisher` | Publishes due scheduled posts | Code exists; now atomically creates a public-post fan-out task during scheduled publication. Visibility-change trigger and Mux/video producers still need single-owner migration |
| `expired_post_archiver` | Archives expired posts | Code exists; compare full Firebase behavior and ownership |
| `bulk_notification_drain` | Drains Firestore bulk-notification jobs | Code exists; reconcile Firebase trigger/scheduler ownership |
| `live_room_transport_sweep` | Cleans stale live-room transport rows | Code exists; compare all Firebase cleanup behavior |
| `live_stream_expiration` | Expires stale live streams | Code exists; compare all Firebase cleanup behavior |
| `operational_retention` | Supabase operational retention | Partial; does not replace all Firestore retention jobs |
| `user_counter_aggregation` | Aggregates selected user counters | Partial; compare all counter families |
| `user_post_count_reconciliation` | Reconciles post counts | Code exists; compare full Firebase cursor and failure semantics |
| `comment_data_retention` | Deletes comment history older than 30 days and reactions older than 90 days using bounded nested-collection pages and update-time preconditions | Repository implementation added; pending CI and single-owner cutover |
| `rate_limit_shard_prune` | Collection-group cleanup for expired rate-limit shards, including legacy timestamp and numeric encodings, with a durable scan cursor | Repository implementation added; pending CI and single-owner cutover |
| `system_health_snapshot` | Aggregation-only probes for pending/dead push, open moderation reports, and pending payouts; writes degraded state and probe latency | Repository implementation added; pending CI and single-owner cutover |
| `user_friend_count_reconciliation` | Repairs `users/{uid}.friendCount` from mutual `friend_pairs`, with a bounded reciprocal-follow backfill for legacy users | Repository implementation added; pending CI and single-owner cutover |
| `post_counter_aggregation` | Reconciles likes/comments/shares/saves/views shards against canonical Firestore edge collections and mirrors `posts/{id}.stats` | Repository implementation added; pending CI and single-owner cutover |
| `video_metrics_aggregation` | Mirrors video views/likes from shard sums without erasing historical totals and reconciles comments from canonical comments | Repository implementation added; pending CI and single-owner cutover |
| `video_ranking_scores` | Applies the existing engagement/watch-time/age-decay ranking formula to ready videos and canonical post mirrors | Repository implementation added; pending CI and single-owner cutover |
| `video_share_event_retention` | Deletes `share_events` older than 30 days in bounded CAS-protected pages | Repository implementation added; pending CI and single-owner cutover |
| `feed_ranking_scores` | Refreshes trending and personalization scores together using a stable document-name cursor, avoiding the legacy shared mutable score cursor | Repository implementation added; pending CI and single-owner cutover |
| `rate_limit_parent_cleanup` | Removes expired `rate_limits` parent documents and every nested shard before deleting the parent; supports both `expireAt` and `expiresAt` | Repository implementation added; pending CI and single-owner cutover |
| `ai_usage_retention` | Bounded TTL cleanup for `ai_rate_limits`, `ai_usage_daily`, and `ai_usage_logs` | Repository implementation added; pending CI and single-owner cutover |
| `financial_integrity_audit` | Read-only PostgreSQL audit comparing immutable `financial_ledger` movements with `wallet_balances` available/lifetime totals | Repository SQL RPC and worker added; pending CI, allocation-lot coverage, and single-owner cutover |
| `media_deletion_queue_drain` | Fenced, retryable consumer for Firestore `media_deletion_queue` tasks; deletes explicit and owner-namespaced Supabase Storage objects in bounded batches | Repository worker added; pending CI and single-owner cutover. Firebase Storage deletion remains a separate legacy path. |
| `supabase_temp_storage_retention` | Removes Supabase `temp` bucket objects older than 24 hours using bounded recursive listing and delete batches | Repository worker added; pending CI and single-owner cutover. Firebase Storage legacy temp cleanup remains separate. |
| `story_stats_aggregation` | Reconciles Vibe views, completion/tap/reply/comment analytics shards, and server-owned reaction breakdowns into story stats | Repository worker added; pending CI and single-owner cutover |
| `story_moderation_recovery` | Resets stories stuck in processing for more than ten minutes using update-time CAS | Repository worker added; pending CI and single-owner cutover |
| `call_history_cleanup` | Deletes terminal calls older than 24 hours only after bounded deletion of their signaling subcollections | Repository worker added; pending CI and single-owner cutover |

The worker also has a safe-event contract: an unknown outbox event type must be dead-lettered, never acknowledged as completed without a handler.

## Known Firebase scheduled jobs not yet proven migrated

| Firebase source | Scheduled work | Status |
| --- | --- | --- |
| `functions/feed.js` | `recoverStuckFanoutTasks` (5m), `cleanupAndRetryFanoutTasks` (15m), `updatePersonalizationScores` (30m), `updateTrendingScores` (15m) | Supabase fan-out dispatch/recovery/cleanup and combined score refresh are implemented; the score refresh uses a stable document-name cursor and updates both score fields every 15 minutes. Pending CI and single-owner cutover. |
| `functions/comments.js` | `cleanupOldCommentData` (24h), `deleteOldRateLimitShards` (12h) | Supabase worker replacements added with bounded paging and durable cursors; behavior parity and eventual single-owner cutover still require verification. Comment creation/moderation/mentions triggers remain separate and unmigrated. |
| `functions/stories.js` | `aggregateStoryStats` (30m), `cleanupExpiredStories` (60m), `retryFailedFanoutTasks` (15m), `recoverStuckModerations` (15m), `cleanupAbandonedVibeMedia` (24h) | Story stats aggregation and stuck-moderation recovery now have Supabase worker replacements. Story-specific fanout retry, expired-story hard deletion/subcollection/fanout cleanup, archive-aware media retention, and abandoned Vibe media cleanup remain unmigrated. |
| `functions/messaging.js` | `scheduledMessageDispatcher` (1m), `recoverStuckScheduledDispatch` (15m), `cleanupOldCalls` (24h) | Not migrated / parity not proven |
| `functions/monetization.js` | `auditCoins` (24h), `recoverStuckWithdrawals` (5m) | Not migrated / financial parity not proven |
| `functions/video.js` | `aggregateVideoViews`, `aggregateVideoLikes`, `aggregateVideoComments` (5m), `updateVideoRankingScores` (15m), `detectStuckVideos` (24h), `cleanupOldShareEvents` (24h) | Video views/likes/comments aggregation, ranking, and share-event retention now have Supabase worker replacements; `detectStuckVideos` remains unmigrated because its Mux cancellation, Storage deletion, and canonical-post failure lifecycle still need a safe replacement. Pending CI and single-owner cutover for the migrated jobs. |
| `functions/postCounters.js` | `aggregatePostCounters` (5m) | Supabase worker replacement added for all five engagement counters, authoritative edge-count reconciliation, shard repair, and nested stats mirroring; pending CI and single-owner cutover. |
| `functions/user.js` | `processDeletionTasks` (15m) | Not migrated; Supabase account lifecycle worker currently covers media cleanup, not full erasure |
| `functions/search.js` | `batchReindex` (24h) | Not migrated / parity not proven |
| `functions/privacyMigration.js` | `reconcilePrivacyBoundary` (24h) | Not migrated / parity not proven |
| `functions/notifications.js` | `sendPushNotification` (onCreate), `retryAndRecoverPushTasks` (5m), `processBulkNotifications` (onCreate), `drainBulkNotificationJobs` (5m), `generateNotificationDigest` (6h) | New-path FCM dispatch through Supabase `notification_dispatch_queue`/`push_notification_drain`, legacy Firestore `push_queue` bridging, and bulk jobs through `bulk_notification_drain` are implemented in repository source. Notification digest generation remains unmigrated. Pending CI and single-owner cutover. |
| `functions/observability.js` | `systemHealthSnapshot` (5m) | Supabase aggregation-probe replacement added; metric names and degraded-state semantics retained, pending CI and single-owner cutover. |
| `functions/storageCleanup.js` | `processMediaDeletionQueue` (1h), `purgeTempStorage` (6h) | Supabase media-deletion queue and Supabase `temp` bucket TTL now have worker replacements. Firebase Storage legacy temp cleanup remains unmigrated and must be explicitly retained or replaced before removing the Firebase schedule. |
| `functions/financialEngine.js` | `dailyFinancialReconciliation` (24h) | Not migrated. It evaluates Firestore legacy coin supply/allocations, creator balances, ad-account balances, payment reconciliation, creator payouts, P&L, and historical rollups. Requires a full PostgreSQL reconciliation contract; the narrower wallet/ledger audit is not a replacement. |
| `functions/monetization.js` | `auditCoins` (24h), `recoverStuckWithdrawals` (5m) | Coin supply audit is superseded by the PostgreSQL financial integrity audit. `recoverStuckWithdrawals` targets legacy Firestore `withdrawal_requests`; it is not the current creator-payout lifecycle and must be classified as legacy-only or migrated after verifying any outstanding records. |
| `functions/creatorFinance.js` | `releaseCreatorEarnings` (10m) | Supabase PostgreSQL creator-earnings release exists; duplicate Firebase ownership and ledger population must be reconciled before cutover. |
| `functions/ledgerReconciliation.js` | `auditCoinBalanceDrift` (24h), `auditLedgerDoubleEntryIntegrity` (12h) | Replaced in repository source by a 12-hour read-only PostgreSQL audit of `financial_ledger` against `wallet_balances`; the old Firestore `ledger_entries`/`coin_transactions` audits are not treated as authoritative. Coin allocation-lot and payment-order reconciliation remains an additional blocker before calling financial parity complete. |
| `functions/index.js` | `cleanupSoftDeletedVideos` (24h), `cleanupRateLimits` (24h), `cleanupAiUsage` | Flat rate-limit parent/shard cleanup and AI usage TTL cleanup now have Supabase replacements. `cleanupSoftDeletedVideos` remains unmigrated because legacy Firebase Storage object deletion and media-asset ownership must be handled safely. Pending CI and single-owner cutover for migrated jobs. |

## Document-trigger work that a timer alone cannot replace

Firestore document triggers are event-driven, not merely scheduled scans. Each must be moved to a server-authoritative write path or a durable transactional outbox producer before the Firebase trigger can be retired. The current inventory includes:

- Feed fan-out task creation and recovery. Pending post fan-out tasks have a bounded Supabase scheduled consumer (two tasks per run, 400 followers per page), five-minute stale recovery, and fifteen-minute retry/retention. The existing Firestore onCreate trigger and Supabase worker share updateTime CAS plus processing tokens; scheduled publication now creates its task in the same Firestore commit. Visibility-change and Mux/video task producers still need migration. Story fan-out remains separate.
- Story/Vibe fan-out, moderation recovery, expiry, and aggregate updates.
- Comment creation, moderation, mentions, and reaction/counter propagation.
- Video/Mux lifecycle events and media processing.
- Notification creation and bulk-job enqueueing.
- Message lifecycle, scheduled dispatch, and call state transitions.
- Post, user, friend, event, and community counter propagation.
- Progression/XP and achievement events.
- Privacy propagation and account lifecycle.
- Storage-finalize and object-deletion events.

## Financial and identity cutover blockers

- Creator earnings must have one authoritative ledger and one release owner. Verify the Firestore and PostgreSQL populations are not double-settled.
- Payment/refund/dispute webhooks must have explicit provider-event ownership and cross-system idempotency.
- Coin reconciliation now has a PostgreSQL-only wallet/ledger audit, but allocation-lot, payment-order, refund, dispute, and withdrawal lifecycle reconciliation still require coverage; the legacy Firestore `ledger_entries` audit is not authoritative.
- Withdrawal recovery and settlement must use the same PostgreSQL idempotency/lease contract as the payout lifecycle.
- Account deletion must not report completion or delete the Firebase Auth identity until the full Firestore, Storage, Supabase media, relationship, message, and token erasure is durably complete. The current Edge handler and lifecycle worker are not yet a proven full replacement for `functions/user.js`.

## Step 2 exit criteria

Step 2 may be called repository-complete only after every item above is either migrated with behavior tests and a single-owner design, or explicitly classified as a retained Firebase responsibility with a documented supported runtime. Production activation remains a separate later phase requiring explicit owner authorization, secrets, migrations, scheduler setup, and smoke tests.
