# Scale ceilings — what breaks first, and why

This document is the honest capacity model for Arvdoul. It answers one question:
*at what volume does each subsystem stop working, and what is already in place to
push that ceiling out?*

Numbers are labelled **measured** (read from this repository or produced by its
own test/analysis tooling) or **documented** (from Google's published Firebase /
Firestore limits). Anything estimated is labelled **estimate** and shows its
assumptions. No number here is a promise about a specific bill.

---

## 1. Measured baseline

| Metric | Value | How measured |
| --- | --- | --- |
| `src` source files (js/jsx) | 759 | `find src -name '*.js*'` |
| `src` lines of code | 321,153 | line count |
| Cloud Functions files / LOC | 54 / 33,750 | `functions/*.js` |
| `firestore.rules` lines | 3,490 | line count |
| Top-level collections in rules | 201 | `match /<name>/` in rules |
| Composite indexes | 219 | `firestore.indexes.json` |
| Jest suites / tests | 345 / 3,500+ | `npm test` |
| Client `onSnapshot` sites | 31 | static scan |
| Unbounded `getDocs` in `src` | 0 | `scripts/firebaseCostAnalyzer.cjs` |
| Runtime npm dependencies | frozen in baseline | `scripts/firebaseCostBaseline.json` |

The two numbers that matter most for scale are **31 listeners** (each is a
persistent connection per signed-in client) and **0 unbounded client reads**
(no query can return an unbounded result set).

---

## 2. The documented limits that bind

| Limit | Value | Consequence for this codebase |
| --- | --- | --- |
| Firestore document size | 1 MiB | Conversation, post, user and community documents must stay bounded. Arrays/maps keyed by user are the danger. |
| Sustained writes to one document | ~1 write/s | Any per-document counter is a hot key. |
| Writes per collection (sequential ids) | ~500/s | Append-only collections (`messages`, `signals`, `room_events`) hit this before anything else. |
| Database write throughput | ~10 MiB/s | Only relevant for media-sized writes; media lives in Storage. |
| Concurrent mobile/web listeners | 1,000,000 per database | 31 listeners per client ⇒ the listener ceiling arrives before the write ceiling. |
| Rules `get()`/`exists()` per request | 10 (single doc), 20 (query) | Rules that chain lookups cap how many documents a rule can consult. |
| Rules execution budget | 10 ms CPU per request | Deep rule helpers cost latency on every write. |
| Batch write | 500 operations | Every sweep/fan-out must chunk at ≤500. |
| Callable payload | 1 MiB request and response | A callable cannot return a whole feed page of large objects. |
| Functions concurrency (per region) | 1,000 (default quota) | Fan-out bursts queue behind this. |

---

## 3. Per-subsystem ceilings

| Subsystem | First thing to break | Volume where it bites (estimate unless noted) | Mitigation in place | Residual risk |
| --- | --- | --- | --- | --- |
| Post engagement counters | `posts/{id}` becomes a hot document | ~1 like/s on one viral post | Sharded `counter_shards` (10 shards), shard sum overlaid on every read path, server mirror (`aggregatePostCounters`) | The shard id is not bound to the writer, so a client can inflate a counter (±100 per write). Server-side authority is the real fix. |
| Follower/following counts | `users/{uid}` hot document | ~1 follow/s to one account | Sharded counters + `functions/userCounters.js` authoritative reader + mirror | Same shard-binding residual. |
| Unread badges | `notification_counters` contention | 1 message/s to one user | 10 shards, one batched read for the total | — |
| Direct messages | `messages` collection write rate | ~500 msgs/s globally per collection | Single collection (shard collections removed: they could not be indexed), cursor paging | One collection id is the documented ceiling; regional sharding would be needed beyond it. |
| Group conversations | Document size (`participants` + `lastRead` map) | ~5–10k members | **Capped at 250** (`messagingLimits.cjs`, rules, all five membership callables) | — |
| Group join requests | Document size (`joinRequests` map) | Unattended queue on a popular group | **Capped at 200 pending**; cleared on decision | Requests never expire; a queue at the cap refuses new requests until reviewed. |
| Live/Space signaling | Subcollection growth | Continuous streaming rooms | **5-minute bounded sweep** (`functions/liveRooms.js`): signals 2 min, presence 10 min, events 1 h; clients delete consumed signals | Sweep deletes ≤200 docs per collection per run (≈57k/day/collection). A very large event could outpace it. |
| Feed fan-out | Follower-list reads + write amplification | Authors above 10k followers | `FANOUT_THRESHOLD` 10,000 switches to pull-based; client reads a bounded page | Pull path ranks in memory over one page — no cross-page global ranking. |
| Feed read | Client query cost | 60 requests/min/user (client-side advisory) | Bounded pages, cursor pagination, short-lived viewer cache | Rate limit is advisory; the server-side limit is the real control. |
| Search | Directory sweep | ~50k users | Indexed queries first, 30 s cached directory sweep as fallback, bounded page | Algolia sync is per-write; a large backfill needs the batch path. |
| Notifications | Fan-out writes | Announcement to 250 members | Batched `getAll`, chunked writes, `shouldDeliver` gate | Server producers must keep using `writeNotification`. |
| Stories/Vibes | 24 h expiry churn | High-volume ephemeral content | Fan-out threshold, sharded view/reaction counters, archived-story batch | — |
| Calls | Ring timers | Many concurrent rings | Server-authoritative `initiateCall`, `expireStaleCalls` every minute (`limit(200)`) | A burst above 200 expiring calls/minute leaves rings past `expiresAt` for the next sweep; the client also checks the deadline. |
| Scheduled jobs | Cursor stalls | Any collection above one page per run | Every cursor job resets on a short page and isolates per-document failures | Jobs run every 5–60 min; a backlog drains at page-size × runs. |
| Rules evaluation | `get()` count per request | Graph-heavy writes | Single `get()` for the relation check in the hot paths | Adding rule lookups to a hot write path costs latency everywhere. |
| Client bundle | First paint | ~1–2 MB gzipped (estimate) | Route-level `lazyWithRetry` code splitting | Vendor chunk size grows with new dependencies; the cost guard blocks new runtime deps. |

