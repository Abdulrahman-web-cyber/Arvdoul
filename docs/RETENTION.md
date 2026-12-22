# Retention

Operational rows are deleted by `functions/retention.js#purgeExpiredOperationalRows`
(daily, merged in `functions/index.js`). Each policy is one bounded range query on
`expireAt`; nothing scans a collection.

| Collection | TTL field | Extra condition |
|---|---|---|
| `push_queue` | `expireAt` | never a `pending`/`processing` row; `dead_letter` waits 30 days, sent rows 7 days |
| `notification_dedupe` | `expireAt` | — |
| `system_load_shards` | `expireAt` | — |
| `answer_idempotency` | `expireAt` | 7-day Q&A dedupe cache; replay after the window is acceptable |

Bounds: `RETENTION_BATCH = 300`, `MAX_PAGES_PER_COLLECTION = 10` per run.

## Never purged

`moderation_logs`, `user_reports`, `*_reports`, `coin_transactions`,
`ledger_entries`, `creator_payouts`, `counter_shards`, `users`, and every other
evidence or ledger collection are excluded on purpose. `retentionSweep.test.js`
fails if one appears in a purge policy.

## Firestore TTL policies

The `expireAt` field is also compatible with a Firestore TTL policy, which is a
manual `gcloud` step:

```
gcloud firestore fields ttls update expireAt   --collection-group=push_queue --enable-ttl
```

Repeat for `notification_dedupe`, `system_load_shards` and
`answer_idempotency`. The scheduled sweep is the code-enforced control; the TTL
policy is a second, best-effort reaper and is not required for correctness.
