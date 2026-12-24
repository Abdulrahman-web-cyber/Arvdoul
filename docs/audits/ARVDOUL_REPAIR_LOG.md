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
- **N670** story client fallback fan-out — later fixed by `functions/storyFanout.js` (see defect register).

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

## Batch N678–N685 — economy privacy, communities, notification destinations

| Finding | Files | Root cause | Repair | Tests |
| --- | --- | --- | --- | --- |
| N678 | `functions/monetization.js` | `sendVibeGift` skipped the recipient's global gift policy | call `assertGiftPolicyAllowed` in the coin transaction | `communityAndMonetizationGuard` |
| N679 | `CommunityChannels.jsx` | community mute had a service method but no control | `aria-pressed` mute/unmute in the channel sidebar | `communityAndMonetizationGuard` |
| N680 | `CommunityChannels.jsx`, `communityService.js` | thread was pull-only | bounded `subscribeToChannelMessages` + id merge + deletion markers | `communityAndMonetizationGuard`, `firebaseCostGuard` |
| N682 | `NotificationsScreen.jsx` | gift branch always navigated to `/coins` | prefer stored in-app `actionUrl` | `notificationsWiringGuard` |
| N683 | `notifications.js`, `pushLinks.js` | push link derived only from `clickAction`/`conversationId` | `derivePushLink` covers post/video/story/community/conversation | `pushLinkDerivation`, N653 guard |
| N684 | `CommunitySettingsScreen.jsx` | delete callable had no UI caller | owner-only Danger Zone with confirm | `communityAndMonetizationGuard`, `routeIntegrityGuard` |
| N685 | `CommunityChannels.jsx` | moderation callable had no UI caller | pin/unpin and delete controls, server re-checks | `communityAndMonetizationGuard` |

Cleared during the batch (no change made):

- Vibe notifications already carry `metadata.actionUrl`; the inbox reads `fn.actionUrl || fn.metadata?.actionUrl`, so those taps were not dead. No repair needed.
- Chat send/retry already passes the optimistic id as the idempotency key and the server uses it as the message document id, so a listener/send race cannot create a duplicate bubble in the current call paths. A speculative reconciliation helper was written and then reverted rather than shipping an unverified change.
- `sendVibeGift` already rejected a missing creator document; the batch only added the gift-policy floor.

Verification for the batch:

| Command | Result |
| --- | --- |
| `npx eslint` (changed files) | 0 errors (pre-existing warnings only) |
| `npm run lint` | 0 errors, 729 warnings |
| `npm run build` | success (4.73 s) |
| `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` | 284/284 suites, 2911 passed, 5 skipped, 0 failed |

Remaining risk:

- N680 only keeps the newest page live; older history still needs a re-open.
- N682/N683 rely on the destination screen's own not-found handling when the target was deleted.
- N684 is a soft delete with no restore UI.
- N678 shares N676's one-gift race if a follow is removed between the transaction read and commit.

## Batch N686–N688 — CI reliability

| Finding | Commit | Files | Root cause | Repair | Tests |
| --- | --- | --- | --- | --- | --- |
| N686 | (this batch) | `.github/workflows/ci.yml` | unit job ran the emulator-only `platformSystemsJourneys`, which hard-fails under CI | ignore that suite in the unit job, keep it in the `guards` emulator step | CI; `jest --listTests` 283 |
| N687 | (this batch) | `src/__tests__/firestoreRulesCompile.test.js` | `users/dave` was absent, so `allowDMs` defaulted to `everyone` and the decline assertion failed | seed dave with `allowDMs: 'none'` | N029 (CI emulator) |
| N688 | (this batch) | `src/__tests__/profileNavigationAndFriendsFlow.test.jsx` | BottomNav prefetch loaded real services/Firestore under jsdom (`setImmediate` missing) | mock `routePrefetcher` | suite 7/7 |

Verification after the batch:

| Command | Result |
| --- | --- |
| `npm run lint` | 0 errors, 729 warnings |
| `npm run build` | success (4.76 s) |
| `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` | 284/284 suites, 2911 passed, 5 skipped, 0 failed |
| `jest --listTests --testPathIgnorePatterns=…` | 283 suites, `platformSystemsJourneys` excluded |

