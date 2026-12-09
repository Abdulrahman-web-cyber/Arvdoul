# Arvdoul — Defect Register

Baseline: `main` @ `52334c9`. Finding ids continue above the existing maximum
(N656). Status vocabulary: Confirmed, Suspected, Fixed, Tested, Verified,
Blocked, Unresolved.

---

## N657 — Late unread trigger re-arms an already-read message

| Field | Value |
| --- | --- |
| Feature | Messaging / unread badges |
| Severity | High |
| Status | Fixed, Tested |
| User impact | A conversation shows unread again after the recipient opened and read it; the badge never settles |
| Reproduction | Send a message; open the conversation (writes `lastRead`); let the `onMessageCreated` trigger run late (retry/backlog). The unread shard is still incremented. |
| Root cause | `functions/messaging.js#incrementUnreadForMessage` incremented every participant except the sender, ignoring `conversation.lastRead`. The delete path already honoured the watermark, the create path did not. |
| Affected files | `functions/messaging.js` |
| Dependencies | `notifications`/nav badge reads `unread_counters`, `user_unread_totals` |
| Data risk | Counters drift upward; never self-correct without a manual reset |
| Security risk | None |
| Repair | Added a module-level `toMillis`; skip a participant whose `lastRead[uid] >= message.createdAt`. Decrement path reuses the same helper. |
| Regression test | `src/__tests__/lifecycleIntegrityGuards.test.js` → "a late unread trigger does not re-arm…" |
| Verification | Static guard + full suite green |
| Remaining risk | `createdAt` missing (sentinel) falls back to incrementing everyone — correct for a brand-new message |

---

## N658 — Live inbox snapshot replaced a paged list and reset the cursor

| Field | Value |
| --- | --- |
| Feature | Messaging / inbox |
| Severity | High |
| Status | Fixed, Tested |
| User impact | Scrolling the inbox loads page 2, then a live update snaps back to page 1; conversations disappear and `loadMore` repeats |
| Reproduction | Open Messages, scroll to load page 2, receive any message. The inbox resets to the first page. |
| Root cause | `MessagingScreen.applyServerConversations` called `setConversations(mapped)` and overwrote `hasMore`/`nextCursor` for every snapshot. The live subscription only carries page 1. |
| Affected files | `src/screens/MessagingScreen.jsx` |
| Dependencies | `messagesService.subscribeToUserConversations` |
| Data risk | No data loss; UI loses loaded pages |
| Security risk | None |
| Repair | The listener passes `merge: true`; when the existing list is longer than the snapshot, page-1 entries are merged into the existing list and pagination state is preserved. Warm cache is written from the merged list. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "the live inbox snapshot merges…" |
| Verification | Static guard + full suite green |
| Remaining risk | A conversation deleted server-side on page 2 is only removed on the next full load |

---

## N659 — Feed ads pushed the last ranked posts off every page

| Field | Value |
| --- | --- |
| Feature | Feed distribution |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | Each page silently loses its lowest-ranked organic posts; with 4 ads and a 20-post page, 3–4 real posts never render |
| Reproduction | Load a feed page where sponsored entries exist; compare the source count with the rendered count. |
| Root cause | `_insertMonetizationOptimized` spliced ads into the already-limited page, then `_finalizeFeedOptimized` sliced the combined array back to `limit`. |
| Affected files | `src/services/feedService.js` |
| Dependencies | Sponsored/boosted sources |
| Data risk | None |
| Security risk | None |
| Repair | `_finalizeFeedOptimized` now caps organic items at `limit` and keeps sponsored entries alongside them; ads still dedupe against an organic post with the same id. |
| Regression test | `src/__tests__/feedService.test.js` → "keeps every organic post when sponsored entries are present" |
| Verification | 3 new behavioural tests + full suite green |
| Remaining risk | The rendered page can be `limit + ads`; UI lists already handle variable length |

---

## N660 — Following feed read an arbitrary 120 follows

