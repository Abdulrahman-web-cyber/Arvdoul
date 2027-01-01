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
| Status | Fixed, Tested |
| Root cause | When `publishVibe` is unavailable, the client writes `stories/{id}` directly. `fanout_tasks` is server-write-only, so no follower feed entry is created. |
| Impact | A callable outage (or a client forced onto the direct path) published a story visible only from the author's profile, absent from every follower feed. |
| Affected files | `functions/storyFanout.js`, `functions/stories.js` |
| Repair | A `stories/{storyId}` create trigger ensures one `fanout_tasks/story_{storyId}` task for every published public story. It runs in a transaction and leaves the callable's existing task untouched, so `publishVibe` is still the normal writer and the direct fallback is now covered. Private and removed stories do not fan out. |
| Regression test | `src/__tests__/storyFanoutFallbackGuard.test.js` |
| Verification | 3 behavioural tests + full suite |
| Remaining risk | The trigger adds one server read per published story; a task the callable wrote a moment earlier is detected and skipped |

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

### Audited with no new confirmed defect

- **Stories/Vibes**: expiry cleanup, per-viewer `viewers/{uid}` claim, view shard transaction, fan-out hidden-author filter and pull-model merge were already correct. The dead client `cleanupExpiredStories` copy is superseded by the scheduled `functions/stories.js` job.
- **Editors**: ImageEditor exports real blobs (`canvas.toBlob`) and VideoEditor persists project state; local `blob:` media remains session-scoped by design and is documented as such, not presented as durable.

---

## Batch 11 — comprehensive platform audit phase 1 (N960–N1015)

