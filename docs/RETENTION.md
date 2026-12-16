# Data retention

Two mechanisms, in this order of preference:

1. **Firestore TTL policies** (managed in GCP, not in this repository). They are
   the cheapest option because the delete is done by Firestore, not by a
   function. The required policies are listed in the "REQUIRED FIRESTORE
   INDEXES" note at the end of `functions/notifications.js`:
   `push_queue` (24 h on `ttlExpiresAt`), `notification_dedupe` (1 min),
   `system_load_shards` (2 min).

   ```bash
   gcloud firestore fields ttls update ttlExpiresAt \
     --collection-group=push_queue --enable-ttl --project=<project>
   ```

   Nothing in this repository creates these policies, so a project that never
   ran the command keeps every row forever.

2. **`functions/retention.js`** — the in-code fallback, a daily pubsub sweep
   (`purgeExpiredOperationalRows`) that runs whether or not the TTL policies
   exist.

## What the sweep deletes

| Collection | Field | Max age | Condition |
|---|---|---|---|
| `push_queue` | `createdAt` | 7 days | `status` is `sent` or `failed` |
| `push_queue` | `createdAt` | 30 days | `status` is `dead_letter` |
| `notification_dedupe` | `createdAt` | 2 days | — |
| `system_load_shards` | `updatedAt` | 2 hours | — |

Each run scans at most 300 documents per policy with a single-field range query
(no composite index) and deletes in batches of 400. A row whose status is not
listed as terminal is kept: `pending` and `processing` are work in progress, and
an unknown status is not evidence of completion.

## What is never purged

`moderation_logs`, `post_reports`, `comment_reports`, `user_reports`,
`video_reports`, `story_reports`, `creator_earnings_ledger`,
`platform_revenue`, `counter_shards`, `users` and every audit trail. Deleting
evidence to save storage is not a retention policy. `retentionSweep.test.js`
fails if one of them appears in the policy table.

## Adding a collection

Add the policy to `RETENTION_POLICIES` with a `terminalStatuses` list when the
rows have a lifecycle, and cover it in `retentionSweep.test.js`. Prefer a TTL
field on the writer when the row is disposable from the moment it is written.