Remaining risk: the emulator suites (rules/two-account) are only verifiable in CI; local runs skip them without Java 21+.

---

# Batch 3 — 2026-12-03

Baseline `origin/main` @ `45ad43c`; branch `audit/platform-reliability-and-economy`.
Changes are in the working tree at the time of this log; no commit was created
because the review step requires an explicit diff review first.

| Finding | Files | Root cause | Repair | Tests | Remaining risk |
| --- | --- | --- | --- | --- | --- |
| N689 | `src/context/AuthContext.jsx` | `.catch(() => {})` hid a failed level-cache invalidation | `logIgnored('AuthContext.jsx:722 …')` | `noSwallowedErrors` 3/3 | none |
| N690 | `functions/monetization.js`, `firestore.rules` | settled payments had no platform cash record | append-only `platform_revenue` rows in the existing transaction/webhook path; admin read, client write denied | `revenueLedgerGuard` 3/3; functions syntax | gross only; refunds/payouts not netted |
| N691 | `scripts/semanticHexBaseline.json` | stale entry for a migrated file | removed entry | `semanticColorRatchetGuard` 4/4 | none |
| N692 | `src/__tests__/comprehensivePlatformFixes.test.js` | ESM mock lacked named exports | factory exposes `default` + named singleton + getter | 16/16 | future exports need mirroring |
| N693 | `src/__tests__/connectionsAndProgressionFixes.test.jsx` | assertion used the old call signature | match `{ forceRefresh: false }` for balance | 8/8 | none |
| N694 | `src/__tests__/messagingSupportGuard.test.js` | 500-char slice missed the permission branch | widened to 1200 | 6/6 | fixed-size slice remains a maintenance risk |
| N695 | `src/__tests__/reelsAndMessagesWiring.test.js` | pinned the pre-refactor inline TTL filter | assert `filterLiveMessages` + helper contract | 22/22 | none |
| N696 | `functions/monetization.js` | revenue rows copied the transient `expireAt` convention | removed TTL from both revenue writers | `revenueLedgerGuard` 4/4 | confirm no TTL policy is configured on the collection |

## Verification

- `npm run lint` → 0 errors.
- `npm run build` → exit 0.
- `npm test -- --silent` → 289/289 suites, 2966 passed, 5 skipped, 0 failed.
- `node --check` on `functions/events.js`, `functions/monetization.js`,
  `functions/notifications.js`, `functions/xpAward.js` → pass.

## Emulator/production

Not run. Java 21+ is absent, so the rules, two-account, dedupe, shard-forgery
and Storage-live suites remain blocked. No deploy was performed.

---

# Batch 5 — 2026-12-03 (current branch)

Baseline `origin/main` @ `7260b284`; audit branch `audit/create-post-performance`
(HEAD `e1c5c622` before this batch). No commit or deploy was performed before the
diff review below.