Full evidence, scope and deployment unknowns: `docs/audits/PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md`.

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N960 | Payments / ledger | Critical | Fixed | PPV, marketplace and boost returned 500 | invalid ledger `entry_type` values | use allowed `coin_spend` / `marketplace_purchase` | `platformAuditPhase1` |
| N961 | Payments / idempotency | High | Fixed | coin-purchase replay cache never worked | `provider = stripe_rpc` rejected by schema | use `stripe` | `platformAuditPhase1` |
| N962 | Ads / analytics | Critical | Fixed | internal ad impressions were never recorded | selected non-existent `moderation_status` | select real columns | `platformAuditPhase1` |
| N963 | Payments / webhook | Critical | Fixed | arbitrary `metadata.coins` could be credited | no package/amount validation | known package + USD + exact price | `platformAuditPhase1` |
| N964 | Ads / refunds | High | Fixed | repeat disputes could mint ad balance | refunded spend stayed spendable | decrement `total_spent_minor` | `platformAuditPhase1` |
| N965 | Monetization / boost | High | Fixed | replayed idempotency key gave a free boost | value gated on `ledgerId` | gate on `applied` | `platformAuditPhase1` |
| N966 | Creator tax | High | Fixed | creator could self-certify tax status | client value trusted | accept declaration only | `platformAuditPhase1` |
| N967 | Ads / accounts | High | Fixed | funded ad accounts were auto-verified; suspended accounts could fund | function inserted `verified` and ignored status | insert `unverified`, reject non-active | `platformAuditPhase1` |
| N968 | Ads / review | High | Fixed | unreviewed creative could be activated after edit | status fallback bypassed review | require `reviewStatus === approved` | `platformAuditPhase1` |
| N969 | Creator economy | Critical | Fixed | creator cash can exceed purchase funding | coin face value used | credit allocation-backed `ledger.valueMinor` | `financialAndScaleHardening` |
| N970 | Creator economy | Critical | Partly fixed | same purchased lot can be spent twice | gateway spend did not consume allocations | gateway decrements mirrored Firestore allocations; legacy→SQL direction still open | `financialAndScaleHardening` |
| N971 | Payments / disputes | Critical | Fixed | gateway chargebacks could not claw back coins/cash | no payment order or provider id | gateway writes `payment_orders` and reverses by payment id | `financialIntegrityHardening` |
| N972 | Payments / disputes | High | Fixed | gateway refunds/disputes had no clawback | webhook lacked reversal handling | `charge.refunded` / disputes call reversal RPC | `financialIntegrityHardening` |
| N973 | Payments / disputes | High | Fixed | Firestore reversal skipped every uid-scoped action | dispute has no customer/metadata | resolve uid from payment order/allocation by PI | `financialIntegrityHardening` |
| N974 | Payments / idempotency | High | Fixed | second deposit could abort on PI unique index | two unique keys, one conflict target | pre-check + `unique_violation` returns applied=false | `financialAndScaleHardening` |
| N975 | Payments / rate limit | High | Fixed | money throttle disappeared on RPC error | helper failed open | fail closed by default | `financialAndScaleHardening` |
| N976 | Ads / billing | High | Fixed | concurrent delivery could under-bill or desync ledger/revenue | absolute read-modify-write | atomic `arvdoul_charge_ad_delivery` (balance, event, ledger, revenue) | `financialAndScaleHardening` |
| N977 | Revenue accounting | Medium | Fixed | coin sales absent from revenue totals | no revenue entry | `coin_sale` row written with real economics | `financialIntegrityHardening` |
| N978 | Subscriptions | Medium | Fixed | credit-covered renewal could stay inactive | status patch inside amount branch | patch status outside grant branch | `financialIntegrityHardening` |
| N979 | Revenue accounting | Medium | Fixed | proration cash was not booked | revenue write inside grantable block | book every paid invoice outside grant branch | `financialIntegrityHardening` |
| N980 | Subscriptions | Medium | Fixed | first month could repeat on retry | client-derived key | server-derived `sub_first_` key | `financialIntegrityHardening` |
| N981 | Payouts | Medium | Fixed | gateway creator earnings could stay pending forever | no Supabase release job | `creatorEarningsRelease` promoted in outbox worker | `financialAndScaleHardening` |
| N982 | Payouts | Medium | Fixed | two payout rails | payouts vs transfers | both use `stripe.transfers.create` | `functionsContract` |
| N983 | Payouts | Medium | Fixed | same coins had different cash value | two redemption rates | one allocation-backed economics helper | `financialIntegrityHardening` |
| N984 | Reconciliation | Medium | Fixed | reconciliation saw one backend only | gateway skipped legacy totals | project every applied ledger move to Firestore totals | `financialIntegrityHardening` |
| N985 | Privacy / rules | Critical | Fixed | profile bio/creator limits could be bypassed | user subcollection catch-all OR'd over specific rule | exclude `profile_info` | `firestoreRulesCompile` emulator |
| N986 | Comments / rules | High | Fixed | any user could mint comment reaction totals | unbounded `reactionCounts` update | delta-bound + array caps | `firestoreRulesCompile` emulator |
| N987 | Account deletion | Critical | Fixed | deleted user could sign in and recreate profile | auth deletion was opt-in | delete auth by default; honest pending status | `accountDeletionTruthGuard` |
| N988 | Account deletion | High | Fixed | deleted account media remained | no purge/queue call | storage page + Supabase media queue | `accountDeletionTruthGuard` |
| N989 | Stories / rules | High | Fixed | story list exposed non-public Vibes | list rule weaker than get | list applies active/privacy/block checks | `runtimeFixesEndToEnd` |
| N990 | Notifications | High | Fixed | forged mention notifications delivered | source not verified | verify stored message and mentions | `runtimeFixesEndToEnd` |
| N991 | App Check | High | Partial (Batch 23) | bot/abuse control stays inert without attestation | no site key shipped; callable coverage was partial | all 239 top-level callables now pass `callableOptions()`, so `ENFORCE_APP_CHECK=true` gates every endpoint. Shipping `VITE_FIREBASE_APPCHECK_SITE_KEY` and setting `ENFORCE_APP_CHECK=true` on the deployment remain external steps. | `appCheckCallableCoverageGuard` |
| N992 | Link preview | High | Fixed | DNS rebinding could reach internal IPs | validate-then-refetch | pin validated DNS address across redirects | `callableAuthGate` |
| N993 | Storage | Medium | Fixed | temp uploads persisted | no sweeper | `purgeTempStorage` every six hours | `retentionSweep` |
| N994 | RTDB / typing | Medium | Unresolved | removed member can read/inject typing | auth-only rule | participant check | none yet |
| N995 | Messaging / dedupe | Medium | Fixed | dedupe row could be overwritten | update checked new sender only | stored sender + owner-scoped read | `messageDedupeGuard` |
| N996 | Functions / secrets | Medium | Fixed | secret compare was not constant-time | `!==` | constant-time helpers; no service-role fallback | `securityServices` |
| N997 | Performance / feed | Critical | Fixed (Batch 22) | author badges no longer pay for follower counter shards | counts were hydrated though no badge rendered them | `useAuthorStanding` keeps `withCounts:false`; the inbox and chat hydration paths are pinned to the same shape by `performanceAndCachingFixes`. | `performanceAndCachingFixes` |
| N998 | Performance / feed | Critical | Partly fixed | cold feed issues many point reads | 10 shards × 7 fields per post | overlay only the served page; shard batching remains | `financialAndScaleHardening` |
| N999 | Performance / inbox | High | Partial (Batch 22) | repeated inbox snapshots re-read every conversation's unread shards | the unread map was rebuilt from Firestore on every snapshot | `_fetchUnreadCounts` now caches `uid:conversationId` for 15s keyed by the conversation's real `lastActivity`; typing/read-state changes invalidate the entry, and `clearCache` drops it. A cold inbox still reads the shards once; a server row-count projection remains the next step. | `inboxUnreadCache` |
| N1000 | Performance / Vibes | High | Fixed | multiple cold Vibes audience scans | cache key included page size | viewer-scoped warm public page + viewer-only peer cache | `financialAndScaleHardening` |
| N1001 | Performance / Vibes UI | High | Fixed | playback re-renders whole screen at ~60 fps | progress committed on every animation frame | 10 Hz progress throttle + completion commit | `platformAuditPhase1` |
| N1002 | Performance / PostCard | High | Fixed | lists outside Home did per-card reads | only Home/Detail render PostCard | Home passes batched viewer/follow state | `financialAndScaleHardening` |
| N1003 | Performance / feed | Medium | Fixed | counters overlaid on discarded candidates | overlay ran before ranking/diversity | overlay the final served page | `financialAndScaleHardening` |
| N1004 | Performance / chat | Medium | Fixed | constant reaction polling multiplied reads | per-message fallback | indexed collection-group query only | `performanceAndCachingFixes` |
| N1005 | Performance / profile | Medium | Fixed | cache hit re-resolved relationship per post | legacy author privacy missing | one edge per distinct author | `performanceAndCachingFixes` |
| N1006 | Reliability / retention | Medium | Fixed | retention sweeps never matched | writers omitted `expireAt` | stamp field | `retentionSweep` |
| N1007 | Reliability / cleanup | Medium | Fixed | rate-limit shards orphaned forever | parent-only delete | delete shards with parent | `retentionSweep` |
| N1008 | Build / performance | High | Fixed (Batch 22) | ineffective dynamic imports and large vendors | mixed static/dynamic imports | every ineffective dynamic import is now static (including `featureFlagService` in `AppBootstrap`), the build reports no `INEFFECTIVE_DYNAMIC_IMPORT` warning, and vendor chunks stay behind the N1071 budget. | `lazyChunkAndNotificationPagingGuard`, `bundleBudgetGuard` |
| N1009 | Payments / architecture | High | Fixed | possible double credit across webhooks | two receivers/stores | gateway marker + legacy skip | `financialIntegrityHardening` |
| N1010 | Payments / provider | High | Verify-on-provider | renewals may stop silently | payload shape depends on endpoint API version | check Stripe dashboard | none yet |
| N1011 | Ads / billing | High | Fixed | ad spend and prepaid balance diverge | rewarded `watchAd` incremented campaign spend from client watch duration without debiting the prepaid account | `recordAdDeliveryEvent` is the only billing writer; `watchAd` logs the view only | `financialAndScaleHardening` |
| N1012 | Server / rate limit | Medium | Fixed | in-memory rate windows grow | per-process maps | prune + evict to 5,000 cap | `platformAuditPhase1` |
| N1013 | Supabase / rate limit | Medium | Fixed | throttling disappeared on DB fault | fail-open helper | fail closed by default | `financialAndScaleHardening` |
| N1014 | Reliability / push | Medium | Unresolved | queue retention needs live observation | new expire field not yet deployed | observe after deploy | `retentionSweep` |
| N1015 | Coverage | Low | Partly fixed | money/messaging code thinly covered | low test depth | added finance/scale guards plus `walletOverviewHonesty` (unknown-vs-zero balance, hold arithmetic, purchased allocations, ledger bound) and the unread-cache/private-key reset test; deeper live/call/edge integration remains. | `financialAndScaleHardening`, `walletOverviewHonesty`, `inboxUnreadCache` |
| N1016 | Creator economy / ledger | High | Fixed | gateway webhook replay reset `remainingCoins` | allocation seeded on every replay | seed only when ledger reports `applied` | `financialIntegrityHardening` |
| N1017 | Payouts | High | Fixed | Supabase pending earnings had no release path | depended on Firebase scheduler | `creatorEarningsRelease` runs in outbox worker | `financialAndScaleHardening` |
| N1018 | Account deletion | High | Fixed | sent messages survived account deletion | sender messages not swept | page `collectionGroup('messages')` by sender + media queue | `accountDeletionTruthGuard` |
| N1019 | Account deletion | Medium | Fixed | participant-scoped chat media was never queued | collector ignored message path | deletion collector extracts message media paths | `accountDeletionTruthGuard` |
| N1020 | Performance / profiles | Medium | Fixed | profile hydration paid follower shard reads | counts defaulted on | counts opt-in for people lists | `platformAuditPhase1` |
| N1021 | Performance / Vibes UI | Medium | Fixed | story screen re-rendered at frame rate | progress in React state | 10 Hz throttled progress | `platformAuditPhase1` |
| N1022 | Performance / chat | Medium | Fixed | reaction fallback multiplied polling reads | per-message fallback | indexed collection-group query only | `performanceAndCachingFixes` |
| N1023 | Performance / profiles | Medium | Fixed | cached post visibility resolved a relationship per post | no per-author memo | one edge per distinct author | `performanceAndCachingFixes` |
| N1024 | Ads / billing | Medium | Fixed | billing still mixes watch duration and prepaid balance | prepay/postpay undefined | rewarded views no longer bill; delivery bills atomically from prepaid balance | `financialAndScaleHardening` |
| N1025 | Server / rate limit | Medium | Fixed | AI rate windows grew unbounded | per-process map | current-key prune + eviction to cap | `platformAuditPhase1` |
| N1026 | Storage | Medium | Fixed | temp uploads had no sweeper | retention claim without code | `purgeTempStorage` every six hours | `retentionSweep` |
| N1027 | Payments / architecture | High | Fixed | legacy receiver could credit gateway purchases | no gateway marker check | skip `supabase_*` intents | `financialIntegrityHardening` |
| N1028 | QR scanner / lifecycle | High | Fixed | closing the scanner could leave the camera on or resurrect the scan loop | late `getUserMedia`/`detect` awaits were not invalidated | request/scan generations + timer cleanup | `qrAndRuntimeReliability` |
| N1029 | Ads / disputes | High | Fixed | a concurrent delivery charge could be lost when an admin approved a refund | refund read the balance and wrote an absolute total | atomic `arvdoul_resolve_ad_dispute` RPC (claim, refund ledger, balance, total spend) | `financialAndScaleHardening` |
| N1030 | Monetization / boost | High | Fixed | a debit followed by a failed Firestore write left a paid boost missing, and every retry skipped the write | projection gated on `ledger.applied` | project whenever the ledger id exists, guarded by `boost_effects/{key}` marker | `financialAndScaleHardening` |
| N1031 | Ads / campaign budget | Medium | Fixed | a valid daily budget was rejected once lifetime spend exceeded one day | daily figure compared to lifetime spend | compare the projected lifetime total | `financialAndScaleHardening` |
| N1032 | Payments / subscriptions | Critical | Fixed | subscription coins survived a refund or chargeback | grant order keyed by invoice, reversal looked up by PaymentIntent/event id | resolve the charge invoice id and reverse the invoice-keyed order | `financialAndScaleHardening` |
| N1033 | Ads / payments | Critical | Fixed | an advertiser could charge back an ad deposit and keep the remaining balance | deposits live only in `ad_billing_ledger`, so coin reversal found no order and ignored it | `arvdoul_reverse_ad_deposit` claws remaining balance, restricts on shortfall, records every reversal in `ad_deposit_reversals` | `financialAndScaleHardening` |
| N1034 | Ads / disputes | High | Fixed | a won ad-deposit chargeback left the balance deducted and the account restricted | only the coin reversal was restored | `arvdoul_restore_ad_deposit_reversal` restores clawed balance and reactivates when no dispute remains | `financialAndScaleHardening` |
| N1035 | Payments / webhooks | High | Fixed | subscription/ad disputes could skip restoration because the event has no resolvable uid | uid lookup only knew PaymentIntent-keyed coin orders | resolve invoice-keyed orders and ad-deposit owners before the handler | `financialAndScaleHardening` |
| N1036 | Finance / reporting | Medium | Fixed | subscription invoices were counted twice in gross revenue | the coin-grant entry repeated the invoice gross | subscription grants carry no cash on the liability entry | `financialAndScaleHardening` |
| N1037 | Ads / billing | High | Fixed | one viewer could bill an impression every minute and a click every minute, ignoring the advertised daily cap | minute-bucketed key and no `dailyFrequencyCap` enforcement | enforce cap server-side, one billable click per viewer/campaign/day | `financialAndScaleHardening` |
| N1038 | Ads / billing | High | Fixed | a daily-budget campaign could spend its whole lifetime budget in one day | `budget_daily_minor` was stored but never read | charge transaction caps spend at the UTC-day total | `financialAndScaleHardening` |
| N1039 | Ads / targeting | Medium | Fixed | the campaign builder collected locations, age range, interests and languages that the delivery path never reads | `handleGetEligibleFeedAds` applies only placement and search keywords | removed the unused location/interest/age controls; search keywords remain | `financialAndScaleHardening` |
| N1040 | Ads / billing UI | Medium | Fixed | deposited/refunded totals were summed over a 50-100 row page and presented as lifetime totals | bounded invoice page summed in JS | account aggregates maintained by the reversal RPC | `financialAndScaleHardening` |
| N1041 | Payments / subscriptions | High | Fixed | a retried subscription creation that found the Stripe subscription already active returned success without granting the first month | retry reconciliation skipped the credit | grant idempotently under the invoice key before returning | `financialAndScaleHardening` |
| N1042 | Privacy / gifts | High | Fixed | Spark tips bypassed `privacy.whoCanSendGifts` | `handleSendSparkTip` checked blocks but not the recipient policy, and the helper was local to another module | shared `giftPolicyServer.ts`, called by every gift/tip path | `financialAndScaleHardening`, `financialIntegrityHardening` |
| N1043 | Payments / refunds | High | Fixed | subscription refunds with a refunds array still looked up the PaymentIntent, so the invoice-keyed order was missed | refund rows preferred `refund.payment_intent` over the charge invoice | prefer the invoice whenever the charge has one | `financialAndScaleHardening` |
| N1044 | Finance / reporting | Medium | Fixed | refunds and chargebacks reduced wallets but not reported revenue | `platform_revenue_entries` had no reversal entry and totals summed gross blindly | webhook writes `revenue_refund_*`/`revenue_restore_*`; totals subtract refunds | `financialAndScaleHardening` |
| N1045 | Ads / controls | Medium | Fixed | the campaign edit modal saved bid cap and daily frequency cap, but the server ignored both | `handleUpdateAdCampaign` never mapped `bidCapCents`/`dailyFrequencyCap` | validate and persist both fields | `financialAndScaleHardening` |
| N1046 | Ads / analytics | Medium | Fixed | campaign "reach" was computed from the newest 5000 delivery events and shown as a total | analytics summed a bounded page | SQL `COUNT(DISTINCT viewer_uid)` via `arvdoul_ad_campaign_reach` | `financialAndScaleHardening` |
| N1047 | Ads / billing | Medium | Fixed | a paused campaign or suspended/restricted ad account could still be charged if the status changed after the handler read | the charge RPC did not re-check status under its row locks | re-check campaign and account status in `arvdoul_charge_ad_delivery`; skip restricted accounts in serving/activation | `financialAndScaleHardening` |
| N1048 | Ads / disputes | High | Fixed | repeated approved disputes could refund the same campaign spend more than once | the refund cap used lifetime spend, which refunds do not reduce per campaign | subtract prior campaign refunds from the cap | `financialAndScaleHardening` |
| N1049 | Ads / privacy | Medium | Fixed | a newly blocked advertiser's creative stayed in the viewer's cached ad feed for the TTL | graph mutations did not drop the ad feed cache | `userService._invalidateUserCache` clears `advertisingService` feed cache | `financialAndScaleHardening` |
| N1050 | Creator economy | Medium | Fixed | commerce-gateway gift/tip/boost debits moved the SQL allocation but left the Firestore `coin_allocations` mirror untouched | duplicate debit helpers; only `stripeAndMonetization` mirrored the spend | `commerceHandlers.applyCoinDebitToLedger` reuses the shared allocation write builder | `financialAndScaleHardening` |
| N1051 | Creator economy | Medium | Fixed | post gifts wrote `posts.stats.gifts` directly, a field the post readers replace with the sharded-counter overlay | the commerce gateway path duplicated the Firebase gift writer with the wrong counter shape | writes `counter_shards` using the `CountersManager` hash layout | `financialAndScaleHardening`, `postCounterSourceGuard` |

