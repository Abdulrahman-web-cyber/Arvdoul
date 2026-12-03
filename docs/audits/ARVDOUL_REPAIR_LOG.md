# Arvdoul — Repair Log

Baseline `52334c9` → audit branch `audit/platform-wide-reliability`.

## Commit sequence

| Commit | Scope | Findings |
| --- | --- | --- |
| `846b03b` | `package-lock.json` | N671 |
| `a05c057` | `functions/messaging.js`, `MessagingScreen.jsx`, `messagesService.js` | N657, N658, N665 |
| `9ff3fe1` | `feedService.js`, `socialGraphService.js` | N659, N660 |
| `87c4b7d` | `userService.js`, `profileStore.js` | N661, N662, N664 |
| `d6a1d84` | `callableService.js`, `storyService.js`, `functionsInventoryBaseline.json` | N663 |
| `269ce6f` | tests + audit documents + `AGENTS.md` | all |
| (follow-up) | `userService.js`, `NotificationsScreen.jsx` | N672, N673 |
| (docs/test commit) | new tests + audit documents | all |

## N671 — Lockfile

- **Root cause**: `package-lock.json` was missing the platform-optional
  `@parcel/watcher-*` packages; `npm ci` aborted before installing.
- **Repair**: regenerated with `npm install`.
- **Tests**: full suite and build run against the regenerated tree.
- **Remaining risk**: verify `npm ci` on the CI platform.

## N657 — Unread watermark

- **Root cause**: the create trigger ignored `conversation.lastRead`.
- **Repair**: one shared `toMillis`; skip participants whose `lastRead` is at or
  after the message timestamp. The delete path reuses it.
- **Tests**: `lifecycleIntegrityGuards.test.js` (static contract).
- **Remaining risk**: a missing `createdAt` still increments (correct for a new
  message).

## N658 — Inbox pagination

- **Root cause**: every live snapshot replaced the list and reset pagination.
- **Repair**: `merge: true`; page 1 is merged into a longer loaded list and
  `hasMore`/`nextCursor` are preserved. Warm cache stores the merged list.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: page-2 deletions reconcile on the next full load.

## N659 — Feed page composition

- **Root cause**: ads were spliced in before the final slice.
- **Repair**: `_finalizeFeedOptimized` caps organic posts at `limit` and keeps
  ads; dedupe by id still applies.
- **Tests**: 3 behavioural tests in `feedService.test.js`.
- **Remaining risk**: page length is `limit + ads`; review analytics assumptions.

## N660 — Following recency

- **Root cause**: 120 follows ordered by uid; server uses 300 ordered by
  `createdAt desc`.
- **Repair**: `listFollowingIdsByRecency` (bounded, cached, viewer-scoped) used
  by the Following feed.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: follows beyond 300 remain outside the page, matching the
  server callable.

## N661 — Reverse follow edge

- **Root cause**: `getFollowStatus` read one edge only.
- **Repair**: optional `includeReverse`; `profileStore.loadFollowStatus` opts in.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: one extra point read per profile view.

## N662 — Mutual totals

- **Root cause**: the callable's `totalCount`/`truncated` were discarded.
- **Repair**: `getMutualConnectionsDetailed` returns them; `getMutualFriends`
  passes them through; the store already renders `N+`.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: truncated total is a lower bound (rendered with `+`).

## N663 — Vibes pull leg

- **Root cause**: `personalizeFeed` had no client caller; the inventory
  baseline mislabelled it as superseded.
- **Repair**: `GET_PERSONALIZED_VIBES`; page-1 merge in `getStoriesFeed`;
  baseline shrunk.
- **Tests**: `lifecycleIntegrityGuards.test.js` + `functionsInventoryGuard`.
- **Remaining risk**: only approved stories are returned (moderation gate).

## N664 — Avatar persistence

- **Root cause**: a swallowed existence read skipped the profile write.
- **Repair**: confirmed missing profile throws; a successful read always calls
  `updateUserProfile`.
- **Tests**: `googleAuthProfileUiFixes.test.js`.
- **Remaining risk**: a failed write leaves the uploaded object orphaned.

## N665 — Typing listener

- **Root cause**: `onValue` had no cancel/error callback.
- **Repair**: log the failure and emit an empty typing map.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: none identified.

## Verification runs

| Run | Result |
| --- | --- |
| `npx eslint <changed files> --quiet` | exit 0 |
| `npm run build` | exit 0, 4.86 s |
| Full Jest (before avatar test) | 283/283 suites, 2874 passed, 5 skipped |
| Focused Jest (after avatar test) | 4/4 suites, 79 passed |
| Full Jest (after baseline shrink) | 283/283 suites, 2874 passed, 5 skipped |

## Not repaired

- **N666** ephemeral auto-delete (needs server TTL + product decision).
- **N667** digest/bulk notification destination (product decision).
- **N668** hidden-author fail-open (documented trade-off).
- **N670** story client fallback fan-out (dev-only path).

## N672 — Follow-request destination

- **Root cause**: no `actionUrl`, and `follow_request` shared the ordinary
  follow branch that opens the actor's profile.
- **Repair**: stamp `/notifications?tab=network`; route the type there before
  the generic follow branch.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: the tab is read on mount only.

## N673 — Pending request reverse edge

- **Root cause**: the pending-request branch replaced the whole result object.
- **Repair**: set `requestStatus` on the existing result.
- **Tests**: `lifecycleIntegrityGuards.test.js`.
- **Remaining risk**: none identified.

## Batch N674–N677 — live, profile, economy

| Finding | Commit | Files | Root cause | Repair | Tests |
| --- | --- | --- | --- | --- | --- |
| N674 | (this batch) | `src/services/liveService.js`, `src/services/spacesService.js` | async `forEach` applied ICE candidates; unsubscribes discarded | synchronous `_applyIceCandidates` + `candidateUnsubs` + teardown | `liveWiringGuard` |
| N675 | (this batch) | `src/services/userService.js` | avatar reset rewrote `photoURL` before the Auth sync, so Auth kept the old image | capture `resetAvatarRequested`; clear `authPatch.photoURL` | `googleAuthProfileUiFixes` |
| N676 | (this batch) | `functions/monetization.js` | only chat gifts checked `whoCanSendGifts`, only for `none` | shared `assertGiftPolicyAllowed` on post/chat/live/tip paths, `friends` = mutual follows | `liveMonetizationGuard` |
| N677 | (this batch) | `src/services/liveService.js` | join always incremented; leave always decremented | early return for active re-join / duplicate leave | `liveWiringGuard` |

Verification for the batch:

| Command | Result |
| --- | --- |
| `npx eslint` (changed files) | 0 errors (pre-existing warnings only) |
| `npm run lint` | 0 errors, 729 warnings |
| `npm run build` | success (5.04 s) |
| `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` | 283/283 suites, 2887 passed, 5 skipped, 0 failed |

Remaining risk:

- N674 needs a real two-peer WebRTC session to verify candidate ordering on a device.
- N676's friend check is transactional but not immune to a follow removed between the read and the commit (one gift).
- N677 leaves a viewer counted after a client crash; there is no server sweep for stale `live_viewers` rows.