| Finding | Files | Root cause | Repair | Tests | Remaining risk |
| --- | --- | --- | --- | --- | --- |
| N697 | `src/utils/raceWithTimeout.js`, `src/services/feedService.js`, `src/services/authService.js`, `src/services/notificationsService.js`, `src/firebase/firebase.js` | four ad-hoc `Promise.race` timeout helpers never cleared their timers; one invoked a fallback outside `try/catch` | one shared helper clears in `finally` and rejects a throwing fallback; all call sites migrated | `feedTimeoutLifecycle` 3/3 | none |
| N698 | `src/services/messagesService.js`, `src/__tests__/groupJoinLifecycleGuard.test.js` | the service dropped the callable's `pendingApproval` flag, so an approval-required invite navigated into a forbidden group | return `pendingApproval: res?.pendingApproval === true`; guard added | `groupJoinLifecycleGuard` 14/14 | none |
| N699 | `src/screens/CommentsDrawer.jsx` | `handleLoadMore` omitted `currentUser?.uid` from its deps | dependency added | `staleClosureGuards` | none |
| N700 | `src/screens/PostCard.jsx` | viewer-state effect omitted `viewerState.reaction` | dependency added | `staleClosureGuards` | none |
| N701 | `src/screens/Profile/ProfileMyScreen.jsx` | refresh callback captured the initial tagged state | `loadTagged` + tagged uid/status dependencies | `staleClosureGuards` | none |
| N702 | `src/utils/localContentCache.js` | public warm cache stripped only 4 private fields | strips all contact, economic and Stripe fields | `instantBootAndWarmCache` 9/9 | none |
| N703 | `src/components/Community/CommunityChannels.jsx` | a slow old channel response overwrote the newly selected channel | request-sequence guard | `staleClosureGuards` | none |
| N704 | `package.json`, `package-lock.json` | production advisories; DOMPurify 3.5.0, gRPC 1.9.16 and websocket-driver 0.8.0 | DOMPurify 3.5.1; overrides pin `@grpc/grpc-js` 1.14.7 and `websocket-driver` 0.8.3; `npm ci --dry-run` passes | build + full suite | React Router 7 is semver-major; cross-spawn 8 is ESM-only and cannot replace the CJS 7.0.6 path yet |
| N666 | `src/utils/messageExpiry.js`, `messagesService`, `ChatScreen` | read-time expiry is now the single contract | closed as fixed; added `messageExpiry.test.js` | 4/4 | server TTL cleanup still recommended |
| N667 | `functions/notifications.js` | digest/bulk writers lacked a destination | already fixed in code; guard now pins both `actionUrl` values | `notificationRoutingWiringGuard` 5/5 | none |

## Verification

- `npm run lint -- --quiet` → exit 0.
- `npm run build` → exit 0 (6.02 s).
- `npm ci --dry-run` → exit 0.
- `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` →
  **295/295 suites, 3003 passed, 5 skipped, 0 failed** (44.3 s).
- Jest still prints its generic "worker process failed to exit gracefully"
  warning; the new timeout helper removes four known timer-retention sites but
  the warning is not yet proven to be gone.

## Emulator / production

Not run. Java 21+ is unavailable locally, so rules, two-account and shard
forgery suites remain blocked. No deploy, migration or production data change
was performed.

---

# Batch 6 — 2026-12-03 (comments, live, stories, alerts, menu, search)

Branch `audit/create-post-performance`, baseline from the previous batch
(`6f2729dd`). Repairs were kept to the six requested subsystems and their
direct read models. No deploy, migration or production data change was
performed.