---

## Batch 12 — product/engineering/security/deployment assessment (N1052–N1073)

Full evidence, architecture map, coverage register and remediation plan: `docs/audits/PRODUCT_ENGINEERING_SECURITY_ASSESSMENT_2026-12-21.md`. These findings are **Open** as of 2026-12-22 unless a later batch marks them fixed. No production change was made in this pass.

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1052 | Financial / callable routing | Critical | Fixed (Batch 13) | duplicate debit/credit, wrong balance after an ambiguous Edge failure | fallback caught only 500/502/503/504; 501/network/HTML/timeout could retry Firebase | `callableService` now refuses a Firebase replay for every non-read-only callable after any Edge attempt; only explicit read-only functions fall back. | `financialFallbackGuard`, `financialFallbackFaultInjection` |
| N1053 | Build / deployment | Critical | Fixed (Batch 13) | Supabase/media/Stripe/push/App Check/Algolia/ads unavailable in the CI-built artifact | workflows pass only Firebase vars; no `.env.production`; build artifact varies by machine | required env validation + one build artifact + all prod secrets | `buildEnvContract` (new) |
| N1054 | Release governance | High | Fixed (Batch 13) | a failing commit can ship via the ungated workflow | `firebase-hosting-merge.yml` runs on push main without tests/guards/approval | single gated release train; delete/gate the merge workflow | `deploymentWorkflow` (new) |
| N1055 | Rules / deployment | High | Fixed (Batch 13) | production can run stale/absent rules while CI is green | permission error is a warning; `storage:rules` not deployed | fail-closed rules deploy; grant Rules Admin; deploy Storage rules | `deployRulesGate` (new) |
| N1056 | Firestore / billing | High | Fixed (2026-12-30) | index deploy fails on Spark; high cost with billing | 223 composites vs 200 no-billing limit; no budget guard | pruned dead composites to 165 and froze the count; add index budget guard | `indexBudgetGuard` |
| N1057 | Supabase / storage | High | Fixed (Batch 13) | missing buckets/policies or wrong visibility on a fresh environment | `storage_rls.sql` outside migrations; `db push` ignores it | move to migration/explicit apply; storage smoke | `supabaseStorageProvisioning` (new) |
| N1058 | Comments / rules | High | Fixed (Batch 13) | comments can be written on a post whose creator disabled them | `enableComments`/`commentMode` only checked in `commentService` | parent-post get in comment create rule or callable | emulator direct-write test |
| N1059 | Gifts / post state | High | Fixed (Batch 13) | paying to gift a deleted/scheduled/private/gifts-disabled post; backend differs | Firebase gift path lacks state/policy checks; Edge lacks `enableGifts` | shared `assertPostGiftable` in both paths | both-backend gift test |
| N1060 | Reposts / shares / rules | High | Fixed (Batch 13) | creator cannot prevent reposts/shares; direct client bypass | client-only `allowReposts`/`enableShares`; no parent-post check in rules | enforce in rules or move to callable | direct-write emulator test |
| N1061 | Supabase Edge / testing | High | Partial (Batch 16) | Edge auth/SQL/RPC regressions can still ship silently | 7 functions deploy with `--no-verify-jwt`; no full runtime integration/smoke | `npm run check:edge` lints, type-checks all 7 entrypoints and runs 10 runtime tests for the Firestore codec, auth claims, DND, collapse keys, conflicts and level math. It caught a real `.catch()` on a Postgrest builder, a missing `VerifiedCaller` export and a non-`instanceof` conflict-detection gap. | `supabaseEdgeModuleGraph`, `check-edge-types`, `edgePureLogic_test.ts` |
| N1062 | Server runtime / packaging | High | Fixed (Batch 13) | `npm start` fails with `--omit=dev` or Node 22.0–22.5 | `node server.ts`; `firebase-admin` devDependency; loose engine | remove production server or support TS/deps; pin Node | `serverRuntime` (new) |
| N1063 | App Check | Medium | Open | bot/abuse control advertised but inert | no site key in build; enforcement opt-in | ship site key; enforce money/admin; monitor | `appCheckWiring` (new) |
| N1064 | Reliability / lazy chunks | Medium | Fixed (Batch 13) | stale tab can crash opening comments/editor after deploy | bare `React.lazy` instead of `lazyWithRetry` | replace and wrap optional overlays | guard bare lazy |
| N1065 | Ads / IDOR | Medium | Fixed (Batch 13) | leaks coin/balance metadata for another payment intent | ad ledger entry lookup by PaymentIntent lacks owner predicate | add owner predicate; two-account test | IDOR test |
| N1066 | Calls / TURN | Medium | Fixed (Batch 13) | anyone can use the relay; no rotation | static public `VITE_TURN_*` credentials | ephemeral TURN credentials per call | TURN mint test |
| N1067 | Test infrastructure | Medium | Mitigated (Batch 16) | flaky CI/slow local runs | Firestore listeners/timers leak; runInBand does not exit | `npm test`/`test:coverage` pass `--forceExit`; `--detectOpenHandles` completed 413 suites with an 8 GiB heap but then hung for >160 s, so the handle report could not be produced here. | full Jest, `--detectOpenHandles` full run |
| N1068 | Documentation / honesty | Medium | Fixed (Batch 16) | readiness claims cannot be trusted | stale README/readiness/status counts and claims | `npm run test:record` writes `docs/verification/latest-run.json` from the Jest JSON summary and updates README/status/audit; `docsVerificationCounts` fails CI when any quoted count drifts. | `docsVerificationCounts`, `record-verification` |
| N1069 | PWA / navigation | Low | Fixed (Batch 13) | PWA Creator Studio shortcut opens 404 | manifest `/creator-dashboard` has no route | use `/creator/dashboard` | manifest route guard |
| N1070 | CSP / privacy | Low | Open | weaker XSS exfiltration boundary | broad `https:` sources and `unsafe-inline` | header CSP with nonces/hashes; restrict connect/img | CSP guard extension |
| N1071 | Bundle / performance | Low | Fixed (Batch 18) | slow first load on low-end mobile | `ImageEditor` namespace-imported the whole icon library, shipping a 714 KiB editor chunk; total JS was 10.34 MiB and there was no preload budget. | Added `npm run check:bundle` (automatic `postbuild`), now ratcheted to 650 KiB per chunk / 10.25 MiB total; selective `modulePreload` preloads the shell graph. `ImageEditor` now imports its icons by name: 194.7 KiB (−519 KiB); total 10,186.4 KiB across 299 chunks (−630.5 KiB, −215 chunks). The dependency audit remains separately tracked. | `bundleBudgetGuard`, `createPostPerformanceGuard`, `startupPayloadGuard`, `npm run build` |
| N1072 | Functions / latency | Low | Open | cold-start latency on first action | ~245 trigger sites; no minInstances | group hot callables; minInstances; p95 SLO | latency test |
| N1073 | SEO / routing | Low | Fixed (Batch 20) | crawlers could hit protected routes; sitemap and robots could drift | static, hand-edited sitemap/robots | `scripts/generate-crawler-files.mjs` owns the public route list and writes both files on `prebuild`; protected prefixes are disallowed; a canonical `SITE_ORIGIN` replaces the Firebase origin | `sitemapPublicRoutesGuard` |

