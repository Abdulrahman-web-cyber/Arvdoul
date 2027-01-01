# Firebase Cost and Risk Register

Measured/scoped 2026-12-30. No dollar figures are recorded here: provider rates
are not verified in `docs/economics/rates.json`, and `scripts/cost-model.mjs`
refuses to print totals until they are. This register records the **drivers and
the controls**, which are the things engineering can act on.

## 1. Firebase footprint in this repository

| Service | Used? | Evidence | Billing unit (verify current pricing before relying) |
| --- | --- | --- | --- |
| Firestore reads | Yes | `src/services/**`, `supabase/functions/**` via REST | per document read |
| Firestore writes | Yes | mutations + counters | per document write/delete |
| Firestore storage | Yes | user/social data | per GiB stored |
| Firestore index storage / index entries scanned | Yes | 165 composite indexes | index entries scanned |
| Realtime Database | Yes | presence (`realtimeRoomClient`) | bandwidth + storage |
| Firebase Auth | Yes | `src/context/AuthContext.jsx`, `authService` | per MAU / phone SMS |
| Phone auth / SMS | Conditional | phone verification paths | per SMS |
| Firebase Hosting | Yes | `firebase.json`, CI deploy | bandwidth + storage |
| Cloud Messaging (FCM) | Yes | `notificationsService`, `functions/pushQueue` | free (verify) |
| App Check | Yes (opt-in) | `ENFORCE_APP_CHECK` callable coverage | free (verify) |
| Firebase Storage (legacy) | No — Supabase Storage | storage.rules reference only | n/a |

## 2. Measured read/listener drivers (actual)

Client (`scripts/firebaseCostAnalyzer.cjs`, enforced by `firebaseCostGuard.test.js`):

- **Unbounded `getDocs` in `src`: 0.**
- **`onSnapshot` listeners: 30 across 15 files.** Top: `liveService` 4,
  `messagesService` 4, `spacesService` 4, `communityService` 3,
  `realtimeRoomClient` 3, `callService` 2, `storyService` 2, `AuthContext` 1.

Server (new: `scripts/edgeCostAnalyzer.mjs`, enforced by `edgeQueryBudgetGuard.test.js`):

- **Unbounded `firestoreRunQuery` in `supabase/functions`: 0** (the analyzer
  previously did not exist; it now resolves declarations, TS type annotations,
  shorthand `limit`, and spread bases, with a negative control).
- One structural query (`reconcileUserFriendCounts` reverse `follows` read) was
  bounded explicitly (`limit: chunk.length * 10`) so legacy duplicate edges cannot
  turn a 30-pair `IN` into an unbounded scan.

Indexes: `firestore.indexes.json` declares **165** unique composites, 0 duplicates.

> **Provider limit (verified).** Firebase docs, *Cloud Firestore quotas*: "Maximum
> number of composite indexes for a database: 200 when you have not enabled billing
> for your Google Cloud project." Source: https://firebase.google.com/docs/firestore/quotas
> (retrieved 2026-12-30). So 165 is 35 below the cap; the earlier "223 needs billing"
> claim was stale.

## 3. Existing cost controls (real)

| Control | Location | What it does |
| --- | --- | --- |
| Unbounded-read guard | `firebaseCostGuard` + analyzer | fails on any unbounded client `getDocs` |
| Listener guard | `firebaseCostGuard` | fails when a file adds an `onSnapshot` |
| Server read guard | `edgeQueryBudgetGuard` + edge analyzer | fails on any unbounded REST `runQuery` |
| Read RPC coalescing | `supabaseEdgeClient` | dedupes in-flight read-only Edge RPCs |
| Viewer engagement coalescing | `firestoreService.getPostViewerState` | 30s account-scoped cache + in-flight dedupe |
| One post listener per post | `firestoreService.subscribeToPost` | fans out one `onSnapshot` to many consumers |
| Bounded pagination | feed/search/comments/messages | explicit `limit` + cursors |
| Sharded counters | `CountersManager`, `functions/*Counters` | avoids hot-doc write storms |
| Warm snapshots | `localContentCache` | avoids repeat reads on navigation; purged on sign-out |

## 4. Risk register