---

## 4. What "billions of users" actually means here

A client-direct-to-Firestore architecture scales to a large audience, but not to
"billions" without changes in kind, not degree. Concretely:

- **Works today, by design:** millions of monthly users on a multi-region
  Firestore database, provided hot documents stay sharded and queries stay
  bounded. Every hot counter in this repo is sharded; every client read is
  bounded.
- **Breaks first:** the per-collection write ceiling for `messages` and the
  listener ceiling. At ~1M concurrent clients × 31 listeners the listener budget
  is exhausted; beyond that, listeners must be pooled behind a server (or the
  count per client reduced).
- **Needs a different architecture:** a global feed ranked across all posts, a
  global search index with sub-100 ms latency, and per-second analytics for
  billions of events. Those need a streaming pipeline (Pub/Sub → BigQuery /
  ClickHouse) and a dedicated ranking service. Firestore is a transactional
  store, not an analytics engine.
- **Cost, not capability, becomes the limit** before the technical ceiling:
  document reads are the dominant cost driver, and a feed that reads 20 posts
  per page plus counters is ~30 reads per page view (estimate, ignoring cache).

---

## 5. Residual risks (honest list)

1. **Client-writable counter shards.** `counter_shards` accepts a bounded ±100
   change from any signed-in client. That stops a one-shot mint but not a
   sustained inflation. The complete fix is to move every counter mutation
   server-side and set `allow write: if false`. This is the single largest
   remaining integrity gap.
2. **Client-side rate limiting is advisory.** `RateLimiter` protects the UX, not
   the backend. Real limits are `functions/rateLimit.js` (per-user, sharded).
3. **No per-request cost budget on the feed callable.** A single page is
   bounded, but a client can request many pages per minute; the server-side
   limit is the control.
4. **Live room sweep is size-bounded, not age-guaranteed.** At extreme event
   volume, rows can outlive their TTL by one sweep interval.
5. **Join requests do not expire.** The queue cap protects the document, but a
   stale request blocks a slot until a reviewer acts.
6. **Metrics export is dev-only.** The Prometheus endpoint is served by the Vite
   dev server; production needs a metrics function (documented in
   `docs/OBSERVABILITY.md`). Do not treat dashboards as production telemetry.
7. **Single-region assumptions.** Nothing in the code is region-aware; latency
   for a global audience depends on the Firestore location choice.

---

## 6. Ordered next steps for scale

1. Move counter mutations server-side and close `counter_shards` writes.
2. Reduce listeners per client (the inbox and thread listeners are the largest
   contributors) or pool them.
3. Add a per-user, per-minute server-side feed budget.
4. Regionalize media (Storage multi-region) and pin the Firestore location
   deliberately.
5. Add the production metrics function and alert on the SLOs in
   `ops/prometheus/alerts.yml`.