| Finding | Files | Root cause | Repair | Tests | Remaining risk |
| --- | --- | --- | --- | --- | --- |
| N705 | `firestore.rules`, `src/__tests__/readScopePrivacyRules.test.js` | `comments` was readable by any signed-in user, so comments on a followers-only/private post leaked | `commentParentReadable()` resolves the parent post through `postDataReadable()` | `readScopePrivacyRules` | rules `get()` costs one parent read per candidate comment |
| N706 | `firestore.rules` | live chat comments were readable by any signed-in user | `live_comments` read now calls `liveStreamVisible()` | `firestoreRulesCompile` | same per-document parent read cost |
| N707 | `src/screens/LiveScreen.jsx`, `src/services/liveService.js` | `/live?stream=` deep links were dropped; streamers had no delete-comment action | query-param auto-open + `deleteLiveComment` + moderator delete control | build + lint | two-account emulator run not available |
| N708 | `functions/live.js`, `firestore.indexes.json` | no `live_started` fan-out and no sweep for streams whose broadcaster disappeared | follower fan-out through `writeNotification`/`enqueuePush`, `(status,startTime)` index, 10-minute stale sweep | functions syntax | fan-out bounded to 200 followers |
| N709 | `firestore.indexes.json` | Vibe feed query mixed equality + `expiresAt` inequality + `createdAt` order without a matching composite | added `(userId,isDeleted,expiresAt,createdAt DESC)` | index coverage guard | index must be deployed before the query |
| N710 | `functions/stories.js` | story delete/expiry left `users/*/feeds/{storyId}` rows behind | bounded collection-group cleanup on delete and cleanup job | `integrationWiring` | up to 20 pages of 400 per story |
| N711 | `src/services/userService.js` | block/mute invalidated the post feed but not the story or search caches | call `storyService._invalidateFeedCache` and `searchService.clearCache` from the single graph-mutation funnel | `commentAndMediaLifecycleGuards` | none |
| N712 | `functions/pushQueue.js` | push was gated on preferences but not on a block | resolve `senderId` and skip when `isBlockedPair` | functions syntax | fails open on a graph read error by design |
| N713 | `functions/notifications.js`, `src/__tests__/runtimeFixesEndToEnd.test.js` | client could mint `voice_call`/`video_call`/`incoming_call`/`missed_call`/`creator_request`/`royal_announcement` | removed trusted types from the client allowlist; calls are server-produced | `runtimeFixesEndToEnd` | server producers must keep using `writeNotification` |
| N714 | `functions/monetization.js` | coin transfer sent only a push, no durable inbox row | `writeNotification` with `/wallet` destination + push | functions syntax | none |
| N715 | `src/screens/NotificationsScreen.jsx` | `follow_request`/`friend_request` taps opened a profile that cannot approve; network sub-tab ignored the URL | route to `?tab=network&networkTab=follow_requests` / `requests`; URL drives `networkTab` | build + lint | none |
| N716 | `src/screens/NotificationsScreen.jsx` | video notification fell back to the notification id, a guaranteed 404 | use `postId`/`videoId`, otherwise `/sparks` | build + lint | none |
| N717 | `src/services/searchService.js`, `src/hooks/useSearch.js`, `functions/search.js` | fallback pagination re-sliced page 0, mute was not filtered, video index omitted privacy/author fields, profile-info scope was republished | absolute-offset fix, resumable fallback cursor, `getHiddenAuthorIds`, video `authorIsPrivate` gate + author fields, scoped bio/location masking | `searchBlockFiltering` | Algolia index must be rebuilt to drop previously indexed private videos |
| N718 | `src/screens/Profile/CreatorDashboardScreen.jsx`, `src/components/profile/ProfileCreatorDashboard.jsx`, `src/screens/CreatorPayoutScreen.jsx`, `src/screens/PostAnalyticsScreen.jsx`, `functions/monetization.js` | creator surfaces unlocked at level 1; payout screen was reachable by any signed-in account; post analytics were readable for any post; withdrawal UI used total rather than spendable balance | canonical `resolveCreatorFlag`, auth/creator gate + server `assertCreatorStanding`, author-only analytics, `getAvailableBalance` (coins − locked) | `creatorEconomyAndPayouts`, `googleAuthProfileUiFixes` | Stripe onboarding still requires production credentials |
| N719 | `src/routes/AppRoutes.jsx` | `/offline` rendered without authentication | wrapped in `ProtectedRoute` | build | none |
| N720 | `src/hooks/useSearch.js`, `src/screens/SearchScreen.jsx` | search failure rendered an empty result with no explanation | `searchError` state + `ErrorState` retry | build + lint | none |

## Verification

- `npm run build` → exit 0.
- `npx eslint <changed files>` → 0 errors.
- Targeted suites (`firestoreRulesCompile`, `serviceContract`, `hookContract`,
  `contextContract`, `firebaseCostGuard`, `deployIntegrity`, live, comment,
  creator-economy) → green.
- Full Jest suite → see `ARVDOUL_TEST_MATRIX.md` (final run recorded there).
- `node --check` on every changed `functions/*.js` → pass.

## Emulator / production

Not run. Java 21+ is unavailable locally, so emulator-backed rules,
two-account messaging/blocking and Storage checks remain blocked. No deploy was
performed.

---

# Batch 7 — 2026-12-03 (saved media, unread state, notification routing, XP safety net)

Branch `audit/create-post-performance`, baseline `346a3c2c`. No deploy,
migration or production data change was performed.