---

## Batch 13 — verification and hardening pass (2026-12-21)

This pass closed the deploy/build/rules items that could be fixed in-repo. It did **not**
deploy, migrate data, change provider configuration, or run a load test. Statuses below
supersede Batch 12 where they differ.

| ID | Status | What changed | Residual / next action | Evidence |
| --- | --- | --- | --- | --- |
| N1053 | Fixed | `.env.example` now lists every `VITE_*` the code reads, including `VITE_SUPABASE_PUBLISHABLE_KEY`; `validate-build-env.mjs` requires Supabase URL/key, VAPID and (in production) App Check; `validate-build-artifact.mjs` refuses an artifact missing the Supabase chunk/marker; `scan-secrets.mjs` is a real offline scan wired into `security.yml`. | CI still needs the actual production secrets. | `buildEnvContract`, `buildArtifactContract`, `secretScanScript` |
| N1054 | Fixed | `firebase-hosting-merge.yml` deleted; production/staging deploy only through `ci.yml` after `build`, `test` and hard-failing `guards`; no `deploy-functions` job and no `firebase deploy --only functions`. | Provider-side environment approval is still required for production. | `ciDeployGate` |
| N1055 | Fixed | The rules deploy step is no longer `continue-on-error`; it deploys `firestore:rules,firestore:indexes,storage,database`. | The deploy token still needs Rules Admin. | `deployRulesGate`, `storageRulesDeploy` |
| N1056 | Fixed | Pruned dead composites to 165; `indexBudgetGuard` freezes that count so it cannot grow silently. | Reads/day still require Blaze; no production deploy was attempted. | `indexBudgetGuard` |
| N1057 | Fixed | Supabase Storage buckets and RLS live in `20261222000001_storage_buckets_and_rls.sql`, applied by `supabase db push`. | Fresh environments still need the migration run. | `supabaseStorageProvisioning` |
| N1058 | Fixed | `firestore.rules` resolves the parent post in `postAllowsComments` and enforces `enableComments`/`commentsEnabled`/`allowComments`/`engagementControls.commentMode` plus published/not-deleted state on direct comment creates. | Live emulator assertions skip when no emulator is available. | `postEngagementRules`, `firestoreRulesCompile` |
| N1059 | Fixed | `isPostGiftable` plus `postAccess.assertVisible` gate Firebase `sendGift`; Edge `handleSendPostGift` uses `assertPostVisibleForGift` for community/followers/friends/private-author visibility before any debit. | Gifts on a community post still require a community read; that is one extra read per gift. | `giftPostStateGuard` |
| N1060 | Fixed | `postAllowsSharing` gates `shares` creates; `postAllowsRepost` gates `type: 'repost'` creates on published, public, non-private originals with `enableShares`/`allowSharing`/`distributionSettings.allowReposts` respected. | Legacy posts missing `status` fail closed on repost. | `postEngagementRules` |
| N1061 | Partial | Added a module-graph guard, an ad-deposit ownership guard, and `npm run check:edge` (Deno lint + type-check of all 7 entrypoints + 10 runtime tests for the Firestore codec, auth claims, DND, collapse keys, conflicts and level math). This caught a real `.catch()` on a Postgrest builder, a missing `VerifiedCaller` export, and a non-`instanceof` conflict-detection gap. | No local Edge integration or post-deploy smoke; `--no-verify-jwt` remains for functions that verify tokens in code. | `supabaseEdgeModuleGraph`, `edgeFinancialOwnershipGuard`, `check-edge-types`, `edgePureLogic_test.ts` |
| N1062 | Fixed | `engines.node >=22.6.0`, `start` uses `node --experimental-strip-types server.ts`, `firebase-admin` is a runtime dependency, and `firebaseCostGuard` records the promotion. | Node 22.6+ is now a hard runtime requirement. | `serverRuntime`, `firebaseCostGuard` |
| N1063 | Partial | Production build now defaults `ARVDOUL_REQUIRE_APP_CHECK=true`, so a missing site key fails the build; `ENFORCE_APP_CHECK` remains the server switch. | The site key must be created in the Firebase console; `ENFORCE_APP_CHECK=true` must be set on the functions deployment. | `appCheckWiring`, `buildEnvContract` |
| N1064 | Fixed | Every production `React.lazy(() => import(...))` was replaced with `lazyWithRetry`; a guard rejects bare lazy imports. | — | `lazyChunkGuard`, `lazyChunkAndNotificationPagingGuard` |
| N1065 | Fixed | The cached ad-deposit ledger entry is ownership-checked before returning balance metadata. | — | `edgeFinancialOwnershipGuard` |
| N1066 | Fixed | TURN credentials are minted per call from `TURN_STATIC_AUTH_SECRET` with a 10-minute expiry; `VITE_TURN_*` was removed from the client, `.env.example`, build validation and workflows. Direct-call fallback uses STUN only. | A coturn deployment must be configured for `TURN_STATIC_AUTH_SECRET` and `TURN_URLS`; without it calls have no relay. | `turnCredentials` |
| N1067 | Mitigated | `npm test`/`test:coverage` pass `--forceExit`, so the full suite exits 0 instead of hanging; the warning "A worker process has failed to exit gracefully" still appears. `--detectOpenHandles` completed the 413 suites with an 8 GiB heap but then hung for >160 s, so the handle report could not be produced in this container. | Needs `--detectOpenHandles` triage on a machine where the reporter can finish, then `unref()`/teardown fixes; no claim that the leak is gone. | full Jest output |
| N1068 | Fixed | Counts are generated from `.jest-summary.json` into `docs/verification/latest-run.json`; README, `ARVDOUL_STATUS.md` and the comprehensive audit are rewritten by `scripts/record-verification.mjs`. | The recorder is a manual `npm run test:record` step; the guard fails if the committed counts drift. | `docsVerificationCounts`, `record-verification` |
| N1069 | Fixed | `manifest.json` Creator Studio shortcut points at a real route. | — | `manifestRouteGuard` |
| N1070 | Partial | `firebase.json` serves an enforced CSP header derived from the meta policy. | `connect-src`/`frame-src` still allow broad `https:`; nonces/hashes are not implemented. | `securityHeadersGuard` |
| N1071 | Fixed | Added `npm run check:bundle` (also `postbuild`), ratcheted to 650 KiB per-chunk / 10.25 MiB total-JS; selective `modulePreload` preloads the shell graph while filtering route-only vendors. `ImageEditor` was split from 714 KiB to 194.7 KiB by replacing its dynamic `Icons[name]` namespace with named imports; total is 10,186.4 KiB across 299 chunks. | The dependency audit is still separate debt; the budget is a regression fence, not a promise that every route is small. | `bundleBudgetGuard`, `createPostPerformanceGuard`, `startupPayloadGuard`, `npm run build` output |
| N1072 | Open | No `minInstances`/hot-callable grouping was added; that is a deployment decision. | Needs a Functions deployment with cost approval. | — |
| N1073 | Fixed | `scripts/generate-crawler-files.mjs` derives both crawler files from one public-route list, runs on `prebuild`, and the guard also checks the generated bytes. Protected prefixes are disallowed. | The canonical domain is an ops input (`SITE_ORIGIN`); the checked-in default remains the Firebase Hosting origin. | `sitemapPublicRoutesGuard` |

