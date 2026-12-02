# Arvdoul System Dependency Map

**Project:** Arvdoul (Vite + React SPA + Firebase Auth / Firestore / RTDB / Storage / Cloud Functions / Algolia / Stripe)  
**Scope:** End-to-end cross-subsystem dependency topology verified against the live codebase (`src/`, `functions/`, `firestore.rules`, `storage.rules`, `firestore.indexes.json`).

---

## 1. Core Shared Contracts (`src/shared/` -> `functions/`)

`scripts/sync-shared-config.mjs` (validated by `src/__tests__/sharedConfigSync.test.js`) keeps `src/shared/*.cjs` byte-identical to `functions/*.cjs` because Cloud Functions deploys only `functions/`:

| Canonical Module | Client Consumers | Server Consumers | Responsibility |
| --- | --- | --- | --- |
| `src/shared/levelConfig.cjs` | `levelSystemService`, `monetizationService`, `CoinsScreen`, `WalletScreen`, `ConnectionsScreen`, `ProfileProgression` | `functions/levelSystem.js`, `functions/xpAward.js`, `functions/monetization.js`, `functions/withdrawalSettlement.js` | Level curve, `XP_RULES` + daily caps, `LEVEL_GATES`, `COIN_PACKAGES`, `SUBSCRIPTION_TIERS`, `GIFT_CATALOG`, `AD_REWARD_COINS`, `MIN_WITHDRAWAL_COINS`, `coinsToUsd` |
| `src/shared/featureFlagRegistry.cjs` | `featureFlagService`, `useFeatureFlag`, `<FeatureGate>` | `functions/featureFlags.js` | Platform kill-switch and feature flag registry; remote overrides stored in `feature_flags/{flag}` via admin-gated `setFeatureFlagOverride` |
| `src/shared/achievementCatalog.cjs` / badges | `achievementService`, `titleService`, `passportService` | `functions/levelSystem.js#evaluateAchievementsForUser` | Canonical achievement/title prerequisites and evaluation criteria |

---

## 2. Subsystem Dependency Matrix

### A. Identity, Auth, Profile & Privacy
- **Authority:** `src/context/AuthContext.jsx` (sole session UID authority, 1-shot `useUserSettings` per sign-in, generation-guarded realtime `users/{uid}` listener).
- **Read/Capability Spine:**
  - `src/services/profileCapabilityEngine.js#resolveCapabilities` -> single viewer-relation capability evaluator (`canViewIdentity`, `canViewFollowersList`, `canViewFollowingList`, `canViewFriendsList`, etc.).
  - `src/services/profileReadModel.js#projectProfileForViewer` -> enforces placeholder filtering (`pickHandle`, `pickDisplayName`, `resolveActorName`), `resolveAvatarUrl`, `resolveCreatorFlag`, `resolveVerifiedFlag`, `resolveRoyalFlag`, `unknownNumber`, and masks `IDENTITY_INFO_FIELDS` once.
- **Profile Persistence & Cache:**
  - `src/services/userService.js` <-> `users/{uid}` (public projection, PII-free), `users_private/{uid}` (email, phone, Stripe/KYC, `xpAwards`, `xpCounters`), `usernames/{handle}`, `previous_usernames/{handle}`.
  - `src/store/profileStore.js` (`hydrateOwnerSnapshot` keeps owner bio/fields synced; `follow`/`cancelFollowRequest` reconcile private-account `requested` state).
  - `src/utils/localContentCache.js` (`readWarmProfile`/`writeWarmProfile`, `readWarmConnections`/`writeWarmConnections`, viewer-scoped L2 cache).
- **Storage & Rules Coupling:**
  - `firestore.rules` blocks client writes to `SERVER_AUTHORITATIVE_FIELDS` (`level`, `experience`, `coins`, `lockedCoins`, `isVerified`, `isCreator`, `metrics`, `activeTitle`, etc.) and restricts `users_private` to owner/admin.
  - `storage.rules` enforces `{namespace}/{ownerUid}/{fileName=**}` ownership and explicit `allow delete`.