| Finding | Files | Root cause | Repair | Tests | Remaining risk |
| --- | --- | --- | --- | --- | --- |
| N721 | `src/services/videoService.js`, `src/screens/SavedScreen.jsx` | saved rows could carry the raw video id while the server toggles the canonical post id, so an item returned after unsave and `isSaved` read false | canonical-id cleanup on save/unsave, canonical id in the saved row, `isSaved` checks id/canonicalPostId/postId, cursor-paged saved list | `platformReliabilityBatch`, `auditPassRegressionGuards` | legacy duplicate rows are deleted lazily |
| N722 | `src/services/firestoreService.js` | legacy saved-post rows without a snapshot were dropped, and per-item reads were used for hydration | keep the row, hydrate missing posts with one chunked `documentId() in` query, drop only deleted posts | `commentAndMediaLifecycleGuards`, `platformReliabilityBatch` | 30-doc chunks |
| N723 | `src/services/messagesService.js`, `src/screens/MessagingScreen.jsx` | the inbox had no way to mark a conversation unread | owner-scoped transaction sets one unread shard only when the conversation total is zero and bumps the total counter | `platformReliabilityBatch` | a conversation already unread is a no-op by design |
| N724 | `src/screens/NotificationsScreen.jsx` | incoming-call notifications did not open the call screen; destination ids were dropped | route `incoming_call` to `/call/:conversationId`, forward video/story/conversation/call/actionUrl metadata | `platformReliabilityBatch`, `notificationRoutingWiringGuard` | none |
| N725 | `functions/xpAward.js`, `functions/levelSystem.js`, `functions/civicStanding.js`, `functions/progressionTriggers.js` | persisted posts/comments/stories/follows could miss XP when the client callable failed; reputation/influence/contribution had no writer | server trigger safety net keyed by the same `action:source` idempotency key, and server-derived civic standing written from real aggregates | `platformReliabilityBatch`, `auditPassRegressionGuards`, `deployIntegrity` | functions must be deployed for the trigger to run |
| N726 | multiple `src/**` files | dead locals, unused props, `console.*`, and a dead LRU class accumulated; source-string guards still expected the old `console.warn` shape; 66 hook-dependency warnings hid real stale-closure risks | removed dead code/props, adopted `__log`/`logIgnored`, stabilised loaders with `useCallback`/`useMemo`, captured refs in teardown, used refs where a dependency would re-init a widget, and documented the few intentional exclusions; guard assertions updated without weakening them | full Jest suite, ESLint | none known |

## Verification

- `npm run build` → exit 0 (5.61 s).
- `npm run lint` (`src/` + `functions/`) → 0 errors, 0 warnings.
- `NODE_OPTIONS=--experimental-vm-modules npm test -- --watchAll=false` →
  **296/296 suites, 3023 passed, 5 skipped, 0 failed** (35.4 s), plus the new
  batch tests (19/19 in `platformReliabilityBatch`).
- `node --check` on changed/new `functions/*.js` → pass.

## Emulator / production

Not run. Java 21+ is unavailable locally, so emulator-backed rules,
two-account messaging/blocking and Storage checks remain blocked. No deploy was
performed.

## Batch 9 — revenue integrity, admin authority, notifications

- **N721–N725** — `functions/monetization.js`, `src/shared/levelConfig.cjs`, `functions/levelConfig.cjs`: paid-cycle-only subscription grants, `past_due` on failed renewal, subscription-update/deauthorization handlers, private-doc withdrawal cooldown, reachable review threshold, gift commission revenue/earnings docs, 1-coin capped ad reward.
- **N726–N729, N735–N736** — `functions/admin.js`, `src/screens/Admin/*`, `src/services/adminService.js`: real content takedown, valid action vocabulary, restore toggle, cursor-paged user directory, all-queue report summary, author hydration, canonical report fields.
- **N730–N733** — `firestore.rules`, `functions/auth.js`, `src/routes/AppRoutes.jsx`, `src/components/Admin/AdminNavHeader.jsx`: support tickets server-only, fail-closed admin route, doc-only admin authority, Access tab.
- **N734** — `src/screens/NotificationsScreen.jsx`: tip routing fallback.
- **N737** — `src/screens/VideoEditor/VideoEditorScreen.jsx`: project media persisted to IndexedDB and rehydrated; honest warning when a clip cannot be stored.
- **N738** — `firestore.rules`: legacy Spark/Vibe comments with only `videoId`/`storyId` resolve to the right parent instead of being denied as post comments. Also corrected the emulator comment fixture to create its parent post.
- **Regression suite** — `src/__tests__/platformReliabilityHardening.test.js` (14 assertions); strengthened `revenueLedgerGuard`, `firestoreRulesCompile`, `noFabricatedData`.
- **Verification** — lint 0 errors/0 warnings; build exit 0; full Jest 3040 passed / 5 skipped / 3045 total (297 suites) after the guard updates.
- **Remaining risk** — production verification requires deploying the functions/rules and a Stripe test-mode invoice/proration replay. No production data or deployment was touched.

