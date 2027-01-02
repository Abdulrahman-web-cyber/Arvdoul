# Platform Performance Audit

Master finding register: `PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md` (N997-N1008).

## Measured baseline

- Build: 511 assets, 10.84 MB uncompressed JS, 292 KB CSS.
- Largest chunks: ImageEditor 731 KB, HLS 579 KB, Firestore 514 KB, TipTap 433 KB, main index 400 KB.
- Cost analyzer: zero unbounded `getDocs`; 31 listeners in 16 files; 59 runtime dependencies.
- The analyzer does not see point-read fan-out, which is the dominant cost problem.

## Highest-impact findings

1. Post counters use ten shard point reads per field. Seven fields means seventy reads per post, before ranking filters discard most candidates.
2. Author badges hydrated follower/following counts nobody renders. Fixed for `useAuthorStanding` with `withCounts:false`; the inbox and chat still request counts.
3. Inbox unread badges issue one query per conversation on every snapshot, plus presence and participant hydration.
4. Vibes audience discovery runs separate cold per-peer scans for the Home strip, ring, viewer and chat header because its cache key includes page size.
5. Playback progress is React state updated every animation frame, re-rendering the whole Vibes screen.
6. `PostCard` falls back to per-card relationship and viewer-state reads outside Home.
7. Chat polls reactions every 15 seconds and has a per-message fallback.
8. Feed overlay covers all candidate documents, including those later discarded.
9. Four ineffective dynamic imports inflate route chunks.

## Recommended order

1. Reduce the counter field set per surface, then design a batched shard read that the rules can authorize (the current `counter_shards` rule correctly denies list, so this is a schema/rule change, not a client tweak).
2. Stop requesting follower counts in inbox/chat hydration where counts are not rendered.
3. Cache per-conversation unread counts by `lastActivity` and patch only the changed row.
4. Key Vibes audience scans by viewer only; fetch the widest page once and slice locally.
5. Move playback progress to a ref/DOM write or an external store.
6. Batch viewer/follow state for every list, not only Home.

Do not claim a performance improvement from a code change without a measured read or render reduction.

## 2026-12-28 remediation

See [`PERFORMANCE_RELIABILITY_REMEDIATION_2026-12-28.md`](PERFORMANCE_RELIABILITY_REMEDIATION_2026-12-28.md) for the boot-diagnostics, profile-listener, edge-RPC, Vibes, inbox and poll-vote fixes and their evidence limits.