---

## Batch 14 — call, gift, group-consent and settings hardening (N1074–N1098)

Evidence pass over the Edge gateway, Firebase callables, Firestore rules, settings
persistence and gift notification paths. Fixed items have static/unit guards; none of
the Edge or emulator-backed checks were exercised against a deployed Supabase/Firebase
project in this container (no Java runtime and no provider credentials).

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1074 | Calls / creation | Critical | Fixed | Any signed-in client could create a `calls/{id}` document directly and ring an arbitrary uid, bypassing `whoCanCall`, blocks, the participant cap and the initiation rate limit. | `firestore.rules` allowed `create` whenever the caller put their own uid in `participants`; the Edge/Firebase callables were not the only writers. | `calls` create is now `if false`; `initiateCall` (Admin SDK) is the only creator. | `callAndOutboxAuthorityGuard` |
| N1075 | Gifts / privacy | Critical | Fixed | A recipient who switched gifts off in the current Settings screen still received gifts through the Edge gateway. | Edge gift policy merged `profilePrivacy` first and legacy `user_settings.privacy` last, so the stale legacy `everyone` won. | Current `users/{uid}.settings.privacy` is merged last; legacy copy is fallback only. | `edgePrivacyAuthorityGuard` |
| N1076 | Calls / group adds | High | Fixed | A recipient could be called or added to a group by accounts they do not follow, while their actual followers were denied. | `'followers'` policy queried the reverse follow edge (`recipient → caller`) in Firebase and Edge. | Query `followerId == caller` + `followingId == recipient`; Edge uses actor-field composite queries. | `callAndOutboxAuthorityGuard`, `groupJoinLifecycleGuard` |
| N1077 | Calls / state machine | High | Fixed | Any call participant could accept/reject/miss a call on another participant's behalf, or end a ringing call and leave the caller ringing. | Edge only role-checked `cancel`; Firebase only role-checked `cancel`; `firestore.rules` allowed any participant to write any `status`. | Firebase callable checks callee for accept/reject/miss, caller for cancel/timeout; Edge mirrors it; rules reserve `accepted`/`rejected` to callees, `cancelled` to caller, `missed`/`timed_out` to server writers, and `ended` only after a connected state. | `callAndOutboxAuthorityGuard`, `firestoreRulesCompile` |
| N1078 | Calls / notifications | High | Fixed | A caller could mint missed-call notifications before the ring deadline. | `timeout` had no deadline check server-side. | Firebase and Edge require `expiresAt <= now + 5s`; client fallback no longer reproduces server-only outcomes. | `callAndOutboxAuthorityGuard` |
| N1079 | Calls / notifications | High | Fixed | A callee who explicitly marked a call missed produced no inbox row; the outbox only retried `timed_out` calls still `ringing`. | Edge `respondToCall` did not dispatch `missed_call`; outbox skipped a call already `missed`. | Edge dispatches deterministic `missed_call_{callId}_{calleeId}` notifications for `missed`/`timed_out`; admin write is used for server-only states. | `callAndOutboxAuthorityGuard` |
| N1080 | Groups / privacy | Critical | Fixed | A creator could add arbitrary users to a group, including users who set `whoCanAddToGroups: none` or who blocked them; the group could exceed 250 members. | Edge `createGroupConversation` and `manageGroupMember` wrote `participants` with no policy/block/cap check. | Both paths call `canAddTargetToGroupEdge` (current privacy wins, blocks checked, followers/friends resolved by actor fields) and enforce `GROUP_MAX_PARTICIPANTS`. | `groupJoinLifecycleGuard` (Edge section) |
| N1081 | Groups / approval | High | Fixed | An invite/request join ignored `approvalRequired` and could add a member immediately; the request queue was a separate `group_join_requests` collection the review screen never read. | Edge invite/request handlers bypassed the canonical `joinRequests` map and the group cap. | Pending joins write `conversations/{id}.joinRequests.{uid}`, enqueue at most 200 pending requests, enforce the 250 cap, and notify reviewers; Edge responses read the same map. | `groupJoinLifecycleGuard` |
| N1082 | Groups / review | Medium | Fixed | An admin could add any uid by calling `respondGroupJoinRequest` without a request. | No pending-request check. | Require `conv.joinRequests[requesterId].status === 'pending'`; approve/decline writes back to that entry. | `groupJoinLifecycleGuard` |
| N1083 | Groups / policy | Medium | Fixed | An admin could write arbitrary `settings` values (or erase policy fields) through the Edge settings route. | Edge accepted `body.settings` verbatim. | Normalize each policy field with the shared allowlists and merge onto existing settings. | `groupJoinLifecycleGuard` |
| N1084 | Groups / invites | Medium | Fixed | Edge invite links never expired and had no use cap. | Edge invite document omitted `expiresAt`/`maxUses`; join did not check them. | 7-day expiry and 50-use cap; join rejects expired/exhausted invites and increments uses. | `groupJoinLifecycleGuard` |
| N1085 | Tips / notifications | Medium | Fixed | A received profile/coin/gift tip opened the sender's profile instead of the recipient's wallet/profile. | Legacy `sendCreatorTip` stamped `/profile/${senderUid}` for profile/coin_send/gift. | Profile tips open `/profile/${recipientUid}`; coin/gift tips open `/wallet`, matching the Edge handler. | `financialFallbackGuard` |
| N1086 | Coins UI / honesty | Medium | Fixed | "Send Golden Coins" implied the recipient received spendable coins; the callable actually credits creator cash earnings. | UI copied a retired coin-transfer model. | Renamed to "Tip a Creator"/"Send Coin Tip" and states that the recipient receives creator earnings. | `topFiveSystemsHardening`, `monetizationMasterIntegrity` |
| N1087 | Settings / data loss | High | Fixed | A device could erase another device's settings changes made while its cache was stale. | `updateSetting` wrote the whole cached `settings` map with `merge: true`. | Writes only the changed branch (`setSettingAt({}, path, value)`) so Firestore deep-merges concurrent branches. | `settingsService` |
| N1088 | Gifts / notifications | Medium | Fixed | A retried gift could create a second inbox row and a second unread bump; a Vibe gift opened `/stories` instead of the Vibe. | Gift writers omitted deterministic ids; Vibe gift used bare `/stories`. | Deterministic ids for post/chat/live/Vibe gifts; Vibe action URL `/stories?vibeId=...`. | `notificationsMessagingStoriesGuard`, `notificationsWiringGuard` |
| N1089 | Gifts / follows | High | Fixed | A real follower/friend could be denied gifts because legacy follow rows have arbitrary ids. | Edge gift policy used deterministic `follows/{a}_{b}` point reads. | Actor-field composite queries; deterministic id no longer required. | `edgePrivacyAuthorityGuard` |
| N1090 | Calls / history | Medium | Fixed | A call ended through the Edge gateway may have no call-log message, so it can be absent from chat history. | Edge `respondToCall`/`updateCallSessionState` changed the call document only; Firebase `finishCall` also writes a call-log message. | Edge `writeEdgeCallLog` writes the deterministic `call_{callId}` message plus `last_messages`/`conversations.lastMessage` for terminal states. | `callAndOutboxAuthorityGuard` |
| N1091 | Media / blocks | Medium | Fixed | If Admin credentials are unavailable, the Express media authorizer checks only canonical block/restrict ids; a legacy arbitrary-id edge is missed and media is served. | `server/mediaAuth.mjs` fallback `exists('blocks/{a}_{b}')`; `blocks`/`restricts` are not id-bound. | A query helper that returns `null` (no Admin credentials) now fails closed instead of using canonical ids; callers without the helper keep the legacy path. | `platformHardeningAndMediaRepair` |
| N1092 | Media / deleted account | Medium | Fixed | A still-valid token whose `users/{uid}` document is gone can upload to its own namespace. | `assertActiveAccountStatus` returns `null` for a missing profile and callers only check banned/suspended/deleted. | `authorizeUploadRequest` now throws `storage/unauthorized` when the caller profile is missing. | `platformHardeningAndMediaRepair`, `supabaseMediaIntegration` |
| N1093 | Wallet / totals | Low | Fixed | Wallet "total earned" was always unknown because it read `users.totalEarned`/`lifetimeCoinsEarned`, which have no server writer. | Mismatch between display field and the real `creator_balances`/ledger. | WalletScreen now reads `getCreatorCashBalance` and renders `creator_balances.lifetimeEarnedMinor`; a failed read renders `—`. | `noFabricatedData`, `monetizationFlows` |
| N1094 | Groups / invites | Low | Fixed | Concurrent joins can exceed a 50-use invite cap. | `uses = uses + 1` was read-modify-write outside a transaction. | The participant append and invite `uses` increment now commit together with `updateTime` preconditions; a conflict returns `functions/aborted`. | `groupJoinLifecycleGuard` |
| N1095 | Groups / queue | Low | Fixed | Approved/declined entries stay in `joinRequests`, so the 200-entry pending cap can fill with resolved history. | The cap counted every map entry, including resolved requests. | `pendingJoinRequestCount` counts only `status === 'pending'`; resolved history no longer consumes the queue. | `groupJoinLifecycleGuard` |
| N1096 | Calls / rules | Medium | Fixed | After a call was accepted, the caller's legitimate updates to `quality`/`answer`/`iceServers` were denied because the rules role-checked the current `status`, not the transition. | The first role guard compared `request.resource.data.status` without checking that it changed. | Every role guard now allows a write when `status` is unchanged (`request.resource.data.get('status', null) == resource.data.status`); only an actual transition is role-bound. | `callAndOutboxAuthorityGuard` |
| N1097 | Calls / rules | High | Fixed | A participant could mint `connected`/`active`/`failed` directly without a WebRTC connection, or move a ringing call to `connected`. | The role guards only covered accepted/rejected/cancelled/timed_out/missed/ended. | Client transitions are now limited to accepted/rejected/cancelled/connected/ended; `connected` requires the document to be accepted/connecting/active. | `callAndOutboxAuthorityGuard` |
| N1098 | Calls / authority | Critical | Fixed | A participant could call `updateCallSessionState` with `accepted`/`rejected`/`missed`/`timed_out` and bypass `respondToCall`'s role checks and ring-deadline check. | The session-state callable accepted every `VALID_TRANSITIONS` target; it was meant only for the client-observed `connected`/`ended` states. | Firebase and Edge restrict this callable to `connected`/`ended`; `connected` additionally requires `accepted`/`connecting`/`active`. | `callAndOutboxAuthorityGuard` |