## Batch 10 — post-merge regression recovery

- Baseline pulled from `origin/main` at `779bd3c3`; the new main failed 21 suites / 25 tests.
- **N739** — `src/services/messagesService.js`: restored `hasMore: fetched.hasMore` so a locally filtered page cannot stop history paging.
- **N740** — `src/services/feedService.js`: `personalizationScore ?? 0` preserves a real zero instead of collapsing it to absent.
- **N741** — `src/services/storyService.js`: the public Vibe fallback now queries `expiresAt > now`, not just a recent slice.
- **N742** — `firestore.indexes.json`: added the sponsored-stories equality index.
- **N743** — `src/services/firestoreService.js`: likes-total overlay covers the full sharded post field set.
- **N744–N748** — replaced four empty catches, moved function errors onto the shared logger, used `LazyImage` in `FilterTool`, moved Menu/Poll colors onto tokens, documented `VITE_ADSENSE_SLOT_COINS`.
- **N749** — updated guard assertions that pinned pre-refactor strings; behavior assertions are equivalent and were not weakened.
- Verification: full Jest 3055 passed / 5 skipped / 3060 total (298 suites), lint 0/0, build exit 0.

## Batch 11 — production TypeError and account-isolation hardening

- **N750** — `src/utils/collectionShape.js` added; `ConversationSettingsScreen` and `ChatScreen` forward picker now accept array or keyed-object `participantDetails`. Root cause: `messagesService` hydration writes an object map while some UI paths assumed an array.
- **N751** — `searchStore.clearSession()` and `videoStore.clearSession()` clear persisted private history; `AuthContext` calls both on sign-out and account switch.
- Tests: `collectionShape` (3), `accountStoreIsolation` (3).

## Batch 12 — adaptive materials, shared header, bottom-nav a11y

- **N752** — `BottomNav` badge is now decorative for assistive tech; the nav button label carries the unread count and keeps `aria-current`.
- **N753** — `useAdaptiveMaterial` resolves liquid/frosted/solid tiers from lite mode, blur capability and reduced transparency; `GlassCard`/`GlassButton` gate motion on it.
- Added `ScreenHeader` and migrated the conversation-settings fallback header.
- Verification: 301 suites, 3065 passed, 5 skipped, 3070 total; lint 0 warnings; build exit 0.

---

## Batch 13 — Profile/Connections O(1) counts & Monetization Master Directive completion

Scope: (1) Authoritative O(1) `friendCount`, demand-driven cache-first Connections/Profile loading, and precise graph-cache invalidation; (2) Platform-wide monetization financial integrity, RBAC, FX normalization, billing history, creator tax declarations, payout jurisdiction gating, modeled media cost telemetry, reconciliation triage, paid event ticketing, brand collab milestone escrow, advertising invoicing/expiry, and commercial UI parity across 5 screens.

### Key Repairs & Additions

- **Profile / Connections O(1) `friendCount` & cache precision**:
  - `functions/userCounters.js`, `firestore.rules`, `firestore.indexes.json`: authoritative `friend_pairs` edge maintenance (`friendCount` on `users/{uid}`) with security rules and index support.
  - `src/services/socialGraphService.js`, `src/store/profileStore.js`, `src/screens/Connections/ConnectionsScreen.jsx`: cache-first / demand-driven connection tab fetching, O(1) friend count reads instead of repeated set-intersection scans, request deduplication, and scoped graph-cache invalidation (`friendPairsAndConnectionsSpeed.test.js`).
