# Arvdoul platform program — 30 large work items

Each item is a multi-file, migration-scale change with its own acceptance test.
They are ordered by severity and dependency; an item is only "done" when its
acceptance criteria run green in CI (emulator where rules are involved).

Status legend: **done** · **in progress (phase n/m)** · **not started**.

| # | Item | Scope | Acceptance criteria | Status |
|---|---|---|---|---|
| P01 | Profile identity card migration (N640) | Move `bio`/`tagline`/`location`/`website`/`links`/`pronouns`/`profession`/`education`/`gender` out of the signed-in-readable `users/{uid}` into `users/{uid}/profile_info/details`, guarded by `profileSectionReadable('profileInfo')`; migrate 30 reader surfaces; backfill existing docs; then delete the public copies | Stranger with a FOLLOWERS scope cannot read the card; approved follower can; owner writes only; no reader falls back to the public copy; backfill is idempotent and bounded | **in progress (phase 1/3)** — rules + dual-write + scoped read-merge shipped and emulator-proven |
| P02 | One media pipeline for Sparks/video | Single video model, one upload path, one playback engine, one engagement model; delete the duplicate implementation | One canonical id per video across feed/Sparks/profile; no second upload code path | not started |
| P03 | Story/Vibe publish pipeline | Media selection, edit, upload with resume, draft persistence, publish idempotency, moderation handoff | A failed upload never leaves a published story; retry is duplicate-safe | not started |
| P04 | Feed ranking | Server-authoritative scoring from real sharded counters, personalization, diversity, boosts | Ranking inputs are fields an aggregator actually writes; no constant term | not started |
| P05 | Search | Server-side index, permission-filtered results, pagination, typo tolerance | A blocked/private author never appears in results; cursor paging | not started |
| P06 | Notification delivery | FCM token lifecycle, dead-token pruning, delivery receipts, per-type preferences | Token refresh/prune verified; preference actually suppresses delivery | not started |
| P07 | Messaging receipts | Audit and complete delivered/read receipts, unread reconciliation, UI ticks | Sender sees delivered/read for the recipient's real state | not started |
| P08 | Group moderation | Roles, slow mode, bans, join requests, system messages | Every moderation action is server-verified and audited | not started |
| P09 | Coin ledger reconciliation | Scheduled drift detector, admin repair, audit trail | Balance always explainable by `ledger_entries` | not started |
| P10 | XP reconciliation | Replay-safe awards across every trigger; ledger vs profile totals | No double award on retry; totals reconcile | not started |
| P11 | Achievements metrics | Real sources for the blocked metrics (reputation, friendsCount, lifetimeCoinsEarned, hasPassport, isPioneer) | Every criterion has a writer; unresolvable stays unmet | not started |
| P12 | Moderation pipeline | Unified report → triage → action → audit → appeal | One routing table; every action audited | not started |
| P13 | Communities | Roles/permissions matrix, member counters, join/leave | Counters maintained by triggers; role matrix enforced in rules | not started |
| P14 | Events | Capacity, waitlist, reminders, calendar export | Waitlist promotion is atomic; reminders are idempotent | not started |
| P15 | Citizen Network | Real data source, discovery, authoritative metrics | No placeholder data; metrics from one source | not started |
| P16 | Profile analytics | View dedupe + atomic shard/counter update | Dedupe and counter commit together or not at all | not started |
| P17 | Profile metrics read model | Denormalized `profile_metrics/{uid}` maintained by triggers | Profile renders from one bounded read | not started |
| P18 | Pagination everywhere | Remove every unbounded query; cursor paging on all lists | Cost guard baseline only shrinks | not started |
| P19 | Performance | Route-level splitting, bundle budget, LCP targets on low-end Android | Budget enforced in CI | not started |
| P20 | Offline | Account-scoped IndexedDB, purge on switch, conflict resolution | No cross-account cache bleed; queue drains once | not started |
| P21 | Observability | Structured errors, correlation ids, alert thresholds | Every critical flow emits an actionable signal | not started |
| P22 | Accessibility | Full shell audit: keyboard, focus, ARIA, reduced motion | Automated a11y suite covers every route | not started |
| P23 | Design system | Remove nested glass, enforce tokens, dark/light parity | Token drift guard covers every surface | not started |
| P24 | Media variants | Resize/compress/thumbnails/cache headers/lazy loading | No original image served where a variant exists | not started |
| P25 | Storage lifecycle | Orphan cleanup, retention, quota | Orphaned media is reclaimed on a schedule | not started |
| P26 | App Check | Client attestation + server enforcement | Unattested calls rejected server-side | not started |
| P27 | Abuse controls | Per-operation server rate limits + detection | Limits enforced server-side, not in the client | not started |
| P28 | Data integrity | Orphan reference sweep, deletion cascades | Deleting an account leaves no dangling rows | not started |
| P29 | Release engineering | Staging project, rollback, migration runbook | Every migration is reversible and documented | not started |
| P30 | End-to-end harness | Functions emulator + two-account journeys for every critical flow | Critical flows verified against real functions, not mocks | not started |

## Phase 1 of P01 — shipped

- `firestore.rules`: `users/{userId}/profile_info/{docId}` read is
  `profileSectionReadable(userId, 'profileInfo', 'EVERYONE')`; write is owner-only.
- `userService.updateUserProfile` dual-writes the identity fields to
  `profile_info/details` (best effort, logged).
- `userService.getUserProfile` merges the scoped copy when the read is allowed;
  a denied read resolves to null and the projection masks the fields.
- Emulator proof (`platformSystemsJourneys.test.js`): stranger denied, owner
  allowed, approved follower allowed, foreign write denied, `EVERYONE` scope
  opens it.

Phase 2 migrates the 30 reader surfaces to the scoped copy; phase 3 removes the
public copies and runs the backfill. N640 is **not closed** until phase 3.