**Verification for Batch 14:** targeted suites pass (`settingsService`, `edgePrivacyAuthorityGuard`, `callAndOutboxAuthorityGuard`, `financialFallbackGuard`, `groupJoinLifecycleGuard`, `notificationsMessagingStoriesGuard`, `notificationsWiringGuard`, `supabaseEdgeModuleGraph`, `firestoreRulesCompile`, `topFiveSystemsHardening`, `platformHardeningAndMediaRepair`, `supabaseMediaIntegration`). Final full Jest run after the Batch 14 follow-up media/call fixes: 411/411 suites, 3942 passed, 5 skipped. (An earlier run was 410/411 with one expectation failure caused by the intentional Vibe URL change; that expectation was updated.) No emulator-backed rules run or deployment was possible (no Java runtime, no provider credentials).

---

## Batch 15 — production-readiness hardening and launch blockers (N1099–N1118, 2026-12-22)

Full report: `docs/PRODUCTION_READINESS_2026-12-22.md`. Environment matrix and
provider ceilings: `docs/ENVIRONMENT.md`. This pass fixed what could be fixed
in-repo; the open rows are launch blockers, not code nits.

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1099 | Docs / calls | Medium | Fixed | Operator configures static TURN credentials the client must never receive | runbook still said `TURN_USERNAME`/`TURN_CREDENTIAL` after the code moved to minted REST credentials | runbook now documents `TURN_URLS` + `TURN_STATIC_AUTH_SECRET`; guard rejects the static names | `turnCredentials` |
| N1100 | Build / env | Medium | Fixed | `VITE_SENTRY_DSN` was read but undocumented; the coverage guard could not see helper-held env reads | guard only matched `import.meta.env.VITE_*` | template documents the DSN; guard matches `env.VITE_*` | `envTemplateCoverage` |
| N1101 | Uploads / cost | High | Fixed | 51–100 MB video/audio passed validation then failed on Supabase's 50 MiB object ceiling | two limits: 100 MB product config, 50 MiB backend | `videoConfig.cjs` + Functions copy = 50 MiB; audio toast reads the constant | `sparksArchitecture`, `sharedConfigSync` |
| N1102 | Feature flags | High | Fixed | AI, E2EE, calls, ads, PPV, purchases, payouts, marketplace, paid events, brand collabs and vector search were advertised with no provider | provider-dependent flags defaulted on | defaults off; gifts/tips stay on for existing coin balances; launch policy documented | `launchFlagDefaults` |
| N1103 | Privacy / telemetry | High | Fixed | `privacy.shareUsageData=false` stopped metrics/crash export but not the remote log sink | `Logger` had no consent gate | `setTelemetryEnabled` gates the network sink; `useUserSettings` applies it | `loggerTelemetryConsent` |
| N1104 | Security / CSP | Medium | **Partial** | XSS can still exfiltrate through a broad `img-src https:`/`media-src https:` pixel | blanket `default-src https:` and `connect-src https: ws: wss:` | explicit Firebase/Supabase/Stripe/embed origins; meta/header identical; `default-src 'self'`; `img-src`/`media-src` still accept any HTTPS host for user media | `cspHardeningGuard`, `securityHeadersGuard` |
| N1105 | Backend routing | **Critical** | **Open** | 99 UI-called callables have no Edge route; the CI deploy never deploys `functions/` | Supabase migration is incomplete and the Firebase fallback is not part of the deploy | migrate the core set or explicitly deploy Functions with a written decision; baseline may only shrink | `callableRoutingCoverage` |
| N1106 | App Check / Edge | High | **Open** | Edge traffic is protected by Firebase ID token + rate limit, not App Check | only the Firebase callable path uses `enforceAppCheck` | add App Check verification to Edge, or document the limitation; do not claim App Check protection | manual |
| N1107 | Payments | **Critical (business)** | **Open** | no live checkout; no new revenue | Paystack not implemented; Stripe unconfigured | keep checkout/purchase/payout flags off (gifts/tips use existing balances); implement Paystack initialize/verify/webhook + ledger idempotency after KYB | `launchFlagDefaults`; provider test |
| N1108 | Capacity / billing | **Critical** | **Open** | public launch exceeds free quotas | Firestore 50k reads/20k writes/day, 200 indexes; Supabase 1 GB/50 MB; Hosting 360 MB/day | Blaze + Supabase Pro (or external object store/CDN); budget alerts | `docs/ENVIRONMENT.md` §6 |
| N1109 | Firestore / billing | High | Fixed (2026-12-30) | index deploy fails on Spark | 223 composites > 200 no-billing cap (N1056) | pruned to 165 composites (35 under cap); `indexBudgetGuard` frozen at 165 | `indexBudgetGuard` |
| N1110 | Calls / TURN | High | **Open** | calls cannot traverse NAT without a relay | no coturn/SFU provisioned | deploy coturn with `TURN_STATIC_AUTH_SECRET`, set `TURN_URLS`, smoke-test; then enable `messaging.calls` | `turnCredentials`; manual |
| N1111 | Legal / business | High | **Open** | cannot legally take money or process personal data at scale | no confirmed entity/TIN/NDPC/KYB/support/backups | CAC, FIRS, NDPC, Paystack KYB, policies, support rota, backups | manual/legal |
| N1112 | Media / cost | Medium | **Open** | one 50 MB video is 5% of Supabase Free | 1 GB free bucket | model storage before video cohorts; Supabase Pro or external store/CDN | `docs/ENVIRONMENT.md` §6 |
| N1113 | Privacy / processors | Medium | **Partial (Batch 19)** | Nominatim/MyMemory receive browser requests; Nominatim policy expects ~1 req/s and an identifiable app | each surface called the provider directly with only a 350 ms debounce and a per-component cache; there was no global pacing and no visible Nominatim notice | shared `src/utils/nominatimClient.js` now serialises every search/reverse lookup at 1.1 s, caches for 10 minutes, sends `credentials: omit` / `referrerPolicy: no-referrer`, supports abort, and surfaces provider failures; composer, event and profile surfaces show `LocationProviderNotice`. A server proxy is still needed to hide the viewer IP. | `nominatimClient.test.js` |
| N1114 | Email | Low | Decision | no custom transactional email needed for launch | SendGrid is legacy Functions only | use Firebase Auth templates; revisit Resend/Brevo only for real product email | `docs/ENVIRONMENT.md` §6 |
| N1115 | Deploy / Functions | Medium | **Open** | an operator can accidentally deploy a second backend | `firebase.json` still declares `functions/` | remove the block when the last callable migrates; CI deploy stays scoped | `ciDeployGate` |
| N1116 | SEO / routing | Low | Fixed (Batch 21) | sitemap and document-head canonical/og:url still shipped the Firebase app origin | only the crawler generator knew about an origin; `index.html` was static | `SITE_ORIGIN` now drives both the crawler files and a Vite `transformIndexHtml` rewrite of canonical, og:url, og:image, twitter:image and JSON-LD url. The checked-in default stays Firebase for local builds; production must set `SITE_ORIGIN`. | `sitemapPublicRoutesGuard` |
| N1117 | Bundle | Low | **Partial (Batch 18)** | slow first load on low-end mobile | Entry is 342.1 KiB / 10,188.8 KiB total across 299 chunks; `ImageEditor` is 191.2 KiB. The largest chunks are now `hls-vendor` 565.7 KiB, `firebase-firestore` 501.8 KiB and `tiptap-vendor` 423.0 KiB. | Selective preload and the editor split are done; dependency audit and route-level payload budgets remain. | `bundleBudgetGuard`, `startupPayloadGuard` |
| N1118 | Operations | High | **Open** | no production monitoring/backup/on-call | local Prometheus/Grafana files are not a service | deploy health/metrics, alert routes, backups, restore drill, on-call | manual |