- **Financial Core, RBAC & FX Integrity**:
  - `src/shared/financialMath.cjs`, `src/shared/jurisdictionCatalog.cjs` (synced to `functions/`), `functions/auth.js`: canonical minor-unit FX conversion (`normalizeCurrencyCode`, `convertMinorAmountToUsdCents`), multi-role financial RBAC (`assertAdminRole` with `finance_viewer`, `payout_reviewer`, `refund_operator`, `fraud_investigator`, `financial_admin`, `super_admin`), and jurisdiction/tax catalog (`CREATOR_TAX_CLASSIFICATIONS`, `TAX_DECLARATION_STATUSES`, `validatePayoutJurisdiction`).
  - `functions/financialEngine.js`, `functions/creatorFinance.js`, `functions/monetization.js`, `functions/withdrawalSettlement.js`: double-entry journals (`financial_journals`, `financial_journal_entries`), `getUserBillingHistory` (Stripe orders, subscription invoices, tax profile summary), `updateCreatorTaxProfile` (classification/status metadata only; zero raw TIN/SSN/EIN storage), reconciliation finding triage (`adminUpdateReconciliationFinding`), user financial inspection (`adminInspectUserFinance`), audited balance adjustments (`adminAdjustCoinBalance`), and zero-circular-require `functions/admin.js#writeAudit`.
  - `functions/mediaCosts.js`, `functions/video.js`: idempotent `media_cost_ledger` tracking explicitly marked `costBasis: 'modeled_mux_estimate'` (`isEstimated: true`) surfaced in `getFinancialHealthReport` (never claiming live GCP/Mux billing invoice ingestion).
- **Commercial Verticals & Hygiene**:
  - `functions/events.js`, `src/screens/Event/EventDetailScreen.jsx`: paid event ticket issuance/refund accounting (`monetization.paid_events`), admin-override audit logging, and structured error logging.
  - `functions/collaboration.js`: brand collaboration milestone escrow funding/release (`monetization.brand_collabs`) + `writeAudit` on admin escrow release.
  - `functions/advertising.js`: `listAdInvoices`, scheduled `expireEndedAdCampaigns`, FX-normalized billing ledger/disputes (`advertisingAuthGuard.test.js` updated to 17 callables).
  - Removed orphaned dead `src/components/messaging/SafetyNumberModal.jsx` (pinned absent by `noFabricatedData.test.js`).
- **Commercial Screens**:
  - `src/screens/Economy/WalletScreen.jsx`: reserve-backing breakdown (`purchasedAllocatedCoins`, `purchasedRemainingValueMinor`, `promotionalOrUnallocatedCoins`, `lockedCoins`), Stripe Orders & Subscription Invoices history, and `monetization.coin_purchases` feature-flag gating.
  - `src/screens/CoinsScreen.jsx`: coin vault reserve breakdown, `past_due`/`unpaid` renewal banner (routed to `/subscription`), and Verified Stripe Payment Receipts list.
  - `src/screens/SubscriptionScreen.jsx`: `past_due`/`unpaid`/`lastFailedInvoice` banner, Membership Invoices history, and feature-flag pause banner.
  - `src/screens/CreatorPayoutScreen.jsx`: interactive payout jurisdiction `<select>` (replacing hardcoded `'US'`), Creator Tax Classification & Declaration card (`updateCreatorTaxProfile`), and CSV export for payouts & earnings ledger.
  - `src/screens/Admin/AdminEconomyScreen.jsx`: RBAC role visibility/action gating, Modeled Mux Media Cost Telemetry panel, Reconciliation Findings triage workflow, and User Finance Inspector tab.

### Detail-Surface Honesty Batch (N814-N835)

- **Block/mute gates on detail reads**: `communityService.getCommunity`, `eventService.getEvent`, `liveService.getLiveStream` and `spacesService.getSpaceById` now resolve `getHiddenAuthorIds(viewer)` and return `null` when the community owner, event organizer, live host or space host is blocked/muted. The live-stream cache key is viewer-scoped, and the event/community cached + warm paths are gated too. The event attendee roster filters blocked/muted rows.
- **Marketplace paging**: `getProductsPage` advances the raw cursor through at most three fully-hidden/removed pages instead of returning a false empty page.
- **Honest money/count rendering**: `src/lib/displayValue.js` adds `formatMoneyMinor` / `formatCountUnknown`; rewarded-ad XP, admin payouts, wallet orders/tax/invoices, coin reserve breakdown, subscription invoices, ad dashboard/analytics/billing/review, collaboration escrow, event tickets, live ended summary, poll voters, emoji slider, group invite uses, admin media telemetry and Spark duration no longer coerce an absent server value to `0` / `$0.00`.
- **Guard**: `src/__tests__/detailSurfaceHonestyGuard.test.js` (hard-failing `guards` job) pins both classes.
- **Vibes discovery (N836)**: `_fetchPublicVibesFallback` no longer ranges on `expiresAt` (which forced an invalid first-orderBy and excluded legacy Vibes without the field), no longer requires the cached service auth object when a viewer is supplied, and `_fetchPersonalizedVibes` merges public results even when the callable returns a following-only page. `vibesNationwideVisibility.test.js` covers the merge and the query shape.