| Field | Value |
| --- | --- |
| Feature | Feed distribution / social graph |
| Severity | High |
| Status | Fixed, Tested |
| User impact | A user following more than 120 accounts stops seeing posts from an arbitrary subset (ordered by uid); new follows may never appear |
| Reproduction | Follow 121+ accounts, open the Following feed. The 121st follow is not included. |
| Root cause | `feedService._getFollowingFeedEfficient` used `socialGraphService.listEdges(..., { limit: 120 })`, whose order is `followingId` (uid). The server callable already uses `createdAt desc` with a 300 cap and the `(followerId, createdAt DESC)` index exists. |
| Affected files | `src/services/feedService.js`, `src/services/socialGraphService.js` |
| Dependencies | `follows` composite index `(followerId, createdAt DESC)` |
| Data risk | None |
| Security risk | None (viewer's own edges) |
| Repair | Added `socialGraphService.listFollowingIdsByRecency` (bounded, cached, viewer-scoped) and used it with the server's 300 cap. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "the Following feed reads follows newest-first…" |
| Verification | Full suite green |
| Remaining risk | Follows beyond 300 still fall outside the cap; this now matches the authoritative server callable rather than diverging from it |

---

## N661 — Profile follow status never resolved the follow-back edge

| Field | Value |
| --- | --- |
| Feature | Profiles / social graph |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | The profile cannot tell "follows you" / "friends" from a one-way follow; mutual badges and friend affordances are absent |
| Reproduction | A follows B, B follows A, open A's profile as B. `followStatus` contains only `isFollowing`. |
| Root cause | `userService.getFollowStatus` read only `follows/{follower}_{following}`. `profileStore.loadFollowStatus` expects `isFollower`/`isMutualFriend`. |
| Affected files | `src/services/userService.js`, `src/store/profileStore.js` |
| Dependencies | `follows` point reads |
| Data risk | None |
| Security risk | None (one extra point read of an edge the viewer can read) |
| Repair | `getFollowStatus(followerId, followingId, { includeReverse })`; the profile store opts in. Post cards keep the single read. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "profile follow status resolves the follow-back edge" |
| Verification | Full suite green |
| Remaining risk | The reverse read is one extra point read per profile view, not per feed card |

---

## N662 — Mutual friends dropped the server total and truncation flag

| Field | Value |
| --- | --- |
| Feature | Profiles / social graph |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | A capped mutual-friend list (50) is rendered as the true count; the "N+" affordance never appears |
| Reproduction | Two accounts with >50 mutual friends; open the social-context card. It says "50" rather than "50+". |
| Root cause | `userService.getMutualFriends` returned `{ success, mutualFriends }`, discarding `totalCount`/`truncated` from the callable; `profileStore` reads them. |
| Affected files | `src/services/userService.js`, `src/services/socialGraphService.js`, `src/store/profileStore.js` |
| Dependencies | `getMutualFriends` callable |
| Data risk | None |
| Security risk | None |
| Repair | Added `getMutualConnectionsDetailed` and returned `totalCount`/`truncated` from `userService`; `getMutualConnections` remains a list-only wrapper. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "mutual friends keep the server total…" |
| Verification | Full suite green |
| Remaining risk | When truncated, the total is the server's capped lower bound; the UI renders "N+" |

---

## N663 — The Vibes pull-model callable was unreachable

| Field | Value |
| --- | --- |
| Feature | Stories / Vibes |
| Severity | High |
| Status | Fixed, Tested |
| User impact | Accounts above the 10,000-follower fan-out threshold publish a Vibe that no follower can see |
| Reproduction | Publish as an account with >10k followers; `processFanoutTask` marks the task "Skipped – celebrity account (pull model)" and no client ever pulls. |
| Root cause | `functions/stories.js#personalizeFeed` is the pull leg, but no client called it. The functions inventory baseline even mislabelled it "superseded". |
| Affected files | `src/services/callableService.js`, `src/services/storyService.js`, `scripts/functionsInventoryBaseline.json` |
| Dependencies | `personalizeFeed` callable, story visibility rules |
| Data risk | None |
| Security risk | The callable resolves visibility server-side (`canViewerSeeStory`) |
| Repair | Registered `GET_PERSONALIZED_VIBES`; `getStoriesFeed` merges the pull page on page 1 (deduped, hidden-author filtered, bounded and cached) and fails soft. Baseline shrunk. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "the Vibes strip consumes the pull-model callable…" |
| Verification | Full suite green (inventory guard now passes) |
| Remaining risk | The callable only returns `moderationStatus == 'approved'` stories; a pending story stays invisible until moderated (by design) |

---

## N664 — Avatar upload could report success without persisting the URL

| Field | Value |
| --- | --- |
| Feature | Profiles / avatar |
| Severity | High |
| Status | Fixed, Tested |
| User impact | "Avatar updated" appears, but the profile still shows the old picture after reload |
| Reproduction | Force the `users/{uid}` existence read to fail (offline blip) during an avatar upload. The upload succeeds and the profile write is skipped. |
| Root cause | `userService.uploadAvatar` used `getDoc(...).catch(() => null)` and only updated when `userSnap?.exists()`. A failed read was indistinguishable from a missing profile. |
| Affected files | `src/services/userService.js` |
| Dependencies | Storage upload, `updateUserProfile` |
| Data risk | The storage object is orphaned when the write fails |
| Security risk | None |
| Repair | The existence read is no longer swallowed; a confirmed missing profile throws, and a successful read always persists `photoURL`. |
| Regression test | `src/__tests__/googleAuthProfileUiFixes.test.js` → "an avatar upload never reports success…" |
| Verification | Full suite green |
| Remaining risk | Orphaned storage objects are not garbage-collected by this change |

---

## N665 — Typing listener died silently

| Field | Value |
| --- | --- |
| Feature | Messaging / typing indicator |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | "typing…" can remain on screen forever after a rules denial or dropped RTDB connection |
| Reproduction | Revoke RTDB access (or drop the connection) while subscribed to typing. |
| Root cause | `messagesService.subscribeToTyping` registered `onValue` with two arguments (no cancel callback). |
| Affected files | `src/services/messagesService.js` |
| Data risk | None |
| Security risk | None |
| Repair | Added the error callback: log and emit an empty typing map. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "the typing listener has a failure callback" |
| Verification | Full suite green |
| Remaining risk | None identified |

---

## N666 — Ephemeral message auto-delete is an empty timer

| Field | Value |
| --- | --- |
| Feature | Messaging |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | "Disappearing" messages never disappear |
| Reproduction | Create a conversation with `ephemeral: true` and `disappearAfter`; send a message and wait past the deadline. |
| Root cause | The old implementation relied on an empty client timer. Expiry is now a read-time contract in `src/utils/messageExpiry.js`, applied by `getMessages`, the live subscription, warm-cache hydration and `ChatScreen`; `ttlExpiresAt` also remains available for a server TTL policy. |
| Affected files | `src/services/messagesService.js`, `src/utils/messageExpiry.js`, `src/screens/ChatScreen.jsx` |
| Data risk | Expired documents may remain in storage until a TTL policy runs, but no read path surfaces them |
| Security risk | Privacy expectation met on every UI read path |
| Repair | Every read path filters `isMessageExpired`; the empty timer is gone. |
| Regression test | `src/__tests__/messageExpiry.test.js`; `reelsAndMessagesWiring.test.js` |
| Verification | 4/4 helper tests green; live subscription asserts `message_removed` |
| Remaining risk | A server TTL policy on `messages.ttlExpiresAt` is still recommended for storage cleanup |

---

## N667 — Digest and bulk notifications have no destination

| Field | Value |
| --- | --- |
| Feature | Notifications |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | Tapping a digest/bulk alert marks it read and navigates nowhere |
| Root cause | `functions/notifications.js` wrote `digest` and bulk `system` records without `actionUrl`; the inbox routes only known ids/types. |
| Repair | The digest writer stamps `actionUrl: '/notifications'` and the bulk writer defaults to `template.actionUrl || template.metadata.actionUrl || '/notifications'`; the inbox already routes a `/`-prefixed `actionUrl`. |
| Regression test | `notificationRoutingWiringGuard.test.js` → "scheduled digest and bulk notices carry a real destination" |
| Verification | 5/5 routing guard tests green |
| Remaining risk | Informational notices intentionally land on the inbox, not a deep target |

---

## N668 — Hidden-author reads fail open

| Field | Value |
| --- | --- |
| Feature | Feed / stories / search safety |
| Severity | Medium |
| Status | Documented, not changed |
| User impact | A transient graph read failure can surface a blocked/muted author's content |
| Root cause | `getHiddenAuthorIds` and its callers swallow errors and return an empty set. |
| Why not changed | This is an explicit availability trade-off in `AGENTS.md`; failing closed would empty the whole feed on a blip. |
| Remaining risk | Privacy on transient failures; needs a retry/telemetry policy |

---

## N669 — Feed page length grows with ads

| Field | Value |
| --- | --- |
| Feature | Feed distribution |
| Severity | Low |
| Status | Expected behaviour after N659 |
| Detail | A page now contains up to `limit` organic posts plus sponsored entries. Cursor pagination is unaffected because it is source-based. |
| Remaining risk | Analytics that assume `feed.length === limit` should be reviewed |

---

## N670 — Story client fallback cannot fan out

| Field | Value |
| --- | --- |
| Feature | Stories / Vibes |
| Severity | Low |
| Status | Unresolved |
| Root cause | When `publishVibe` is unavailable, the client writes `stories/{id}` directly. `fanout_tasks` is server-write-only, so no follower feed entry is created. |
| Impact | Emulator/offline development only; production uses the callable. |
| Remaining risk | A production deploy that loses the callable would publish invisible stories |

---

## N671 — Lockfile did not satisfy `npm ci`

| Field | Value |
| --- | --- |
| Feature | Build / CI |
| Severity | High |
| Status | Fixed |
| User impact | Clean CI installs fail before any test runs |
| Root cause | `package-lock.json` lacked the platform-optional `@parcel/watcher-*` packages Vite requires |
| Repair | `npm install` regenerated the lockfile (+1128/−53) |
| Verification | `npm ci` and the full suite run |
| Remaining risk | Re-run `npm ci` in CI to confirm on the target platform |

---

## N672 — Follow-request notification led to an unactionable profile

| Field | Value |
| --- | --- |
| Feature | Notifications / social graph |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | Tapping "New follow request" opens the requester's profile, which only offers Follow; the owner cannot approve or decline from there |
| Reproduction | Private account A receives a follow request from B; tap the notification. It lands on `/profile/B`. |
| Root cause | The client notification had no `actionUrl`, and `handleNotificationClick` grouped `follow_request` with ordinary `follow`, routing to the actor's profile. Approval lives on the notifications network tab. |
| Affected files | `src/services/userService.js`, `src/screens/NotificationsScreen.jsx` |
| Dependencies | `getFollowRequests` / `approveFollowRequest` on the network tab |
| Data risk | None |
| Security risk | None |
| Repair | Stamp `actionUrl: '/notifications?tab=network'`; route `follow_request` there before the generic follow branch. |
| Regression test | `lifecycleIntegrityGuards.test.js` → "a follow request routes to the approval tab…" |
| Verification | Focused suite green |
| Remaining risk | The tab is selected on mount; a same-route navigation with a new query needs the existing mount behaviour |

---

## N673 — A pending follow request erased the reverse edge

| Field | Value |
| --- | --- |
| Feature | Social graph / profiles |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | A private target who follows the viewer back shows no "follows you" state while the viewer's request is pending |
| Reproduction | B requests to follow private A; A follows B; open A's profile as B. `isFollower` is missing. |
| Root cause | `getFollowStatus` replaced the result object with `{ isFollowing: false, requestStatus: 'pending' }`, discarding `isFollower`/`isMutualFriend`. |
| Affected files | `src/services/userService.js` |
| Data risk | None |
| Security risk | None |
| Repair | Mutate `result.requestStatus = 'pending'` instead of replacing the object. |
| Regression test | `lifecycleIntegrityGuards.test.js` → reverse-edge test |
| Verification | Focused suite green |
| Remaining risk | None identified |

---

## N674 — ICE candidates applied from an async `forEach` and listeners never released

| Field | Value |
| --- | --- |
| Feature | Live streams / Spaces (WebRTC signalling) |
| Severity | High |
| Status | Fixed, Tested |
| User impact | A rejected `addIceCandidate` became an unhandled rejection; candidate ordering was undefined and signalling listeners outlived the call, so reconnects leaked listeners and could apply stale candidates to a new peer connection |
| Reproduction | Join a live stream or space, force a network blip during negotiation, leave and rejoin. Console shows unhandled rejections; repeated joins accumulate `onSnapshot` listeners. |
| Root cause | `snapshot.docChanges().forEach(async …)` — the callback is not awaited, so failures escape and ordering is not guaranteed; the returned unsubscribes were discarded. |
| Affected files | `src/services/liveService.js`, `src/services/spacesService.js` |
| Dependencies | `RTCPeerConnection`, Firestore `onSnapshot` |
| Data risk | None (signalling only) |
| Security risk | None |
| Repair | Synchronous `_applyIceCandidates(changes, side)` helper that guards `peerConnection`, queues via `Promise.resolve(...addIceCandidate).catch(...)`, and stores each `onSnapshot` unsubscribe in `candidateUnsubs`; `_teardownSignaling()` releases them on end/destroy. |
| Regression test | `liveWiringGuard.test.js` → "WebRTC ICE candidate listeners are owned and released (N674)" |
| Verification | Guard suite green (14/14) |
| Remaining risk | A real two-peer WebRTC session is not exercised by Jest; needs device verification |

---

## N675 — Removing the avatar left the old image in Firebase Auth

| Field | Value |
| --- | --- |
| Feature | Profiles / avatars |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | After "Remove photo", surfaces that read `auth.currentUser.photoURL` (composer, comments, messaging header) kept showing the removed custom avatar while the Firestore profile showed the generated default |
| Reproduction | Set a custom avatar, then remove it. Open the post composer: the old custom image still appears. |
| Root cause | `updateUserProfile` rewrites `photoURL: ''` to a generated data URI before the Auth sync, so `sanitizedUpdates.photoURL === ''` is never true there and the `https?` branch rejects a data URI — no `authPatch.photoURL` is produced. |
| Affected files | `src/services/userService.js` |
| Dependencies | `firebase/auth` `updateProfile` |
| Data risk | None |
| Security risk | None |
| Repair | Capture `resetAvatarRequested` before rewriting and clear `authPatch.photoURL` for that case. |
| Regression test | `googleAuthProfileUiFixes.test.js` → "removing the avatar also clears the Firebase Auth photoURL (N675)" |
| Verification | 15/15 in that suite |
| Remaining risk | None identified |

---

## N676 — "Who can send you gifts" was not enforced on post, live or tip gifts

| Field | Value |
| --- | --- |
| Feature | Economy / privacy settings |
| Severity | High |
| Status | Fixed, Tested |
| User impact | A recipient who chose "No one" still received post and live gifts; a recipient who chose "Friends" accepted gifts from strangers in chat, posts, live streams and tips |
| Reproduction | Set `settings.privacy.whoCanSendGifts = 'none'`; another account sends a post gift or live gift. The coin transfer succeeds. Set `'friends'`; a non-friend sends a chat gift. It succeeds. |
| Root cause | Only `sendMessageGift` read the setting and only for `'none'`; `sendGift`, `sendLiveGift` and `sendLiveTip` never consulted it, and `'friends'` was never mapped to mutual follows. |
| Affected files | `functions/monetization.js` |
| Dependencies | `follows` edges (mutual follow = friends, matching `functions/calls.js`) |
| Data risk | None; coin ledger still double-entry |
| Security risk | Privacy control bypass |
| Repair | One `assertGiftPolicyAllowed(recipientUid, senderUid, …)` helper enforces `none` and `friends` (both `follows` directions) inside the existing transactions; called from `sendGift`, `sendMessageGift`, `sendLiveGift`, `sendLiveTip`. |
| Regression test | `liveMonetizationGuard.test.js` → "the global gift policy is enforced on every gift path (N676)" |
| Verification | 10/10 in that suite |
| Remaining risk | The friend check is evaluated inside the transaction; a follow removed mid-transaction can still allow that one gift |

---

## N677 — Live viewer count double-counted joins and leaves

| Field | Value |
| --- | --- |
| Feature | Live streams |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | The "watching now" number drifted upward after reconnects/remounts and downward after a repeated leave, so it did not reflect the audience |
| Reproduction | Open a live stream (React StrictMode remount or reconnect calls `joinLiveStream` twice without a leave); the count increases twice. Leave twice; it decreases twice. |
| Root cause | `joinLiveStream` incremented the sharded `viewerCount` on every call even when the viewer row was already active; `leaveLiveStream` decremented whenever a row existed, even if `leftAt` was already set (and re-added watch minutes). |
| Affected files | `src/services/liveService.js` |
| Dependencies | `CountersManager` sharded `viewerCount`, `live_viewers/{streamId}_{viewerId}` |
| Data risk | Counter drift only |
| Security risk | None |
| Repair | Join returns early when the row exists with no `leftAt`; leave returns early when `leftAt` is already set. A rejoin after a leave still increments once and refreshes `joinedAt`. |
| Regression test | `liveWiringGuard.test.js` → "the live viewer count is join/leave idempotent (N677)" |
| Verification | Guard suite green (14/14) |
| Remaining risk | A client crash without `leaveLiveStream` still leaves the viewer counted until a server sweep (no sweeper today) |

---

## N678 — Vibe gifts ignored the recipient's global gift policy

| Field | Value |
| --- | --- |
| Feature | Economy / privacy settings / Vibes |
| Severity | High |
| Status | Fixed, Tested |
| User impact | A recipient who set "Who can send you gifts" to `none` or `friends` still received coins from any viewer allowed by the per-Vibe scope |
| Reproduction | Set `users/{uid}.settings.privacy.whoCanSendGifts = 'none'`; a second account gifts a public Vibe owned by that user through `sendVibeGift`. The coin transfer succeeds. |
| Root cause | `sendVibeGift` enforced only the Vibe's own `whoCanSendGifts`/`allowGifts`; unlike `sendGift`, `sendMessageGift`, `sendLiveGift` and `sendLiveTip` it never called `assertGiftPolicyAllowed`. |
| Affected files | `functions/monetization.js` (`sendVibeGift`, `assertGiftPolicyAllowed`) |
| Dependencies | `follows` edges (mutual follow = friends), `users.settings.privacy.whoCanSendGifts` |
| Data risk | None; the coin ledger stays double-entry |
| Security risk | A privacy control was bypassed on one gift path |
| Repair | Call `assertGiftPolicyAllowed(creatorUid, senderUid, { recipientData, transaction })` inside the existing coin transaction, after the creator document is read. |
| Regression test | `src/__tests__/communityAndMonetizationGuard.test.js` → "Vibe gifts respect the recipient's global gift policy" |
| Verification | Guard suite 26/26; full suite 284/284 suites green |
| Remaining risk | The mutual-follow read is transactional but a follow removed between read and commit can still allow one gift (same as N676) |

---

## N679 — Community-level mute was stored but not settable from the app

| Field | Value |
| --- | --- |
| Feature | Communities / notifications |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | A member could mute a single channel but could not mute the whole community, even though the server fan-out already honoured `communityMuted` |
| Reproduction | Open a community's Channels tab; no control exists for the community-level mute. |
| Root cause | `communityService.toggleMuteCommunity` and the server's `sendChannelMessage` mute check existed, but no surface called the client method. |
| Affected files | `src/components/Community/CommunityChannels.jsx`, `src/services/communityService.js` |
| Dependencies | `user_settings/{uid}.communityMutes`, `functions/communities.js#sendChannelMessage` |
| Data risk | None |
| Security risk | None |
| Repair | Added an `aria-pressed` mute/unmute control in the channel sidebar that calls `toggleMuteCommunity` and keeps the local mute state in step. |
| Regression test | `communityAndMonetizationGuard.test.js` → "community mute is settable and preserved (N629/N679)" |
| Verification | Guard suite green; build and lint green |
| Remaining risk | None identified |

---

## N680 — A channel thread never updated without re-opening the channel

| Field | Value |
| --- | --- |
| Feature | Communities / channel messaging |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | Members had to leave and re-enter a channel (or reload) to see messages another member had just sent |
| Reproduction | Two accounts open the same channel; account A sends a message; account B's thread does not change until it re-opens the channel. |
| Root cause | The screen only called `getChannelMessages` on channel selection; there was no subscription and no refresh control, although the server writes `lastMessageAt` and the rules allow signed-in reads. |
| Affected files | `src/components/Community/CommunityChannels.jsx`, `src/services/communityService.js` |
| Dependencies | `communities/{id}/channels/{cid}/messages`, Firestore rules (read allowed), cost baseline |
| Data risk | None |
| Security risk | Read-only listener; no rule change |
| Repair | Added `subscribeToChannelMessages` (newest page, bounded `limit(PAGE_SIZE)`, third-argument error handler) and merged live docs by id. Deleted documents are forwarded as markers and removed from the rendered thread, matching the server's `isDeleted` filter. The listener replaces the previous per-mount cost (the unused `subscribeToMembers` listener was deleted), so the listener count is unchanged. |
| Regression test | `communityAndMonetizationGuard.test.js` → "channel messages are live (N680)" + "a moderated message is removed from the live thread" |
| Verification | Guard suite green; `firebaseCostGuard` and `orphanModuleGuard` green in the full run |
| Remaining risk | Only the newest page is live; a message older than that page still needs a re-open to appear (same as the server's paged read) |

---

## N682 — Every gift notification tap opened the wallet

| Field | Value |
| --- | --- |
| Feature | Notifications / navigation |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | Tapping a post, chat or Vibe gift notification landed on `/coins` instead of the post, conversation or Vibe it was about |
| Reproduction | Send a post gift; the recipient taps "Gift received"; the app opens `/coins`. |
| Root cause | The `gift|coin|payment` branch of `handleNotificationClick` navigated to `/coins` unconditionally, before the generic `actionUrl` branch, even though `sendGift`, `sendMessageGift` and `sendVibeGift` persist `actionUrl` (`/post/{id}`, `/messages/{id}`, `/stories`). |
| Affected files | `src/screens/NotificationsScreen.jsx` |
| Dependencies | `writeNotification` persists `actionUrl`; inbox mapping reads it |
| Data risk | None |
| Security risk | None; the target must be an in-app `/` route |
| Repair | The branch now prefers a stored in-app `actionUrl` and falls back to `/coins` only when none exists. |
| Regression test | `notificationsWiringGuard.test.js` → "N682 — a gift notification opens the surface the gift happened on" |
| Verification | Guard suite 9/9; full suite green |
| Remaining risk | A deleted target renders the destination screen's not-found state (not a dead tap) |

---

## N683 — Push notifications without `clickAction` opened `/notifications`

| Field | Value |
| --- | --- |
| Feature | Notifications / push delivery |
| Severity | High |
| Status | Fixed, Tested |
| User impact | Comment mentions, Spark likes/purchases/tips, Vibe activity and community announcements delivered a push whose tap always opened the inbox instead of the content |
| Reproduction | Like a Spark from another account; on the owner's device, tap the push. The service worker opens `/notifications`. |
| Root cause | `sendPushNotification` derived `pushLink` from `payload.clickAction`, `payload.data.clickAction` and `conversationId` only. Producers stamp `postId`/`videoId`/`storyId`/`communityId` (top-level or in `data`) and Vibe producers stamp `data.actionUrl`; all produced an empty link, so `public/sw.js` used its `/notifications` fallback. |
| Affected files | `functions/notifications.js`, `functions/pushLinks.js` (new helper) |
| Dependencies | FCM `data.url`, `public/sw.js`/`public/firebase-messaging-sw.js` `notificationclick` |
| Data risk | None |
| Security risk | Only same-origin `/` links are accepted; an off-site `actionUrl` is ignored |
| Repair | `derivePushLink(payload)` resolves, in order: explicit in-app `clickAction`/`actionUrl` (top-level or `data`), `videoId` → `/sparks/{id}`, `postId` → `/post/{id}`, `storyId`/`vibeId` → `/stories?vibeId=…`, `communityId`/`channelId` → the channels deep link, then `conversationId` → `/messages/{id}`. |
| Regression test | `src/__tests__/pushLinkDerivation.test.js` (9 cases) and the updated N653 guard in `notificationsMessagingStoriesGuard.test.js` |
| Verification | 9/9 helper cases; functions contract/deploy guards green |
| Remaining risk | A target that was deleted after the push still opens its screen's not-found state; live-stream pushes have no watch route and keep the inbox fallback |

---

## N684 — Community deletion existed on the server but had no UI

| Field | Value |
| --- | --- |
| Feature | Communities / lifecycle |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | An owner could create a community but could never delete it from the app |
| Reproduction | Open `/community/{id}/settings` as the owner; no delete/archive control exists. |
| Root cause | `deleteCommunity` (callable + `communityService.deleteCommunity`) was implemented and owner-gated, but no screen called it. |
| Affected files | `src/screens/Community/CommunitySettingsScreen.jsx` |
| Dependencies | `functions/communities.js#deleteCommunity` (soft delete), `communityService.deleteCommunity` |
| Data risk | Soft delete only; no hard data removal |
| Security risk | Server re-checks the owner role; the UI gate is not the authority |
| Repair | Owner-only Danger Zone in the General tab, with a confirmation dialog, calls the canonical service method and returns to `/community`. |
| Regression test | `communityAndMonetizationGuard.test.js` → "N684 — an owner can actually delete a community" |
| Verification | Guard suite green; `routeIntegrityGuard` green (`/community` is a defined route) |
| Remaining risk | No archive/restore UI; deletion is one-way from the app (server keeps the soft-deleted row) |

---

## N685 — Channel message moderation had no UI

| Field | Value |
| --- | --- |
| Feature | Communities / channel moderation |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | Staff could not pin or delete a channel message, and an author could not delete their own, although the callable enforced exactly those permissions |
| Reproduction | Send a channel message as a member; open the thread as an admin; no pin/delete control exists. |
| Root cause | `moderateChannelMessage` (callable + service method) had no caller. |
| Affected files | `src/components/Community/CommunityChannels.jsx` |
| Dependencies | `functions/communities.js#moderateChannelMessage`, `writeAudit`, `isDeleted` filtering |
| Data risk | Soft delete (`isDeleted: true`), reversible server-side |
| Security risk | Server re-checks staff/author; the UI only hides controls |
| Repair | Per-message pin/unpin (staff) and delete (staff or author) controls; optimistic removal/toggle after the callable succeeds; pinned messages show a pin marker. |
| Regression test | `communityAndMonetizationGuard.test.js` → "N685 — staff can moderate a channel message from the thread" |
| Verification | Guard suite green; lint/build green |
| Remaining risk | No bulk moderation or report action from the thread |

---

## N686 — The unit-test job ran an emulator-only suite and always failed

| Field | Value |
| --- | --- |
| Feature | CI / test infrastructure |
| Severity | High (CI was permanently red) |
| Status | Fixed, Verified in the next CI run |
| User impact | Every PR showed "Run Tests (Node 22/24)" red, so a real regression was indistinguishable from the known infrastructure failure |
| Reproduction | Run `npm run test` without a Firestore emulator: `platformSystemsJourneys.test.js` throws `emulator not reachable ... rules coverage would be silently zero` when `CI` is set. |
| Root cause | The `test` job runs the whole suite, but `platformSystemsJourneys` is an emulator-only suite (the `guards` job runs it under `emulators:exec`). Its deliberate hard-fail under CI (so a missing emulator cannot look like coverage) fires in the unit job. |
| Affected files | `.github/workflows/ci.yml` |
| Dependencies | `guards` job emulator step already runs `platformSystemsJourneys` |
| Data risk | None |
| Security risk | None; the emulator coverage remains in the hard-failing `guards` job |
| Repair | The unit job ignores the emulator-only suite with an explicit `--testPathIgnorePatterns` regex that also preserves the default `/node_modules/`, `/dist/` and `/functions/` ignores. |
| Regression test | CI itself; `jest --listTests` returns 283 files (284 minus the emulator suite) |
| Verification | Local `npx jest --listTests --testPathIgnorePatterns=…` lists 283 suites and none of `platformSystemsJourneys` |
| Remaining risk | A future emulator-only suite must be added to either the ignore regex or the `guards` emulator step |

---

## N687 — The allowDMs decline assertion relied on a missing user document

| Field | Value |
| --- | --- |
| Feature | Firestore rules / messaging privacy |
| Severity | Medium |
| Status | Fixed, Tested (CI emulator) |
| User impact | No user-facing defect; the guard failed CI and would have hidden a real decline regression |
| Reproduction | `firestoreRulesCompile.test.js` N029 seeds `dave` with no `users/dave` document, then expects a declined request to block `direct_erin_dave_2`. A missing user defaults `allowDMs` to `everyone`, so the create succeeds and `assertFails` fails. |
| Root cause | The test assumed the *other* participant (`dave`) denied DMs; only `carol`/`erin` were seeded `none`. The default in `dmAllowedTo` is `everyone` by design. |
| Affected files | `src/__tests__/firestoreRulesCompile.test.js` |
| Dependencies | `dmAllowedTo` default, `dmRequestFrom` status check |
| Data risk | None |
| Security risk | The test now proves the declined-request denial for the intended reason |
| Repair | Seed `users/dave` with `allowDMs: 'none'` alongside carol/erin, so the decline assertion cannot pass through the default. |
| Regression test | Same N029 case, now running in the `guards` emulator step |
| Verification | Not runnable locally (no Java); the next CI `guards` run is the verification |
| Remaining risk | Emulator-only; a local run without Java still skips it |

---

## N688 — A jsdom test opened a real Firestore connection through route prefetching

| Field | Value |
| --- | --- |
| Feature | CI / frontend test isolation |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | The "BottomNav shows the owner avatar" test failed on CI with `ReferenceError: setImmediate is not defined`, making the suite red |
| Reproduction | Render `BottomNav` in `profileNavigationAndFriendsFlow.test.jsx`; its idle prefetch dynamically imports screens/services, gRPC starts a real transport, and jsdom has no `setImmediate`. |
| Root cause | The test mocked the data services but not `src/utils/routePrefetcher.js`, so prefetching loaded real service modules and a real Firestore client. |
| Affected files | `src/__tests__/profileNavigationAndFriendsFlow.test.jsx` |
| Dependencies | `BottomNav` prefetch effect, `routePrefetcher` dynamic imports |
| Data risk | None |
| Security risk | None |
| Repair | Mock `prefetchRoute`/`prefetchCreatePostAll` in the suite and add a `setImmediate`/`clearImmediate` polyfill to `tests/jest.setup.js` (jsdom omits both; gRPC needs them on a reconnect). |
| Regression test | The suite now passes in the full local run and no longer starts a network client |
| Verification | `profileNavigationAndFriendsFlow.test.jsx` 7/7 locally; CI Node 24 green; Node 22 re-run after the polyfill |
| Remaining risk | A future component that prefetches on mount needs the same mock (or a global prefetcher stub) |

---

## N689 — Level-cache invalidation failed silently

| Field | Value |
| --- | --- |
| Feature | Progression / auth session |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | After a level change, a profile could keep the old cached level for up to the cache TTL with no diagnostic anywhere |
| Reproduction | Force `levelSystemService.invalidate()` to reject during an auth/profile refresh; the UI keeps the stale level and no log line is written. |
| Root cause | `AuthContext` chained `.catch(() => {})` onto the dynamic level-system invalidation, which `noSwallowedErrors.test.js` bans for exactly this reason. |
| Affected files | `src/context/AuthContext.jsx` |
| Data risk | None |
| Security risk | None |
| Repair | Route the failure through `logIgnored('AuthContext.jsx:722 level cache invalidation')` so it is recorded at debug level with its origin. |
| Regression test | `noSwallowedErrors.test.js` (3/3) |
| Verification | Suite green; lint 0 errors |
| Remaining risk | None identified |

---

## N690 — Settled payments produced no platform revenue record

| Field | Value |
| --- | --- |
| Feature | Economy / monetization / profitability |
| Severity | High |
| Status | Fixed, Tested |
| User impact | Operators could not answer "how much cash did the platform actually collect?" — coin purchases and subscription invoices moved money without a durable revenue row |
| Reproduction | Complete a Stripe coin purchase or a subscription invoice; inspect Firestore. No `platform_revenue` document exists. |
| Root cause | `purchaseCoins` and `stripeWebhook` recorded the coin ledger and the user's balance, but never a platform-level cash entry. |
| Affected files | `functions/monetization.js`, `firestore.rules` |
| Dependencies | Stripe `paymentIntent.id` / `invoice.id`, coin ledger, `admins/{uid}` |
| Data risk | None; the entry is append-only and written in the same transaction as the credit |
| Security risk | Admin-read-only, `write: if false`; no client can mint or alter revenue |
| Repair | `purchaseCoins` writes `platform_revenue/coin_{paymentIntentId}` with the package's real `priceUsdCents`, coins granted, uid and payment-intent id. `stripeWebhook#invoice.payment_succeeded` writes `platform_revenue/invoice_{invoiceId}` with `amount_paid`, currency, subscription and customer ids. Both use deterministic ids, so a webhook retry cannot double-count. |
| Regression test | `revenueLedgerGuard.test.js` (3/3) |
| Verification | Guard green; functions syntax check green; full suite green |
| Remaining risk | Revenue is gross only. Refunds/reversals and creator payouts are not netted in this ledger yet; see the economy blueprint. |

---

## N691 — The semantic-colour ratchet kept a stale baseline entry

| Field | Value |
| --- | --- |
| Feature | Design system / CI |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | No user-facing defect; the guard failed CI on a file that had already been migrated |
| Reproduction | `semanticColorRatchetGuard.test.js` after `PostCard.jsx` stopped using raw semantic hexes. |
| Root cause | `scripts/semanticHexBaseline.json` still listed `src/screens/PostCard.jsx` with a count of 1. |
| Affected files | `scripts/semanticHexBaseline.json` |
| Data risk | None |
| Security risk | None |
| Repair | Removed the stale entry; the baseline only shrinks. |
| Regression test | `semanticColorRatchetGuard.test.js` (4/4) |
| Verification | Suite green |
| Remaining risk | None |

---

## N692 — A platform test suite mocked modules with the wrong export shape

| Field | Value |
| --- | --- |
| Feature | Test infrastructure |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | No user-facing defect; the suite failed at import time and hid any real regression in the platform-fixes area |
| Reproduction | `comprehensivePlatformFixes.test.js` under ESM. |
| Root cause | The `jest.unstable_mockModule('../services/firestoreService.js')` factory exposed only a default export, while the consumer imports the named `firestoreService` and `getFirestoreService`; the mock was therefore not the binding under test. |
| Affected files | `src/__tests__/comprehensivePlatformFixes.test.js` |
| Data risk | None |
| Security risk | None |
| Repair | The factory now exports `default`, the named singleton and `getFirestoreService()`, matching the real module surface. |
| Regression test | Same suite (16/16) |
| Verification | Suite green |
| Remaining risk | A future service export must be mirrored in its mock; `serviceSurfaceGuard` covers the production side |

---

## N693 — The progression test pinned an outdated level/balance call signature

| Field | Value |
| --- | --- |
| Feature | Test infrastructure / progression |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | No user-facing defect; a correct cache-honouring call was reported as a failure |
| Reproduction | `connectionsAndProgressionFixes.test.jsx` → ProgressScreen. |
| Root cause | The screen calls `getLevelInfo(uid)` and `getBalance(uid, { forceRefresh })`; the test still expected the older single-argument form for the balance. |
| Affected files | `src/__tests__/connectionsAndProgressionFixes.test.jsx` |
| Data risk | None |
| Security risk | None |
| Repair | Assertions now match the real call shapes, including the `{ forceRefresh: false }` cache-honouring option. |
| Regression test | Same suite (8/8) |
| Verification | Suite green |
| Remaining risk | None |

---

## N694 — The FCM guard inspected too short a slice

| Field | Value |
| --- | --- |
| Feature | Test infrastructure / push |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | No user-facing defect; the guard reported the permission gate as missing although it exists |
| Reproduction | `messagingSupportGuard.test.js` after the token helper grew a service-worker registration lookup. |
| Root cause | The test sliced 500 characters from `_getFreshPushToken`; the `messaging/permission-blocked` branch now sits past that offset. |
| Affected files | `src/__tests__/messagingSupportGuard.test.js` |
| Data risk | None |
| Security risk | None |
| Repair | Slice widened to the whole helper body (1200 characters). |
| Regression test | Same suite (6/6) |
| Verification | Suite green |
| Remaining risk | A future large helper should assert on the function body boundary rather than a fixed slice |

---

## N695 — The TTL guard pinned the pre-refactor inline filter

| Field | Value |
| --- | --- |
| Feature | Messaging / disappearing messages |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | No user-facing defect; the guard failed although expiry is now enforced on every read path through one helper |
| Reproduction | `reelsAndMessagesWiring.test.js` → N106. |
| Root cause | Expiry moved from `messagesService.getMessages` into `src/utils/messageExpiry.js`; the test still searched for the old `this._toMillis(m.ttlExpiresAt)` block. |
| Affected files | `src/__tests__/reelsAndMessagesWiring.test.js` |
| Data risk | None |
| Security risk | None |
| Repair | The guard now asserts that `messagesService` uses `filterLiveMessages` and that the helper implements the `expiresAt != null && expiresAt <= now` contract, so the single-source refactor is protected rather than the old copy. |
| Regression test | Same suite (22/22) |
| Verification | Suite green |
| Remaining risk | None |

---

## N696 — Revenue rows carried a 365-day Firestore TTL

| Field | Value |
| --- | --- |
| Feature | Economy / financial records |
| Severity | High |
| Status | Fixed, Tested |
| User impact | No immediate user-facing defect, but settled revenue would silently disappear after a year, breaking annual reporting, audits and reconciliation |
| Reproduction | Write a `platform_revenue` row through `purchaseCoins` or the subscription webhook and inspect the document: `expireAt` is one year ahead. A Firestore TTL policy on that field deletes the row. |
| Root cause | The revenue writer copied the `expireAt` convention used by transient idempotency/cache rows onto an accounting record. |
| Affected files | `functions/monetization.js` |
| Data risk | Permanent loss of financial history if a TTL policy is enabled on `platform_revenue` |
| Security risk | None |
| Repair | Removed `expireAt` from both revenue writers. Revenue rows are retained; transient ledgers keep their TTL. |
| Regression test | `revenueLedgerGuard.test.js` → "revenue records are retained, never expired by a Firestore TTL" |
| Verification | 4/4 guard tests green; functions syntax check green |
| Remaining risk | Confirm no TTL policy is configured for `platform_revenue` in the Firebase console before enabling TTL on any other collection |

---

## N697 — Timeout races leaked timers and could throw from a fallback

| Field | Value |
| --- | --- |
| Feature | Reliability / auth / feed / notifications / Firebase init |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | No direct visible failure, but every timed-out race retained its closure until the deadline and a throwing fallback raised an uncaught timer exception |
| Reproduction | Call a bare `Promise.race([work, new Promise(setTimeout)])` where `work` resolves first, then inspect active timers; pass a fallback function that throws. |
| Root cause | Each module re-implemented the timeout race without clearing its timer; the fallback was invoked outside a `try/catch`. |
| Affected files | `src/utils/raceWithTimeout.js` (new), `src/services/feedService.js`, `src/services/authService.js`, `src/services/notificationsService.js`, `src/firebase/firebase.js` |
| Data risk | None |
| Security risk | None |
| Repair | One helper clears the timer in `finally` and rejects if a fallback throws; all five call sites use it. |
| Regression test | `src/__tests__/feedTimeoutLifecycle.test.js` |
| Verification | 3/3 tests green |
| Remaining risk | None identified |

---

## N698 — An approval-required invite was reported as a completed join

| Field | Value |
| --- | --- |
| Feature | Messaging / group invites |
| Severity | High |
| Status | Fixed, Tested |
| User impact | Using an invite to a group that requires approval navigated into a conversation the user cannot read and showed "Joined the group" |
| Reproduction | Create a group with `settings.approvalRequired: true`, create an invite, open `/join/:inviteId` with a second account. |
| Root cause | The `joinGroupViaInvite` callable returns `pendingApproval`, but `messagesService.joinGroupViaInvite` rebuilt the result and dropped the flag. `JoinGroupScreen` therefore never took its pending branch. |
| Affected files | `src/services/messagesService.js`, `src/screens/JoinGroupScreen.jsx` |
| Data risk | No data loss; the server still wrote the pending request |
| Security risk | No authorization bypass (rules still deny the read); the UI misreported state |
| Repair | The service now returns `pendingApproval: res?.pendingApproval === true`, so the screen shows the pending state and does not navigate. |
| Regression test | `groupJoinLifecycleGuard.test.js` → N622b |
| Verification | 14/14 group-join guard tests green |
| Remaining risk | None identified |

---

## N699 — Comment pagination used the previous viewer's uid

| Field | Value |
| --- | --- |
| Feature | Comments / block filtering |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | After switching accounts without remounting the drawer, "load more" could pass the old uid as `viewerId`, so block/mute filtering and viewer state used the wrong account |
| Reproduction | Open a post's comments as account A, switch to account B, scroll to load more. |
| Root cause | `CommentsDrawer.handleLoadMore` read `currentUser?.uid` but omitted it from its `useCallback` dependency array. |
| Affected files | `src/screens/CommentsDrawer.jsx` |
| Data risk | None |
| Security risk | A blocked author's comments could be filtered with the wrong viewer scope |
| Repair | Added `currentUser?.uid` to the dependency array. |
| Regression test | `src/__tests__/staleClosureGuards.test.js` |
| Verification | Static guard green |
| Remaining risk | None identified |

---

## N700 — Batched post reactions were never hydrated

| Field | Value |
| --- | --- |
| Feature | Posts / reactions |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | A reaction supplied by the feed's batched viewer-state read could remain invisible because the card kept its local default |
| Reproduction | Open a feed page where the viewer had reacted to a post; `viewerState.reaction` is present but the card shows no reaction. |
| Root cause | `PostCard`'s viewer-state effect depended on `viewerState.hydrated`, `.liked` and `.saved`, but not `.reaction`. |
| Affected files | `src/screens/PostCard.jsx` |
| Data risk | None |
| Security risk | None |
| Repair | Added `viewerState?.reaction` to the effect dependencies. |
| Regression test | `src/__tests__/staleClosureGuards.test.js` |
| Verification | Static guard green |
| Remaining risk | None identified |

---

## N701 — Profile refresh skipped the Tagged section

| Field | Value |
| --- | --- |
| Feature | Profiles |
| Severity | Low |
| Status | Fixed, Tested |
| User impact | After opening the Tagged tab, pull-to-refresh did not reload tagged posts |
| Reproduction | Open own profile → Tagged → refresh. |
| Root cause | `handleRefresh` captured the initial `taggedState` and omitted it (and `loadTagged`) from its dependency array. |
| Affected files | `src/screens/Profile/ProfileMyScreen.jsx` |
| Data risk | None |
| Security risk | None |
| Repair | Added `loadTagged`, `taggedState.uid` and `taggedState.status` to the dependencies. |
| Regression test | `src/__tests__/staleClosureGuards.test.js` |
| Verification | Static guard green |
| Remaining risk | None identified |

---

## N702 — The warm public-profile cache stripped only four private fields

| Field | Value |
| --- | --- |
| Feature | Profiles / local cache privacy |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | None observed while callers pass a projected profile, but a future caller could persist a wallet balance or Stripe id into viewer-readable localStorage |
| Reproduction | Call `writeWarmPublicProfile` with a raw user document containing `coinBalance`, `lockedCoins`, `earnings` or `stripeCustomerId`; the values survived. |
| Root cause | The cache sanitised only `email`, `phoneNumber`, `phone` and `coins`. |
| Affected files | `src/utils/localContentCache.js` |
| Data risk | Cross-account PII/financial exposure through a shared browser profile |
| Security risk | Financial and contact data in plaintext localStorage |
| Repair | Strips every private contact, economic and Stripe field before writing. |
| Regression test | `instantBootAndWarmCache.test.js` → public-profile warm entries strip private fields |
| Verification | 9/9 warm-cache tests green |
| Remaining risk | None identified |

---

## N703 — A slow channel-history request overwrote the newly selected channel

| Field | Value |
| --- | --- |
| Feature | Communities / channels |
| Severity | Medium |
| Status | Fixed, Tested |
| User impact | Switching channels quickly could show the previous channel's messages under the new channel header |
| Reproduction | Open channel A, immediately switch to channel B while A's history is still loading. |
| Root cause | `CommunityChannels.loadMessages` applied every resolved page regardless of which channel was current. |
| Affected files | `src/components/Community/CommunityChannels.jsx` |
| Data risk | None |
| Security risk | None (both channels are member-visible) |
| Repair | A request sequence invalidates stale responses and only the current request clears loading flags. |
| Regression test | `src/__tests__/staleClosureGuards.test.js` |
| Verification | Static guard green |
| Remaining risk | None identified |

---

## N704 — Production dependency advisories (partially repaired)

| Field | Value |
| --- | --- |
| Feature | Supply chain / build |
| Severity | High |
| Status | Partially fixed; remaining upgrades blocked on major versions |
| User impact | No direct functional symptom; vulnerable transitive code ships in the browser bundle or server dependencies |
| Reproduction | `npm audit --omit=dev` before the repair: 1 critical, 7 high, 1 moderate. |
| Root cause | Outdated direct/transitive packages: `dompurify` 3.5.0, `react-router-dom` 6.30.6, `firebase` 12.19.0 (`@grpc/grpc-js` 1.9.16), `cross-spawn` 7.0.6 via `@google/genai`, `websocket-driver` 0.8.0. |
| Affected files | `package.json`, `package-lock.json` |
| Data risk | None |
| Security risk | Open redirect (React Router), HTML sanitizer bypass (DOMPurify), gRPC certificate validation, Windows command injection (cross-spawn), websocket memory exhaustion |
| Repair | DOMPurify raised to 3.5.1; npm `overrides` pin `@grpc/grpc-js` to 1.14.7 (the version Firebase Admin already resolves) and `websocket-driver` to 0.8.3; `npm install` also resynchronised the lockfile (N671). `npm audit --omit=dev` after the repair: 0 critical for gRPC/websocket, 1 high + 1 moderate for React Router, 1 critical for cross-spawn. |
| Regression test | `npm ci --dry-run`; full suite; production build |
| Verification | `npm ci --dry-run` passes; build and tests pass |
| Remaining risk | React Router 7 is semver-major and cross-spawn 8 is ESM-only (`node >=22.13`) while `@modelcontextprotocol/sdk` consumes it as CJS; both need a dedicated compatibility batch. Firebase 13 is not required to clear the gRPC advisory after the override. |

---

## Batch 6 — comments, live, stories, alerts, menu, search (N705–N720)

| ID | Feature | Severity | Status | User impact | Root cause | Repair | Regression test | Verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| N705 | Comments / privacy | High | Fixed, static guard green | Comments on a private/followers-only post were readable by any signed-in user | `comments` read was `isSignedIn()` only | parent-post visibility helper in rules | `readScopePrivacyRules` | rules compile + guard |
| N706 | Live / privacy | High | Fixed | Live chat on a private stream was readable by any signed-in user | same signed-in-only read | `liveStreamVisible()` gate | rules compile | guard |
| N707 | Live / UX | Medium | Fixed | `live_started` taps did not open the stream; no comment deletion | no query-param handling / service method | deep link + `deleteLiveComment` | build + lint | automated only |
| N708 | Live / alerts | High | Fixed | Followers never learned a stream started; abandoned streams stayed live forever | no fan-out or sweep | trigger + pubsub sweep + index | functions syntax | needs deploy |
| N709 | Stories / data | High | Fixed | Vibe feed query failed with a missing composite index | no `(userId,isDeleted,expiresAt,createdAt)` index | index added | index coverage | needs deploy |
| N710 | Stories / data | Medium | Fixed | Deleted/expired Vibes left dead feed rows | fan-out rows were never removed | bounded cleanup | `integrationWiring` | automated |
| N711 | Social graph / caches | Medium | Fixed | A block/mute left the author's Vibes/search results cached | only the post feed was invalidated | invalidate story + search caches | lifecycle guard | automated |
| N712 | Alerts / safety | High | Fixed | A blocked sender's push still reached the phone | push gate skipped block check | `isBlockedPair` in `enqueuePush` | functions syntax | automated |
| N713 | Alerts / security | High | Fixed | Any client could forge call/creator/royal notices | trusted types were in the client allowlist | removed from allowlist | `runtimeFixesEndToEnd` | automated |
| N714 | Economy / alerts | Medium | Fixed | Coin recipient got a push but no inbox record | no `writeNotification` call | durable notice + destination | functions syntax | automated |
| N715 | Alerts / navigation | High | Fixed | Request notifications opened a profile with no approve action | router ignored request queue | queue deep link | build | automated |
| N716 | Alerts / navigation | Medium | Fixed | Video notification tapped to a 404 | notification id used as video id | real id or `/sparks` | build | automated |
| N717 | Search | High | Fixed | Page 2 repeated page 1; muted authors appeared; private Sparks indexed | offset/cursor/mute/index gaps | offset + cursor token + hidden set + privacy gate | `searchBlockFiltering` | index rebuild required |
| N718 | Creator economy / analytics | High | Fixed | Level-1 accounts saw creator payouts; analytics exposed to any viewer | level >= 1 client gate; no server gate; no author check | canonical standing, server gate, author-only analytics, spendable balance | `creatorEconomyAndPayouts`, `googleAuthProfileUiFixes` | automated |
| N719 | Menu / routing | Medium | Fixed | `/offline` was reachable signed out | route omitted `ProtectedRoute` | wrapped | build | automated |
| N720 | Search / UX | Low | Fixed | Failed search looked like "no results" | no error state | `searchError` + retry | build | automated |

---

## Batch 9 — revenue integrity, admin authority, notifications (N721–N736)

| ID | Feature | Severity | Status | User impact | Root cause | Repair | Regression test | Verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| N721 | Monetization / subscriptions | Critical | Fixed, automated tests pass | A proration or unpaid renewal invoice minted a full month of withdrawable coins | every `invoice.paid` granted `coinsPerMonth`; no `invoice.payment_failed` handler | grant only on `subscription_cycle`/`manual` **and** a paid invoice; payment failure → `past_due`; subscription updates persist cancellation | `platformReliabilityHardening` | static + unit |
| N722 | Monetization / withdrawals | Critical | Fixed, automated tests pass | The 24h withdrawal cooldown never applied | cooldown read `users/{uid}.lockedCoins`, which N324 removed; the field is now on `users_private` | read `privateData.lastWithdrawalCompletedAt` | `platformReliabilityHardening` | static |
| N723 | Monetization / withdrawals | High | Fixed, automated tests pass | Manual review could never trigger | `requiresReview` was `amount > MAX_WITHDRAWAL_COINS`, but the amount is capped at that maximum | `amount >= MANUAL_REVIEW_THRESHOLD` | `platformReliabilityHardening` | static |
| N724 | Monetization / gifts | High | Fixed, automated tests pass | Gift commission was charged but never recorded as revenue or creator earnings | commission was only a coin-ledger entry; `sendGift`/`sendMessageGift`/`sendLiveGift` wrote no `platform_revenue`/`creator_earnings_ledger` | commission doc + creator-earnings doc inside each gift transaction | `platformReliabilityHardening`, `revenueLedgerGuard` | static |
| N725 | Monetization / ads | High | Fixed, automated tests pass | A 30s rewarded ad paid ~$0.25, far above ad revenue | `AD_REWARD_COINS` was 50 at 200 coins/$1 | reward set to 1 coin ($0.005) and capped at 10/day | `platformReliabilityHardening` | static |
| N726 | Admin / moderation | Critical | Fixed, automated tests pass | “Remove” marked the report resolved while the post/video/comment/story stayed live and the audit claimed a takedown | `resolveUserReport` only updated the report; report type was also overwritable from report data | `CONTENT_TARGETS` map, real `isDeleted`/`moderationStatus` write, `content_removed` audit, refuse non-content reports | `platformReliabilityHardening` | static |
| N727 | Admin / content screen | High | Fixed, build passes | Remove/Hide buttons called actions the server does not accept; dates rendered `Invalid Date` | screen sent `hide`/`delete`; formatted a Firestore Timestamp with `new Date(value)` | send `remove`/`restore`, toggle by `isDeleted`, timestamp formatter | `platformReliabilityHardening` | static |
| N728 | Admin / user directory | High | Fixed, automated tests pass | Accounts after the first 100 were unreachable | `listUsers` hard `limit(100)` and the screen had no cursor | bounded cursor pagination + Load more | `platformReliabilityHardening` | static |
| N729 | Admin / dashboard | Medium | Fixed, automated tests pass | Pending KPI counted 3 of 12 report queues | three client counts | `adminReportSummary` server callable counts every `REPORT_COLLECTIONS` entry | `platformReliabilityHardening` | static |
| N730 | Admin / support tickets | High | Fixed, rules compile | An admin client write bypassed the audit trail | rule allowed direct admin update/delete | server-only (`allow update, delete: if false`) | `firestoreRulesCompile` | static |
| N731 | Admin / authorization | High | Fixed, automated tests pass | A revoked admin with a warm cache kept the console when the server check failed | failure branch only cleared when cache was null | never authorize from cache; fail closed on every check failure | `platformReliabilityHardening` | static |
| N732 | Admin / navigation | Low | Fixed, build passes | `/admin/access` had no nav entry | tab list omitted it | Access tab added | build | automated |
| N733 | Admin / authorization | High | Fixed, automated tests pass | A stale custom claim could outlive a revoked `admins/{uid}` grant | `checkIsAdmin` trusted `token.admin` before the doc | doc is the only authority; claim path removed | `platformReliabilityHardening` | static |
| N734 | Notifications / routing | Medium | Fixed, automated tests pass | A tip notification without `actionUrl` marked read and navigated nowhere | no `tip`/`tip_received` branch | route to the post, Spark or wallet fallback | `platformReliabilityHardening` | static |
| N735 | Admin / content list | Low | Fixed, automated tests pass | Content bylines showed raw uids | no author hydration | batched `getAll(users)` hydration | static | automated |
| N736 | Admin / moderation | Medium | Fixed, automated tests pass | A report document could overwrite `id`/`type`/`status` via spread order | `{ id, type, status, ...doc }` | spread first, canonical fields last | `platformReliabilityHardening` | static |
| N737 | Editors / video project | High | Fixed, automated tests pass | A saved project reloaded with dead `blob:` clip URLs, so playback failed after any reload | project snapshots serialized session-scoped URLs into localStorage | clip bytes stored in IndexedDB, `idb://` handle persisted, hydrated on load, dropped projects clean their media | `platformReliabilityHardening`, `videoEditorWiring` | static |
| N738 | Comments / rules | High | Fixed, emulator guard green | Legacy Spark/Vibe comments stored only `videoId`/`storyId`, so the read rule inferred a post target and denied every viewer but the author | `commentParentReadable` defaulted `targetType` to post and only read `postId`/`targetId` | infer video/story targets from legacy id fields without overriding an explicit post target | `platformReliabilityHardening`, `firestoreRulesCompile`, `platformSystemsJourneys` | emulator |
| N739 | Messaging / pagination | High | Fixed, automated tests pass | A page whose messages were locally cleared stopped history paging early | `effectiveHasMore` replaced the raw page flag with a post-filter comparison | `hasMore: fetched.hasMore` | `lifecycleIntegrityGuards` | static |
| N740 | Feed / ranking | Medium | Fixed, automated tests pass | An unscored or genuinely zero-scored post lost its real 0 and was treated as absent | `personalizationScore > 0 ? score : undefined` | `data.personalizationScore ?? 0` | `platformReliabilityBatch` | static |
| N741 | Stories / Vibes | Medium | Fixed, automated tests pass | Active public Vibes beyond the newest 60 were hidden when older rows had expired | fallback fetched recent rows then filtered expiry client-side | bounded `expiresAt > now` query using the existing composite index | `platformReliabilityBatch`, `firestoreIndexCoverage` | static |
| N742 | Stories / sponsored pool | High | Fixed, index added | Sponsored stories silently returned an empty pool | four equality filters had no composite index | `stories(visibility,isDeleted,isSponsored,moderationStatus)` index | `firestoreQueryIndexMap`, `firestoreIndexCoverage` | static |
| N743 | Posts / counters | Medium | Fixed, automated tests pass | The profile likes total could render a partially overlaid post | `getUserTotalPostLikes` overlaid only `likes` | full sharded field set in the batched overlay | `postCounterSourceGuard` | static |
| N744 | Errors / observability | Medium | Fixed, automated tests pass | Four new failures were swallowed without a diagnostic | empty `.catch(() => {})` in MenuScreen, messagesService and CountersManager | `logIgnored(...)` at each site | `noSwallowedErrors` | static |
| N745 | Functions / logging | Low | Fixed, automated tests pass | Call and poll failures bypassed the structured Functions logger | `console.error` in `calls.js` and `polls.js` | shared `logger.error` | `functionsLoggingGuard` | static |
| N746 | Images / performance | Low | Fixed, automated tests pass | Filter previews decoded eagerly and shifted layout | raw `<img>` in `FilterTool` | `LazyImage` primitive | `imageLoadingGuard` | static |
| N747 | Design system | Low | Fixed, automated tests pass | Menu/Poll surfaces re-declared palette values, so a token change would miss them | 15 raw semantic hexes + 2 brand-violet rgba literals | semantic tokens + `brandRgba`; stale baseline removed | `semanticColorRatchetGuard`, `brandVioletRgbaRatchetGuard` | static |
| N748 | Config / docs | Low | Fixed, automated tests pass | The coin AdSense slot was read but not documented for deployers | missing `.env.example` entry | added `VITE_ADSENSE_SLOT_COINS` | `envTemplateCoverage` | static |
| N749 | Test contracts | Low | Fixed, automated tests pass | 15 guard suites failed on pre-refactor string shapes rather than behavior | assertions pinned exact old expressions after safe rewrites | guards assert the equivalent behavior (quotes, extra fallback, delegated call, wider slice) | full Jest | static |

### Batch 10 verification

- Latest `main` baseline pulled: `779bd3c3` (28 commits after the previous audit branch).
- The new main failed **21 suites / 25 tests** before repair; all now pass.
- Full Jest: **298/298 suites, 3055 passed, 5 skipped, 3060 total**.
- `npm run lint` 0 errors / 0 warnings; `npm run build` exit 0.
- Functional regressions N739–N743 were code fixes; N744–N748 were code/config hygiene; N749 was test drift only.
- No production deploy, migration or data change was performed.
| N750 | Messaging / UI resilience | High | Fixed, automated tests pass | Opening conversation settings (or forwarding) crashed with `((intermediate value) || []).map is not a function` when `participantDetails` was a keyed object | service hydration writes an object map, while several screens assumed an array | shared `asArray()` normaliser used by conversation settings and chat forwarding | `collectionShape`, full Jest | static/unit |
| N751 | Privacy / account isolation | High | Fixed, automated tests pass | Persisted search history, watch history and watch-later state survived logout/account switch | `arvdoul-search-store` and `arvdoul-video-store` had no session-clearing action and AuthContext cleared only profile/analytics/messaging | `clearSession()` on both stores, invoked from sign-out and account-switch paths | `accountStoreIsolation` | static/unit |
| N752 | Accessibility / bottom nav | Low | Fixed, automated tests pass | Badge text was exposed twice and the active destination label omitted unread context | badge had its own `aria-label` inside a button with a static label | badge is `aria-hidden`; button label includes the unread count | `iconButtonA11yGuard`, `a11yInteractiveGuard` | static |
| N753 | Performance / glass materials | Medium | Fixed, automated tests pass | Lite-mode and reduced-motion devices still ran glass hover/tap motion | `GlassCard`/`GlassButton` ignored `deviceCapabilities` | `useAdaptiveMaterial` + motion gating and `data-material-tier` | `adaptiveMaterial`, `hookContract` | static/unit |
| N754 | Visual system / glow | High | Fixed, automated tests pass | Colored halos and neon shadows across shell, glass, profile, video and auth surfaces | `shadow-arvdoul-glow`, branded `0 0` shadows, colored drop-shadow halos | Removed glow utilities/tokens and replaced explicit halos with neutral depth; added `zeroGlowGuard` | `zeroGlowGuard` | static |
| N755 | Design tokens / material | Medium | Fixed, automated tests pass | No central liquid-material token group; brand canvas emitted a radial glow | `tokens.js`/`tokens.css` lacked material tier; `brandCanvasBackground` used brand radial | Added `material` group and neutral canvas gradient; bumped tokens to 1.3.0 | `designTokens`, `designTokenDriftGuard` | static |

### Audited with no new confirmed defect

- **Stories/Vibes**: expiry cleanup, per-viewer `viewers/{uid}` claim, view shard transaction, fan-out hidden-author filter and pull-model merge were already correct. The dead client `cleanupExpiredStories` copy is superseded by the scheduled `functions/stories.js` job.
- **Editors**: ImageEditor exports real blobs (`canvas.toBlob`) and VideoEditor persists project state; local `blob:` media remains session-scoped by design and is documented as such, not presented as durable.