**Batch 15 supersedes:** N1070 is now **Fixed** for the blanket-source half
(`default-src`/`connect-src` no longer accept any HTTPS host); `img-src`/
`media-src` still accept any HTTPS host for user media, and `'unsafe-inline'`
remains because the app ships inline styles and has no nonce/hash pipeline, so
N1070/N1104 stay **Partial** overall. N1063/N1106 remain open; N1056/N1109 are now fixed by pruning to 165 indexes.

**Verification for Batch 15 (2026-12-22):** full Jest `417/417` suites,
`3,976` passed, `5` skipped, `0` failed; ESLint crash-bug gate `0` errors;
`npm run check:edge` 7/7 entrypoints and 11 Edge pure-logic tests green;
`npm run build` clean (bundle budget 10,584.7 KiB). No deployed provider,
emulator journey, App Check, payment, TURN, browser/device or load test was run.

## Batch 17 — platform polish, Vibe reporting and mobile shell (N1119–N1124, 2026-12-21)

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1119 | Vibes / moderation | High | Fixed | A viewer had no way to report a Vibe, so abusive or illegal content could only be reported after it was shared elsewhere. `reportStory` existed on the service and the Edge gateway but no surface called it. | The service method was never wired into `StoriesScreen`; the existing `REPORT_REASONS` list was only used by video comments. | Added a flag control for other people's live Vibes, a reason picker, pending/error states and a real `reportStory` call. Campaign/own/read-only Vibes are excluded; the viewer pauses while the sheet is open. | `integrationWiring` |
| N1120 | Shell / HTML | Medium | Fixed | A comment before `<!DOCTYPE html>` made the document's first token a comment. Browser quirks handling and validators are sensitive to this ordering; the shell must not depend on lenient parsing. | The old shell banner comment was inserted above the doctype. | Doctype is the first token; the shell comment follows it. | `performanceAndCachingFixes` |
| N1121 | Mobile shell / PWA | High | Fixed | On notched iPhones/Androids, safe-area padding was not guaranteed because the viewport did not opt into `viewport-fit=cover`, so bottom navigation and sheets could sit under the home indicator. | The viewport meta lacked `viewport-fit=cover`. | Added `viewport-fit=cover`; existing `env(safe-area-inset-*)` padding now applies. | `performanceAndCachingFixes` |
| N1122 | Performance / low-end devices | Medium | Fixed | A real 4-core/4 GB budget Android on 4G was no longer classified as low-end, so it kept blur, autoplay and oversized caches; meanwhile Safari's missing `deviceMemory` had to stay non-low-end. | The previous simplification dropped budget-mobile detection entirely to avoid penalising Safari's `4` default. | Budget-mobile detection now requires a real `deviceMemory` reading, a mobile UA and ≤4 cores/≤4 GB; a modern 4-core phone without `deviceMemory` stays standard. | `lowEndAndMonetizationFixes`, `pwaAndMobileOptimization` |
| N1123 | Vibes / keyboard a11y | Medium | Fixed | Arrow keys changed the Vibe behind an open report/share/gift/viewers/highlight/delete sheet, so keyboard users could act on content they could no longer see. | The viewer's window-level key handler ignored `effectivePaused` and every overlay state. | The viewer keyboard handler now returns while `effectivePaused` is true; dialogs own Escape and arrows. | `integrationWiring` |
| N1124 | PWA / video | Low | Fixed | An installed app was locked to portrait, so landscape Sparks playback rotated away from the video. | `manifest.json` declared `portrait-primary`. | Orientation is `any`; the player handles its own orientation. | `publicAssetIntegrity` |

**Open blockers unchanged:** N1105 (99 UI-called callables have no Edge route; CI does not deploy Functions), N1107 (no live checkout/payments), N1108 (free-tier capacity), N1106 (Edge App Check), N1110 (TURN), N1111 (legal/KYB), N1118 (production monitoring/backups). These are operational/business or cross-backend items and were not changed in this pass.

**Residual Vibe service surface:** `commentOnStory`, `searchStories`, `subscribeToFeed`, `subscribeToInsights`, `updateCountdown`, `addCollaborator`/`removeCollaborator`, `setCloseCircle`, `trackShare` (alias of `shareVibe`), `reportVibeReply`, `getQueueStatus` and highlight remove/reorder still have no screen caller. They are reachable API surface, not shipped UI features; either wire them to a real control or delete them in a later batch. Server-side Story collaboration (`publishVibe` stores `collaborators`) has no composer field yet.

**Verification for Batch 17 (2026-12-21):** full Jest `425/425` suites, `4,168` passed, `5` skipped, `0` failed; ESLint `0` errors; `npm run build` clean (bundle budget report `10,816.9 KiB` across `514` chunks); `npm audit --omit=dev --audit-level=high` exits `0` (no high/critical; residual moderate/low advisories live in the `firebase-admin`/Express server dependency tree). Target-specific guards: `integrationWiring`, `performanceAndCachingFixes`, `publicAssetIntegrity`, `lowEndAndMonetizationFixes`, `pwaAndMobileOptimization`, `docsVerificationCounts`.

## Batch 18 — bundle split: stop shipping the whole icon library (N1125, 2026-12-21)

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1125 | Bundle / low-end devices | Medium | Fixed | Opening Image Studio downloaded a 714 KiB editor chunk because the build could not tree-shake a dynamic icon lookup; the whole app also carried 10.8 MiB of JS. Low-end phones paid that cost before any editor interaction. | `ImageEditor.jsx` imported `* as Icons from 'lucide-react'` and selected icons dynamically with `Icons[name]`, so Rollup had to keep the whole library in the editor graph. The composer guard that was meant to catch namespace imports explicitly excluded `ImageEditor.jsx`. | Replaced the namespace with explicit named imports and direct aliases; removed four advertising namespace imports too. Added a global guard against any `import * as ... from 'lucide-react'`, removed the ImageEditor exclusion, split lucide into `lucide-vendor`, and ratcheted the build budget to 650 KiB/chunk / 10.25 MiB total. Measured: editor `714 → 194.7 KiB`, total `10,816.9 → 10,184.3 KiB`, chunks `514 → 299`, entry gzip `105.16 → 96.85 KiB`. | `bundleBudgetGuard`, `createPostPerformanceGuard`, `startupPayloadGuard`, `npm run build` |