### Verification

- `npm run sync:shared` + `node --check functions/*.js` + `node scripts/firebaseCostAnalyzer.cjs` → exit 0.
- `npm run lint` (`eslint src/ functions/ --ext .js,.jsx`) → 0 errors, 0 warnings (verified after final function lint fix).
- `npm run build` (`compile_applet`) → exit 0.
- Targeted & regression Jest suites (`friendPairsAndConnectionsSpeed`, `monetizationMasterIntegrity`, `financialSustainability`, `sharedConfigSync`, `functionsContract`, `deployIntegrity`, `callableAuthGate`, `advertisingAuthGuard`, `adminAuditGuard`, `noSwallowedErrors`, `routeIntegrityGuard`, `wave1Integrity`, etc.) and full non-emulator suite (`--testPathIgnorePatterns='platformSystemsJourneys|twoAccountJourneys'`) → **310/310 suites passed, 3126 passed, 5 skipped (3131 total)**; no emulator/Java 21+ available locally, so emulator-backed suites (`platformSystemsJourneys`, `twoAccountJourneys`, live rules-unit-testing checks inside `firestoreRulesCompile`) remain unrun locally.

### External Production Prerequisites (Not Executed in Workspace)

- Configure live secrets in Cloud Functions / Secret Manager (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, `MUX_WEBHOOK_SECRET`, and `VITE_STRIPE_PUBLISHABLE_KEY` on client) and test live Stripe webhook / 3DS / Connect Express onboarding + Tax TIN collection in Stripe dashboard.
- Connect real GCP BigQuery Billing Export / Mux usage invoice feeds if billed (rather than modeled `media_cost_ledger` estimates) actuals are desired.
- Deploy updated `firestore.rules`, `firestore.indexes.json`, and `functions` manually outside this workspace (`firebase deploy --only firestore:rules,firestore:indexes,functions`).


### Open-handle and timer teardown (test reliability)

- `src/__tests__/vibesNationwideVisibility.test.js` imported `storyService`, which imports `settingsService`, which imports `QUEUE_DB` from `OfflineQueue`; the OfflineQueue module-scope singleton opens a `BroadcastChannel` `MessagePort` and kept the node test process alive. The suite now mocks `../utils/OfflineQueue.js`.
- `UltimateStoryService.destroy()` now clears `_analyticsFlushTimer` and removes the stored `beforeunload` listener; a new test asserts both. The full suite now exits naturally with `0` (no `--forceExit`), removing the "worker failed to exit gracefully" warning.

### Public shell, discovery and consent polish

- `PublicPageLayout` now exposes a real mobile navigation disclosure (44px control, `aria-expanded`/`aria-controls`, closes on path change and Escape) and a `plain` mode for editorial pages. Desktop nav links mark the active page with `aria-current`.
- `/about` moved to `plain` and an editorial hero: capability panel, platform commitments, and a trust/support CTA, all on shared `arv-glass-*` tiers.
- Explore, search modal/suggestions/trending, Home feed selector, Settings sections, notification helper banner and `IncomingCallBanner` dropped one-off `blurEnabled`/raw backgrounds and use the shared material tokens.
- `PermissionDenied` is themed with `brandCanvasBackground` + `arv-glass-f` instead of a hardcoded gray-950 screen.
- The consent banner is a compact bar by default and only expands into the preference sheet on demand; reserved footer space dropped from 240/320px to 160/240px.
- `publicAndDiscoveryUiPolish.test.js` (hard-failing `guards` job) pins these contracts.
