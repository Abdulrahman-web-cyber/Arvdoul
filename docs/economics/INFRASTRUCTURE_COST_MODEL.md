# Infrastructure Cost Model

> This document is **methodology + measured structural drivers**, not a dollar
> claim. No provider price is recorded here because none was verified against an
> official pricing page in this session. The calculator refuses to print money
> until verified rates are entered (`docs/economics/rates.json`).

## 1. What is measured today (repository evidence)

Measured with `node scripts/firebaseCostAnalyzer.cjs` (`analyze()`), which is the
same measurement the `firebaseCostGuard` enforces:

- **Unbounded Firestore reads: 0** (all `getDocs` calls are bounded by `limit(`).
- **Realtime listeners (`onSnapshot`): 30 across 15 files.** Each is a persistent
  connection and a recurring read stream — the dominant structural cost driver.

Top listener files (listeners each): `liveService` 4, `messagesService` 4,
`spacesService` 4, `communityService` 3, `realtimeRoomClient` 3, `callService` 2,
`storyService` 2, `AuthContext` 1.

## 2. Dominant cost drivers (by engineering shape)

| Driver | Where | Why it costs | Mitigation in place |
| --- | --- | --- | --- |
| Realtime listeners | 30 `onSnapshot` | one open stream per viewer per surface; billed as reads on change | home feed does not subscribe; messages/notifications dedupe |
| Feed page reads | `feedService` | read cost + shard overlays per page | bounded page + batched shard `applyAll` |
| Media egress/storage | Supabase Storage / CDN | bytes dominate at scale | upload ceiling 50 MiB; needs CDN verification |
| Edge invocations | 7 gateways | per-request billing | read RPC coalescing (`supabaseEdgeClient`) |
| Background jobs | **unowned** | would be free-by-absence but also non-functional | see `BACKGROUND_JOB_OWNERSHIP.md` |

## 3. How to compute cost (no fabricated numbers)

`scripts/cost-model.mjs` is deterministic:

1. Edit `docs/economics/model.json` — populations and per-DAU operations per day
   (the shipped values are **assumptions**, labelled as such; calibrate from real
   analytics before trusting any output).
2. Fill `docs/economics/rates.json` from each provider's official pricing page,
   recording `source` and `retrievedAt`, then set `verified: true`.
3. Run `node scripts/cost-model.mjs`. It prints per-population reads/writes/edge
   counts, storage, egress and monthly cost — or refuses if any rate is unverified.

Formulas (`node scripts/cost-model.mjs --formulas`):

```
firestore_reads_day  = DAU*feed_refreshes*reads_per_feed + DAU*profile_views*reads_per_profile
firestore_writes_day = DAU*posts*writes_per_post + DAU*messages*writes_per_message
edge_invocations_day = DAU*(calls_per_user + messages*message_route_share)
storage_gb           = uploads_month*avg_media_mb/1024
egress_gb_month      = DAU*media_views_day*avg_media_mb/1024*30
cost_month           = sum(op_count_month*rate_per_op)
```

## 4. Rate checklist (must be filled from official sources)

| Rate key | Provider | Official page to cite | Entered? |
| --- | --- | --- | --- |
| `firestore_read_usd` | Firebase | Firestore pricing | No |
| `firestore_write_usd` | Firebase | Firestore pricing | No |
| `edge_invocation_usd` | Supabase | Edge Functions pricing | No |
| `storage_gb_month_usd` | Supabase Storage | Storage pricing | No |
| `egress_gb_usd` | Supabase/CDN | bandwidth/egress pricing | No |

## 5. What this model does NOT claim

- It does not claim Arvdoul supports any specific population. It produces a
  scenario table once rates and calibrated operation counts exist.
- It does not include payment processing fees, creator payouts, refunds,
  chargebacks, support/moderation labour or customer acquisition. Those belong in
  the revenue/profitability model, which likewise requires verified inputs.
- Free-tier exhaustion is a separate capacity question tracked in
  `docs/SCALE_CEILINGS.md`.