### B. Social Graph & Discovery (`ConnectionsScreen`, `RankingsScreen`, `ReputationScreen`)
- **Single Graph Spine:** `src/services/socialGraphService.js`
  - Pair checks: `getRelationship(viewerUid, targetUid)` (actor-scoped list queries on `blocks`/`mutes`/`restricts`, never point-reads of absent safety docs or `documentId() in` on safety collections).
  - Batch reads: `getEdgeSet`, `hydrateProfiles` (chunks `documentId() in` to <=30).
  - Bounded lists: `listEdges`, `listConnections` (cursor-paged, `startAfter`), `getHiddenAuthorIds` (union of `blocked` + `blocked_by` + `muted`).
- **Private Follow Workflow:** `follows/{from}_{to}` cannot be self-created when target `isPrivate == true`; `followUser` writes `follow_requests/{from}_{to}` (`status: 'pending'`), approved/declined by target owner in `NotificationsScreen` -> Follow Requests tab.
- **Mutually Filtered Content Consumers:** `feedService`, `videoService`, `storyService`, `commentService`, `messagesService`, `rankingService`, `functions/feed.js`, `functions/stories.js`, `functions/video.js`, `functions/notifications.js`.

### C. Content, Engagement, Polls, Q&A & Comments
- **Posts & Media:** `CreatePost.jsx` -> `firestoreService.createPost` -> `functions/feed.js#fanoutPostOnCreate` (or `status: 'scheduled'` -> `functions/scheduledPosts.js#publishScheduledPosts`).
- **Engagement Counters:** Sharded `posts/{postId}/likes|saves|reactions/{uid}` and `counter_shards`; client reads viewer state via `getPostViewerState` / `getLikedPostIds` (never shared-doc `isLiked` booleans). Scheduled `functions/postCounters.js#aggregatePostCounters` mirrors sums onto `posts/{id}.stats`.
- **Polls:**
  - Post-embedded polls (`PostCard/PollCard.jsx`): `callableService` -> `functions/polls.js#votePostPoll` (validates `closesAt`, normalizes string/object options, enforces `post.poll_votes/${uid}` or `${uid}_${optionId}`, awards `civic_vote_cast` XP via `awardXpSafe`).
  - Standalone civic polls (`Polls/PollsScreen.jsx`): `functions/polls.js#votePoll` + `getMyPollVotes` (server-side expiry check on `status === 'closed'` and `endsAt || closesAt`; refuses un-settled wagers).
- **Q&A:** `PostCard/QuestionCard.jsx` -> `functions/questions.js` (`castAnswerVote` / accept best answer; `getVoteDelta` tracks non-negative upvote counter changes).
- **Comments:** `src/services/commentService.js` + `src/screens/CommentsDrawer.jsx` + `functions/comments.js` (filters hidden authors inside `getCommentsByPost`, `getReplies`, `subscribeToPostComments`; supports `newest`, `oldest`, `top`, `best`, `controversial` sorting; rate-limit checking purely in-memory on client so server-only `rate_limits` is never probed).

### D. Progression, XP, Coins & Economy
- **Server-Authoritative XP & Level Engine:**
  - `functions/xpAward.js#awardXp`: transactional read of `users/{uid}`, `users_private/{uid}`, and `idempotency_ledger/xp_${uid}_${action}_${source}` (90-day TTL); daily caps & `xpAwards` pruning; anti-downgrade `Math.max(Number(dataDoc.level) || 1, after.level)`; double-entry `ledger_entries` + `coin_transactions` + `system/coin_supply` increment on `level_up_reward`; legacy `privBal.coins + coinReward` preservation; triggers `writeNotification` + `evaluateAchievementsForUser`.
  - `functions/levelSystem.js`: `awardExperience` (verifies `like_received` / `follow_received` edges via `resolveRecipientXp`), `recordActiveDay` (streak + `daily_login` + 7-day `streak_milestone`), `evaluateAchievementsForUser` (uses `computeUserMetrics`, anti-downgrade level floor).
- **Coin Economy & Withdrawals:**
  - `functions/coinBalance.js` (`readCoinBalance`, `writeCoinBalance` bridging `users_private/{uid}` + `users/{uid}` legacy accounts).
  - `functions/monetization.js` & `functions/withdrawalSettlement.js#settleWithdrawal` (Stripe Connect verified from `payout_settings`, double-entry ledger, explicit legacy `bal.data?.coins === undefined` fallback on settlement, idempotent `rejectAndRelease`).
  - `src/services/monetizationService.js` + `src/services/adMobService.js` + `src/screens/CoinsScreen.jsx` + `src/screens/Economy/WalletScreen.jsx`.