**Verification for Batch 18 (2026-12-21):** full Jest `425/425` suites, `4,169` passed, `5` skipped, `0` failed; ESLint `0` errors; `npm run build` clean with `10,184.3 KiB` across `299` chunks (largest `hls-vendor` `565.7 KiB`; `ImageEditor` `194.7 KiB`); `npm audit --omit=dev --audit-level=high` exits `0`. The remaining budget debt is the large vendor set (`hls-vendor`, `firebase-firestore`, `tiptap-vendor`) and the dependency audit, not the editor.

## Batch 19 — Nominatim pacing, caching and disclosure (N1126, 2026-12-21)

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1126 | Location / provider policy | Medium | Fixed | Typing quickly could send several Nominatim requests per second, violating the provider's ~1 req/s policy and risking a block; the provider also received the page referrer, and profiles, posts and events never told users who received their query. | Each surface built its own Nominatim URL, kept a private cache and relied on a 350 ms debounce. Reverse geocoding had a separate path. | Added `src/utils/nominatimClient.js`: one global 1.1 s request slot, 10-minute bounded cache, `credentials: omit`, `referrerPolicy: no-referrer`, abort support, coordinate validation and honest provider errors. `useLocationSearch`, `ProfileLocationModal`'s GPS lookup and every location surface now use it, with a shared `LocationProviderNotice`. The viewer IP is still exposed to OpenStreetMap; a server proxy remains the full fix under N1113. | `nominatimClient.test.js` |

**Verification for Batch 19 (2026-12-21):** full Jest `426/426` suites, `4,175` passed, `5` skipped, `0` failed; the client test proves two searches are spaced by `NOMINATIM_MIN_INTERVAL_MS`, a repeated query is served from cache, short queries send nothing, invalid coordinates are rejected, and a `429` surfaces as an error. ESLint `0` errors; `npm run build` clean.

## Batch 20 — crawler files generated from one public-route list (N1127, 2026-12-21)

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1127 | SEO / crawl hygiene | Low | Fixed | `sitemap.xml` and `robots.txt` could drift from the real public routes, and a new public page could be missing from the sitemap while a protected route stayed advertised. | Both files were hand-edited independently; the sitemap origin was hard-coded to Firebase Hosting. | `scripts/generate-crawler-files.mjs` owns `PUBLIC_ROUTES` and `PROTECTED_PREFIXES`, renders both files, and runs on `prebuild`. `SITE_ORIGIN` (or `VITE_SITE_ORIGIN`) switches the canonical origin; non-http(s) values are rejected. The guard now compares the checked-in bytes with the generator, checks every public route appears once, and pins the prebuild hook. | `sitemapPublicRoutesGuard` |

**Verification for Batch 20 (2026-12-21):** full Jest `426/426` suites, `4,181` passed, `5` skipped, `0` failed; `sitemapPublicRoutesGuard` covers generator equality, public-route coverage, protected-route exclusion, canonical-origin validation and the `prebuild` hook. ESLint `0` errors; `npm run build` clean. It also removed the ineffective dynamic `featureFlagService` import in `AppBootstrap` (the singleton was already statically bundled elsewhere), eliminating Vite's `INEFFECTIVE_DYNAMIC_IMPORT` warning.

## Batch 21 — canonical origin covers the built document head (N1128, 2026-12-21)

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1128 | SEO / sharing | Low | Fixed | A crawler or share card could read the Firebase Hosting origin as canonical even when the app was served from the product domain, splitting search equity and social previews. | The crawler generator knew about `SITE_ORIGIN`, but `index.html` kept a hard-coded canonical, `og:url`, `og:image`, `twitter:image` and JSON-LD URL. | `rewriteOrigin()` rewrites every default-origin occurrence, and a build-only Vite `transformIndexHtml` plugin applies it when `SITE_ORIGIN` / `VITE_SITE_ORIGIN` is set. The default build keeps the Firebase origin; production sets the canonical one. | `sitemapPublicRoutesGuard` |

**Verification for Batch 21 (2026-12-21):** full Jest `426/426` suites, `4,182` passed, `5` skipped, `0` failed; a build with `SITE_ORIGIN=https://arvdoul.com` produced canonical, `og:url`, `og:image`, `twitter:image` and JSON-LD URLs on that origin plus matching crawler files; the default build remains on the Firebase origin. ESLint `0` errors; bundle `10,186.4 KiB` across `299` chunks.

## Batch 22 — wallet honesty, session-key reset and inbox read cache (N1129-N1130, 2026-12-21)

| ID | Feature | Severity | Status | User impact | Root cause | Repair / next action | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1129 | Wallet | Medium | Fixed | A corrupt numeric balance or lifetime total rendered `NaN`, and `getTransactions` accepted an unbounded `maxResults`. | raw `Number()` coercion and no page clamp | `finiteOrNull` keeps unknown values `null`; an absent hold means 0, an invalid hold means availability unknown; level uses the shared `resolveLevelValue`; the ledger page is capped at 100. | `walletOverviewHonesty` |
| N1130 | Security / session reset | High | Fixed | Sign-out called `clearCache()`, which called a non-existent `unlockedPrivateKeys.clear()`; the `TypeError` stopped the rest of the reset, leaving unlocked E2EE keys and session caches in memory. | `SessionPrivateKeyMap` exposed set/get/delete but not clear | added `SessionPrivateKeyMap.clear()` and a regression test that seeds a key, clears the cache and asserts it is gone. | `inboxUnreadCache` |

**Verification for Batch 22 (2026-12-21):** full Jest `428/428` suites, `4,190` passed, `5` skipped, `0` failed; wallet numeric tests, inbox unread activity-cache tests and the private-key reset test pass. ESLint `0` errors; build clean at `299` chunks / `10,187.8 KiB` (entry `342.1 KiB`).

## Batch 23 — App Check coverage on every callable (N991, 2026-12-23)

Every top-level `functions/*.js` callable now passes `callableOptions()` to
`functions.https.onCall(...)` — 239 call sites across 29 modules, including the
multi-line `.https\n.onCall(...)` form. With `ENFORCE_APP_CHECK=true`, App Check
is therefore enforced on every endpoint instead of the earlier subset; with the
flag unset the runtime stays attestation-optional, so local/emulator work is
unchanged. The remaining work is deployment, not code: ship
`VITE_FIREBASE_APPCHECK_SITE_KEY` to the client and set `ENFORCE_APP_CHECK=true`
for the functions deployment.

**Verification for Batch 23 (2026-12-23):** `appCheckCallableCoverageGuard`
(`2` tests) fails any bare callable or module without the shared options import;
`callableAuthGate`, `deployIntegrity`, `functionsContract`,
`functionsInventoryGuard` and the new guard pass (`5` suites, `43` tests);
`node --check functions/*.js` and ESLint are clean.

## Batch 24 — frontend master inventory, surface tokens and image-editor contrast (N1131-N1133, 2026-12-23)

| ID | Area | Severity | Status | Defect | Root cause | Fix | Guard |
| --- | --- | --- | --- | --- | --- | --- | --- |
| N1131 | Image editor / light theme | High | Fixed | The image editor's light theme set `--text` to `var(--arv-surface-raised)` — a near-white surface token used as text on the light canvas (`#E7E6FD`), producing roughly 1.1:1 contrast. | A surface token was mistaken for a text token in the local editor palette. | Both editor themes now read `--arv-text-primary` / `--arv-text-secondary` / `--arv-text-muted`; the canvas colours come from `tokens.color.bg`. | `createPostDarkThemePolish` |
| N1132 | Design system | High | Fixed | 29 JSX modules hardcoded app-surface hexes (`#08102C`, `#0B143D`, `#060B24`, `#0E1638`, `#04081D`, …) that bypassed the dark/light token system. | Local surface values accumulated across editors, admin, wallet, chat, video and profile overlays. | Replaced with `--arv-canvas*` / `--arv-surface-*` semantic variables; layered values use `color-mix()` where opacity was intended. `ImageEditor`'s paint palette remains tracked debt. | `surfaceTokenDriftGuard` |
| N1133 | Frontend architecture | Medium | Fixed | There was no authoritative route/module inventory, so a new route or screen could disappear from design coverage silently. | The large `AppRoutes.jsx` and 276 screen/component modules were only visible by reading the tree. | Added AST-generated `frontend-route-inventory.json` (178 routes) and `frontend-component-inventory.json` (163 screens, 78 components, 34 overlays, 1 layout), plus `FRONTEND_MASTER_BLUEPRINT.md`. Guards fail when a live route or module is unlisted. | `frontendInventoryCoverageGuard`, `frontendComponentInventoryGuard` |

**Verification for Batch 24 (2026-12-23):** full Jest `432/432` suites, `4,200` passed, `5` skipped, `0` failed; ESLint `0` errors; build clean at `299` chunks / `10,188.8 KiB` (entry `342.1 KiB`). Public intro, login, about and 404 were rendered in dark and light where available; authenticated visual verification remains pending.
