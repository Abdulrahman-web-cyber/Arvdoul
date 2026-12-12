# Arvdoul — 30 real work items (reported-symptom program)

> The current engineering inventory, cache policy, and verified fixes live in
> [`PLATFORM_ENGINEERING_DIRECTIVE_V1.md`](./PLATFORM_ENGINEERING_DIRECTIVE_V1.md).

Every item is a reported symptom turned into a traceable job: find the root
cause, fix it, guard it. Status: **done** · **in progress** · **not started**.

| # | Symptom as reported | What has to be true when it is done | Status |
|---|---|---|---|
| M01 | "shows sent but receiver doesn't receive" | A message written by A is returned to B by B's own query, in order, after reload and on a cold cache | not started |
| M02 | "it auto clears everything" | No code path drops the thread on navigation, listener restart, cache eviction or TTL; state survives refresh | not started |
| M03 | "messages too slow" | First paint of a thread does not wait on reactions, presence or receipts | not started |
| M04 | "comments don't work" | A comment written by A appears for B with the count matching the rows | not started |
| M05 | "notifications doesn't work completely" | Event → write → list → open → read-state works, and the row navigates to its target | not started |
| M06 | "search also" (broken) | A query returns matching users/posts, filtered by block/private rules, paginated | not started |
| M07 | "settings mostly doesn't work" | Every control persists and is read by a real code path; no dead toggles | not started |
| M08 | "social graph mostly" broken | Follow/unfollow/friend/block/request reconcile both sides and every count | not started |
| M09 | "profile system" issues | Hero, bio link, metrics, tabs all render from one projection | not started |
| M10 | "top creator thing near the profile picture needs to be wired" | The creator pill derives from real creator standing, and standing has a writer | not started |
| M11 | "create stories seems like trash" | Compose → edit → upload → publish works, with resume and duplicate safety | not started |
| M12 | Story viewer/ring | Unseen ring, progress, meta and creator line are correct per viewer | not started |
| M13 | Sparks | One video pipeline; playback, gestures, engagement consistent | not started |
| M14 | Personalized Home feed | Ranking beats recency: interest, affinity, freshness, diversity; measurable | not started |
| M15 | Personalized Sparks feed | Same ranking spine, video-specific signals | not started |
| M16 | Low-end Android performance | Cold start, feed scroll, image decode, listener count within budget | not started |
| M17 | Profile views accuracy | View events deduplicated; counter and analytics agree | not started |
| M18 | Profile metrics speed | Profile renders from one bounded read, not N queries | not started |
| M19 | Silent realtime failures | Every listener surfaces an error state and reconnects | not started |
| M20 | Offline/reconnect | Queued work drains once; cached content survives restart | not started |
| M21 | Notification tap goes nowhere | Every notification carries a destination that resolves | not started |
| M22 | Unread counts wrong | Badge, shard and list agree after read/clear | not started |
| M23 | Levels/XP | Every reward has a trigger; gates match the config | not started |
| M24 | Coins | Balance reconciles to the ledger | not started |
| M25 | Moderation | Reported content reaches a queue and a decision is enforced | not started |
| M26 | Communities/events gaps | Membership, channels, RSVP and counters are consistent | not started |
| M27 | Accessibility | Keyboard, focus, labels and reduced motion across the shell | not started |
| M28 | Cost | No new unbounded read or listener; baseline only shrinks | not started |
| M29 | Silent failures | Errors reach a sink and the UI, with a correlation id | not started |
| M30 | Comment volume in the codebase | Redundant comments removed and a density guard added | not started |

## What this pass established (evidence, not assumption)

- Comments: writer sets `parentId: null` for top-level, the read query filters
  `parentId == null`, and `pending` is in the visible-status list — so the write
  and read shapes agree. The composite index `(postId, isDeleted, isHidden,
  moderationStatus, parentId, createdAt desc)` exists.
- Notifications: writer (`users/{uid}/notifications`), reader
  (`users/{uid}/notifications`) and rules (`isOwner`) all agree; the rules block
  exists and the unread shard id format matches the reader.
- Messages: writer and reader both use `conversations/{id}/messages`; the TTL is
  365 days and the expiry filter only drops genuinely expired rows.
- Profile hero: the website/bio link **is** rendered (`ProfileHeroSection`
  line ~1276) and the creator pill is derived from `resolveCreatorFlag`
  (level ≥ `LEVEL_GATES.creatorProfile`, `isCreator`, `creatorStatus` or
  `creatorTier`).

So the four data/rules layers are consistent, which means these failures live in
client state (listener lifecycle, cache keys, query filters, feature flags) or
in data that was never written. Pinning them needs one of: a repro (screen +
expected vs actual), a deployed project to hit, or a browser session. Without
that, "fixing" them would be guesswork.