### E. Vibes / Stories & Citizen Network
- **Vibes Creation & Playback:** `CreateStory.jsx`, `VibeMediaEditorPanel.jsx`, `VibeDrawingCanvas.jsx`, `VibeTextOverlayEditor.jsx`, `VibeAudienceModal.jsx`, `VibePreviewAndPublishModals.jsx`, `VibeArchiveModal.jsx`, `StoriesScreen.jsx`, `src/services/storyService.js`, `functions/stories.js`.
- **Storage & Rules:** `stories/{userId}/{storyId}/...` and `highlights/{id}/highlightStories` guarded by `vibeVisibleToViewer`, `vibeNotBlocked`, and `profileSectionReadable`.
- **Citizen Network / Rankings / Reputation:** `rankingService.js` (derives real leaderboards from `users` & `communities`, filters hidden authors via `socialGraphService.getHiddenAuthorIds`), `RankingsScreen.jsx`, `ReputationScreen.jsx`, `PassportScreen.jsx`.

### F. Messaging, WebRTC Calls & Notifications
- **Messaging Spine (`src/services/messagesService.js`):**
  - Thread guard: `getConversation` checks `_isDirectBlocked` on both live & cache-first reads (`groups`/`channels` exempt).
  - Permission check: `checkMessagePermission` -> checks mutual blocks first (`messaging/blocked`), then `allowDMs` (`nobody` / `friends_only`), honoring accepted `message_requests/{a}_{b}` (`_hasAcceptedMessageRequest`) before returning `messaging/privacy`.
  - Send pipeline: offline queue (`OfflineMessageQueue` owner-scoped) -> duplicate dedupe (`message_dedupe`) -> `_enforceThreadDepth(conversationId, threadId)` -> media upload (`messages/{conversationId}/{messageId}.{ext}`, `storage.rules` guarded with `firestore.exists(...)`) -> atomic batch/transaction (`messages`, `last_messages`, `conversations`, `message_dedupe`) -> server trigger increments unread shards -> `notificationsService.sendNotification` / `sendMessageRequest` notifications.
  - System timeline events (`_sendSystemMessage`): stamps `isDeleted: false` so `where('isDeleted', '==', false)` queries include `group_created`, `user_left`, `participants_added`, `role_changed`, etc.
  - Read receipts / unread reset (`markConversationAsRead`): reads all 10 `unread_counters` shards before any write; skips zeroed shards.
  - Inbox cursor pagination (`getUserConversations`): skips injected `isAd` entries when computing `nextCursor`.
- **WebRTC Calls (`callService.js`, `IncomingCallBanner.jsx`, `CallScreen.jsx`, `functions/calls.js`):**
  - Caller invokes `startCall` -> server callable `initiateCall` (checks call privacy, blocks, rate limits, writes `calls/{id}` with `participants`, `calleeIds`, `expiresAt`, `iceServers`, `callType`).
  - Callee receives realtime alert via `IncomingCallBanner.jsx` (`watchIncomingCalls`) -> navigates with `?incoming=1&callId=...&type=...`.
  - `CallScreen.jsx` resolves `const isCaller = !isIncoming` (matching server `callerId`), uses `svc.getIceConfiguration(serverIceConfig)` for STUN/TURN, handles all `CALL_TERMINAL_STATES`, and tears down via `finishCall` -> `respondToCall('cancel'|'reject'|'end')`. `functions/calls.js#expireStaleCalls` times out stale ringing calls.
- **Notifications (`notificationsService.js`, `NotificationsScreen.jsx`, `functions/notifications.js`, `functions/notificationWriter.js`):**
  - Unified delivery & DND/category preference check via `notificationWriter.shouldDeliver` + `pushQueue.enqueuePush` + mutual block check in `sendNotification`.
  - `removePushToken` guards `this.messaging && this.messagingMethods?.deleteToken` when FCM is unavailable.
  - `GroupInfoScreen.jsx` hydrates missing members via batched `socialGraphService.hydrateProfiles`.