| ID | Risk | Severity | Current control | Residual |
| --- | --- | --- | --- | --- |
| FB-1 | No hard billing cap: Firebase budgets are **alerts**, not caps | High | cost guards + monitoring plan | A traffic spike can still bill; needs operational response + budget alert |
| FB-2 | Realtime listeners scale with concurrent users | High | 30 listeners, per-file frozen | 30 persistent streams/user-if-mounted can multiply; needs per-screen audit |
| FB-3 | Unbounded reads could be added later | High | CI guards (client + server) | Guard only covers static patterns, not dynamic query building |
| FB-4 | Background jobs not on a clock | High | outbox-worker implements 30 jobs | Nothing invokes it (no pg_cron) — see `BACKGROUND_JOB_OWNERSHIP.md` |
| FB-5 | Duplicate/redundant reads per page | Medium | coalescing + caches | `firestoreService` revalidates each post with a `getDoc` (N reads/page) |
| FB-6 | Phone auth/SMS abuse | Medium | App Check + rate limits | SMS is a direct per-message cost; verify provider quotas before enabling |
| FB-7 | Index headroom | Medium | 165/200, frozen | 35 slots; prune before adding |

## 5. Scenarios

Do not quote a cost until rates are verified. To produce the table:

1. Fill `docs/economics/rates.json` from official pricing (Firebase Firestore,
   Supabase Edge/Storage, egress) with source + retrieval date.
2. Calibrate `docs/economics/model.json` operation counts from real analytics.
3. `node scripts/cost-model.mjs` (refuses while any rate is unverified).

## 6. What is explicitly NOT claimed

- No claim that Arvdoul is financially safe. The dominant variable costs
  (Firestore reads/writes, media egress, Edge invocations) are bounded per
  operation but grow with usage; without verified rates and a billing alert +
  incident response, a spike is a real financial risk.
- No claim that an application guard is a provider billing cap.

## 7. Analyzer coverage audit (what it can and cannot see)

`scripts/firebaseCostAnalyzer.cjs` (enforced by `firebaseCostGuard`) measures only:
unbounded `getDocs` (no `limit`) and `onSnapshot` counts per file.

It does **not** see: `getDoc` fan-out/frequency, per-render/per-user repeat cost,
Firestore REST (`firestoreRunQuery`), listener query boundedness, background
activity, or billing units. So "0 unbounded reads" is **not** "cheap".

Added coverage:
- `scripts/edgeCostAnalyzer.mjs` — server-side REST `firestoreRunQuery`
  boundedness (0 unbounded), guarded by `edgeQueryBudgetGuard`.
- `scripts/firestore-cost-surface.mjs` — per-file op inventory + listener
  classification. Current: `getDoc=235`, `getDocs=275`, `getCountFromServer=5`,
  `onSnapshot=30` → **14 doc / 5 bounded-collection / 7 collection-candidate /
  4 unknown-parameter**. Read-heaviest: `storyService` (31+49), `messagesService`
  (30+26), `searchService` (3+40), `videoService` (23+18).

## 8. Open cost exposures (verified, not yet fixed)

- **Unbounded collection listeners on signaling subcollections** (party-scoped,
  swept by `sweepLiveRoomTransport` but no client `limit`): `calls/{id}/ice`
  (`callService`), `signaling_rooms/{id}/{client,host}Candidates`
  (`liveService`, `spacesService`), `live_rooms/{id}/participants|signals`
  (`realtimeRoomClient`). A malicious participant can write many documents and
  every subscriber reads them. Fix plan: bound each with `query(..., limit(N))`
  and verify call/ICE correctness before enabling calls at scale. Not changed
  blind because an over-tight limit breaks WebRTC negotiation.
- **Per-page revalidation**: `firestoreService` re-reads each post with `getDoc`
  (N reads per page on top of the page query). Correctness trade-off; revisit.
- Rate limits were added to three amplification handlers
  (`handleGetVideoRecommendations`, `handleProcessVideoEvent`,
  `handleTrackAdConversion`). Seven other handlers still lack an explicit limit
  (mostly admin/money reads) — tracked.

## 9. Revenue arithmetic correction

The earlier hand-computed "after fee" column was wrong for three packages. It is
now **computed** by `scripts/revenue-margins.mjs` and pinned by
`revenueMarginsModel.test.js`: coins_500 $1.85, coins_2500 $6.61, coins_5000
$13.53 (net after the illustrative 2.9% + $0.30). A theoretical spread is not
profit; creator obligations, refunds, chargebacks, tax and infra are subtracted
to reach contribution.
