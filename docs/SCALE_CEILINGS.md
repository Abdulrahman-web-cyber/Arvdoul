# Capacity ceilings

This is a structural model, not a load measurement. **No load test has been run
against a deployed project from this environment.** `tests/load/k6-health.js`
measures only `healthCheck` and the token-gated `systemMetrics` endpoint; it does
not measure signed-in user journeys, Firestore client latency or media delivery.
Do not cite this document as a throughput benchmark.

## Limits that bind

| Limit | Value | Where it binds |
|---|---|---|
| Firestore document size | 1 MiB | `conversations` (`participants` + `lastRead`), question answers array, community member map |
| Group participants | 250 | `src/shared/messagingLimits.cjs`, `firestore.rules` update cap, every membership callable |
| Pending join requests | 200 | `requestGroupJoin` / `joinGroupViaInvite` |
| Device sessions per account | 20 | `registerDeviceSession` prunes the oldest |
| Feed page | caller limit | organic posts capped at `limit`; ads are additive |
| Same author per page | 2 | `FEED_CONFIG.DIVERSITY.MAX_SAME_AUTHOR_PER_PAGE` |
| Unread increment fan-out | 250 participants | `UNREAD_INCREMENT_MAX_PARTICIPANTS` |
| Retention sweep | 3,000 rows/collection/run | `RETENTION_BATCH * MAX_PAGES_PER_COLLECTION` |
| Live-room sweeper | 40 rooms × 5 pages × 200 rows | `functions/liveRooms.js` |
| Notification inbox page | 50 rows | cursor-paged |
| Search directory sweep | 3 pages × 50 | bounded fallback for legacy accounts |
| Firestore reads (Spark) | 50,000/day | one feed page + shard overlays can exhaust this in hours |
| Firestore writes (Spark) | 20,000/day | chat, counters and notifications exceed this quickly |
| Composite indexes (no billing) | 200 | the repo declares 165 (35 headroom); prune before adding |
| Supabase object size (Free) | 50 MB | Spark video/audio uploads must stay under this |
| Supabase storage (Free) | 1 GB | media is the binding storage cost |
| Firebase Hosting (Spark) | 360 MB/day | a video-heavy launch exceeds this |

## Per-subsystem notes

- **Messaging.** One message collection (`conversations/{id}/messages`); shards
  were removed because a composite index is bound to a collection id. The 250
  cap is what keeps `participants` + `lastRead` under 1 MiB.
- **Feed.** Ranking runs in memory over one indexed page; no `orderBy` on a
  score field that is not always written. Boosted posts are read with a bounded
  `expiresAt` range.
- **Counters.** `counter_shards` fan-in is capped by `SHARD_COUNT_MAX`; the
  scheduled mirrors write the sum back so server readers see a real number.
- **Live/Spaces.** Firestore signaling is the default transport; presence is a
  25 s heartbeat and a peer older than 90 s is dropped. The sweeper deletes
  signals after 2 minutes, participants after 10 minutes and room events after
  1 hour.
- **Search.** Indexed queries match `searchTokens`/`usernameLower`/
  `displayNameLower`; legacy documents are reachable only through the bounded
  directory sweep until `scripts/backfill-search-tokens.mjs --apply` runs.

## Residual risks

1. `counter_shards` is still client-writable (bounded to ±100 per write, but the
   shard id is not bound to the writer). Moving every counter mutation
   server-side is the full fix.
2. `users/{uid}` is readable by every signed-in client, so follower counts,
   coins, level and account status are enumerable.
3. No production load test has been run. The k6 script is the starting point.
