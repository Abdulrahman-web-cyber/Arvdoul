# AGENTS.md

## Project
Arvdoul — Vite + React SPA with Firebase (Firestore/Auth/Storage), Cloud Functions, and Jest.

## Commands
- Dev: `npm run dev`
- Build: `npm run build`
- Lint: `npm run lint`
- Test: `npm test` (requires `NODE_OPTIONS=--experimental-vm-modules`, already set in the script)
- Record measured test counts: `npm run test:record` (writes `docs/verification/latest-run.json` and updates README/status/audit; `docsVerificationCounts` fails on drift)
- Edge checks: `npm run check:edge` (Deno lint, 10 runtime tests, and `deno check` over all 7 entrypoints)
- Bundle budget: `npm run check:bundle` (also runs as `postbuild`; 750 KiB per chunk / 11 MiB total JS)

ESLint reports 0 errors. `react/jsx-uses-vars` is enabled, so JSX-used components are no
longer flagged; the remaining `no-unused-vars` warnings are genuine leftovers (mostly
`catch (e)` params and dead locals), not the old JSX false positives. Only treat errors
as failures.

## Single sources of truth
- **Settings**: `src/services/settingsService.js` owns persisted user settings
  (`DEFAULT_SETTINGS`, `mergeSettings` deep-merge, `updateSetting` with optimistic write +
  rollback, `clearApplicationCache`). Always go through this service — do not add parallel
  local-state settings. Every key here must be *read* somewhere; a toggle that only persists
  is theatre. `privacy.profilePrivate` and `notifications.spatialAudio` /
  `playback.streamQuality` were removed for exactly that reason (profile privacy belongs on
  the profile; there is no spatial-audio graph or bitrate ladder) — do not re-add them.
  Settings are read **once per sign-in** by `useUserSettings` (mounted inside `AuthProvider`),
  not subscribed: a per-session listener is a billing change the cost guard rejects, and
  nothing applies a cross-device settings push. The old `subscribeToSettings`/`unsubscribe`
  pair had no caller and was deleted — do not reintroduce it without a real consumer and a
  corresponding `firebaseCostBaseline.json` decision.
- **Settings UI**: `/settings` (`src/screens/SettingsScreen.jsx`) is the canonical settings
  screen. `/profile/settings` redirects there. Do not reintroduce a second settings screen.
- **Profile creation is idempotent.** `createUserProfile` is also the retry path for a
  pending profile. Completion is monotonic (an existing `isProfileComplete: true`
  survives a stale `false` payload), and an existing account is renamed only when
  the caller passes `allowUsernameChange: true` — `SetupProfile` does, because the
  user chose the handle on that form; a pending-profile recovery does not. A replay
  after onboarding must not send a finished user back to setup or replace their
  handle. `profileCreationAndReadIntegrity.test.js` pins both.
- **Profile field constraints/validation**: `src/config/profileContracts.js`
  (`PROFILE_CONSTRAINTS`, `VISIBILITY_SCOPES`, `DEFAULT_PROFILE_PRIVACY`,
  `validateProfileUpdate`). Reuse these instead of hardcoding limits or duplicating validators.
- **Profile sharing**: `src/utils/shareUtils.js` (`shareProfile`, `getProfileUrl`,
  `getProfileHandle`, `copyToClipboard`). All share entry points must use it so links resolve
  consistently. Do not rebuild `${origin}/profile/${id}` by hand — use `getProfileUrl`.
- **Viewer-scoped like/save state lives in the viewer's own documents, never on
  the shared post/video document.** No writer sets `post.isLiked`/`likedByMe`/
  `hasLiked`/`savedBy`/`userReaction` or `video.isLiked`/`isSaved` — a
  `posts/{id}`/`videos/{id}` doc carries only aggregate counters. The truth is
  `posts/{id}/likes|saves|reactions/{uid}`, `users/{uid}/liked_posts`,
  `users/{uid}/saved_videos/{videoId}` and `videos/{id}/likes/{uid}`. Read it
  through `firestoreService.getPostViewerState` / `getLikedPostIds` and
  `videoService.getViewerVideoState` / `_hydrateViewerVideoState`. Seeding a
  heart/bookmark from the shared-doc flag always reads false (and a re-like then
  double-counts, because the server counter already includes the viewer's like);
  `viewerLikeStateRealityGuard.test.js` and `postCardFieldRealityGuard.test.js`
  (guards job) fail on a regression.
- **Profile read model / capabilities**: `src/services/profileCapabilityEngine.js` decides
  access (`resolveCapabilities`); `src/services/profileReadModel.js` owns the derivation every
  profile surface needs — placeholder name/handle rejection (`pickHandle`, `pickDisplayName`,
  `deriveHandle`), avatar fallback (`resolveAvatarUrl`), count/level coercion
  (`resolveCount`, `resolveLevelValue`), the standing-score clamp (`readStandingScore`),
  creator/verified flags (`resolveCreatorFlag`,
  `resolveVerifiedFlag`), the royal-standing decision (`resolveRoyalFlag` /
  `resolveActiveTitleId` — the server stores `activeTitle` as an **object**
  `{id,name,…}`, so a raw `activeTitle === 'duke'` string compare is always
  false) — and applies the capability decision exactly once
  (`projectProfileForViewer`). `ProfilePublicScreen`, `ProfilePreviewScreen`,
  `ProfileMyScreen` and `passportService` must consume these, never re-derive privacy with a
  `capabilities.canViewX ? … : null` ternary, hardcode `LEVEL_GATES.creatorProfile`, or
  re-implement the `user_`/`creator` placeholder filter. Every privacy scope the UI exposes
  must be resolved by `resolveCapabilities` and masked by the projection — a scope that is
  settable but never read (as `profileInfo` once was) is a dead control. `projectProfileForViewer`
  masks the descriptive identity card (`IDENTITY_INFO_FIELDS`: bio/location/website/… via
  `canViewIdentity`) and the account identity (`displayName`/`username`/`photoURL`) is never
  masked, so the follow/block affordance keeps working. `AboutScreen` renders the projected
  profile, not the raw one. `userService.getUserProfile` resolves
  only the relation flags and delegates the decision to the engine + projection — it must not
  call `canViewProfileSection` itself. `profileReadModel.test.js` and
  `userServicePrivacyProjection.test.js` fail CI if any surface regresses; both are in the
  hard-failing `guards` CI job.
- **Profile surfaces fail closed.** A profile component must treat an absent capability map
  as "denied", never `capabilities?.canViewX ?? true` / `?? isOwner` — a missing prop must not
  leak follower counts or economic status (`ProfileMetricsGrid` is the reference). A "view as
  public" preview must resolve the *real* relationship from `profileStore.followStatus`; it
  must never assert `isFollowing: true` to fake a viewer, which reports `canUnfollow` for a
  stranger and hides the Follow button. `EditProfileScreen` resolves creator standing through
  `resolveCreatorFlag`, not a raw `userLevel >= LEVEL_GATES.creatorProfile` check.
  `ProfileHeader.jsx` / `ProfileStats.jsx` / `ProfileCivicCard.jsx` were removed as dead
  (superseded by `ProfileHeroSection`); do not resurrect them.
- **Friendship**: `userService.areFriends(a, b)` is canonical. `_areMutualFriends` only
  delegates to it; treat both names as one implementation, never fork the logic.
- **Private-account follow requests are a distinct state.** A follow against a
  private target creates a `follow_requests/{from}_{to}` row with status
  `pending` — it does NOT create a `follows` edge or move any counter.
  `userService.followUser` returns `{ requested: true, requestStatus: 'pending' }`
  in that case, and `getFollowStatus` returns `requestStatus: 'pending'`.
  `profileStore.follow` must reconcile that result (never claim `isFollowing`
  or a `+1` follower count), the follow control must render a `requested` state,
  and `profileStore.cancelFollowRequest` / `userService.cancelFollowRequest`
  let the requester withdraw. Treating a pending request as a completed follow
  fabricates both the edge and the count. The owner approves or declines from
  the notifications screen's *Follow Requests* tab
  (`getFollowRequests` → `approveFollowRequest` / `declineFollowRequest`); a
  `follow_request` notification is only a signal, never an actionable document.
- **Social graph**: `src/services/socialGraphService.js` is the single source for
  relationship resolution and graph lists. Use `getRelationship` (one pair), `getEdgeSet`
  (batch; it chunks `documentId() in` to 30 and never scans the viewer's whole graph),
  `listEdges`/`listConnections` (bounded, index-backed, cursor-paged) or `hydrateProfiles`
  (batched `users` reads — never one `getUserProfile` per follower). Never write a new
  `getDocs` that scans `follows`/`blocks`/`mutes`/`restricts` or the viewer's graph. A
  single existence check may still be a direct point read (`userService.getFollowStatus`,
  `isBlocked`, `isMuted`, `isRestricted`) — that is one read, not a scan. `userService`
  delegates every graph *list*/batch method to the spine and `getUserProfile` resolves its
  relation through it. Every graph mutation funnels through `_invalidateUserCache`, which
  calls `socialGraphService.invalidate` — do not add a mutation that skips it.
  Blocks/mutes/restricts are party-readable only (`firestore.rules`); a world-readable
  safety collection is an enumeration leak. A **mute must hide the author's content from
  the feed** (a mute that only persists is a dead control): `feedService._getHiddenAuthorsCached`
  unions the `blocked`, `blocked_by` (reverse block), `muted` and `restricted` edge lists through the spine,
  and every feed builder drops those authors — do not filter `blocks` alone, and do not read
  only the outgoing block direction. A block additionally denies messaging and profile access;
  a mute is a viewer preference only. Reuse `socialGraphService.getHiddenAuthorIds(uid)` (the
  union of blocked + blocked_by + muted + restricted, bounded, fails closed) rather than re-reading the three
  edge lists per surface — suggestions (`getSuggestions`) and the Sparks video fallback
  (`videoService.getVideoFeed`) already do. **A block hides content in both directions**: any
  surface that hides a blocked author must union the outgoing and reverse lists — use
  `userService.getBlockedUserIds(uid)` (blocked + blocked_by) for an id set, not the
  outgoing-only `getBlockedUsers`. Comments (`CommentsDrawer`), the home feed's own optimistic
  filter (`HomeScreen`) and search all read both directions; `getBlockedUsers` is only correct
  for the manage-my-blocks screen (`BlockedAccountsScreen`), where you legitimately list only
  the blocks you created. A private account's content is readable by
  its **approved followers**: `postReadableByViewer`/`postListableShape` gate on
  `authorContentVisible()` (public author OR `followEdgeExists(uid(), authorId)`), and the
  `follows` create rule forbids self-creating an edge to a **private** target
  (`targetIsPrivate()`) — that edge is written only by the owner on approval, so the edge
  proves consent. The profile-grid query must omit the `authorIsPrivate == false`
  constraint for an approved-follower view (`getPostsByUser({ constrainAuthorIsPrivate })`
  from `profileStore`) and keep it otherwise; the public shape is backed by the
  `posts(authorId, authorIsPrivate, status, visibility, isDeleted, createdAt)` index.
  Do not re-add a bare `authorIsPrivate == false` gate to the post read rules.
- **A block hides the direct thread itself, not just its inbox row.**
  `messagesService.getConversation` (the single thread read entry point —
  `getMessages`, `subscribeToConversation`, `reactToMessage`, `deleteMessage`,
  `editMessage` all route through it) gates a `direct` conversation between a
  blocked pair on both the fresh read **and** the cache-first path, via
  `_isDirectBlocked` (one cached `getRelationship`). Without it the inbox filter
  (`getUserConversations`, N245) could be bypassed by opening `/chat/:id`
  directly. Groups/channels are never gated (a block must not hide a whole group
  for one member); the gate fails open on a graph error so a blip cannot lock a
  user out of their own thread (N443, `messagingThreadBlockGate.test.js`).
- **Account deletion**: `userService.deleteAccount(uid)` schedules deletion locally and calls
  the `deleteUserData` cloud function. The cloud function name and the client method name are
  intentionally different — do not rename one to match the other.
- **Rules must not read a field they did not prove exists.** `get('x', []) == null`
  is never true (the default is an empty list), and the following
  `request.resource.data.x.size()` raises an evaluation error when `x` is absent,
  which denies the whole write. Use `request.resource.data.get('x', []).size()` /
  `get('x', '').size()` directly. A `list` rule also cannot call `get()` on a
  field the query does not constrain; `follows` therefore exposes the owner's
  following list and a target's public followers list, not a third party's
  following list (see `firestore.rules`).
- **Firestore rules must cover every collection the client reads/writes.** Notably
  `previous_usernames` (old username -> userId) is read when resolving share/QR links, so it
  needs an explicit `match` block; a missing block silently denies those reads.
- **Storage rules must cover every path the client writes, and the client must
  write the shape the rules can prove.** Every upload path is
  `{namespace}/{ownerUid}/...` so the rule proves ownership from the path
  (`request.auth.uid == {userId}`); message media is the one exception and is
  participant-scoped at `messages/{conversationId}/{messageId}.{ext}`, gated by
  a cross-service `firestore.get(conversations/$(cid)).data.participants`.
  `storage.rules` used `avatars/{userId}/{fileName}` while the client wrote
  `avatars/{uid}` (2 segments — unmatched, denied) and had **no rule at all**
  for `chat_media`/`comments/voice`/`events`/`group-photos`/`communities/avatars`/
  `audio_exports`, so nearly every upload failed `storage/unauthorized` (N170).
  Use `{fileName=**}` (it also matches the zero-segment form), keep size/content
  gates on `write` only, and give every namespace an explicit owner `allow
  delete` (a delete carries no `request.resource`, so a shared write gate throws
  and the delete is denied). Never add a namespace without a rule and a client
  path with the owner segment; `storageRulesPathAlignment.test.js` (hard-failing
  `guards` job, static + live emulator) fails if the two drift.
- **Graph edge reads must be the shape the rules can prove.** `blocks`/`mutes`/
  `restricts` authorise on `resource.data.<actorField> == uid()`; Firestore rules are
  not filters. A `documentId() in [...]` list read cannot prove that condition, and a
  point read of a *missing* edge (`resource == null`) makes `resource.data.<field>`
  throw, so the read is denied. Never list-read these collections by id, and never
  point-read a possibly-absent safety edge — a denied `get` fails open to "not
  blocked". Answer "is there an edge?" with an actor-equality + other-party `in` list
  read (empty result = no edge). Use `socialGraphService.getEdgeSet`/
  `getRelationship`; if you add a collection read, use that shape, add the composite
  index, and cover it in `socialGraphEdgeReadRules.test.js`. Do not "fix" this by
  allowing `get` on a null `resource` in the rules — that turns a point read into an
  edge-existence oracle for arbitrary pairs.
- **Post author standing**: `authorId`/`authorName`/`authorPhoto`/`authorIsPrivate` are
  the only author fields on `posts/{uid}`. Standing (verified / creator / premium) lives
  on `users/{uid}` and is resolved for a page of posts by
  `src/hooks/useAuthorStanding.js` (batched `socialGraphService.hydrateProfiles`) and
  passed to `PostCard` as `authorStanding`. Never read `post.authorLevel` or
  `post.isVerified` — no writer sets them, so the badge/gift gate would be permanently
  dead. `postAuthorStandingGuard.test.js` (guards job) enforces this.
- **Avatar field**: `photoURL` is the only stored avatar field on `users/{uid}`.
  `profilePicture` is accepted as an input alias by `validateProfileUpdate` and folded onto
  `photoURL` — never write `profilePicture` to Firestore.
- **Admin grant**: `admins/{uid}` is the canonical admin grant, checked by both
  `firestore.rules` `isAdmin()` and `functions/auth.js`. The collection is not
  client-readable. Use `callableService.fetchAdminStatus()` to learn your own status.
- **Cloud Function auth/admin helpers**: `functions/auth.js` is the single definition
  (`getUserIdFromContext`, `isAdmin`, `checkIsAdmin`, `assertAdmin`). Do not re-declare
  `isAdmin` in a module — a divergent check means an account can be admin for one endpoint
  and not another.
- **Server content reads must filter blocks in both directions.** `functions/feed.js`
  `resolveHiddenAuthorIds(uid)` and `functions/stories.js` read `blockerId == uid` **and**
  `blockedId == uid`; `functions/video.js#getVideoRecommendations` (the "watch next" rail)
  filters hidden authors on both its paths, and `functions/notifications.js#sendNotification`
  skips delivery when either `blocks/{sender}_{recipient}` or `blocks/{recipient}_{sender}`
  exists (a block must cut the notification/push channel too, not just the feed). A server
  read that only queries `blockerId == uid` (or skips the filter entirely) serves a blocker's
  content straight back to the party they blocked — the authoritative read must match the
  client's mutual-block model. `functionsModerationFilterGuard.test.js` (guards job) pins
  this; add a new read path to it rather than re-deriving the two-direction query.
- **Every client content surface filters the same hidden set.** Use
  `socialGraphService.getHiddenAuthorIds(uid)` (blocked + blocked_by + **muted** + **restricted**) or
  `userService.getBlockedUserIds(uid)` (blocked + blocked_by, ids only) — never read
  `blocks`/`mutes` directly, and never filter only the outgoing direction. Covered surfaces:
  home/service feed, Sparks video feed, the post `CommentsDrawer`, the `VideoComments`
  sheet (Sparks/Reels/VideoDetail — comments **and** replies), the story/Vibe strip
  (`storyService.getStoriesFeed` + `subscribeToFeed`, matching the fan-out's `ownerId`),
  search, and friend suggestions. **The comment thread filters inside `commentService`, not
  only in the drawer**: `getCommentsByPost` (Firestore + local-cache merge), `getReplies`
  and `subscribeToPostComments` each resolve the viewer (`options.viewerId` or the live
  session) and drop hidden authors, so `PostCard`'s preview and the live subscription are
  covered too — a component-level filter alone left mutes unenforced and the realtime path
  unguarded. A surface that renders user content without one of these is the recurring
  N22x bug class (`commentBlockFiltering.test.js`, guards job, pins the three comment
  paths). Direct detail reads are content surfaces too: `getCommunity`, `getEvent`,
  `getLiveStream`, `getSpaceById` and the event roster resolve the hidden set against the
  owner/organizer/host and fail closed; a viewer-scoped cache must be keyed by viewer
  (`detailSurfaceHonestyGuard.test.js`).
- **Public shell and discovery material**: `src/screens/Public/PublicPageLayout.jsx` owns the
  public header/footer, including the mobile navigation disclosure (`aria-expanded` /
  `aria-controls`, closes on route change and Escape). Pass `plain` for editorial pages that
  own their section rhythm (`AboutScreen` does). Explore, the search modal/suggestions/
  trending cards, Settings sections, the Home feed selector, the notification helper banner
  and `IncomingCallBanner` use the shared `arv-glass-*` tiers; do not re-open a
  `blurEnabled ? 'bg-white/95 backdrop-blur' : …` branch on those surfaces. The consent bar
  is compact by default and expands only for preferences — keep it from covering the page
  footer. `publicAndDiscoveryUiPolish.test.js` (guards job) pins these contracts.
- **Design system / brand gradient**: `src/design-system/tokens.js` (+ `tokens.css`,
  `tokens.json`) is the single source of truth for the brand. Import `BRAND_GRADIENT`
  (or read the `--arv-*` CSS vars) — never re-declare the gradient literal or the
  `#8B1EF3`/`#4431F7`/`#055BFB`/`#0088FF` hexes. The old divergent family
  (`#B416DB`/`#872FE2`/`#4B6BFF`/`#0EA3E6`) is banned **in hex and `rgba()`
  decimal form** (`rgba(180,22,219)` etc.), as is the legacy BlueViolet violet
  `rgba(138,43,226)` and the rogue `from-purple-600 via-pink-600 to-cyan-500`
  gradient; `designTokenDriftGuard.test.js` (hard-failing `guards` job) fails if
  any reappears, if a non-design-system module re-declares the canonical literal,
  if the `ThemeProvider` palettes (`src/context/themePalettes.js`) stop deriving
  from the tokens, or if `tokens.js`/`tokens.css`/`tokens.json` drift. A
  `arv-glass-*` class owns fill/border/shadow/blur; adding a raw `bg-white`/
  `bg-[var(...)]` in the same `className` silently overrides it, and
  `liquidGlassTokenUsageGuard.test.js` (guards job) fails on that.
  Signup/login/onboarding keep their own 125deg/52% geometry by policy.
- **Semantic visual foundation**: screens compose `.arv-page`, `.arv-surface-card`,
  `.arv-surface-overlay`, `.arv-surface-inset`, `.arv-field`, `.arv-type-*`,
  `.arv-ambient-wash` and `.arv-container` from `src/styles/tailwind.css` instead of
  re-declaring canvas/card/input values. The CSS values resolve to `--arv-*` tokens;
  `ThemeProvider` derives its spacing/radius/duration/surfaces from the same `tokens`
  object. Glass is the `.arv-glass-a..f` tier system (liquid → frosted → solid) with a
  Lite Mode fallback — do not add a component-local `backdrop-blur` + `rgba` stack.
  Dialog scrims use `.arv-media-overlay`; modal panels use `.arv-glass-f` (the
  Material F tier) and popovers `.arv-glass-d`. A raw `bg-black/60…80` scrim is a
  token bypass, not a style choice — `dialogA11y.test.jsx` fails if a migrated
  overlay loses its semantic token surface. The glass tiers carry a tokenised
  diagonal specular sheen, a soft counter-sheen and an inner bottom undershine
  (`--arv-glass-sheen*`, `--arv-glass-undershine`); do not approximate the liquid
  surface with a new gradient or `box-shadow` literal in a component.
  Bump `TOKEN_VERSION` and regenerate `tokens.json` on any visual token change.
- **Frontend inventory is a guard, not a spreadsheet**: `docs/frontend/frontend-route-inventory.json`
  and `docs/frontend/frontend-component-inventory.json` are the authoritative route/module
  coverage ledgers; `frontendInventoryCoverageGuard.test.js` and
  `frontendComponentInventoryGuard.test.js` (hard-failing `guards` job) fail when a live
  `<Route>` or a screen/component/overlay file is added without a row. `docs/frontend/
  FRONTEND_MASTER_BLUEPRINT.md` records the state model, evidence grades and workstream
  status. Never promote a row to `visually-verified` without rendered mobile/desktop,
  dark/light evidence. Themed app surfaces use `--arv-canvas*` / `--arv-surface-*`; the
  hardcoded dark/light surface hexes removed in the frontend token pass are pinned by
  `surfaceTokenDriftGuard.test.js` (including `ImageEditor`, whose text/surface roles now read
  the shared tokens). Remaining editor-only danger/warning/focus literals are tracked debt, not
  permission for a new parallel palette.
- **Feature flags**: `src/shared/featureFlagRegistry.cjs` is the canonical flag
  list (synced to `functions/featureFlagRegistry.cjs`, guarded by
  `sharedConfigSync.test.js`). Platform-wide overrides live in Firestore
  `feature_flags/{flag}` and are written ONLY by the admin-gated
  `setFeatureFlagOverride` callable (`functions/featureFlags.js`), which
  validates the name against the registry and audits to `moderation_logs`.
  `featureFlagService.setOverride()` is a device-local lever, not governance —
  never present it as an audit record.
  A flag that no surface reads is a false feature claim, not a flag:
  `featureFlagConsumption.test.js` (hard-failing `guards` job) fails if a
  registered flag has no `isEnabled` / `isFlagEnabled` / `useFeatureFlag` /
  `<FeatureGate flag>` consumer. Read flags through `src/hooks/useFeatureFlag.js`
  (reactive) or `src/components/Shared/FeatureGate.jsx`; the server reads through
  `functions/featureFlags.js#isFlagEnabled` (override > registry default,
  fail-closed). Only register a flag alongside the real code it gates — do not
  add a flag for a feature that does not exist yet.
- **Calls**: `src/services/callService.js` is the canonical call implementation
  (Firestore `calls/{id}` signaling, `participants` array, `CallScreen`).
  `messagesService` must not re-implement `startCall`/`acceptCall`/`endCall`;
  the `/call/:conversationId` route takes a **conversationId**, not a uid — a
  caller with only a uid must resolve the direct conversation first.
- **One call-document shape, one ring clock.** `functions/calls.js#initiateCall`
  is the only *creator* of `calls/{id}`; it writes `participants` (the full
  member list — the read rule proves `uid() in participants`, so a caller-only
  list makes the call unreadable to the callee), `calleeIds` (array),
  `ringTimeoutMs` and `expiresAt`. `functions/messaging.js#callSignaling` and
  `callService.ensureCall` only *join* an existing live document and must never
  create or overwrite one, or the caller bypasses `whoCanCall`, blocks, the
  participant cap and the rate limit. The ring watcher resolves
  `calleeIds` (never the singular `calleeId` alone) and skips a call past its
  deadline. `functions/calls.js#expireStaleCalls` (pubsub, 1 min,
  `limit(200)`) sweeps an expired ring and skips a call with `connectedAt`; an
  accept that arrives after `expiresAt` commits `timed_out` instead of rolling
  back. Backed by the `calls(status, expiresAt)` composite index.
- **Offline queues are owner-scoped.** Every per-service queue
  (`OfflineVideoQueue`, `OfflineMessageQueue`, `OfflineMonetizationQueue`,
  `OfflineNotificationQueue`, the shared `offlineQueue`) stamps the live session
  uid on each record, refuses to replay a record owned by another account, and
  exposes a `purge*ForOwner(uid)` that `purgeDepartingAccountQueues` calls on
  sign-out. A queue row without an owner replays under whoever is signed in when
  it drains — that is one account performing another account's writes.
- **Notification delivery is gated once.** `functions/notificationWriter.js
  #shouldDeliver` (category preference + DND, transactional types exempt) is
  called by `writeNotification` **and** `pushQueue.enqueuePush`, so a server
  producer (missed call, gift, join approval) cannot bypass the recipient's
  settings on either channel. The category map lives there and nowhere else.
- **`users/{uid}.metrics` is a server aggregate.** `functions/userMetrics.js`
  computes it, `evaluateAchievementsForUser` persists it on every evaluation
  (not only when an achievement is earned), and it is in
  `SERVER_AUTHORITATIVE_FIELDS` + the rules' server-authoritative list, so a
  client cannot mint engagement. Read it instead of summing a bounded sample of
  recent posts — a truncated sample reported as a total is a fabricated number.
- **Audit trail**: `functions/admin.js#writeAudit` appends to `moderation_logs`
  (admin-readable, server-write-only). `AdminAuditLogsScreen` reads that
  collection. `src/utils/AuditLogger.js` is a local IndexedDB queue and is not
  a server-side audit trail.
- **Scheduled posts**: a future `scheduledTime` makes `firestoreService.createPost`
  write `status: 'scheduled'`; `functions/scheduledPosts.js#publishScheduledPosts`
  (pubsub, every 5 min) is the ONLY writer that flips a due post to `published`.
  Do not add a second publisher, and do not surface a scheduled post (local
  optimistic cache, feed, notification) before it publishes. The composer must
  not offer a recurrence model — nothing schedules recurring posts.
- **Post expiry**: `posts/{id}.expiresAt` is a read-time gate, not a display
  preference. `src/utils/postLifecycle.js` (`isPostExpired`,
  `filterExpiredPosts`) is the single client helper; feed, profile, saved/liked,
  tagged, collections, search, Sparks and the Home warm cache must all apply it,
  and `functions/postAccess.js` already denies an expired post to every caller.
  The Algolia post record carries `expiresAt` so search can drop a record that
  expires between index writes. `functions/postLifecycle.js#archiveExpiredPosts`
  (pubsub, every 5 min, bounded 100) is the only writer that soft-deletes an
  expired post; it uses the `posts(isDeleted, expiresAt)` index and lets
  `userCounters.onPostWrite` move the count.
- **Admin gate**: `admins/{uid}` is not client-readable, so admin screens must
  call `fetchAdminStatus()` rather than `getDoc(doc(firestore, 'admins', uid))`
  (which always denies and silently shows the "no access" state).
- **Callables from the client**: go through `src/services/callableService.js`
  (`callFunction`, `FUNCTIONS`) rather than inlining `httpsCallable(getFunctions(), ...)`,
  so app binding and error normalisation stay consistent.
- **Callables are only reachable through the callable protocol.** A server-side
  `fetch`/Cloud Tasks POST to `cloudfunctions.net/<callable>` is rejected (a
  callable needs the JSON `data` envelope and an ID token), so such a pipeline
  silently no-ops. Server code must call the shared internal function in-process.
  `callableAuthGate.test.js` fails if any `functions/*.js` references a
  `cloudfunctions.net/<callable>` path, and if any callable (either export shape —
  `functions.https.onCall(` or destructured `onCall(`) lacks an auth check. When a
  Cloud Task calls an `onRequest` worker, verify the token the queue actually
  mints: an `oidcToken` is an OIDC token (`google-auth-library`), not a Firebase
  ID token.
- **Profile view analytics**: `functions/analytics.js` (`trackProfileView`) is the only
  writer of `profile_views` / `profile_analytics`; rules deny all client writes. Its
  shard key must stay byte-identical to `hashString()` in
  `src/utils/CountersManager.js` (the client sums `counter_shards` on read).

## Admin mutations are server-authoritative
An admin screen may read a collection directly only when the rules already grant
admins that read. Anything that *changes* state — or reads a collection that is
not admin-readable — goes through a callable in `functions/admin.js` that calls
`assertAdmin`, rate-limits, and writes `moderation_logs` via `writeAudit`:

- `adminListSupportTickets` / `adminResolveSupportTicket` — the support queue and
  agent replies (`support_tickets` is user-owned, so a client query cannot see
  every customer's ticket).
- `adminListModerationReports` — one server-side read over every collection in
  `REPORT_TARGETS`, so the queue cannot drift from the report routing table.
- `resolveUserReport` — report decisions (post/story/ad report types included).

Never add a second report collection without adding it to both
`functions/moderation.js` `REPORT_TARGETS` and `functions/admin.js`
`REPORT_COLLECTIONS`, and never log an admin action with the client-side
`AuditLogger` (it writes to a local IndexedDB queue, not to the server trail).

## Paid post boost is a real ranking signal
`functions/monetization.js#boostPost` debits coins, then writes both
`posts/{id}.boostData` and `boosted_posts/{postId}`. Both sides must stay wired:
the **viewer's** feed reads active promotions in
`feedService._getBoostedPosts` (bounded: `where('expiresAt','>',now)` +
`orderBy('expiresAt','asc')` + `limit`, then a per-post `get` that drops a
private/blocked/missing post instead of leaking it) and `_scoreAndRankPostsOptimized`
multiplies the score by `BOOST_RANKING_FACTOR`. `boostData` is server-owned: the
`posts` create rule requires `boostData == null` and the author-update carve-out
forbids it, so a client cannot self-grant a free promotion; `boosted_posts` is
signed-in read / `write: if false`, with a `(expiresAt, __name__)` composite
index and a TTL `expireAt`. An expired boost must be re-purchasable.
`postBoostWiringGuard.test.js` (guards job) fails if any layer regresses.

## Audio Studio
`src/screens/AudioEditor/` is a real Web Audio editor: `audioEngine.js` owns the
graph (clip sources → track gain/pan → EQ biquads → master → analyser), and the
transport, meters, spectrum and EQ curve all read from it. The project starts
empty — it only has clips once a decoded source is passed in route state. Do not
seed demo tracks, animate meters with `Math.random`, or claim an export succeeded
before `MediaRecorder` produced a blob.

## A service method is not a feature until a surface calls it
Server callables plus matching `communityService` methods sat unused for
channels (`getCommunityChannels`/`getChannelMessages`/`sendChannelMessage`),
paid-Spark unlocks (`payPerView`/`purchaseVideoAccess`) and live analytics
(`getUserLiveAnalytics`). Two of the four were also broken on inspection: the
community mute wrote one field over the other (`merge: true` merges top-level
keys, so `{ muted }` erased `mutedChannels` and vice versa) and nothing honoured
the flag, and `getUserLiveAnalytics` swallowed every error into zeroed totals —
a fabricated measurement. When wiring a dormant surface, read the handler
first: an unreachable path has usually never run once.

- **Channels** live in `src/components/Community/CommunityChannels.jsx` (mounted
  as the member-only *Channels* tab on the community screen). Message history is
  cursor-paged (`beforeId` + `hasMore`); announcement channels are read-only for
  non-staff, matching `sendChannelMessage`. The thread also tails the newest page
  through `subscribeToChannelMessages` (read-only, error callback, deleted docs
  forwarded as markers so a moderated message disappears), offers the
  community-level mute (`toggleMuteCommunity`), and exposes
  `moderateChannelMessage` pin/delete to staff (delete also for the author). The
  server re-checks every permission; the UI gate is not the authority.
- **Community mutes** are a preference in `user_settings/{uid}.communityMutes`
  and must be honoured by the server fan-out (`functions/communities.js`
  `sendChannelMessage` skips a member muted at community or channel level) — a
  mute that only persists is a dead control.
- **Paid Sparks** show a paywall instead of an error: `getVideo` refuses a PPV
  document (`video/access-denied`), so the screen reads
  `videoService.getVideoPaywallInfo` for the real price and unlocks through
  `purchaseVideoAccess`, which is the only coin-moving path.
- **Live analytics** must propagate read failures; the dashboard renders
  "unavailable" rather than zeros, and the query needs the
  `live_streams(userId, status, createdAt)` composite index.

`communityAndMonetizationGuard.test.js` (guards job) pins all four.

## Owner / admin bootstrap
`admins/{uid}` is server-write-only, so the first admin must be claimed:
1. Set `OWNER_EMAILS` (comma-separated) for the functions deployment and deploy functions.
2. Sign in as that owner with a verified email, open `/admin/access`, and press
   *Claim ownership* (calls `bootstrapOwner`).
3. From then on, use *Grant admin access* on the same screen
   (`grantAdmin` / `revokeAdmin` / `listAdmins`). The final admin cannot be revoked.

## An unverified email session is not a signed-in session
`firestore.rules#isVerifiedSession()` is the only definition of "authenticated" for
rules: `email_verified == true`, a `phone_number` (phone possession), or the
`custom` provider (Admin SDK/emulator). `isSignedIn()` returns it. Email/password
signup therefore **cannot** write a profile before verification —
`authService.createUserWithEmailPassword` stores `pending_profile_creation` and
`checkEmailVerification` creates the profile after `getIdToken(true)` refreshes the
claim. Callables bypass Firestore rules, so `functions/auth.js#getUserIdFromContext`
enforces the same claim by default; only `deleteUserData` opts out
(`{ allowUnverified: true }`) so a typo'd address can still delete itself. Never
add a second opt-out, and never read `context.auth.uid` directly in a callable —
use the helper. `accountSecurityHardening.test.js` (guards job) pins all of it.

## Group policy is admin-owned, not member-editable
`disappearAfter`, `disableReadReceipts`, `whoCanPin`, `whoCanAddMembers`,
`whoCanSendMessages`, `approvalRequired` and `mutedBy` are set by a conversation
admin only. A participant may append/remove their own uid in `mutedBy`, but may
not rewrite policy, and cannot change `message.type` or revive a `isDeleted: true`
message on update (pin/delete are moderator actions). System messages may never
carry user `text`/`media`. Creator bearer values (`affiliate_links`,
`promo_codes`) are `read: if false` — the owner reads them through
`getCreatorAssets`; ads are readable only while `active == true`.

## Contract guards
`src/__tests__/userServiceContract.test.js` fails if any `src` file calls a `userService.*`
method that is not defined on the service. Run it after adding/renaming service methods.
`src/__tests__/serviceContract.test.js` generalises that guard to EVERY service singleton
under `src/services` (object-literal, `new Class()`, and `Object.assign` export shapes): it
fails if any `import`ed service's method is called but not defined. This catches the
recurring "dead service-method call" bug class (`commentService.addReaction`,
`messagingService.getConversationMessages`, `commentService.getCommentsByTarget`) where a
feature silently no-op'd because the method never existed. It is in the hard-failing
`guards` CI job. When adding a service method, make sure the call site name matches exactly;
when renaming, update every call site.

`src/__tests__/storeContract.test.js` is the Zustand analogue: it imports every store
(`appStore`, `profileStore`, `messagingStore`, `searchStore`, `videoStore`,
`analyticsStore`) and fails if any `src` file reads a key via a selector
(`useXStore((s) => s.key)`), a destructure (`const { key } = useXStore()`), or
`useXStore.getState().key` that the store's state creator does not expose. This is the
"dead store key" class (`appStore.unreadCounts` backed the BottomNav badges while
nothing ever wrote it; `updateCurrentUser` was destructured but never defined). Add a
real state field (or fix the call site) instead of reading an invented key. It is in the
hard-failing `guards` CI job.

Navigation badge counts come from `src/hooks/useNavBadges.js`, which reads the real
sharded counters (`messagesService.getTotalUnreadCount`, `notificationsService
.getNotificationStats`, `userService.getFriendRequests`). Do not reintroduce a store
slice for unread counts; the services that change a count emit
`arvdoul:messages-read` / `arvdoul:notification-read` / `arvdoul:friend-request-changed`
and the hook refreshes on those plus window focus/visibility.

`src/__tests__/contextContract.test.js` and `src/__tests__/hookContract.test.js`
extend the same dead-key discipline to `useTheme()` and to every `src/hooks/use*`
hook: they parse the provider's context value / the hook's returned object literal and
fail if any destructure reads a key that is not provided (`useAnalytics().trackEvent`
was `undefined` while only `track` was returned). A hook's telemetry must reach a real
sink (`metricsService`), never `console.log` dressed up as tracking.

`src/__tests__/deadEventGuard.test.js` fails if any `arvdoul:*` window event is
dispatched in `src`/`public` with no `addEventListener` anywhere — a dispatched event
with no listener is a silent no-op (`arvdoul:navigate` on a notification click and
`arvdoul:post_id_synced` on an optimistic-post id swap were both dead). Add the listener
in the same change that adds the dispatch.

`src/__tests__/orphanModuleGuard.test.js` walks the import graph from the real entry
point (`src/main.jsx`) and fails if any non-entry `src/**` module is unreachable. A
module nothing imports can drift and keep stale tests green (whole "phase N"
subsystems once sat on disk reachable only from their own test). Delete dead modules
and their tests instead of exempting them; the only allowlisted entry is the
hand-edited `src/design-system/tokens.js` registry, mirrored into `tokens.css`.

`src/__tests__/deadWiringGuard.test.js` is the N076 dead-wiring guard: it fails when a
component destructures a prop it never references, or when a module is imported by every
importer without ever being referenced (an import that keeps a module "reachable" for the
orphan guard while the UI never renders it — `GlassCard`/`GlassButton` in
`VideoAnalyticsScreen`, `PageLoader`, `RouteSkeletonShell`). It is conservative (a prop
is only flagged when the identifier appears nowhere after the destructure; an import only
when *all* importers ignore it), so it stays at zero false positives. Delete the dead
import/component; do not allowlist it.

`src/__tests__/deadPropsGuard.test.js` is the mirror image (a prop the caller passes that
the callee never destructures) and `src/__tests__/deadHandlerPropGuard.test.js` is the
third side (N367): a handler prop a component *references and even wires into an
`onClick`* but that **no caller ever passes** and that is never guarded, so it is an
always-undefined function — `TimelineToolbar`'s Back/Crop/Settings buttons,
`TextTool`'s "Text Layers" section, `MessageBubble.onLongPress`, `VideoGiftModal.onSendGift`.
Wire the handler (e.g. `SplashScreen.onRenderError` → `logger.error` in `AppRoutes`), make
the control read-only if it has no destination, or delete it — do not allowlist.
`src/__tests__/deadDataPropGuard.test.js` is the fourth side: a *data* prop referenced only
as a JSX truthiness gate (`{items.length > 0 && …}`, `{overlay && …}`) that no caller passes
and that has no default — the whole block can never render (`TextTool`'s "Text Layers"
section). Pass the data, delete the dead block, or give it a real default. All four run in
the hard-failing `guards` job.

## Mocking a `.js` module from a `.jsx` suite (the mock-reachability trap)

`package.json` declares `"type": "module"` and every test run uses
`--experimental-vm-modules`, so `src/**/*.js` is evaluated through Jest's **ESM**
registry. A CJS `jest.mock('../services/x.js', …)` inside a `.jsx` suite is
therefore **not** applied to the binding a `.js` consumer captured — the store or
hook keeps the real service, the factory never runs, and the assertions silently
observe real (offline) behaviour. This is what made six suites red while looking
like product bugs (N524).

Rules for tests that exercise `.js` code (stores, services, hooks):

- Mock `.js` modules with `jest.unstable_mockModule(spec, factory)` **and** load
  the consumer with a dynamic `import()` inside `beforeAll`, so the mock is
  registered before the consumer is evaluated. Keep a matching `jest.mock` for
  `.jsx` consumers when a component under test needs it too.
- When a static `.jsx` import (a screen) has already loaded the store before any
  registration can run, spy on the **real module object** the store holds:
  `jest.spyOn(realFirestoreService, 'getPostsByUser')`. The spy replaces the
  method in place, so the real call path still executes.
- Never "fix" a red suite by loosening the assertion to whatever the code does.
  Verify what the code is *supposed* to do first (the `getLevelInfo` case in
  `connectionsAndProgressionFixes.test.jsx` now pins both the cached and the
  forced path).
- A mocked service factory must expose every method its consumer calls — a
  missing export surfaces as `(0, _service.method) is not a function`, not as a
  mock miss (`callableService.fetchAdminStatus` in `DesktopNavRail`).
- `settingsService` imports `QUEUE_DB` from `OfflineQueue`, so importing
  `storyService` also loads the OfflineQueue singleton, whose module-scope
  `BroadcastChannel` is a live `MessagePort`. Mock `../utils/OfflineQueue.js`
  in a node-env suite that never queues a settings write, or Jest reports a
  worker that will not exit (`vibesNationwideVisibility.test.js`). Separately,
  `UltimateStoryService.destroy()` must clear `_analyticsFlushTimer` and remove
  its `beforeunload` handler; both are instance-owned handles.

## Leaderboards rank real aggregates, not a materializer that does not exist
`rankings/*` and `trending/*` are `allow write: if false` in `firestore.rules` ("scheduled
functions compute rankings"), but **no function writes them**, and the client used a dynamic
collection id (`collection(db, 'rankings', 'creators', category)`), which cannot be indexed at
all — every board therefore threw `failed-precondition` and returned `[]`. `rankingService`
derives each board from the aggregates that exist: `users` ordered by `followerCount`
(creator), `coins` (wealth), `xp` (reputation), `createdAt` (rising) and `communities` by
`membersCount`. Keep one bounded read per page (`limit(offset + PAGE_SIZE)` + slice), keep the
viewer's hidden-author filter (`_userRankings` → `_isHidden`), and keep `trend: null` when no
per-period metric is stored — never sort on, or render, a number nothing computes. If a
per-category metric is modeled server-side later, map it in `rankingService` instead of
reintroducing the ranking store.

## Composite indexes are covered by a guard — keep it able to see your query
`firestore.indexes.json` must cover every multi-field query. A composite is required for
`where` + `orderBy` on different fields **and** for two equality `where`s on different fields.
`src/__tests__/firestoreIndexCoverage.test.js` resolves one local `collection(...)` hop
(`const ref = collection(db, 'x'); query(ref, …)`), because `spacesService`'s live-lounge and
`userService`'s verification queries were invisible to the inline-only version and shipped
unindexed (both fail closed to `[]`, so the feature looked merely empty). When you add a
multi-field query, add the index in the same change; when you bind a collection to a
variable, do it with `const x = collection(db, 'literal')` so the guard can follow it.

## Console output is not a log sink
`src/**` ships no `console.log` (`productionConsoleGuard.test.js`, guards job). Diagnosable
events go through `src/utils/Logger.js` (`logger.debug/info/warn/error`, structured and
PII-redacted) with no uid in the payload; real telemetry goes to `metricsService`
(`recordHistogram`/`incrementCounter`), never a console line dressed up as tracking — the
feed-load timings now reach `feed_ms_to_loaded` / `feed_ms_to_first_post` histograms. Never log
an auth token or a reCAPTCHA response; the `callback:` of a reCAPTCHA widget must take no
argument it forwards. Redaction is key-based, so a raw identifier passed as an argument
(`logger.warn('sent to', email)`) is written verbatim — pass a correlation id instead.
`piiLoggingGuard.test.js` fails on a raw email/phone argument.

## Module-scope timers are a leak unless something can clear them
A `setInterval` at module scope keeps running for the whole session and cannot be stopped on
teardown, sign-out or HMR. Prune small maps on access instead (`prunePendingOperations` in
`AuthContext.runOnce`, `prunePendingRequests` in `videoService.dedupeRequest`), or keep the
handle on the instance and clear it in `destroy()` (`storageService._logCleanupTimer`). The
same rule applies to `addEventListener` outside a component: remove it in the teardown path
that owns it.

## Cache invalidation is wired, not assumed
`feedService.invalidateBlockCache(uid)` must be called by `userService._invalidateUserCache`
(through a dynamic import, to keep the module graph acyclic) — otherwise muting or blocking
someone leaves the viewer's cached `hidden_${uid}` set in place until the TTL expires and the
next feed read still includes that author's posts.

## Conventions
- Profile privacy is stored on the user profile (`profile.isPrivate` plus
  `profile.privacy.*` scopes) — not in the settings document.
- Never reset a form from an effect keyed on the whole profile object; key on `uid` so
  in-progress edits are not discarded by realtime snapshots.
- **No client-side security theatre (§11).** A browser cannot be a WAF, a CSRF
  authority, a DDoS scrubber, an API-key issuer, or a rate limiter that an attacker
  must obey. Real controls are `firestore.rules`, `functions/rateLimit.js`, App Check,
  and Cloud Functions. `src/__tests__/securityServices.test.js` bans reintroducing the
  removed theatre services; classify any new client-side "infra-control" service as
  REAL CLIENT CONTROL / UX-ONLY / FALSE SECURITY before wiring it up. The ledger lives
  in `docs/audits/REPOSITORY_RECONSTRUCTION_V1.md` §10.

## Level system — single source of truth
The level curve, reward tables, XP rules, rank bands, unlock gates and royal
eligibility live in exactly ONE hand-edited file: `src/shared/levelConfig.cjs`
(CommonJS, zero deps, so Vite and the Node 22 function runtime can both load it).

- The client imports it via `src/services/levelSystemService.js` (ESM
  `import ... from '../shared/levelConfig.cjs'`) and re-exports everything, so
  existing `from '../services/levelSystemService'` imports keep working.
- Cloud Functions can only package the `functions/` directory, so
  `scripts/sync-shared-config.mjs` copies the canonical file to
  `functions/levelConfig.cjs`. `npm run sync:shared` runs it, the
  `functions` `predeploy` hook runs it on deploy, and
  `src/__tests__/sharedConfigSync.test.js` fails CI if the copy drifts.
- Never re-declare a level curve, level name, coin reward or gate threshold in a
  component or service. Read `LEVEL_GATES` / `getLevelInfo` / `getRankTitle`
  from the shared config. A literal like `LEVEL >= 10` in JSX is a bug.
- XP is awarded only through `functions/xpAward.js#awardXp` (the shared server
  routine) — `awardExperience` is a thin callable over it, and every XP rule in
  `XP_RULES` must have a real trigger: `story_created`/`post_shared` on the
  client, `civic_vote_cast` (`polls.js`), `ad_reward_claimed` (`monetization.js`
  `watchAd`), `daily_login`/`streak_milestone` (`levelSystem.js`
  `recordActiveDay`), `live_minute` (`liveService.leaveLiveStream`),
  `video_watched` (`video.js` `recordVideoView`), and `gift_sent`/`gift_received`
  (`monetization.js` `sendGift`). `src/__tests__/xpWiring.test.js` fails if a
  rule has no trigger. Never mutate `experience`/`level` inline in a function or
  credit a level-up reward outside `awardXp`.
- **XP is credited to a resolved beneficiary, never to a client-named uid.**
  `like_received`/`follow_received`/`gift_received` are *received* actions: the
  `awardExperience` callable re-verifies the real edge server-side
  (`posts/{id}/likes/{uid}` for a like, `follows/{follower}_{following}` for a
  follow) and credits the other party; it returns a no-op when the edge is
  absent. Self-credit actions reject a foreign `userId` with
  `permission-denied`. `gift_received` is credited **only** inside `sendGift`
  (the only path that can prove a gift) — do not re-add a client-side award.
  `xpWiring.test.js` guards this.
- The shared config also owns the economy constants: `COINS_PER_DOLLAR`,
  `MIN_CREATOR_PAYOUT_MINOR` and `MAX_CREATOR_PAYOUT_MINOR`. Coins are
  non-cash purchased credits: `requestWithdrawal` and `transferCoins` are retired
  and `addCoins` refuses every client faucet. Creator payouts are cash-only,
  requested from `creator_balances.availableMinor` through
  `requestCreatorPayout`; never reintroduce a coin->cash withdrawal, a
  client-mintable free-coin reason, or a hardcoded payout minimum in a screen.
- **The admin payout queue reads `creator_payouts`.** `AdminEconomyScreen` loads
  `ADMIN_LIST_CREATOR_PAYOUTS`, approves through `APPROVE_CREATOR_PAYOUT` and
  rejects through `REJECT_CREATOR_PAYOUT` (all `assertAdmin`-gated). A payout
  holds `availableMinor` in `heldMinor` until approval, then moves to
  `paidMinor`; rejection returns it to `availableMinor`. `withdrawal_requests`
  is legacy only and is settled from a separate legacy section through
  `ADMIN_DECIDE_WITHDRAWAL`; do not point the main queue back at it.
- **Rewarded ads grant XP, never coins.** `watchAd` records `coinsAdded: 0` and
  returns the real `xpAwarded` from `awardXpSafe`; the sponsored card must not
  advertise a coin reward.
- `BOOST_DAILY_RATE_COINS` owns the per-day coin price of a paid post
  promotion. `functions/monetization.js#boostPost` debits it (a
  `functions.config().app.boost_daily_rate` override is still honoured) and
  `PostOptionsDrawer`'s BoostModal previews the same value — never hardcode the
  boost rate in a screen, and do not reintroduce a composer "Boost" monetization
  type: the only paid promotion path is the post-publish `boostPost` callable.
- `NEW_USER_DEFAULTS` is the only place the new-account economy/status values
  live (`coins`, `level`, `experience`, `reputation`, `isVerified`, ...).
  `userService.createUserProfile` seeds from it and `firestore.rules` pins the
  `users/{uid}` create to exactly those values, so a client cannot mint coins,
  XP, a level, verification or a role at signup. `sharedConfigSync.test.js`
  guards both the sync and the rules parity.
- `GIFT_CATALOG` / `GIFT_VALUES` own the virtual-gift types and prices. Every
  picker (`src/data/videoData.js` `VIRTUAL_GIFTS`, `GiftScreen`, `PostOptionsDrawer`,
  `liveService.GIFT_TYPES`, `monetizationService.GIFTS`) derives from them, and
  the server prices gifts from `GIFT_VALUES` (`functions/monetization.js`
  `DEFAULT_GIFT_TYPES`). A gift id or price literal anywhere else is a bug —
  `PostOptionsDrawer` re-declared `{ rose: 5, crown: 50, … }` with a `|| 5`
  default, so its send-gift toast could advertise a price the server never
  charges; read `GIFT_VALUES` instead.
  `giftPriceSingleSourceGuard.test.js` (guards job) fails if a gift price
  literal reappears outside the canonical config / derived catalog.
- `COIN_PACKAGES` / `COIN_PACKAGES_BY_ID`, `SUBSCRIPTION_TIERS`,
  `AD_REWARD_COINS` and `MAX_ADS_PER_USER_PER_DAY` own store pricing, the
  monthly subscription grant, the rewarded-ad payout and the daily ad budget.
  `functions/monetization.js` (`purchaseCoins`, `createSubscription`, `watchAd`)
  and the store screens (`CoinsScreen`, `Economy/WalletScreen`) all read these
  tables. Never re-declare a package id, price, coin amount or daily cap in a
  screen or a function — a cap the server does not read is not a cap.
  `watchAd` must consume the budget server-side (`enforceDailyLimit(uid, 1, 'ad',
  MAX_ADS_PER_USER_PER_DAY)`) and floor the reward at one unit
  (`Math.max(1, Math.floor(seconds/30)) * AD_REWARD_COINS`) so a sub-30s claim
  pays the advertised unit instead of zero (`adRewardBoundGuard.test.js`).
  IAP (`verifyPurchase`) was
  removed: it checked only that appstore/play *config keys existed* and then
  minted coins without validating the receipt against Apple/Google — a
  fabricated verification. Coin purchases go through the real Stripe-verified
  `monetization.js` `purchaseCoins` path; if IAP returns, the receipt must be
  validated against Apple/Google before any coin is granted.
- Coin -> USD is display-only: use `coinsToUsd` / `formatCoinsAsUsd` from the
  shared config. Dividing by `COINS_PER_DOLLAR` by hand (or deriving a
  `1 / COINS_PER_DOLLAR` rate) in a screen is a bug — it re-implements the
  rounding policy and drifts from the payout server.
- Rank bands, perks and royal eligibility follow the Profile System blueprint
  (sections 21-22 and 31-32); `getRoyalEligibility` requires every dimension, so
  level alone can never grant a royal title.

## Offline queue — one instance, one owner
`src/utils/OfflineQueue.js` exports the single `offlineQueue` singleton.
`src/offline/syncEngine.js` re-exports it; never construct a second
`OfflineQueue` (the in-memory fallback and drain state would diverge, so
service-layer ops could never drain). Every queued op carries an `ownerUid`;
enqueues without an explicit owner bind to the live session
(`window._arvdoul_auth`), drains are scoped with `syncQueue({ ownerUid })`, and
`purgeQueueForOwner(uid)` runs on sign-out/account switch.

## No fabricated standing
A missing `level`/`xp` renders as unavailable (null), never as `Level 1` /
`Citizen`. Do not add `|| 1` level defaults or `() => 'Citizen'` fallbacks in
profile components — `src/__tests__/noFabricatedData.test.js` guards this.

## Follower/following counts have one source of truth
`users/{uid}.followerCount`/`followingCount` are seeded `0` at signup and are
**not** the live count — every follow/unfollow mutation increments a sharded
`counter_shards` document (client `CountersManager`, inside
`userService.followUser`/`unfollowUser`/`approveFollowRequest`/`blockUser`). Never
trust the raw field on the server: `functions/userCounters.js` is the authoritative
reader (`readUserCounter` sums the shards in one batched `db.getAll`, legacy raw
field only when no shard exists) and the scheduled `aggregateUserCounters` mirror
writes the sum back onto `users/{uid}` so every remaining raw reader (search index,
profile hydration, ranking) reads a real number. Both fan-out threshold decisions
(`feed.js`, `stories.js`) read through `readUserCounter`, and the count is
server-authoritative in the rules (`touchesServerAuthoritativeFields` + the create
rule pins it to `0`) and in `SERVER_AUTHORITATIVE_FIELDS`. The server shard hash +
doc-id layout must stay byte-identical to `src/utils/CountersManager.js`.
`src/__tests__/followerCounterSourceGuard.test.js` (guards job) pins all of this.
Do not add a raw `data().followerCount || 0` read on the server — it always
returned a fabricated `0` (N431).

## Post count has one source of truth
`users/{uid}.postCount` is seeded `0` at signup and is **not** a client-writable
field — it is server-authoritative (`SERVER_AUTHORITATIVE_FIELDS` +
`touchesServerAuthoritativeFields` in `firestore.rules`; the create rule pins it
to `0`). `functions/userCounters.js#onPostWrite` is the only writer: a document
trigger on `posts/{postId}` applies a net delta per author (counted iff
`isDeleted === false`) via `FieldValue.increment`, so create/publish is `+1` and
delete/unpublish is `-1`, and a like/comment update cancels to a zero delta (no
user read or write). The cursor-paged `reconcileUserPostCounts` job (bounded
`count()` over `posts where authorId == uid`, no scan) corrects legacy drift. Do
not re-add a client `postCount` increment — the removed one only ever fired on
*repost*, so a normal post never moved the count and the field could be minted
(N438). `src/__tests__/postAuthorCountSourceGuard.test.js` (guards job) pins it.

## Comment reaction counts have one source of truth
`comments/{id}.likes`/`.dislikes` are seeded `0` at create and are **not** the
live count — `commentService.likeComment`/`dislikeComment`/`removeLikeDislike`
increment a sharded `counter_shards` counter (docPath `comments/{id}`) and never
write the numeric fields on the doc. Every read path must overlay the shard sum,
or the UI renders a fabricated `0` (N439). Use `CountersManager.applyAll`
(batched, bounded `getAll` chunks) via `commentService._overlayReactionCounts`,
which is applied in `getCommentsByPost`, `getComment`, `getReplies` **and** the
`subscribeToPostComments` snapshot callback (the realtime path must overlay too,
or a live update replaces an optimistic like count with the seeded `0`).
`likesBy` is not a substitute — it is capped at `REACTION_ARRAY_CAP` (200), so it
undercounts. The drawer's reply expander reads a derived `repliesCount`, not the
`replies` child array `_buildNestedComments` writes, so the overlay aliases the
sharded `replies` counter onto `repliesCount` and never onto `replies`.
`commentReactionCounterSourceGuard.test.js` (guards job) pins it.

## Achievement/title metrics are computed, never assumed
`ACHIEVEMENTS_CATALOG` / `TITLES_CATALOG` criteria are scored against metric
fields on `users/{uid}`. A criterion whose metric has **no writer** reads a
permanent `0` and denies every qualifying user — a fabricated *zero*, the
inverse of fabricated standing (N432: 14/21 achievements and 8/15 titles were
unearnable this way). `functions/userMetrics.js#computeUserMetrics` computes the
metrics that have a real, cheap source with bounded `.count()` aggregation reads
(no collection scan) and `evaluateAchievements` overlays them on the stored doc
(`{ ...userData, ...computed }`) before scoring; an unresolvable metric stays
absent (fail-closed → unmet, never a fabricated pass). When you add a criterion,
add its metric to `computeUserMetrics` (or don't add the criterion). Do not
"satisfy" a criterion by writing a `|| 0` default. `achievementMetricSourceGuard.test.js`
(guards job) pins the wiring. Metrics with no defined source (the
reputation/contribution/influence model, `friendsCount`,
`lifetimeCoinsEarned`, `hasPassport`, `isPioneer`/`isFounder`) stay BLOCKED in the
N432 ledger row until the product defines them.

## Survivable failures still get logged
Any catch clause with an empty body is banned in `src` — `catch {}` (including
one that only holds a comment), `catch (e) {}` and `catch(() => {})`
(`noSwallowedErrors.test.js` parses every `src/**/*.{js,jsx}` with
`@babel/parser` and fails on an empty `CatchClause`, not on a regex). When a flow
deliberately survives a failure — optional cleanup, a lazily imported toast lib,
a closed audio node — use `logIgnored('<file:line>')` from
`src/utils/logIgnored.js`. It records the error at debug level with its origin,
so "it says it worked but nothing happened" is diagnosable instead of invisible.
`src/utils/Logger.js` is the one exception: its sink transport failure is
reported through `console.warn` because routing it back through the logger would
recurse into the sink that just failed. Do not add a new empty catch; do not
widen the guard.

## The profile identity card is a data boundary
`users/{uid}` is readable by any signed-in client, so the descriptive identity
card (`bio`, `tagline`, `location`, `locationCoordinates`, `website`,
`websiteUrl`, `city`, `country`, `address`, `pronouns`, `profession`,
`education`, `firstName`, `lastName`, birth-date aliases, `gender`, `links`)
lives only in `users/{uid}/profile_info/details`. Its read calls
`profileSectionReadable(userId, 'profileInfo', 'EVERYONE')`, so
`profile.privacy.profileInfo` is enforced by the rules, not only by
`profileReadModel.projectProfileForViewer` (N640). `userService` splits those
fields off every public create/update (`PROFILE_IDENTITY_FIELDS`; do not write
them to `users/{uid}`), `firestore.rules` rejects them on the public doc
(`touchesIdentityInfoFields`), and `functions/privacyMigration.js` backfills
then scrubs legacy copies. The creator suite (`creatorCategory`,
`inquiriesEmail`, `tipMessage`) lives in `users/{uid}/profile_info/creator`,
gated by `creatorInfo`, and `getUserProfile` merges both scoped docs
(server-side relations still decide), so `AboutScreen`, `passportService` and
search hydrate through the existing service. User search tokens must not copy
bio/location/profession/creatorCategory onto the public document while their
scope is narrower than EVERYONE (`buildUserSearchTokens({ includeIdentity,
includeCreatorInfo })`). `profilePiiBoundary.test.js` and
`platformSystemsJourneys.test.js` (emulator) fail if a field returns to the
public document. The graph *list* scopes (`followersList`, `followingList`) were
already enforced in rules.

## Gift privacy is enforced by every coin-gift path
`settings.privacy.whoCanSendGifts` (`everyone` | `friends` | `none`) is read by
`functions/giftPolicy.js#assertGiftPolicyAllowed`, which `sendGift`,
`sendMessageGift`, `sendLiveGift`, `sendLiveTip`, `sendVibeGift` and
`sendCreatorTip` each call inside their transaction. `friends` means a mutual
follow, matching `functions/calls.js` `whoCanCall`. The same helper denies a
blocked pair in **either** direction — it used to live only in `sendMessageGift`,
so a blocked user could still gift a post, a live stream or a creator tip. Do not
add a new coin-moving gift/tip path without calling the helper, and do not skip
the check to make a transfer succeed. `giftPolicyBlock.test.js` pins the block
gate, the privacy scopes and every callable's use of the helper.

## Live viewer count is join/leave idempotent
`liveService.joinLiveStream` increments the sharded `viewerCount` only when the
`live_viewers/{streamId}_{viewerId}` row is new or was previously left
(`leftAt` set); a duplicate join (StrictMode remount, reconnect) must not count
again. `leaveLiveStream` decrements only when `leftAt` is still null and only
adds watch minutes once. `stats.totalViewers` remains the distinct-viewer total
maintained by `functions/live.js#onLiveViewerCreate`.

## Two-account verification runs on the real rules
`src/__tests__/twoAccountJourneys.test.js` drives the Firestore emulator with
three authenticated contexts (alice/bob/carol) and asserts the invariants that
only a second identity can prove: follow/block/list visibility, viewer-scoped
like markers, participant-only threads, inbox non-forgeability, XP/coin/ledger
immutability, private-account gating on an approved follow, and report
moderation. It runs in the `guards` CI job under
`emulators:exec --only firestore`. Locally:

```
JAVA_HOME=<jdk21> npx firebase emulators:start --only firestore --project demo-arvdoul
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false src/__tests__/twoAccountJourneys.test.js
```

`firebase-tools` 15 needs Java 21+ (a Java 17 runtime is rejected outright), and
the suite skips itself with a warning when `FIRESTORE_EMULATOR_HOST` is
unreachable — so a green local run without the emulator proves nothing. Do not
mark a rules/journey claim verified on a skipped run.

## A notification must carry its own destination
The inbox (`NotificationsScreen.handleNotificationClick`) routes on
`postId`, `videoId`, `storyId`, the conversation id, or a `/`-prefixed
`actionUrl`. A notification type with none of those is a **dead tap**: it marks
itself read and navigates nowhere. `community_announcement` shipped exactly that
way — `metadata.communityId` was present but nothing read it (N638). Every
server `writeNotification`/`enqueuePush` that is not one of the routed types
must stamp `actionUrl`, and a new routed surface must be added to the switch and
to the guard. Deep links are real routes: `/community/{id}?tab=channels&channel={cid}`
is honoured by `CommunityDetailScreen` (tab + channel preselection). Push deep
links go through `functions/pushLinks.js#derivePushLink` (`clickAction`/`actionUrl`,
then `videoId` → `/sparks/:id`, `postId` → `/post/:id`, `storyId|vibeId` →
`/stories?vibeId=`, `communityId` → channels, `conversationId` → `/messages/:id`);
only same-origin `/` links are accepted. Do not re-derive the link in
`notifications.js` — a producer that stamps only a target id would again open
`/notifications`. A gift tap must prefer its stored `actionUrl` over `/coins`.

## Messages live in exactly one collection
`conversations/{id}/messages` is the only message collection. Supergroups used to
write `messages_YYYY_MM` shards, but a Firestore composite index is bound to a
collection **id**: the shard's own query (`isDeleted == false` + orderBy
`createdAt`) could never be indexed for the next month, so every supergroup chat
failed with "The query requires an index" from the first rollover on (N634).
There is no supergroup-specific write path any more — do not reintroduce one, and
do not add a fourth "supergroup threshold" (client `SUPERGROUP.THRESHOLD`,
`functions/messaging.js` and `functions/stories.js` had drifted to three values).
Legacy shard documents are folded into `messages` by the admin-only
`migrateMessageShards` callable (one bounded page per call, `writeAudit`ed,
reachable from *Legacy message shards* on `/admin/access`); the copy carries
`_migratedFromShard: true` so `onMessageCreated` does not re-increment unread
counters for messages that already counted. `messageShardIndexGuard.test.js`
(guards job) pins the canonical path, the index and the migration.

## Post engagement counters have one source of truth
`posts/{postId}.stats.{likes,comments,shares,saves}` are seeded `0` at create and
are **not** the live count — every like/save/share/comment mutation increments a
sharded `counter_shards` document (client `CountersManager`, inside
`firestoreService.toggleLike`/`toggleSave`/`sharePost` and
`commentService.createComment`/`deleteComment`). `functions/postCounters.js` is
the authoritative reader (`readPostCounterShards` sums every field for one post in
a single batched `db.getAll`) and the scheduled `aggregatePostCounters` mirror
writes the sums back onto `posts/{postId}.stats` so server readers (feed ranking,
the Algolia post index) read a real number. Never read a top-level
`post.likeCount`/`commentCount`/`shareCount`/`viewCount` — no writer populates
them, so the engagement term was a constant `0` and feed ranking collapsed to
pure recency (N433). The server shard hash + doc-id layout must stay
byte-identical to `src/utils/CountersManager.js`. `postCounterSourceGuard.test.js`
(guards job) pins all of this.

**Every post read path must overlay the full sharded field set.** A client reader
resolves the live values with `countersManager.apply`/`applyAll` (`fields:
['likes','comments','saves','shares','gifts','giftValue']`, docPath `posts/{id}`).
Omitting a field leaves the seeded `0` on screen — `getPost` dropped `comments`, so
the post-detail view showed a fabricated comment count while the feed (which overlays
the set) was correct (N439). `getPostsByUser` uses the batched `applyAll` rather than
one `apply` per post. `postCounterSourceGuard.test.js` fails if any `posts/` overlay
omits a sharded field.

**Post *views* are a sharded counter, not `stats.views`.** `recordPostView`
(`functions/analytics.js`) increments `counter_shards` for `posts/{id}`; no writer
sets `posts/{id}.stats.views` inline (it stays the create-time `0` until the
mirror runs). Any surface that
shows a post's view total must resolve it through `CountersManager.get({ docPath:
'posts/{id}', field: 'views' })` (falling back to `stats.views` only when no shard
exists yet) — reading the raw field shows a fabricated `0` (N437, `PostAnalyticsScreen`).
Server-side, `functions/postCounters.js#aggregatePostCounters` mirrors the shard sums
(now including `views`) onto `stats.*` so server readers (`feed.js` ranking) get a real
number; `views` was missing from `POST_COUNTER_FIELDS`, so the view-weighted engagement
term was a constant 0 (N441).
A server-side ranking function must read only fields its own aggregator writes: story
`personalizeFeed` scored on `stats.likes`/`stats.shares`, which `aggregateStoryStats`
never writes (reactions live in the `stats.reactions` map) — read `stats.reactions`
instead (N442, `storyRankingFieldSourceGuard.test.js`).
The same distinction applies to `videos/{id}.stats.saves`, which is server-owned and
written only by the `toggleVideoSave` callable keyed on `videos/{id}/saved_by/{uid}`
(N436, `videoSaveCounterSourceGuard.test.js`).

## Derived counters are written by a server trigger, never seeded and forgotten
`communities/{communityId}.stats.eventCount` was seeded `0` at community create and
never written, so the community "Events" card showed a permanent `0` (N434). The
community document is server-write-only, so a derived counter that a client cannot
maintain must be maintained by a `functions/*.js` trigger: `functions/eventCounters.js`
(`onEventWrite` on `events/{eventId}`) applies a **net delta** (`-1` before, `+1` after;
a write that does not change the counted status cancels to zero) and only counts an
event toward a community the organizer is a member of. When you seed a `stats.*`
counter, add the writer in the same change — a seeded counter with no writer is a
fabricated `0`. `communityEventCountSourceGuard.test.js` (guards job) pins this.

## No fabricated security claims
Do not render a "secure"/"encrypted" claim a feature cannot back. Messaging has
no key provisioning (`generateUserKeys`/`unlockPrivateKey` have no caller and no
server writes a `publicKey`), so the E2EE path never encrypts and the send gate
falls back to plaintext — no lock badge or "E2EE protected" label. Likewise
`feedService` offline-mode write stubs throw instead of resolving a fake
`{ id: 'dummy' }`. `noFabricatedData.test.js` guards both.

## The notification inbox is a trusted surface
`sendNotification` is a client callable, so its `type` is allowlisted: a client
may raise only social types toward *other* users and only `welcome`/`system`
toward itself (`CLIENT_SOCIAL_NOTIFICATION_TYPES` /
`CLIENT_SELF_NOTIFICATION_TYPES` in `functions/notifications.js`). A client must
never be able to mint a system or financial notice (`security_alert`,
`payment_received`, `withdrawal_approved`, `verification`, `level_up`,
`coins_earned`, `gift_received`, …) into any inbox — a recipient cannot tell a
forged record from a real one. Server code that has proved the event writes the
in-app record through `functions/notificationWriter.js#writeNotification`
(e.g. `sendGift` writes the receiver's `gift_received` there), keeping the
sharded unread counter in step. `notificationTypeAllowlistGuard.test.js` fails
if a `src` service sends an unlisted type or a trusted type becomes
client-sendable.

## No fabricated media URLs
A media write must persist a durable, publicly-resolvable Storage
`downloadURL` — never a session-scoped `blob:` object URL or a base64 `data:`
URL. Those render only for the uploader's current tab and are broken for every
other viewer and after any reload, and a `data:` URL can be megabytes written
straight into a Firestore document. `CreatePost.uploadMedia` therefore requires
a `downloadURL` from the upload, uploads any generated (blob) thumbnail
alongside the media or drops it, and **throws** when an item fails; the
background sync must not swallow that failure and persist the optimistic
previews. Never race a real upload against an arbitrary client timeout and fall
back to a local URL on the rejection. Guarded by `noFabricatedData.test.js`.

## Cloud Functions deploy path — merge, don't just require
Firebase publishes exactly what `functions/index.js` exports. `require('./x.js')`
runs a module but does NOT deploy its functions — every module's exports must be
merged (`merge(require('./x.js'))`). Requiring without merging once dropped ~130
of 141 functions (only the 11 defined inline deployed), so every callable the app
depends on returned "not found". `src/__tests__/deployIntegrity.test.js` loads the
real `index.js` and fails if any client-called callable is not exported, and if
any `functions/*.js` requires a package not declared in `functions/package.json`
(`firebase deploy` installs only declared deps, so an undeclared require aborts
the whole deploy). `auth.js` / `pushQueue.js` are helper-only (no triggers).

## firestore.rules must compile — no wildcards mixed with literals
A `match` path segment is either `{var}`, `{var=**}` or a literal. A segment that
mixes a wildcard with text (e.g. `messages_{year}_{month}`) makes the ENTIRE
ruleset fail to compile, so `firebase deploy` rejects it and the previous rules
stay live. Match the subcollection as one wildcard and validate the name instead
(`isMessageShardCollection`). `src/__tests__/firestoreRulesCompile.test.js`
guards this (syntax, plus emulator-backed adversarial checks when the emulator
runs).

## No client-side security theatre
A browser cannot be a WAF, a CSRF authority, a DDoS scrubbing layer, or an
impossible-travel engine. `WAFService`, `CSRFService`, `DDoSProtectionService`,
`sessionSecurityService`, `CSPService`, `SecureHeadersService`,
`challengeService`, `botProtectionService` and `userIntegrityService` were inert
(imported only by their own tests) and have been removed. Real controls: `firestore.rules` (authorization),
`functions/rateLimit.js` (per-user sharded server limits), Firebase App Check
(bot/abuse), the `index.html` meta CSP and the `firebase.json` headers.
`src/__tests__/securityServices.test.js` fails if any is reintroduced.

## UI reaches the backend only through services
Screens/components must not import `firebase/*` directly — direct SDK use
bypasses cache scoping, authorization helpers and error normalisation.
`src/__tests__/architectureBoundaries.test.js` enforces this with an allowlist
that is now **empty** (all offenders migrated): callables go through
`src/services/callableService.js` (`callFunction` + `FUNCTIONS`), post
mutations through `firestoreService`, and follows/mutes/profile through
`userService`. Do not re-add direct SDK imports in UI — add a service method
and a `FUNCTIONS` key instead. Never add an allowlist entry.

## One canonical path per module (no case-only duplicates)
Two sibling entries whose names differ only by case (`components/UI` vs
`components/ui`) collapse into one on macOS/Windows, so an import silently binds
to whichever copy the filesystem kept and the other becomes unreachable. Keep a
single canonical casing. `architectureBoundaries.test.js` fails if any two
sibling entries under `src` differ only by case.

## No dead service theatre
`src/services/**` must be reachable from an app entry point (`src/main.jsx` or
`functions/index.js`). A service that no screen/hook/service imports is not "ready
for later" — it is dead weight that makes the test count lie, because its own test
is the only thing that loads it. 54 such services (client-side chaos/failover
meshes, decentralized token curves, client audit ledgers, observability stacks,
saml validation, content detectors that belong on the server) and the ~238 tests
that validated them were removed. `src/__tests__/serviceReachability.test.js`
walks the import graph and fails CI if a service becomes unreachable; it runs in
the hard-failing `guards` job. If a service is dead, delete it and its test —
never add an exemption. If logic is real but must run server-side, put it in
`functions/` (where it is actually enforced) rather than leaving an inert client copy.
Reachability is not proof of use: a service whose *only* reachable call is an
inherited method (e.g. `RedisCacheManager`, whose single caller was the inherited
`clear()` from `CacheManager`) is still dead — its own methods have no caller and
its backend never runs. Delete the class, not just the caller.

## No dead props or fabricated successes
A control that collects a value nothing reads is a bug, not a feature: the Create-Post
`CrossPlatformPanel` wrote a `crossPlatform` array into the post payload that no reader
ever consumed, and `firestoreService.publishToPlatform` "confirmed" a cross-post by
sleeping 600 ms and returning invented `https://<platform>.com/...` URLs. If a capability
has no integrated provider, remove the control and throw an honest "not available" error
(or render an unavailable state) — never fabricate a success or a URL. Guarded by
`noFabricatedData.test.js`; the same rule as §11's "no fabricated standing".

**The composer is the recurring offender (N376/N378/N379).** `CreatePost.jsx` had
four paid controls that wrote nothing (`enableComments`/`enableGifts`/`enableSharing`/
`isNSFW`), a `Co-Authors` panel and a `Recurrence` picker that persisted values no
writer/reader/rule consumed, and a `TaggingPanel` whose "brand"/"product" tags were
just users (its only search is a `users`-index query) plus `topics`/`feeling`/
`activity`/`customList`/`expiresAt` state that `firestoreService.createPost` never
persists. A composer control must either reach a persisted, read field or not exist.
`scheduledPostsGuard.test.js` now also fails if any composer reducer `case "X"` has no
`dispatch({ type: "X" })` anywhere in the composer tree (`SET_AUDIO_FILE`,
`SET_VIDEO_FILE`, `SET_IS_DRAFT_LOADED` were unreachable; the error banner's
`CLEAR_ERROR` was wired up with a dismiss button instead of deleted).

**Scheduled posts publish (N377).** `functions/scheduledPosts.js#publishScheduledPosts`
(pubsub, merged in `index.js`) is the single writer that flips a due
`status:'scheduled'` post to `published`; the `(status, scheduledTime)` composite index
backs its bounded query. Do not add another `scheduled`-status writer, and do not let
the client optimistically show a scheduled post as published.

## Paid entitlement is server-owned, mirrored, and visible
`subscriptions/{uid}` is the Stripe-backed truth. `functions/monetization.js`
`syncUserSubscriptionEntitlement` mirrors `{ isPremium, subscriptionTier,
subscriptionStatus, subscription, subscriptionUpdatedAt }` onto `users/{uid}` after
every create/change/cancel/webhook/reversal, and those fields are in
`SERVER_AUTHORITATIVE_FIELDS` plus both `users/{uid}` rules denylists — a client
cannot mint a premium badge or a higher upload tier (N797). The mirror carries
`currentPeriodEnd`/grace metadata, and `getDailyUploadLimit` honours it: an expired
or past-grace mirror falls back to the standard tier instead of keeping a paid
benefit forever. Basic/Pro/Premium raise the daily Spark upload limit to 30/50/75
(N799). Read the mirror rather than calling `getSubscriptionStatus` per screen mount;
do not reintroduce a client-written `isPremium`/`subscription` field, and do not
advertise a plan benefit that has no reader.

## A paywalled Spark's metadata is still private
`videoService.getVideo` and `getVideoPaywallInfo` share `_checkSparkViewerGate`.
The paywall read must return `null` for a private/followers-only/friends-only
Spark, a Spark whose author is private and unfollowed, or an unpublished Spark
(except to its owner). A PPV price/title/thumbnail is not public just because the
viewer is signed in (N798). The same rule applies to any future paid-content
preview: resolve visibility before returning metadata.

## Paid content is part of billing history
`getUserBillingHistory` returns bounded, owner-scoped `contentPurchases` from
`video_purchases`, `event_tickets` and `orders` alongside Stripe orders/invoices,
and the wallet renders them. A new coin-moving purchase path must add its
collection to that callable (and to the wallet) or the buyer cannot see what
they bought (N800). Keep the reads bounded and sorted in memory; do not add an
unbounded scan or a per-item `get`.

## Discovery surfaces have real controls
Search (`SearchScreen`) owns a `/` focus shortcut, an active-filter clear action
and a polite result live region; the ambient wash is decorative (`aria-hidden`).
Menu (`MenuScreen`) reads the mirrored `subscriptionTier`/`subscription` from the
profile (no callable per mount) to show Go Premium/Manage Plan, and
`premiumMonetizationAndDiscovery.test.js` fails if any hub `path:` does not
resolve to an `AppRoutes` route. Add a new hub destination only with its route,
and keep search filters viewer-scoped (the store is purged on sign-out).

## The Vibe composer sends the interaction policies it exposes
`CreateStory` owns `whoCanReply`/`whoCanReact`/`whoCanShare`/`whoCanSendGifts`
(defaults from `VIBE_DEFAULT_SETTINGS`) and includes them in both
`storyService.createStory` and `vibeDraftService.saveDraft`; `handleResumeDraft`
restores them. The server already normalizes these values in
`functions/stories.js#publishVibe`, so a composer that omits them silently uses
the creator's defaults — do not add a control that is not in the payload (N803).

## Reconstruction deliverable
`docs/audits/REPOSITORY_RECONSTRUCTION_V1.md` is the inventory/reachability/
duplication/cost/route/dependency reconstruction and the AUDIT V3 finding-status
ledger. Update it when a finding closes.

Finding IDs must be unique across the whole ledger. Older series already used
`N001`-`N118` (and a few ids like `N033`/`N034` appear in two sections), so a new
finding takes the next id above the current maximum — never a small number that
reads as "the next one" but collides with an existing row.

## Firebase cost is enforced in CI
A new unbounded Firestore read, a new realtime listener, or a new runtime
dependency is a billing change, not a detail. `scripts/firebaseCostAnalyzer.cjs`
measures unbounded `getDocs` (no `limit`, one local-variable hop resolved,
single-document reads ignored) and `onSnapshot` counts per file;
`scripts/firebaseCostBaseline.json` freezes them;
`src/__tests__/firebaseCostGuard.test.js` fails when a count or the runtime
dependency count exceeds the baseline. The baseline may only shrink — bound the
query, delete the listener, or drop the dependency and lower the number in the
same change. Do not raise a baseline to make a test pass.

## Architecture layering
Lower layers never import higher ones: `src/services|store|hooks|utils|context`
must not import `screens/components` (an upward import creates a cycle and drags
JSX into modules the Functions runtime or a service test loads). Enforced by
`architectureBoundaries.test.js`; the only documented exception is
`src/utils/routePrefetcher.js`, whose dynamic `../screens/*` imports are its job.

## CI enforcement jobs must fail, not advise
The `lint`, `build`, `test` and `guards` jobs in `.github/workflows/ci.yml` are
hard-failing; only the full-tree `npm audit` step is advisory. The `guards` job
runs the invariant suites: architecture boundaries, Firebase cost, security
services, deploy integrity, shared-config sync, Firestore rules compile,
dead-event and orphan-module reachability, plus the zero-trust, platform-scale,
observability, retention and discovery guards. Every test path named in that job
must exist — Jest exits non-zero for a missing file, so a stale path breaks the
pipeline (N892). Add new invariant suites to that job and keep the list real.

## Realtime listeners must handle errors
Every `onSnapshot` call takes an error callback as its third argument; a
listener without one dies silently on a rules denial or dropped connection
(stale UI, no log, unhandled rejection). Log through `utils/Logger` or the
`ServiceKit` child. `src/__tests__/snapshotErrorHandling.test.js` parses each
call and fails if any is registered with only two arguments.

## Client-writable aggregate counters and idempotency keys must be bound

Two collections accept a client write that must never name another user:

- `counter_shards/{shardId}` (`CountersManager`). A rule CAN see the
  post-`increment()` value: `request.resource.data.value` is the *resulting*
  value and `resource.data.value` the pre-write value, so the write is bounded
  to a relative `±100` change (N207). A one-shot absolute mint — create or
  update — is denied. Every reachable call site increments by ±1; the ±100
  headroom covers the batched comment-delete (`amount: -count`). Do not widen
  the bound or add an absolute `value` write. Residual: the shard id is unbound
  to the writer, so the full fix is still to move every counter mutation
  server-side and set `allow write: if false`.
- `message_dedupe/{key}` (N369). The key is
  `sha256(sender:conversation:type:content:mediaHash)` — its pre-image is
  public, so the key alone is not a forgery defence. `create`/`update` must
  stamp `senderId == uid()` and `read` is owner-scoped (a missing doc stays
  readable). `messagesService` stamps `senderId` and treats a `permission-denied`
  read as "no duplicate of mine".
- `stories/{storyId}/view_shards|reaction_shards|analytics_shards` (N370). The
  rules bounded the key set but not the value, so a client could `setDoc` a
  shard with `count: 999999`. They now bound the change to `±100`
  (`fieldDeltaBounded` on update, `fieldCreateBounded` on create). Do not widen
  the bound.
- `daily_upload_counters/{shardId}` (N210 id-bound; N370 value-bound). The id is
  pinned to the caller (`upload_{uid}_{date}_shard_{n}`) so a client cannot
  reset another user's limit; the `count` is a `[1,100]` create and a bounded
  `+0..+100` update, so a fresh shard cannot be pre-set to `999999` to defeat
  the per-tier upload limit. Keep it a `+1`-per-upload counter.

`counterShardForgeryGuard.test.js`, `storyShardForgeryGuard.test.js` and
`messageDedupeGuard.test.js` (all in the hard-failing `guards` job) pin these
shapes; the latter two also run adversarial emulator checks.

## Timestamps: serverTimestamp() sentinels have no .toDate()
`_buildMessage` (and every other create path) sets timestamps to
`serverTimestamp()`, a sentinel with no `.toDate()` until the write commits.
Never call `.toDate()` on a value you just built — pass a real `Date` (e.g. the
current month shard) or guard with `?.toDate?.()`. `messagesService.sendMessage`
once did this and threw a `TypeError` on every send. `reelsAndMessagesWiring.test.js`
guards the send-path shard.

## Full-height feed screens own their scroll
`MainLayout`'s `isFullHeightFeed` branch (`/`, `/home`, `/messages`, immersive
video) renders `<main class="... overflow-hidden">`, so a screen there must be
its own scroll container (`flex-1 min-h-0 overflow-y-auto`) and must not rely on
`min-h-screen`. `MessagingScreen` used `min-h-screen` and clipped its inbox;
`reelsAndMessagesWiring.test.js` asserts the inbox scrolls.

## The enforced CSP must not be nullified
`index.html` is the enforced policy. `script-src` stays first-party
(`'self' 'unsafe-inline' blob:`): the app loads no external scripts and uses
neither `eval()` nor `new Function()`, so `'unsafe-eval'` and a bare `https:`
source are not allowed back in. `securityServices.test.js` fails if either
returns or an external `<script src>` is introduced.

## MFA must not be a lockout trap
`authService.signInWithEmailPassword` returns `{ requiresMFA: true, resolver,
hints }` when Firebase raises `auth/multi-factor-auth-required` — it must not
format that into a generic error, or an account with a second factor can never
sign in. `AuthContext` passes `requiresMFA` through and exposes
`verifyMFAAndSignIn`; `LoginScreen` renders the 6-digit code step;
`SettingsScreen` enrolls (`enrollMFA` → setup key + `finalizeMFAEnrollment`) and
disables (`disableMFA`, listed via `getEnrolledMFAFactors`) through
`getAuthService()`. `mfaWiring.test.js` (guards job) pins the whole path.

## The service worker update must be user-driven
`public/sw.js` `install` must NOT call `self.skipWaiting()`: a self-activating
worker means `SWUpdateBanner` never sees a waiting worker, so "Update available"
is unreachable and the running bundle is swapped silently. The worker waits and
takes over only on a `SKIP_WAITING` message; the banner reloads on the resulting
`controllerchange`. Bump `CACHE_NAME` (`arvdoul-vN`) on every SW change.
`swUpdateFlow.test.js` (guards job) pins this.

## No emoji as interface icons
`src/design-system/*.jsx` state primitives must use lucide icons, not emoji
glyphs (`ErrorState` shipped `⚠️`, `PermissionDenied` shipped `🔒`).
`sharedStatePrimitivesGuard.test.js` fails if an emoji returns.

## Accessibility is enforced by AST guards
Three hard-failing `guards`-job suites keep the a11y floor from eroding, all
parsing `src/**/*.jsx`:
- `a11yInteractiveGuard.test.js` — clickable non-button elements need a role +
  keyboard handler, `<img>` needs `alt`, `<iframe>` needs `title`, and the app
  shell keeps a `#main-content` skip link (WCAG 2.4.1).
- `iconButtonA11yGuard.test.js` — an icon-only `<button>` needs
  `aria-label`/`aria-labelledby`/`title`.
- `formControlA11yGuard.test.js` — every `input`/`textarea`/`select` needs a
  programmatic name (`aria-label`/`aria-labelledby`/`title`, a wrapping
  `<label>`, or a matching `htmlFor`). A `placeholder` is **not** accepted.
  It parses with `@babel/parser` + a local walker only — `@babel/traverse` is a
  transitive dep, not a declared one, so do not import it in a test.

Motion is handled centrally: `tokens.css` collapses animation/transition under
`prefers-reduced-motion`, plus a `.arvdoul-reduce-motion` class for the manual
"Reduce animations" setting. Do not hand-roll per-component motion opt-outs.

## Dialogs and sheets share one focus-trap implementation
`src/hooks/useDialogA11y.js` is the single overlay behavior: it locks body
scroll, moves focus into the overlay, traps Tab/Shift+Tab, restores focus to the
trigger, and closes on Escape exactly once. Every open overlay pushes a token,
so only the **topmost** sheet handles Escape/Tab — a nested confirm or report
sheet cannot close its parent or trap focus in both. `Dialog` and every
client surface that renders `aria-modal="true"` use it: profile modals and
menus, `SearchFilters`, the Vibe studio/archive modals, `LiveStudioControlsModal`,
`ChatScreen` (10 overlays), `MessagingScreen`, `MessageBubble`'s image preview,
`StoriesScreen` (the viewer and its four sheets), `PostOptionsDrawer`,
`CreatePost` panels and the fullscreen image preview, `CreateStory`,
`ThumbnailDesigner`, `HighlightsScreen`, `SpacesScreen`, `CollectionsScreen`,
`PassportScreen`, `AudioEditorScreen`, the video-editor modals, `CoinsScreen`,
`LiveScreen`, `TitlesScreen`, `AchievementsScreen`, `ProfileMyScreen` and
`ConsentBanner`.
Three surfaces keep a documented equivalent instead of the shared hook because
their focus model is bespoke: `ImageEditor` nests `focus-trap-react` dialogs in
a full-screen editor, `ImageCard` owns an inert-background trap, and
`IntroScreen` focuses the selected tab and restores to its trigger.
`PostCard` keeps an equivalent local `useDialogA11y` for its share/gift sheets.
A new modal must use `Dialog` or the shared hook; do not add a private
`window.addEventListener('keydown', …)`, a `document.body.style.overflow`
write, or an `aria-modal` sheet without a focus trap. `dialogA11y.test.jsx`
(hard-failing `guards` job, 78 tests) pins the behavior, walks every
`src/**/*.jsx` file with an `aria-modal` surface, and fails an unhandled one
unless it is one of the documented equivalents above.

The product name is **Sparks** everywhere, including the bottom navigation —
`/sparks?view=reels` is the only player URL and `/reels` is a redirect. Do not
label the same destination "Discover" in one nav and "Sparks" in another.

The long `/settings` screen keeps `SettingsJumpNav`: real section ids, a sticky
section rail with `aria-current="location"`, and reduced-motion-aware
`scrollIntoView`. A new settings section must add its id to `SETTINGS_SECTIONS`;
`settingsWiring.test.js` fails if the rail and the section ids drift.

## Full-bleed sizing uses 100%, never unbounded 100vw
`html, body, #root` and full-screen shells size with `width: 100%`, not `100vw`
(`100vw` includes the desktop scrollbar and forces a masked horizontal scroll).
The app shell height is `h-[100dvh]` so the fixed bottom nav stays reachable
while a mobile URL bar is showing. `uiFoundationGuard.test.js` fails on
`w-screen` / unbounded `100vw`; a bounded `calc(100vw - Npx)` is allowed.

## Config and shipped assets are guarded too
Two deploy-time drift classes that no build error catches:
- `envTemplateCoverage.test.js` (guards job) — `.env.example` must list exactly
  the `VITE_*` variables the code reads (no read-but-undocumented, no
  documented-but-unread), the Stripe publishable key has one canonical name
  (`VITE_STRIPE_PUBLISHABLE_KEY`; `VITE_STRIPE_PUBLIC_KEY` is banned), and every
  Vite env file (`.env`, `.env.local`, `.env.*.local`, …) is git-ignored so a
  `git add -A` cannot commit a secret. Do not add a variable to `.env.example`
  that nothing reads — it advertises a control that does not exist.
- `publicAssetIntegrity.test.js` (guards job) — every image's magic bytes match
  its extension (an `icon.png` that is really a JPEG breaks strict MIME hosts),
  no sibling entries differ only by case, no whitespace in a shipped filename,
  every `manifest.json` icon exists with the size it declares, and every
  service-worker `PRECACHE_URLS` entry resolves under `public/`.

`firebase-applet-config.json` is the one committed source of the public Firebase
web config; `src/firebase/firebase.js` overlays `VITE_FIREBASE_*` on top. Do not
duplicate the apiKey literal elsewhere.


## Client rate limiting is advisory only — never a Firestore collection
`rate_limits` is `allow read, write: if false` (server-only). Two client paths used to
read and write it anyway: `commentService._checkSpamRate` (10 shard reads + 1 write per
comment, every one denied) and the uncalled `messagesService._recordRateLimit` (plus a
`MESSAGING_CONFIG.RATE_LIMITING` block advertising a limiter that did not exist). Both are
gone; the comment throttle is now an in-memory sliding window and the real limit is
server-side. Do not add a client-written limiter and do not widen the `rate_limits` rule —
`auditFixesRegression.test.js` pins both absences (N519/N520).

## Service singletons initialize lazily
`commentService` used to call `initialize()` in its constructor: it opened a Firestore
connection on import, swallowed the error with `.catch(() => {})`, armed a 60 s interval,
and overwrote an injected `firestoreMethods` when the async init resolved (which is why the
comment permission tests hung on a real write). Initialization now happens in
`_ensureInitialized()` on first real use and the cleanup interval is armed inside
`initialize()`. Keep new services lazy for the same reason: a constructor must not do I/O,
and anything a test injects after construction must survive (N521).

## Unread badges read the sharded total once, never one listener per shard
`notification_counters` is sharded 10 ways for write contention, not for reading. A
subscription per shard is ten persistent listeners per inbox mount. Use
`notificationsService.getUnreadTotal(uid)` (one batched read) and refresh on
`arvdoul:notification-read`; `notificationUnreadTotalGuard.test.js` fails if
`subscribeToNotificationCount` comes back (N523).

## Jest harness facts (get these wrong and the test proves nothing)
- `.js` test files run as **ESM** (`"type": "module"` + `--experimental-vm-modules`), so
  CJS `jest.mock(...)` throws `require is not defined`. Use
  `jest.unstable_mockModule(specifier, factory)` at module scope, then `await import(...)`.
- `.jsx` test files run as **CJS**, so `jest.mock(...)` works there.
- A module mock does **not** always reach the module under test. In
  `profileNavigationAndFriendsFlow.test.jsx` the `firestoreService` factory mock is
  registered (`jest.mock` is applied to the test's own `require` — `Logger` verifies) but
  the `profileStore` binding still holds the real service, so `loadPosts` hits Firestore and
  the assertions observe an empty page (N524). When a service case depends on a mock, assert
  the mock is live (`jest.isMockFunction(...)`) or inject the dependency.
- Keep `jest` and `babel-jest` at 30.5.2 or newer. Jest 30.4.2's ESM loader races a
  dynamic `import()` against a CJS `require()` of `src/store/*.js` and fails
  `uiModulesLoad` with "Cannot require() ES Module ... concurrently". React Router 7
  passes the full suite on Jest 30.5.2 (6.x is in a high-severity advisory).
- `package.json` overrides `cross-spawn` to 7.1.2: the 7.0.0-7.1.0 range is a
  critical Windows command-injection advisory. 8.x is ESM-only and breaks the
  CommonJS tooling, so stay on 7.1.2.
- `src/services/*` exports a **facade** (`commentService`, `messagesService`, …) whose methods
  delegate to an instance from `getXService()`. Assigning `service.firestoreMethods = …` or
  `service._privateMethod = …` on the facade changes nothing. Resolve the instance first,
  and `await service.initialize()` before injecting, because the lazy init writes
  `firestoreMethods` (N522).

## Lifecycle contracts that silently broke (N536-N547)

Each of these defects was a *contract* between a writer and its only reader, so no
type check and no mocked test caught them. `src/__tests__/lifecycleIntegrityGuards.test.js`
(hard-failing `guards` job) pins every one:

- **Message paging.** `_fetchMessagesFromShards` returns `{ messages, hasMore }` and
  pages with `startAt(Timestamp)` — `startAfter` is exclusive in a `desc` query, so
  messages sharing the boundary millisecond were skipped. `hasMore` must come from the
  **raw** page size, never the post-filter array (block filtering can empty a page while
  history remains). `ChatScreen` keeps `hasMoreOlder = res.hasMore && added > 0` and
  unsubscribes a listener created after an `await` when the effect was already torn down.
- **Notifications.** `writeNotification` is one transaction (create-if-absent with a
  deterministic id + unread bump with declare-vs-increment). A `message` notification
  requires both parties to be conversation participants. `markAllNotificationsRead`
  decrements exactly what it marked (`take = min(current, toRemove)`), never an absolute 0.
  Message deletion decrements a recipient's unread shard only when the message is at or
  after their `lastRead` watermark.
- **Scheduled aggregators must sweep.** A cursor left at the highest processed id stalls
  the job forever: `processBatchWithCursor` (`functions/video.js`) and the story stats
  aggregator both reset to `null` when a pass ends (`snapshot.size < limit` / `!hasMore`).
  Any new cursor job must do the same.
- **Ranking fields must have a writer.** Firestore drops documents missing the `orderBy`
  field, so ordering on `personalizationScore`/`trendingScore` served only the docs a cron
  had scored. Feed callables order chronologically (indexed, paged) and rank the page in
  memory; the client ranks with `?? 0`, never `|| 0.5`, which fabricates a mid score for a
  real `0` and inverts the order. Never `orderBy` a score field on a collection whose
  writes do not always carry it.
- **Page cursors anchor on what was served.** `videoService.getVideoFeed` over-fetches
  (`pageLimit × multiplier`) and must take `nextCursor` from the last *served* doc, not
  the last fetched one, or every page skips the unserved half.
- **Loader identity must not depend on list length.** `useSparksFeed.loadFeed` reads the
  list through `itemsRef`; depending on `items.length` rebuilt the callback after every
  append, re-firing the screen effect with `replace: true` and resetting pagination.
- **Search index predicates must match the feed queries.** `isPostIndexable` requires
  `authorIsPrivate !== true` and the record stores the flag; `searchService
  ._filterPrivateAuthors` drops a stale record written before the gate.
- **Story views are counted once per viewer** — the `viewers/{uid}` claim and the shard
  bump share one transaction, so concurrent view events cannot double-count.

## Feed cache must be invalidated by graph mutations (N548)

`feedService` caches three viewer-scoped things: the hidden-author set
(`hidden_{uid}`), the rendered page (`feed_page_{uid}_{feedType}_{limit}_{cursor}`,
read first by `getSmartFeed`) and the affinity/ML caches. `userService._invalidateUserCache`
is the single funnel for follow/unfollow/block/mute/restrict/accept and must call
`feedService.invalidateViewerFeed(uid)` — the superset. Dropping only the hidden set left a
blocked author on the cached page for the whole TTL, and a new follow never reached the
Following feed. `_score` is read with a finite check (a real `0` is not `1.0`), and dates go
through `_toMillis` because `new Date(firestoreTimestamp)` is `Invalid Date` and poisons the
score to `NaN`.

## Counters and caches that follow visibility (N550-N557)

- **A moderation visibility flip must move the parent's reply counter.**
  `comments/{parentId}.replies` is a sharded counter the client increments at
  create, while every reply reader filters `isHidden`. `functions/comments.js`
  `syncParentReplyCount(before, after)` applies `±1` through the one server shard
  writer (`functions/analytics.js#incrementShardedCounter`) from **all three**
  places that flip visibility (`moderateComment`, `moderateCommentOnUpdate`, the
  >5-mentions rejection). Add the call in the same change that adds a new flip.
- **One logical share = one record = one increment.** `firestoreService.sharePost`
  writes the deterministic `shares/{uid}_{postId}` record first and increments
  only when it is new; `addDoc` there double-counted on the caller's retry.
- **A query fallback must page like the query it replaces.** The
  compound-index fallback in `getCommentsByPost` sorts, slices to `pageSize` and
  reports `hasMore` from what it cut (`usedFallback`), instead of comparing its
  200-doc cap against a 30-doc page.
- **Never present a truncated list length as a total.** `getMutualFriends`
  returns `totalCount`/`truncated`, `profileStore` keeps
  `mutualFriendsTotal`/`mutualFriendsTruncated`, and the social-context card
  renders `N`/`N+`. Do not re-add a `.slice(0, 5)` that is then rendered as the
  count.
- **A realtime list subscription must report removals.** `subscribeToPostComments`
  tracks the ids it emitted and returns `removedIds`; `CommentsDrawer` deletes
  them through the store. An upsert-only handler leaves deleted/moderated
  comments on screen until the drawer is reopened.
- **Never delete a queued write you did not publish.** `CreatePost.publishPost`
  returns `null` (publish lock held) and `{ status: 'queued' }` (still offline);
  both offline replay paths must treat those as "not published" and keep the
  entry.
- **Persist the uploaded URL back into the composer.** `uploadComposerMedia`
  skips items that already carry an `http(s)` URL, so `onItemUploaded` →
  `onMediaUploaded` → `updateMediaItem` must write it; otherwise every retry
  re-uploads (and re-bills) the asset. A Spark payload never falls back to a
  `blob:` preview for `videoUrl`/`thumbnailUrl`.
- **Relationship caches are viewer-scoped.** `socialGraphService.listEdges`
  keys its 30 s page cache by `_viewerScope()` and the account-switch purge calls
  `clearCache()` — rules authorize a `follows` list per viewer, so a page cached
  for another viewer must never be replayed.

`src/__tests__/commentAndMediaLifecycleGuards.test.js` (hard-failing `guards`
job) pins all of the above.

## Read cost is a guard, not a review note (N591-N620)
`scripts/firebaseCostAnalyzer.cjs` is the measurement, so its accuracy *is* the guard.
`declOf` must slice the whole statement (balanced parens), resolve the declaration that
precedes the call site (position, not first match), follow `q = query(q, …)`
reassignments, treat any `*limit(`/`*Query(` alias as the same call, and continue across
a multi-line ternary. When it under-reported, 78 phantom rows sat in
`firebaseCostBaseline.json` and a real regression was invisible among them. The analyzer
now resolves declarations and query reassignments correctly, so the baseline is the real
measurement; `firebaseCostGuard` requires it to *equal* the measurement. It may only
shrink, except in a change that adds a listener/read it can justify in the same diff (the
`live_rooms` signaling transport added three `onSnapshot` calls and raised the
`realtimeRoomClient` entry). `analyzeSource(text)` exists so the guard keeps a negative
control — the measurement is only trustworthy while the analyzer can still flag an
unbounded read. `auditBatchN591N620.test.js` pins all of it.

**A per-item `get` inside a loop is the recurring server-side cost bug.** `admin.listUsers`
(200 sequential reads for one page), the community announcement fan-out, mutual-friend
hydration, Vibe conversation targets, group-call callee preferences and bulk-notification
recipients all read one document per item. Use one `db.getAll(...refs)` (chunked at ~300
for a fan-out) and a `Map` keyed by id; log the batch failure and degrade, never fall back
to the loop. Sharded-counter fan-in (`*_shards`) is bounded (`SHARD_COUNT_MAX`), and a
single-row lookup by a unique field (`stripeCustomerId`) is `.limit(1)`.

## Calls are server-authoritative end to end (N599-N604)
`callService.startCall` → the `initiateCall` callable is the only way a call begins.
`ensureCall` is a join-only read: it throws when the document is absent or terminal and
never creates or overwrites one, because a client write bypasses `whoCanCall`, blocks, the
participant cap and the rate limit. `initiateCall` allocates a fresh id per attempt (a
reused pair id overwrote the previous call document and its call-log message); it may reuse
a still-ringing document for the same pair/conversation. The callee joins the ringing
document with the `callId` the banner passes (never creates one), accept is recorded with
`respondToCall` (an accept past `expiresAt` commits `timed_out`), decline writes the
`rejected` transition, and teardown goes through `finishCall` with the real `connected`
flag — a bare client `ended` write is not a legal transition from `ringing` and leaves the
caller ringing until the timeout.

## A join request must reach an admin (N619)
`requestToJoinGroup` writes `groupSettings.joinRequests`; that alone is invisible unless an
admin opens group settings. It calls `_notifyAdmins` (one `group_join_request` per admin,
allowlisted client social type). Never fabricate a display name when the requester's
profile cannot be resolved — `noFabricatedData.test.js` bans the `'Someone'` fallback.

## A folder you cannot open is not a collection (N611)
`CollectionsScreen` sent a folder card to `/saved` (all saved items, folder ignored) while
`getCollectionItems`/`removeFromCollection` had no caller, so items added from
`VideoBottomSheet` were write-only. A collection surface must list its own bounded
contents and let the owner remove an item.

## Group joins are server-authoritative, and approval is a real state (N621-N625)

A non-member cannot write `conversations/{id}` — the update rule requires
`uid() in resource.data.participants`. So "request to join" cannot be a client
`updateDoc`; it is the `requestGroupJoin` callable, which either adds the member
(open group) or writes the **canonical** `joinRequests.{uid}` map entry and
notifies every admin **and moderator**. The canonical approval flag is
`conversation.settings.approvalRequired`, and the canonical queue is the
top-level `joinRequests` map — `groupSettings.*` is a legacy shape the server
never reads (`updateGroupInfo` now merges onto `settings`). `joinGroupViaInvite`
returns `pendingApproval`; a screen must render a pending state, never
"Joined the group" plus a navigation into a conversation the user cannot read.
Reviewers act from `GroupInfoScreen` (approve/decline → `respondGroupJoinRequest`);
a notification that leads to no review surface is a dead end, not a feature.
`groupJoinLifecycleGuard.test.js` pins the whole path.

## A class method is not a service method until the singleton exposes it (N626)

`firestoreService` (and other services) are classes wrapped by a hand-built
singleton literal. A method defined on the class but omitted from that literal
is `undefined` at every call site — and `service.method?.(...)` swallows it, so
`subscribeToPostStats` silently never subscribed. Two rules: do not call a
service method with `?.` (the service is always present; if it is not, that is a
bug worth failing on), and keep `serviceSurfaceGuard.test.js` green — it fails
when a public class method is missing from the singleton. `serviceContract`'s
scan now matches `service.method?.(` too, so a deleted method cannot hide behind
the optional-call form.

## Cross-surface reliability invariants (N657-N671)

- **Unread triggers must honour the recipient's watermark.** A Firestore trigger
  can run late; incrementing every non-sender re-arms a badge the recipient
  already cleared. Skip a participant whose `conversation.lastRead[uid]` is at
  or after `message.createdAt` (`functions/messaging.js`). The delete path uses
  the same helper.
- **A live inbox snapshot is page 1, not the list.** `MessagingScreen` must
  merge a snapshot into an already-paged list (`merge: true`) and keep
  `hasMore`/`nextCursor`; replacing the list resets pagination on every message.
- **Ads are additive to a feed page.** `_finalizeFeedOptimized` caps organic
  posts at `limit` and keeps sponsored entries; slicing the combined array
  silently drops the lowest-ranked real posts.
- **The Following feed reads follows newest-first.** Use
  `socialGraphService.listFollowingIdsByRecency` (300 cap) to match
  `functions/feed.js#getFollowingFeed`; an arbitrary uid-ordered slice hides
  newer follows.
- **Profile follow status resolves both directions.** `getFollowStatus` accepts
  `{ includeReverse }`; `profileStore.loadFollowStatus` opts in so
  `isFollower`/`isMutualFriend` are real.
- **A capped list must carry its total.** `getMutualFriends` returns
  `totalCount`/`truncated`; never render a 50-item slice as the true count.
- **`personalizeFeed` is the Vibes pull leg.** Accounts above the 10k fan-out
  threshold are served by `callableService.GET_PERSONALIZED_VIBES` from
  `storyService.getStoriesFeed`; do not remove it or mark it superseded.
  The client public-discovery fallback must not range on `expiresAt` (a range
  forces the first `orderBy` onto that field and drops legacy Vibes that lack
  it); query only `visibility`/`isDeleted` with `createdAt` order and filter
  expiry in memory. Public results merge even when the callable returns a
  following-only page (`vibesNationwideVisibility.test.js`).
- **Avatar success means the URL was persisted.** `uploadAvatar` must not
  swallow the profile existence read; a failed write throws instead of
  returning a URL the profile never stored.
- **Every realtime listener takes an error callback**, including the RTDB typing
  subscription, or a rules denial leaves stale UI forever.

## Revenue, admin and editor invariants (N721–N737)
- **Subscription coins are earned, not minted by an invoice event.** Grant only
  on a paid `subscription_cycle`/`manual` invoice; a proration
  (`subscription_update`) is a delta, not a month. `invoice.payment_failed` must
  move the subscription to `past_due`, and `customer.subscription.updated` /
  `account.application.deauthorized` must persist cancellation and payout
  revocation.
- **Withdrawal state lives on `users_private`.** Read
  `privateData.lastWithdrawalCompletedAt`; the public `users/{uid}` field was
  removed, so reading it silently disabled the cooldown. Manual review uses
  `amount >= MANUAL_REVIEW_THRESHOLD` (the request cap equals the threshold).
- **Every gift path records the same split.** `sendGift`, `sendMessageGift`,
  `sendLiveGift` and gift `transferCoins` write the platform commission to
  `platform_revenue` and the creator's net to `creator_earnings_ledger` in the
  same transaction. A gift that only moves coins leaves revenue unrecorded.
- **A moderation "remove" is a content write.** `resolveUserReport` must set
  `isDeleted`/`moderationStatus` on the reported post/comment/video/story and
  audit `content_removed`; a report label alone is not a takedown. Report
  documents are spread first so `id`/`type`/`status` cannot be spoofed.
- **Admin authority is the `admins/{uid}` document, checked server-side.**
  `AdminRoute` never authorizes from a warm client cache; a failed check denies.
  `support_tickets` is server-only, and the dashboard pending count comes from
  `adminReportSummary` over every report collection.
- **A tip destination follows the content type.** Post tips open
  `/post/{postId}`, video tips `/sparks/{videoId}`, and only a tip with no target
  falls back to `/wallet`.
- **Saved editor projects must not store session URLs.** Video-editor clip
  bytes go to IndexedDB and the snapshot stores an `idb://` handle; `blob:`/
  `data:` URLs are rehydrated on load. Persisting a raw `blob:` URL creates a
  project that is dead on reload.

## Server-side graph reads, budgets and lifecycle caps (N774-N783)
- `functions/graphHelpers.js#readAllEdgeIds` pages `blocks`/`mutes`/`restricts`
  to exhaustion (500 per request, `startAfter` cursor). Never reintroduce a
  single `.limit(500)` safety read: it silently stops hiding after the 500th
  edge. `readMutualBlockIds` is the both-direction block set.
- `functions/ai.js` reserves the maximum request cost transactionally before the
  provider call and settles to the real token cost; a failure releases the
  reservation. A read-only pre-flight lets concurrent requests all pass the cap.
- `deleteUserData` pages every directional edge collection (follows, blocks,
  friend/follow requests, mutes, restricts) to exhaustion or offloads the
  remainder; a fixed 1000-row read leaves orphaned blocks that hide content
  forever.
- A question caps at `MAX_ANSWERS` (200): answers live in one post array that
  every vote/edit rewrites, so an uncapped array eventually exceeds the 1 MiB
  document limit.
- Collaboration publish honours `settings.requireReview`; review only accepts a
  `pending_review` version and publish only an `approved` one.
- Post separated analytics queries `creator_earnings_ledger` by `postId`, not by
  filtering the creator's latest 50 rows.
- The callable-unavailable `markAllAsRead` fallback pages every unread row; a
  single 100-row page subtracted the whole shard counter over real unread rows.

## Hot-path cache, listener and publish latency invariants (platform pass V1)

- **One post listener, many consumers.** `firestoreService.subscribeToPost` must
  keep a `Set` of callbacks per post and fan out one `onSnapshot`; replacing the
  previous callback on every subscribe silently froze earlier cards' live stats.
  `subscribeToPostStats` reuses the same channel and overlays sharded counters
  once per snapshot, not once per subscriber. `postSubscriptionFanout.test.js`
  pins it.
- **Viewer engagement reads are coalesced.** `getPostViewerState` caches by
  `uid:postId` for 30 s, dedupes in-flight reads, and is patched immediately by
  like/unlike/save/unsave/reaction mutations. The key is account-scoped; never
  drop the uid from it. `performanceAndCachingFixes.test.js` pins the wiring.
- **A publish callable returns after the authoritative write.** `publishVibe`
  must not await XP/achievements (the `stories/{id}` trigger re-derives them
  idempotently) or any secondary model call. `createStory` reads settings from
  the warm cache, and AI captions are written after publish.
- **A teardown must not overwrite the server outcome.** `callService.finishCall`
  writes the bare local `ended` only when the server transition failed;
  otherwise a declined/cancelled call becomes a normal hang-up.
- **Warm-cache sweeps include account-scoped settings, graph and call-history
  entries.** A namespace written by a warm-cache helper but omitted from the
  sweep grows until storage pressure evicts it.

## Warm snapshots for directory, event, relationship and wallet surfaces (V2)

- `src/utils/localContentCache.js` owns every uid-scoped warm snapshot. Community,
  event, relationship, wallet and search entries are compacted before write:
  never persist a full `members`/`attendees` map, a `blob:`/`data:` URL, or a
  secret community for a non-member. Each namespace is registered in the sweep,
  account-switch prune and `purgeDeviceLocalContent`.
- `communityService.getCommunity` / `listCommunities` and
  `eventService.getEvent` / `listEvents` seed from their warm entry, then
  revalidate in the background. Every mutation calls `_invalidateCommunity` /
  `_invalidateEvent`; a cache that outlives a join/leave/RSVP is a stale state
  bug. The detail screens read the warm snapshot in a `useState` initializer and
  render it while the service refresh runs.
- **A warm relationship is display-only.** `socialGraphService.peekRelationship`
  (via `userService.peekRelationshipState`) may seed Follow/Message chrome, but
  `getRelationship` remains the authoritative graph read used for every access
  decision. Do not move the warm read back into `getRelationship`: a stale
  block/restrict seed would become an authorization bypass.
- The compact event snapshot omits `attendees`, so `getEventStats` and the
  detail screen's RSVP/ticket branch force an authoritative read before deriving
  counts or viewer state. A compact community snapshot stores only
  `viewerMembership`, not the member map; the live subscription repopulates it.
- A graph mutation drops the viewer's warm community/event lists (they are
  hidden-author filtered) through `userService._invalidateUserCache`.
  `platformWarmCache.test.js` pins the compaction, uid scoping, secret-community
  guard, purge and service/screen wiring.

## A coin-moving callable must invalidate the balance cache

`monetizationService.getBalance` caches for 15 s. A callable that debits the ledger
without going through that service (`purchaseMarketplaceItem`, `sendCreatorTip`,
the Spark tip callable) must clear the cache (`invalidateBalanceCache()`) and, when
the callable returns `newBalance`, surface it instead of re-reading. Otherwise the
post-purchase screen renders the pre-purchase total. `balanceCacheFreshness.test.js`
pins the marketplace, creator-tip, Spark-tip and gift-modal paths.

## Cursor aggregators isolate per-document failures and reset on a short page

Every scheduled cursor job (`aggregatePostCounters`, `aggregateUserCounters`,
`reconcileCommunityPostCounts`, `processBatchWithCursor` in `functions/video.js`)
runs its page through `mapWithConcurrency`, catches per document so one bad row
cannot freeze the whole sweep, and clears `lastId` when `snapshot.size < limit`.
Leaving the cursor at the highest id parks every later run behind it.
`scheduledJobHygieneGuard.test.js` pins the shape.

## Lazy chunks must survive a deploy
Every `React.lazy` route and optional global banner uses
`src/utils/lazyWithRetry.js#lazyWithRetry`: bounded retries, one reload for a
stale hashed chunk, then a service-worker/cache purge and a second reload. Do not
go back to bare `lazy(() => import(...))`; an old tab holding a previous
`index.html` otherwise crashes the whole app with
`Failed to fetch dynamically imported module` after a deploy. Optional surfaces
(`IncomingCallBanner`, PWA install/update banners) sit behind
`OptionalChunkBoundary` so a missing chunk cannot take the app shell down.
`GlobalErrorBoundary` remains the crash surface for real route failures.

## The notification inbox pages past its first window
`subscribeToUserNotifications` reports `nextCursor`/`hasMore` for its 50-row
window, and `NotificationsScreen` appends older pages through
`getUserNotifications({ cursor })`. The callable, the Firestore fallback and the
realtime snapshot must all report the cursor from the raw page (not the filtered
list), or "Load older notifications" either disappears or skips rows. A cursor
anchor that was deleted reports `cursorExpired` instead of replaying page 1.

## Location privacy is applied before the write, not by the reader
`validateProfileUpdate` blanks `location`/`locationCoordinates` for `hidden` and
keeps only the country for `country_only`. `ProfileLocationModal` must derive
`country_only` from the reverse-geocoded country (never store a city or a
coordinate string when no country is known), and `useLocationSearch` must not
publish a cancellation as an error — only a real timeout or provider failure.

## Stories and Sparks are one product each
- `/sparks?view=reels` is the only Sparks player URL. `/reels` is a legacy deep
  link that redirects (preserving `reelId`); `SparksRoute` selects the discovery
  screen or the player, and navigation labels say "Sparks", never a second
  product name.
- The authoritative Vibe publish batch (`functions/stories.js#publishVibe`)
  owns `archived_stories`; the client must not call `archiveStory` after publish,
  only invalidate its archive cache. `integrationWiring.test.js` pins this.
- A direct story publish (the callable-unavailable fallback) still fans out:
  `functions/storyFanout.js#createStoryFanoutTaskEnsurer` runs on
  `stories/{storyId}` create, writes `fanout_tasks/story_{id}` only when absent,
  and skips private/removed stories. `storyFanoutFallbackGuard.test.js` pins it.
- `storyService.createStory` returns `{ success: true, queued: true }` for an
  offline or transiently-failed publish. A caller must test `queued` before
  `success`, or it reports a Vibe as live before the queue drains.
- A transient callable failure queues the already-uploaded media reference (never
  the local `File`), so replay does not re-upload. `StoryUploadQueue` falls back
  to an in-memory queue when IndexedDB is unavailable or blocked.
- The messaging inbox surfaces **existing** Vibe rings only. It must not offer a
  create-Vibe control (`/create-story`) or an "Add Vibe" affordance; creation
  belongs in the composer. `top20FrontendPolish.test.js` pins the absence.

## Profile relationship reads are deduplicated
`userService.getUserProfile` resolves the relation edge once and returns
`isFollowing`/`isBlocking`/`isBlockedBy`/`isBlocked`/`isMuted` plus
`relationshipResolved`. `profileStore.loadProfile` and `ProfilePublicScreen`
reuse those flags and only fall back to `getRelationship` when the flag is
absent; do not add a second graph read to the critical profile path.

## Vibes discovery is nationwide and cursor-paged
`storyService._fetchPublicVibesPage` reads public Vibes for every viewer
(`visibility == 'public'` + `isDeleted == false`, ordered by `createdAt`, no
`expiresAt` range) and returns `{ stories, nextCursor, hasMore }`. The first page
is cached briefly; cursor pages are not. `getStoriesFeed` exposes `publicCursor`
independently of the follow fan-out `lastDocId`, so a viewer with no follows can
still page through Vibes from anywhere. `StoriesScreen` and
`InFeedStoriesModule` must carry `publicCursor` on every load-more and reset it
on refresh/sign-out. The Vibes *Discover* tab is the explicit public-stranger
filter; it must never include sponsored entries. `vibesNationwideVisibility.test.js`
and `vibesSearchHomeUxGuard.test.js` pin this.

## Search fallback is bounded and warm
`searchService._firestoreSearchUsers` runs the legacy user-directory sweep
concurrently with the indexed queries, caches each page for 30 s
(`directoryScanCache`), and only merges the sweep docs when the indexed results
did not fill the page. Do not turn the sweep back into a serial second round
trip or re-add its docs on every keystroke. `SearchResults` shows per-tab counts,
a `N+` more-results hint and a filter-aware empty state; `aria-busy` reflects the
loading state. `vibesSearchHomeUxGuard.test.js` pins the shape.

## Discovery URL state is canonical
Search and Explore are deep-linkable. `/search` owns `q`, `tab`, `type`, `date`,
`sort` and `verified`; explicit search/tab/filter/suggestion/voice actions write
those params, while typing only debounces. The URL effect is guarded by
`lastHandledUrlStateRef` so a written URL does not fire a duplicate search, and
bare `/search` clears the persisted query. `/explore` owns `scope`; invalid scopes
fall back to `all`, and scope taps use `replace` so the back button moves between
real views. `discoveryProductizationGuards.test.js` pins the shape.

Saved searches live in the existing `arvdoul-search-store` (`saved`, max 10) so
`purgeDeviceLocalContent` clears them on account switch. Recent and saved
searches are display-only shortcuts; all actual searches still go through
`searchService`. Clearing recent searches requires a second intentional action.
`SearchResults` uses real tablist/tab/tabpanel semantics, exposes per-filter chips
and reports `resultMeta` (`Cached` / `Ranked live` / `Fresh`) instead of claiming
a live index that is not configured. Search/Explore emit counters through
`metricsService` (`search_queries_total`, `search_result_clicks_total`,
`explore_refresh_total`, `explore_scope_selected_total`); do not replace them
with console logging.

## Create Story has one media picker per state
The composer keeps exactly two `openMediaPicker` call sites: the event-cover
control (event mode) and the bottom Gallery control (all other modes, including
audio and captured previews). Do not re-add a centre "Choose Media", an audio
"Upload Audio", or a floating "Replace" — they duplicate the Gallery/Replace
controls and make the composer look like it has competing entry points.

## Global discovery is a product invariant (N842-N847)
- **Follow edges heal, they are not duplicated.** `follows/{followerId}_{followingId}` is the only
  legal id (`firestore.rules` pins it). `userService._findFollowEdges` resolves every edge for a
  pair through the `followerId` + `followingId` list query; `followUser` moves a legacy
  arbitrary-id edge to the canonical id without moving counters, `unfollowUser` and `blockUser`
  delete every duplicate (decrementing once per removed edge), and `approveFollowRequest`
  moves a legacy edge instead of creating a second one. `getFollowStatus` resolves forward and
  reverse edges through the same helper. Do not reintroduce a deterministic-id-only check.
- **For You must contain public strangers.** `feedService._ensureGlobalDiscovery` appends
  public posts from outside the viewer's following set (using the already-fetched discovery
  pool, bounded, hidden/excluded respected) before diversity and the organic `limit` cap.
  A For You page made only of followed authors is not global discovery.
- **Explore/empty search ranks the real directory.** `searchService` orders empty-query users
  by `followerCount` (single-field index) and sweeps the legacy directory with a bounded,
  30 s-cached cursor (`DIRECTORY_SCAN_*`). Legacy accounts without `searchTokens` remain
  reachable by paging; do not cap discovery at the first document-id page.
- **Legacy posts need `authorIsPrivate`.** Global post queries require
  `authorIsPrivate == false`, and Firestore omits docs missing the field. New posts stamp it;
  run `scripts/backfill-post-author-privacy.mjs` once on an existing project before treating
  an empty For You feed as a code bug.
- **No paid ad inventory is not "no ad".** `adDecisionEngine` falls back to clearly-labelled
  Arvdoul house placements (`isHouseAd`) with real in-app destinations. House impressions and
  clicks are never recorded as billable campaign events, never show the rewarded-watch control,
  and can be hidden. Never fabricate an advertiser or a price.
- **Checkout exposes real wallets.** `PaymentModal` uses Stripe Payment Request
  (Apple Pay / Google Pay) through the same server-verified PaymentIntent path as the card
  form, and passes the exact `amountCents` from the canonical package/tier table. A failed
  purchase must reject the wallet event (`event.complete('fail')`), not resolve as success.
- `globalDiscoveryAndConnectionsGuard.test.js` pins these shapes.

## Live and Spaces signaling runs on Firestore (N850)
`src/services/realtimeRoomClient.js` keeps one WebRTC protocol and two transports.
The default is Firestore: presence in `live_rooms/{roomId}/participants/{peerId}`,
SDP/ICE in `signals`, broadcasts in `room_events`. The old client opened
`ws://<host>/ws`, which Firebase Hosting answers with `index.html`, so the upgrade
never completed and Live video / Spaces could not negotiate a single peer in the
deployed app. A self-hosted signaling server is opt-in through
`VITE_REALTIME_WS_URL` — there is no host-derived fallback, because that is exactly
how the dead path was hidden. Presence is a 25 s heartbeat and a peer older than
90 s is dropped from the roster, so a crashed tab cannot leave a ghost tile.
`firestore.rules` gates a join on `liveRoomJoinable()` (the stream must be visible
to the caller), pins `participants.uid`/`signals.fromUid`/`room_events.fromUid` to
`uid()`, and lets the recipient delete a signal it consumed.
`realtimeRoomTransport.test.js` pins the wire shape and the rules.

## AI generation is a callable, never a relative URL (N851)
`aiStudioService._callOpenAI` calls the `generateAIContent` callable (auth, rate
limit, transactional budget, server-side key). The previous relative
`/api/ai/generate` fallback only worked under the Express dev server; on Firebase
Hosting it received `index.html`, so the feature failed in the deployed app while
the UI claimed it was available. `VITE_AI_GATEWAY_URL` remains an explicit opt-in
for a self-hosted gateway, and a missing provider key surfaces the callable's
`failed-precondition` instead of a fabricated response.

## The legacy `videos` collection is server-write-only (N852)
Nothing in `src` creates or updates a `videos/{id}` document; Sparks live in
`posts`. The owner carve-out only allowed a client to set `moderationStatus`,
`stats`, `rankingScore` or `viralScore` on a document no screen writes, so every
client write is denied and the admin path (`isAdmin()`) remains. Do not re-add a
signed-in write there without the writer that needs it.

## Messaging bounds are one shared config (N859-N860)

`src/shared/messagingLimits.cjs` (synced to `functions/messagingLimits.cjs`) owns
`DIRECT_MAX_PARTICIPANTS`, `GROUP_MAX_PARTICIPANTS` (250),
`GROUP_INVITE_BATCH_MAX` (50, a per-request batch), `MAX_PENDING_JOIN_REQUESTS`
(200) and `UNREAD_INCREMENT_MAX_PARTICIPANTS` (= the group cap). Before this the
limit existed three times with three values and was enforced zero times, so a
group could grow past all of them and push `participants` + the `lastRead` map
toward the 1 MiB document limit.

- Every membership path refuses a full group: `createGroupConversation`,
  `manageGroupMember`, `requestGroupJoin`, `joinGroupViaInvite`,
  `respondGroupJoinRequest` (`resource-exhausted`). Add the check to any new path.
- `firestore.rules` caps `request.resource.data.participants.size() <= 250` on
  update, because a conversation admin can write `participants` directly.
- `joinRequests` is a map on the document; an unattended queue is capped, never
  unbounded.
- Do not add a second cap constant in a screen or service, and do not raise one
  number without raising the others — `messagingLimitsGuard.test.js` pins the
  shared source, the rules literal and the five enforcement points.

## The live-room transport is swept (N861)

`functions/liveRooms.js#sweepLiveRoomTransport` (pubsub, every 5 min, bounded to
200 docs per collection per run) deletes `live_rooms/*/signals` older than 2 min,
`participants` older than 10 min and `room_events` older than 1 h. Clients delete
what they consume, but a crashed tab, an unread signal and every broadcast event
used to survive forever. Presence is swept on the server-written `updatedAt`, not
the client's `lastSeenMs` — a skewed clock must not keep a dead row alive or sweep
a live one. `liveRoomTransportLifecycle.test.js` pins the shape.

## Capacity model

`docs/SCALE_CEILINGS.md` is the honest capacity model: the structural baseline,
the Firestore limits that bind, per-subsystem ceilings with the mitigation in
place, and the residual risks (client-writable counter shards first). It records
that no production load test has been run; do not present it as a benchmark. Update it when a
ceiling moves; do not describe a limit as "solved" there unless a guard enforces it.

## CI checks must be able to fail (N862-N865)

- The `security` job's secret scan is `src/__tests__/secretScanGuard.test.js` — an
  offline, deterministic scan for live provider keys, PEM and service-account
  private keys, plus a tracked-`.env` check. The previous step installed
  `trufflehog` and never ran it. Do not replace it with a step that cannot fail.
- `npm audit --omit=dev --audit-level=high` is a hard gate (0 vulnerabilities).
  The full-tree audit stays advisory for the dev-only `firebase-tools` tree (N858).
- The coverage floor is 32/28/28/33% against a measured 33.8/30.6/30.3/35.5%.
  Raise it with the measurement, never lower it to make a change pass.
- Documentation must state measured scope: the i18n catalog is 230 keys consumed
  by Settings/NotFound/OfflineStatus plus the bottom navigation and notification chrome, and
  `i18nScopeHonesty.test.js` fails if a doc claims the product is localized or
  the stated key count drifts.

## Operational endpoints, alerts and retention (N866-N872)

- `functions/observability.js` owns the two operational HTTP endpoints.
  `healthCheck` performs a real Firestore round-trip and answers `503` with
  `status: 'degraded'` when it fails — never a hardcoded `ok`. `systemMetrics`
  requires `Authorization: Bearer $METRICS_TOKEN` and answers `503` when the
  secret is unset (an unauthenticated scrape endpoint is an open port) and `401`
  on a wrong token. It reads one document (`system_metrics/current`, written by
  `systemHealthSnapshot` every 5 minutes) rather than scanning collections.
  `system_metrics/*` is `allow read, write: if false`; do not open it to clients.
- **An alert rule must name a metric something emits, and it must be routed.**
  `alertMetricSourceGuard.test.js` fails on a rule expression that references a
  metric no emitter produces (and on retired names like `arvdoul_error_count`),
  and `alertDeliveryGuard.test.js` fails if `prometheus.yml` loses its
  `alerting:` block, the Alertmanager service leaves the compose file, or a
  severity used by a rule has no route. A rule that evaluates into the void is
  the same dead control as a toggle nobody reads.
- **Retention is code, not a comment.** Firestore TTL policies are a manual
  `gcloud` step, so `functions/retention.js#purgeExpiredOperationalRows` (daily,
  merged in `index.js`) sweeps `push_queue`, `notification_dedupe` and
  `system_load_shards` with one bounded single-field range query per policy.
  Never delete a row whose status is not in the policy's `terminalStatuses`, and
  never add an evidence collection (`moderation_logs`, `*_reports`, ledgers,
  `counter_shards`, `users`) to `RETENTION_POLICIES` — `retentionSweep.test.js`
  fails if one appears. See `docs/RETENTION.md`.
- **Device sessions are server-owned evidence.** `user_devices/{uid}` and its
  `sessions/*` rows are `allow write: if false`: a compromised session must not
  be able to erase its own row. Register through `registerDeviceSession` (cap
  `MAX_DEVICE_SESSIONS = 20`, prunes the oldest, raises a server-side
  `security_alert` on a new device), and revoke through the callables only. Do
  not promise per-device sign-out in the UI: Firebase cannot invalidate one
  refresh token, so the dialog states that and offers "sign out of all devices".
  `deviceSessionSecurity.test.js` pins all of it.
- **A report must change something.** `reportCount` drives
  `AUTO_HIDE_REPORT_THRESHOLD` (3 distinct reporters, report ids are
  `{reporter}_{target}`) through `functions/moderation.js
  #createReportThreshold`: posts/videos flip `status → under_review` (the field
  every post read rule and feed query already gates on), comments flip
  `isHidden → true` (what the comment readers filter on). The hide is reversible
  — `resolveUserReport` with `dismissed` calls `releaseReport`, which restores
  content hidden **only** by the threshold and never a moderator removal. Only
  targets with a reversible read gate are hidden; stories/messages are queued
  for a human instead of half-hidden. The admin queue ranks pending → priority →
  report count → recency. `moderationAutoHide.test.js` pins the decision.
- **Telemetry needs consent.** `privacy.shareUsageData` (default on) is applied
  once per session by `useUserSettings` to `metricsService.setEnabled` and
  `crashReportingService.setEnabled`. With it off, counters/gauges/histograms
  record nothing, the Prometheus text is empty, and crashes are logged locally
  but never exported. Any new telemetry sink must read the same switch;
  `telemetryConsentGuard.test.js` pins the gate.
- **A load test must measure the platform.** `tests/load/k6-health.js` is the
  only load test: real HTTP against `healthCheck`/`systemMetrics` with a
  threshold contract, runnable from the manual **Load Test** workflow. Do not
  add a script that fakes network I/O with `setTimeout`, and do not mark load
  benchmarking complete for endpoints the script does not call —
  `loadTestHonestyGuard.test.js` fails on both.

## Firestore double tests (no emulator available)

`moderationAutoHide.test.js` and `retentionSweep.test.js` need document state but
not a real Firestore. Both modules therefore export a factory
(`createReportThreshold` / `createRetentionSweep`) that takes the Firestore-like
surface, and the production singleton is built from the same factory. Keep new
decision logic in a factory like this rather than trying to mock
`firebase-admin` from a `.js` suite: `functions/*.js` are CommonJS, so
`jest.unstable_mockModule` does not reach their `require` (the N524 trap), and a
suite that "passes" while the mock is inert proves nothing.

## A document the whole feed reads must be bounded by the rules (Z001-Z044)
`src/__tests__/zeroTrustPassV2.test.js` (guards job) and
`docs/audits/ZERO_TRUST_PASS_V2.md` pin this pass.

- **Every client-writable content document is size-bounded in `firestore.rules`, not only
  in the composer.** A `maxLength` attribute is a convenience for the honest client; the
  rule is the authority. Current bounds: `posts.content <= 2200` / `title <= 200`,
  `comments.content <= 1000` (top-level and Vibe), `polls.question <= 300` with 2-10
  options (`pollService` also caps an option at 120 chars), `spaces.title <= 120`,
  `sounds.title <= 120` + `audioUrl` must match `^https://`, `profile_info/details`
  (`bio 500`, `website 200`, `location 100`, …), `profile_info/creator`
  (`creatorCategory 100`, `inquiriesEmail 200`, `tipMessage 300`). `MAX_CAPTION_LENGTH`
  lives once in `src/screens/CreatePost/createPostConstants.js` — do not re-declare it.
- **A poll vote or answer is a post read.** `votePostPoll`, `addAnswer`, `editAnswer`,
  `castAnswerVote` and `acceptAnswer` are callables, and callables bypass
  `firestore.rules`, so `functions/postAccess.js#createPostAccess.assertVisible`
  re-checks the parent post's `isDeleted`, `status`, `expiresAt`, both block
  directions, `authorIsPrivate`, `visibility` (`public`/`followers`/`friends`/
  `community`) and community membership before recording a vote/answer or
  returning option results. `deleteAnswer` opts out because it returns no content
  and is separately authorized by answer ownership, question authorship or admin
  standing (an owner must still be able to withdraw an answer). It mirrors `postDataReadable()`; a new poll surface (or a new
  post visibility value) must update both. `postAccess.test.js` pins it.
- **An aggregate a client can seed is fabricated consensus.** `polls.totalVotes == 0` at
  create; `marketplace_items` forbids seeding `salesCount`/`reviewsCount`/`rating` and
  forbids the seller rewriting them (or `creatorId`) later; the only writers are the
  callables. Do not "let the seller set an initial value".
- **A displayed price is derived, never client-supplied.** A marketplace listing's
  `priceUsd` is `coinsToUsd(priceCoins)`. The detail view renders both side by side, so an
  independent `priceUsd` let a seller advertise "$1" on a 10,000-coin listing. Any future
  dual-currency listing derives the second currency from the first.
- **A read failure is not an empty result.** `marketplaceService.getProductsPage` and
  `getProductById` rethrow; returning `[]`/`null` made a failed read look like "no
  products" / "product not found" and made the screen's error state unreachable.
- **Placeholder identity has one definition.** `isPlaceholderName`/`isPlaceholderHandle`
  in `src/services/profileReadModel.js` cover `user`, `creator`, `mobile`,
  `user <digits>` and digits-only; `authService` and `AuthContext` import them rather
  than keeping their own regex.
- **`resolveCount`/`resolveLevelValue` never return a negative, fractional or infinite
  value** — a count is clamped at 0 and a level is an integer or `null` (unavailable),
  never `Infinity` or `3.7`.
- **Quiet hours use `hourCycle: 'h23'`**, not `hour12: false` (which some ICU builds
  render as "24" at midnight, silently skipping a DND window that starts at 00:00).
- **Search ranking reads fields the indexer writes.** `functions/search.js` stores
  `likeCount`/`commentCount`/`viewCount`/`engagementScore` and no `shareCount`; the client
  boost uses `engagementScore` (or the indexer's own formula), never a field nothing
  writes.

## Inert level gates and the untested money paths are known, tracked debt
`LEVEL_GATES.liveStreaming|withdrawals|publicFollowers|civicVanguard|diplomaticEnvoy|sovereign`
are all `1`, and every level's `coinReward` is `0` (Z045-Z049). They are **advertised
gates that gate nothing** — do not add a screen that claims a level requirement the config
does not set. `callService` (1.6%), `walletService` (1.8%), `liveService` (4.2%),
`spacesService` (4.9%), `videoService` (5.5%) and the rest of the money/messaging services
are the least-covered code in the repository (Z055-Z067); new behaviour there needs a real
test, not a smoke import.

## Frontend inventories are generated, not hand-maintained
`docs/frontend/frontend-route-inventory.json` and `frontend-component-inventory.json` are
generated from the real source tree by `npm run sync:frontend-inventory`
(`scripts/sync-frontend-inventory.mjs`). The script preserves each authored `status`,
`feature` and `layout`; it appends new rows as `assessed` and never promotes evidence.
`frontendInventoryCoverageGuard.test.js` and `frontendComponentInventoryGuard.test.js` fail
when the JSON and the source drift. Never hand-edit the file lists — edit source, run the
sync, then grade the new row from rendered evidence.

## Platform scale invariants (WhatsApp/Facebook/Snapchat parity)

`src/__tests__/platformScalePassV3.test.js` + `docs/audits/PLATFORM_SCALE_PASS_V3.md` pin these.

- **Social notifications aggregate; transactional ones never do.**
  `functions/notificationWriter.js` collapses a repeat on the same `(type, target)` into
  one row with a deterministic id `agg_{type}_{target}`, `actors[]` (cap 3) and
  `actorCount`, inside a 7-day window and one transaction. A distinct actor counts once;
  a replay is a no-op. New activity on a read row re-raises it **and** bumps the unread
  shard — the badge must move with the row. Payout/security/verification types are
  excluded by `AGGREGATABLE_TYPES`. The inbox sentence is composed at render time from
  `src/utils/notificationText.js`; never store a name in the document.
- **A push collapses per (type, target).** `deriveCollapseKey` feeds
  `android.collapseKey`, `apns-collapse-id`/`aps.threadId` and the Web Push `Topic`
  (32-char limit). A burst of chat messages replaces the previous push instead of
  stacking.
- **Group read receipts are per-message counts, not a max watermark.** Use
  `resolveGroupReceipts`/`countWatermarkReaders`; blue ticks require every other
  participant. `ChatScreen` computes them for the last own message only, and the scalar
  `peerLastReadAt`/`peerLastDeliveredAt` path is direct-chat only.
- **A callable must bound what it writes.** Callables bypass `firestore.rules`, so use
  `functions/validation.js` (`cleanText`, `cleanInt`) for text and integer bounds.
  `cleanText` has one definition — do not re-declare it.
- **Every callable opts into App Check.** All 239 top-level `functions/*.js` callables use
  `functions.https.onCall(callableOptions(), handler)` (including the multi-line
  `.https\n.onCall(...)` form); `ENFORCE_APP_CHECK=true` at deploy turns enforcement on for
  all of them (`ENFORCE_APPCHECK` is a legacy alias). A bare callable, or a module without
  the shared options import, fails `appCheckCallableCoverageGuard.test.js` (N991). The
  remaining step is deployment: ship `VITE_FIREBASE_APPCHECK_SITE_KEY` and set the flag.
- **The coin ledger is reconciled daily, not trusted.** `functions/ledgerReconciliation.js`
  `auditCoinBalanceDrift` compares the newest `coin_transactions.balanceAfter` with
  `users/{uid}.coins` for the last 24h (bounded 500 rows, batched `getAll`) and writes
  `reconciliation_findings/coin_balance_drift`. It reports and never repairs — a silent
  fix hides the writer bug.
- **A feed page caps one author.** `MAX_SAME_AUTHOR_PER_PAGE` (2) on top of the
  consecutive-author rule; otherwise one account takes every other slot.
- **DND is computed on a 0-23 clock on both sides** (`hourCycle: 'h23'`); `hour12: false`
  renders midnight as 24 on some ICU builds.
- **A persisted store is a leaked account.** Every zustand `persist({ name: 'arvdoul-…' })`
  key must be listed in `PERSISTED_STORE_KEYS` (`src/utils/localContentCache.js`) so
  `purgeDeviceLocalContent` clears it on sign-out. `arvdoul-search-store` held the previous
  user's search history for the next one on a shared device; `discoveryUxPassV4.test.js`
  fails if a new persisted store is added without being purged.
- **Sparks playback follows the tab.** `VideoCard` pauses on `visibilitychange` and resumes
  the active Spark when the tab returns (a pause with no resume froze the feed). Autoplay
  is additionally gated on `getDeviceCapabilities().prefersReducedMotion` — motion
  preference is not the same control as the saved `playback.autoPlayVideos` toggle.
- **A global shortcut must ignore text fields.** `VideoFeed` skips its key handler when the
  event target is an input/textarea/select/contentEditable or a modifier key is held;
  typing "j" in a comment used to jump the feed. Escape closes any open sheet.
## Discovery reachability (why two users could not find each other)

The indexed user queries in `src/services/searchService.js` match `searchTokens`,
`usernameLower` and `displayNameLower`. An account written before those fields existed is
reachable only through the bounded directory sweep (3 pages × 50, ordered by document id),
which at real scale means it is invisible — the reported "same country, different state,
cannot find each other". Three rules follow:

- **Every writer sets all three fields.** `userService` create/update writes `searchTokens`
  (via the shared `buildUserSearchTokens`), `usernameLower` and `displayNameLower`. A new
  profile write path that omits one makes the account half-discoverable.
- **Location is indexed only when the scope allows it.** `buildUserSearchTokens` takes
  `includeIdentity` from `privacy.profileInfo === 'EVERYONE'`; a narrower scope still
  indexes the name but not `city`/`state`/`country`. Do not index identity tokens for a
  restricted profile — that would leak the location the privacy scope hides.
- **Legacy documents need the backfill.** `scripts/backfill-search-tokens.mjs` recomputes
  the three fields for users and posts in bounded document-id pages (dry-run by default,
  `--apply` to write, `getAll` for the identity subdocs — never a read per user). Run it
  after a schema change that adds a discovery field; `discoveryReachabilityGuard.test.js`
  keeps the script and the writers aligned.

## Ops steps that are not code

A few fixes are operations, not commits — do not report them as shipped until they run:

- `node scripts/backfill-search-tokens.mjs --apply` — makes legacy accounts findable.
- `node scripts/backfill-post-author-privacy.mjs --apply` — legacy posts in For You.
- `ENFORCE_APP_CHECK=true firebase deploy --only functions` — App Check enforcement.

## Finance readiness is a gate, not a promise (N901-N911)
- `supabase/functions/_shared/stripeAndMonetization.ts` and `commerceHandlers.ts` call
  `requireFirebaseAdminForMoney()` at the top of every value-moving handler. Without
  `FIREBASE_SERVICE_ACCOUNT_JSON` they return 503 instead of moving a PostgreSQL balance
  the Firestore read model cannot show. Do not remove the gate; configure Admin first.
- Ad funding is one atomic RPC: `arvdoul_apply_ad_deposit` inserts the
  `ad_billing_ledger` row (unique idempotency key) and moves `ad_accounts.balance_minor`
  in the same transaction. Both `handleFundAdAccount` and the Stripe webhook must call it.
  Never restore the read-then-update pattern.
- Subscription webhooks read the authoritative Firestore `subscriptions` document by
  `stripeSubscriptionId`; `user_subscriptions` and `payout_settings` are not Supabase
  tables. A proration (`subscription_update`) is not a month: only
  `subscription_cycle`/`manual` grant coins.
- `platform_revenue_entries` exists and `arvdoul_financial_totals` returns exact sums.
  A failed financial read must return an error, never zero.
- The recipient's `users_private.coins` projection is mirrored after a coin transfer, not
  only the sender's.
- Gift policy reads `user_settings/{recipientUid}` with server credentials and fails
  closed. `sendGift` is a post gift: resolve `postId` → author, price from `GIFT_VALUES`,
  check policy, then debit. Do not accept a client `amount`.
- `src/__tests__/financialIntegrityHardening.test.js` is in the hard-failing `guards`
  job. Update it with any new money path.
- Creator payouts are optimistic-concurrency writes: approval rejects when
  `heldMinor < amountMinor`, and both approval and rejection commit with the payout
  and `creator_balances` `updateTime` preconditions. A lost race returns the already
  paid/rejected record; never decrement `heldMinor` twice.
- Marketplace purchases carry the listing's `updateTime` on the stock transform. A
  stock conflict refunds the buyer through `mp_refund_<key>` and returns 409.
- `handleCreateSubscription` lists the customer's active Stripe subscriptions before
  creating one; a same-tier retry reconciles and returns it, a different tier is 409.
  Do not rely on the client to reuse an idempotency key for this.
- `applyInternalCoinSpend` and `applyCoinDebitToLedger` mirror both the sender's and
  the recipient's `users_private.coins`, including on an idempotent replay.

## Platform audit phase 1 invariants (N960-N1015)

- Supabase financial literals must match the SQL schema. Every `entryType:` in
  `supabase/functions/_shared/` must be in `financial_ledger.entry_type`; the
  coin-purchase idempotency provider is `stripe`, never `stripe_rpc`.
- A webhook credits coins only for a known `COIN_PACKAGES_BY_ID` package whose
  `priceUsdCents` equals the charged amount in USD. Never trust
  `metadata.coins`.
- A boost/entitlement is granted only when the ledger call returns
  `applied === true`. An idempotent replay is not a debit.
- Ad accounts start `unverified`; a non-active ad account cannot be funded.
  Activation requires `reviewStatus === 'approved'`. An approved refund
  consumes the spend it refunds.
- Creator tax verification is provider/admin-owned. The client may submit a
  declaration only.
- `users/{uid}/{subcollection}` must not re-grant `profile_info`; the explicit
  limits on `profile_info/details` and `profile_info/creator` are the authority.
  Comment `reactionCounts` updates are delta-bounded; arrays stay capped.
- Account deletion deletes the Firebase Auth credential by default
  (`PRESERVE_AUTH_USER=true` is test-only). A failed auth deletion reports
  `data_deleted_auth_pending`, never success.
- Author-badge hydration passes `withCounts:false`; feed/profile cards do not
  render follower counts. Retention writers must stamp the `expireAt` field the
  sweeper queries, and rate-limit cleanup deletes the `shards` children.
- The full finding and deployment checklist is
  `docs/audits/PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md`. Do not enable gateway
  money flows while N969-N973 (allocation-backed creator cash, chargebacks,
  duplicate webhook receivers) remain unresolved.

## Build, deploy and relay hardening (Batch 13)
- **The production build is fail-closed on required integrations.** `scripts/validate-build-env.mjs`
  requires the Supabase URL/publishable key, Firebase VAPID key, and (production)
  `VITE_FIREBASE_APPCHECK_SITE_KEY`; `scripts/validate-build-artifact.mjs` checks the built
  `dist` for the hashed app bundle, service worker, manifest and Supabase chunk; and
  `scripts/scan-secrets.mjs` is the deterministic offline secret scan. Do not weaken a check
  to make an unconfigured build pass.
- **TURN credentials are server-minted, never baked into the bundle.** `functions/calls.js`
  calls `functions/turnCredentials.js#buildTurnCredentials` with `TURN_URLS` and the
  server-only `TURN_STATIC_AUTH_SECRET`; the username carries a 10-minute expiry. The client
  reads the server's `iceServers` and never `VITE_TURN_*`. Without the secret there is no
  relay (STUN only); configure coturn and the secret together. `turnCredentials.test.js`
  pins the HMAC and the absence of public TURN vars.
- **Creator controls are enforced by rules, not only by services.** `postAllowsComments`,
  `postAllowsSharing` and `postAllowsRepost` in `firestore.rules` resolve the parent post and
  check published/not-deleted state plus the persisted controls. Gifts additionally pass
  `functions/postAccess.js#assertVisible` (Firebase) or
  `giftPolicyServer.ts#assertPostVisibleForGift` (Edge) before a debit.
- **New invariant suites in `guards`:** `postEngagementRules`, `giftPostStateGuard`,
  `turnCredentials`, `lazyChunkGuard`, `indexBudgetGuard`, `sitemapPublicRoutesGuard`,
  `securityHeadersGuard`, `secretScanScript`, `supabaseEdgeModuleGraph`,
  `edgeFinancialOwnershipGuard`.
- **The Firestore index count is 165 against Spark's 200 cap.** `firestore.indexes.json`
  declares 165 unique composites (measured 2026-12-30, after pruning dead indexes); the
  earlier "223 > 200, deploy needs billing" figure was stale. 35 slots of headroom remain,
  but still prune/merge before adding a new index. `indexBudgetGuard` freezes 165; do not
  raise it without a matching deploy decision.

## Supabase Edge functions are type-checked, not just parsed
`npm run check:edge` runs `scripts/check-edge-types.mjs`, which lints
`supabase/functions/**` and discovers every `supabase/functions/*/index.ts`
entrypoint for `deno check`. `node --check`
only parses TypeScript; it does not resolve imports or verify the Supabase/Firebase
helper types. A missing `VerifiedCaller` export and a `.catch()` on a Postgrest
builder both passed syntax check and would have failed at runtime. Add the check to
any change that touches `supabase/functions/**`, and keep `supabaseEdgeModuleGraph`
green for the relative-import graph.

## Production launch gates (2026-12-22)

- **Environment contract:** `.env.example` + `docs/ENVIRONMENT.md` are the matrix.
  `envTemplateCoverage.test.js` matches both `import.meta.env.VITE_*` and helper
  reads like `env.VITE_*`; do not add an undocumented variable.
- **Provider-dependent flags default off.** `src/shared/featureFlagRegistry.cjs`
  defaults AI, E2EE, calls, ads, PPV, coin purchases, payouts, marketplace, paid
  events, brand collabs and vector search to `false`. Flip one only with the
  provider configured and smoke-tested. `launchFlagDefaults.test.js` (guards job)
  fails if one returns to a default-on state.
- **CSP is explicit.** `index.html` and `firebase.json` must carry the same
  policy, `default-src 'self'`, and no blanket `https:` in `default-src` or
  `connect-src`. `cspHardeningGuard.test.js` pins it. Add a new origin only with
  the code that needs it.
- **Telemetry consent covers every sink.** `privacy.shareUsageData=false` must
  stop metrics, crash export **and** the remote `Logger` sink
  (`setTelemetryEnabled`). `loggerTelemetryConsent.test.js` pins the log path.
- **Upload ceiling is 50 MiB.** `videoConfig.cjs` is the single limit, synced to
  `functions/videoConfig.cjs`. Supabase Free rejects a larger object; do not
  advertise 100 MB unless the backend plan/object store changes in the same diff.
- **Callable routing is migrated; background ownership is not yet complete.** All
  237 client-used `FUNCTIONS.*` keys are registered to Supabase Edge routes and
  `scripts/callableRoutingBaseline.json` must remain empty. Do not reintroduce a
  Firebase Functions fallback. Do not claim the broader Supabase migration is
  complete while scheduled/document-trigger work has unresolved owners, duplicate
  execution paths, or missing worker/runtime verification.
- **Launch blockers are tracked, not solved by a doc.** The authoritative list is
  `docs/PRODUCTION_READINESS_2026-12-22.md` B1–B10. Do not mark one closed
  without the deployment/smoke-test evidence it names.

## Privacy, money and ticket invariants (N960-N965)
- **A list rule must fail closed on unconstrained fields.** Firestore evaluates
  `list` against an empty resource for fields the query does not constrain.
  `stories` defaulted `isDeleted` to `false` and `visibility` to `public`, so a
  plain `getDocs(collection('stories'))` enumerated followers/connections/
  close-circle/selected/private Vibes. `vibeIsActive` now requires explicit
  `isDeleted == false`, `vibeVisibleToViewer` requires explicit `visibility`, and
  the public branch precedes the owner branch (an unconstrained `userId` access
  throws before a later public proof). `platformSystemsJourneys` T01b pins the
  broad-query denial. Do not reintroduce defaults for privacy fields in a `list`.
- **A PaymentIntent is the idempotency scope, never the client key.**
  `confirmCoinPurchaseIntent` now retrieves the intent first and keys
  `idempotency_ledger` on `metadata.idempotencyKey` (fallback: the intent id).
  A client-supplied key let one paid intent mint its package repeatedly.
- **Every gift path prices from `DEFAULT_GIFT_TYPES`.** No runtime
  `APP_GIFT_TYPES` merge; `sendVibeGift` and `sendGift` must agree with the
  catalog the client renders.
- **A refund debits and voids the same allocation units.**
  `_applyStripeReversal` targets `min(requested, lot.remainingCoins)` and voids
  exactly what it clawed back; `restoreDisputeClawback` restores that same side.
- **A ticket refund must restore the lots it consumed.** `event_tickets` persist
  `coinAllocations`; `executeTicketRefund` increments those lots'
  `remainingCoins`/`remainingValueMinor` and writes `coin_ledger` credit rows.
  A legacy ticket without lots gets one refund lot from its settled value, or
  fails closed when no value is known. Wallet credit without a lot is
  unspendable purchased coins.
- **Support tickets are shaped at create.** One user-authored message, bounded
  subject/body, and `resolved` only with `autoResolved: true`; replies stay
  server-only (`adminResolveSupportTicket`).

## Firestore REST cursors have no `startAfter` field (verified against query.proto)
`firestoreRunQuery` forwards a raw `StructuredQuery`. The proto defines `startAt`
and `endAt` cursors (`Cursor start_at = 7; Cursor end_at = 8`) and **no
`startAfter`**. Exclusivity is the `Cursor.before` flag: `before:true` =
"START BEFORE" (inclusive), `before:false` = "START AFTER" (exclusive). The
Supabase inbox pagination (`notify-gateway`) must stay `startAt: startAtClause`
with `before:false`; renaming the key to `startAfter` sends an invalid query
(400 / silently dropped cursor). Source of truth:
`google/firestore/v1/query.proto`.

## Background jobs need a clock, not just source
`supabase/functions/outbox-worker` is request-driven and **imports/calls all 30**
replacement jobs in `_shared/firestoreScheduledJobs.ts`, but with no `pg_cron`/
`cron.schedule`/`pg_net` in `supabase/migrations` nothing invokes it on a clock;
~61 legacy `functions/` jobs (of 50 scheduled + 29 trigger) have no same-name
replacement. Neither the clock nor those replacements are deployed by CI. `node scripts/generate-engineering-registers.mjs` regenerates
`docs/engineering/ARCHITECTURE_OWNERSHIP_MAP.md` and
`docs/engineering/BACKGROUND_JOB_OWNERSHIP.md`; `check-deploy-readiness` prints a
WARNING while the gap is open. The authorised-only fix is documented in
`docs/runbooks/BACKGROUND_SCHEDULER.md` — do not claim a job works until a real
trigger path is verified.

## Cost numbers must be verifiable
`scripts/cost-model.mjs` refuses to print monetary totals until every rate in
`docs/economics/rates.json` is `verified:true` with a source URL and retrieval
date. Do not put provider prices in docs from memory; record the official page.

## Economics & deployment gates are refusal-first
`scripts/unit-economics.mjs` (break-even) and `scripts/cost-model.mjs` refuse to
print money until rates are `verified:true` with a source. Only
`monetization.gifts_and_tips` is default-on; coin purchases/subscriptions,
payouts, ads, PPV, marketplace, paid events, brand collabs are default-OFF
(enforced server-side), so there is no paid revenue rail by default.
`scripts/deploy-readiness-report.mjs` is the phase gate (repo evidence only;
UNKNOWN != pass). See `docs/DEPLOYMENT_PHASES.md` and
`docs/economics/REVENUE_AND_PROFITABILITY_MODEL.md`.

## Cost surface & revenue arithmetic are computed, not hand-done
`scripts/revenue-margins.mjs` computes the coin/subscription waterfall from
`levelConfig.cjs` (fee is an assumption); `revenueMarginsModel.test.js` pins it.
Never hand-compute margins. `scripts/firestore-cost-surface.mjs` inventories
getDoc/getDocs/getCount/onSnapshot per file and classifies listeners (14 doc /
5 bounded / 7 collection-candidate / 4 unknown at last measure) — "0 unbounded"
is not "cheap". Signaling subcollection listeners (calls/ice, signaling_rooms
candidates, live_rooms participants/signals) are unbounded collection listeners
in code; bound them with `query(..., limit)` only with a WebRTC-correctness test.
Expensive Edge handlers must call `enforceRateLimit` (edgeRateLimitCoverage pins
recommendations, video events, ad conversion).

## Profile and social-graph invariants (Session 19/20)

- `validateProfileUpdate` has a `{ partialPrivacy: true }` mode for updates; only
  creation may seed `DEFAULT_PROFILE_PRIVACY`. `updateUserProfile` deep-merges
  supplied scopes onto the stored map before writing/search-token rebuild, and
  `profileStore.updateProfile` deep-merges `privacy` optimistically.
- Social *list* reads enforce the target's scope in the service:
  `userService._connectionListGate` gates `getFollowers`, `getFollowing`,
  `getFriends` and `getMutualFriends` on `canViewFollowersList` /
  `canViewFollowingList` / `canViewFriendsList`. Hiding a tab is not an ACL.
- A block is terminal for profile sections and presence: `profileSectionReadable`
  checks `blockEdgeBetween`, and `canReadPresence` rejects blocked/blocking/
  blocked-by edges even when the presence scope is `EVERYONE`.
- A missing `getUserProfile` result is a not-found state (`profile: null` +
  error), never a shell identity built from the uid. Only the owner may get a
  local shell from AuthContext data.
- `blockUser` closes pending friend requests (`cancelled` outgoing, `blocked`
  incoming) because friend requests cannot be deleted by rule. Unblock/unmute/
  unrestrict use `_deletePairEdgeDocs` so legacy arbitrary-id edges are removed,
  not just the canonical id.
- Recommendation cache keys are `${uid}_${limit}`; invalidation must clear every
  key for the uid, and a failed recommendation read is never cached as empty.
- Any graph mutation that changes capabilities must invalidate the profile
  store's SWR projection (`invalidateProfileCache`) and the feed caches.
- A username rename must update `usernameCache` for both the freed and claimed
  handles; account deletion must remove `previous_usernames/{old}` redirect rows
  as well as the current `usernames/{name}` mapping.

## Calls: the callee needs the same ICE/TURN set as the caller
`initiateCall` returns server-minted `iceServers` (STUN + time-limited TURN) and
`respondToCall` returns the same shape for the responding uid. The caller used
its copy; the callee used to create `RTCPeerConnection` before accepting and
therefore had STUN only, so a call between two NATed peers never connected.
`CallScreen` now accepts the incoming call before creating the peer connection,
uses `respondToCall`'s `iceServers`, and tracks local/peer acceptance so an
accepted-but-not-connected hang-up writes `ended` (never the illegal
`accepted -> rejected`). `ensureCall({ selfUid })` also rejects a call that is
not addressed to the callee, already answered by another callee, or past
`expiresAt` while ringing. `callFlowWiring.test.js` pins all of it.

## Glass belongs on the tier classes, including media overlays
Call stage chrome, call history, profile options/report, settings jump nav,
notification tabs/search, wallet ledger cards, Live theater/celebration overlays
and the Spaces stage use `arv-glass-*`; do not reintroduce a
`blurEnabled ? 'bg-black/70 backdrop-blur' : ...` branch or a raw white/dark fill
on a surface that already carries a glass tier. `liquidGlassTokenUsageGuard` and
`callFlowWiring` pin the call surfaces.


## Update paths are bounded like create paths (Round 5)

A create-side limit is not a document limit: `updateDoc` is a second write path. These
collections now pin identity/foreign keys and bound the payload on update (and, where the
collection had no create bound, on create):

- `posts` — media/taggedUsers/mentions/hashtags/tags arrays; nested video/audio/link/event copy.
- `comments` — edit content <=1000; `userId`/`postId`/`targetId`/`targetType`/`parentId`/`replyToId` pinned.
- Vibe `stories/{id}/comments` — edit content <=1000; author and parent ids pinned.
- `story_replies` — create/update text/content <=1000; both parties and the Vibe pinned.
- conversation `messages` — create/edit `content`/`text` <=5000.
- `conversations` — name <=100, description <=500, photoURL <=2048, preview text <=200.
- `events` — title <=160, description <=5000, location <=200, media <=10, tickets <=20.
- community subcollections — author/user/createdAt pinned; content/text <=1000; media <=10.
- `live_streams` — title <=160, description <=2000, pinned comment <=500, tags <=20.
- `sounds` — creator pinned; title <=120, description <=1000, https audio URL <=2048.
- `marketplace_items` — creator pinned; title <=160, description <=5000, price bounded.
- `polls` — question <=300 and options <=10 after edit.
- `drafts` — content <=10000 and media items <=10 on create and update.
- `event_feedback` — event/user pinned, rating 1..5, comment <=1000.
- `user_feedback` — user/post pinned, reason <=500, details <=2000.
- `ai_creations` — owner pinned, prompt <=5000, result <=20000.
- `incidents` — reporter pinned, description/details <=5000.
- `creator_profiles` — bio <=2000, tagline <=200, website <=300, links <=10.
- every `*_reports` create — shared `reason` <=200, `details`/`description` <=2000.
- `firestoreService.updatePost` and `commentService.updateComment` enforce the same bounds and
  strip unsafe remote URLs before the write, so a rejected edit fails in the service rather than
  as a rules denial.

`round5UpdateHardening.test.js` pins all 20. When adding a new client-writable collection, bound
its create **and** update path, pin every foreign key, and add the row to this suite.

## Composer, draft and Vibe hardening (Round 4)

- **Every client-writable post/story array is bounded in `firestore.rules`.** `posts` create/update
  caps `media`/`taggedUsers`/`collaborators`/`hashtags`/`mentions` (10/20/10/30/20), and `stories`
  caps `stickers`/`textOverlays`/`drawingPaths`/`selectedUserIds`. A composer `maxLength` is not a
  boundary; a modified client can still write a 1 MiB array.
- **Post publish never trusts client author metadata.** `postPublishPipeline` rejects anonymous
  sessions and uses only `currentUser.uid`; `firestoreService.createPost` derives the handle from
  `users/{uid}` and no longer falls back to `postData.authorUsername`. The persisted video object is
  rebuilt from safe `http(s)` URLs with a clamped duration, never spread from the composer payload.
- **Video alt text is a real field.** `CreateVideo` writes `mediaItems[].alt` through
  `UPDATE_MEDIA_ITEM` (bounded by `MAX_ALT_TEXT_LENGTH`), and `ReviewSummary` reports how many
  image/video items still lack a description. Do not let a filename stand in for alt text.
- **Post draft filters are recoverable and counted.** The launcher shows `visible/total` and a Clear
  action resets search, format and sort. A filtered count presented as the collection total is the
  recurring "truncated list as total" bug.
- **Templates are deletable owner-scoped.** `deleteTemplateRecord` removes only the caller's template;
  the templates modal uses a two-step Delete/Cancel. A saved draft can be promoted to a template
  without opening it (`saveDraftAsTemplate`).
- **Vibe prompt fields are bounded everywhere.** `VIBE_STICKER_LIMITS` owns `SLIDER_PROMPT_MAX`
  (120), `QUESTION_PROMPT_MAX` (140) and `MENTION_HANDLE_MAX` (50); `validateVibePrompt` runs in the
  publish preflight for all three, and each input slices/maxLengths the same literal. Do not add a
  prompt input without a preflight check. `functions/stories.js#publishVibe` rebuilds the sticker array
  with the same bounds, so a modified client cannot persist an unbounded prompt.
- **Vibe draft restore repairs legacy state.** A poll draft missing `pollOption1/2` restores `Yes`/`No`
  so it is immediately publishable instead of failing validation. A corrupted/blocked media blob
  fails honestly (toast + no preview) rather than throwing out of `handleResumeDraft`.
- **Vibe drawer search resets on close and never hides the total.** The drawer shows `visible/total`,
  offers Clear, and clears the query when closed.

## Composer and Vibe studio hygiene (Round 3)

- **A saved schedule must be in the future when publish starts, not only when the picker renders.**
  `SchedulingPanel` warns about a past time, but `executePostPublish` now rejects it before affiliate
  setup, media upload, or any write. Otherwise a stale picker value silently published immediately
  instead of scheduling.
- **Post drafts are manageable, not write-only.** The launcher searches content/type metadata,
  filters by format, sorts newest/oldest, duplicates a draft under a fresh id (clearing any old
  `clientPostId`), and deletes through a two-step confirmation. `duplicateDraft` keeps the blob
  references shared; `deleteDraftRecord`'s blob GC is reference-counted across drafts.
- **Alt text is editable per selected image.** `CreateImage` writes `mediaItems[].alt` through
  `UPDATE_MEDIA_ITEM` with `MAX_ALT_TEXT_LENGTH` (200) and the server bounds the stored field to the
  same length. Do not add a second alt field or let a file name stand in for a written description.
- **Vibe captions and stickers validate before upload.** `vibeContracts.js` owns
  `validateVibeCaption`, `validateVibePoll`, `validateVibeQuiz`, `validateVibeLink`,
  `validateVibeLocation`, `validateVibeCountdown` and `validateVibeStickerSet`. `CreateStory`
  runs them before creating the upload AbortController, so an over-limit caption or unsafe link
  cannot upload media and then fail server-side. The media caption shares
  `VIBE_LIMITS.TEXT_MAX_LENGTH` (500); poll/quiz/link/location/countdown inputs are bounded by
  `VIBE_STICKER_LIMITS`.
- **Vibe drafts are manageable.** The saved-drafts drawer searches type/audience/caption/media
  metadata, sorts newest/oldest, duplicates a draft under a fresh id + idempotency key, and
  requires a second intentional tap before deleting. Do not turn delete back into one-tap.
- **A Vibe link is a same-origin path or an http(s) URL, never protocol-relative.** Both `validateVibeLink`/
  `validateVibeEvent` and `functions/stories.js#requireSafeLinkUrl` reject `//host`; internal `/path` links
  are accepted by both, so a valid sticker cannot fail only after upload.
- **Story payload bounds live in the rules, not only the composer.** `stories` create and the
  affected update path cap `content` at 500, `textOverlays` at 10, `drawingPaths` at 120 and
  `selectedUserIds` at 100, mirroring `VIBE_LIMITS` / `VIBE_STICKER_LIMITS`. A client-side
  `maxLength` is not a boundary.

## Round 6 monetization integrity (2026-12-28)
- `functions/monetization.js#resolveReversalUserId` resolves the owning uid for a Stripe reversal from
  `customerId`, `paymentIntentId`, `invoiceId`, PaymentIntent metadata, and the stored order
  (`userId`/`uid`/`firebaseUid`) before any wallet/ledger write. Do not fall back to writing a reversal
  with an empty uid.
- `confirmCoinPurchaseIntent` is the only Firebase coin-confirm path: verify the PaymentIntent's
  `metadata.userId`, `metadata.packageId`, and that it is not a Supabase-gateway intent; key the ledger on
  the server-stamped `metadata.idempotencyKey` (or the intent id), never the client's key.
- A Stripe Checkout redirect is not a completed purchase. `purchaseCoins` returns
  `{ success: false, redirecting: true }`, `CoinsScreen`/`WalletScreen` keep the screen open, and a
  `redirectToCheckout` error throws. `purchaseKeyRef` survives a failed attempt so a retry is idempotent.
- Ads require `status === 'active'` and a live date window; a boost requires `authorIsPrivate === false`
  (missing privacy is not public); affiliate tracking rejects inactive/deleted links, self-tracking, and
  duplicate events.
- Wallet/tip reads fail honest: `walletService.getWalletOverview` throws on a failed ledger read (UI shows
  an error, not "no transactions"), and `ProfileTipModal` uses `spendablePurchasedCoins` with `null` for
  unknown, never `0`.
- Billing history derives `subscriptionInvoices` from `payment_orders` rows with
  `productType === 'subscription_grant'`; do not render an empty invoice list while those rows exist.
- Keep `round6MonetizationIntegrity.test.js` green; it pins these contracts.

## Backend ownership addendum (2026-12-28)

- Third-party relationship lists (`followers`/`following`/`friends`) are resolved by
  `social-gateway` `getRelationshipList`, not by a client Firestore list. The server
  re-checks both block directions, the target's `followersList`/`followingList` privacy
  scope and the viewer's relationship before returning ids; the owner path stays direct.
- `uploadQuota.ts` is per-namespace. Every media-gateway bucket reserves through an
  idempotent Firestore claim (not only Sparks/Mux), and a failed release must use the
  same claim id.
- `scheduled_messages` dispatch/recovery and community post/event counter reconciliation
  run from `outbox-worker`. Do not rely on the legacy Firebase triggers; they are not
  deployed. A failed count must skip the row, never write a fabricated `0`.
- Paystack is the initial Nigerian rail. `paystackHandlers.ts` initializes and verifies
  transactions, the commerce webhook validates `x-paystack-signature` (HMAC-SHA512),
  and coins are credited only from a server-verified reference priced by the canonical
  coin table with the server-only `PAYSTACK_NGN_PER_USD` rate. `payment_events` now
  admits `paystack` and the `initialized` status.

## Identity, profile and social-graph Phase 2 invariants

- **A restricted account gets an explanation, not a silent bounce.** A
  `banned`/`suspended` profile stores `{status, reason, uid, at}` in
  `sessionStorage` through `src/utils/accountRestriction.js` before
  `AuthContext` signs the session out. `AppStateGuard` routes every restricted
  session to `/account-status`; `AccountStatusScreen` reads the same record, so
  the notice survives the sign-out purge. Do not clear the key in
  `AuthStorageManager.clearAll()`; clear it when an active profile is restored
  or the user dismisses the screen. Authorization remains server-owned — this
  record is only explainability.
- **A QR code is an address, not a credential.** `ProfileQRScannerModal` calls
  `userService.resolveQrIdentity`, which routes to
  `resolveProfileIdentity` (`supabase/functions/_shared/profileIdentityHandlers.ts`)
  through the callable/Supabase edge map. The handler resolves the uid/handle
  with Admin credentials, checks both block directions, hidden/banned/deleted
  state and the target's privacy, and returns only the public identity card.
  Do not restore a client-only `getUserProfile`/`getUserByUsername` lookup as the
  visibility check; the ordinary profile read still runs after navigation so
  `profile_info`/creator scopes stay enforced.
- **A failed relationship read is not an empty edge.** `getRelationshipState`
  throws `relationship/unresolved` instead of returning all-false flags; profile
  surfaces must render a withheld/retry state. `removeFriend(uid, friendId)` is
  the canonical mutual-unfriend path: it removes both directed edges and legacy
  duplicate ids in one transaction, decrements each direction once, and is
  exposed through `messagesService.removeFriend`. Never unfollow one side and
  call the friendship gone. An `accepted` friend-request document is historical
  once the friendship is removed: `sendFriendRequest` may reopen it as
  `pending`, and `firestore.rules` must permit that sender update or a removed
  friend can never be added again.
- **First and last name are scoped identity, display name is public.** The
  editor writes `firstName`/`lastName` through the normal profile update;
  `userService` keeps them in `profile_info/details`, and
  `profileReadModel.deriveProfileIdentity` composes them only when no explicit
  `displayName` exists. Never promote a legal name onto the public `users` doc.
- `src/__tests__/phase2IdentityAndSocialGuards.test.js` pins the server
  resolver, both-direction block/private handling, unresolved relationship
  failure, dual-edge unfriend, restricted-session routing and scoped name
  fields. Add a Phase 2 surface change to that suite rather than relying on a
  manual screenshot.

## Startup, auth and data-loading reliability (Phase 3)

- **Auth must not wait for the user module.** `AuthContext.initServices` publishes and
  initializes the auth service after `_eagerAuthModulePromise`; the much larger
  `userService` module is awaited separately. The auth listener attaches as soon as auth
  is ready, and profile hydration starts when `userService` lands. Do not put the two
  imports behind one `Promise.all` again; a slow profile chunk must not delay Firebase
  auth restoration.
- **One auth listener, one profile listener.** `AuthContext` owns the canonical Firebase
  `onAuthStateChanged`; it dispatches `arvdoul:auth_changed`. `AppBootstrap` consumes that
  event for offline-queue draining instead of opening a second observer.
  `profileSubscriptionUidRef` prevents repeated callbacks for the same uid from tearing
  down and recreating the profile snapshot. A terminal snapshot error releases that
  ownership, and a transient listener-setup failure retries at most twice per account.
  `authResolutionMilestoneRef` records only the first resolution; later callbacks do not
  overwrite it.
- **Diagnostics label guesses as guesses.** `classifyBottleneckHint` prefixes inferred
  causes with `Inferred:` and never turns the word `IndexedDB` in an auth reason into a
  Firestore missing-index claim. Observed `error.code` values are the only source that can
  select a permission/deadline hint. The production tracker exposes every method services
  call (`setOutcome`, `setTarget`, etc.).
- **Profile reads fail with a classified error.** A mandatory `users/{uid}` failure is
  thrown as `profile/read-failed` with `reason` (`timeout`, `permission-denied`,
  `unavailable`, `read-failed`), `stage`, and `retryable`; `profileStore` preserves those
  fields. Username/previous-username fallbacks are bounded, and a UID-shaped target does
  not run them. Do not collapse every failure back into one generic message.
- **Vibes first paint is coalesced and bounded.** Every Vibes surface shares one canonical
  first-page request (`fetchLimit >= 30`) keyed by uid, not by the 12/24/30 display limit;
  forced refreshes join an in-flight read. Empty results are cached briefly (15 s) so six
  mounted strips do not repeat the scan. The optional personalized/peer legs have a 6 s
  first-paint budget; the work continues and a `arvdoul:vibes_updated` event refreshes from
  the completed cache. The peer fallback paints the newest 20 per category and runs the
  complete 300-peer scan on idle, preserving the beyond-window friend coverage.
- **Edge callables share the Firebase contract.** `social-gateway` `personalizeFeed`
  reads `pageSize`/`lastStoryId` and returns `feed`/`hasMore`; `getPersonalizedFeedML`
  reads `limit`/`lastPostId` and returns `feed`/`nextCursor`/`hasMore`. Edge discovery
  batch-resolves legacy missing `authorIsPrivate` and fails closed for an unknown author;
  the ML query constrains `visibility == 'public'` and `authorIsPrivate == false`.
- **Edge read coalescing is account-scoped.** `supabaseEdgeClient` and account-switch
  caches include the signed-in uid; an unknown uid skips coalescing rather than sharing an
  `anonymous` bucket.
- `src/__tests__/startupAndDataLoadingReliability.test.js` pins these shapes.

## Phase 3 performance and visual-restraint pass (2026-12-28)
- **Peer Vibes are server-resolved.** `storyService._fetchPeerAudienceVibesFallback` calls
  `GET_PERSONALIZED_VIBES` (server audience handler) and filters its page; it must never
  fan out `listEdges`/`followers` + one `array-contains` stories query per peer. A
  gateway/client deploy skew is absorbed by `RPC_ALIASES` in `social-gateway` plus the
  client route-alias retry on a 404. Do not restore the per-peer client fan-out.
- **Inbox unread badges are batched.** `notify-gateway getNotificationStats` reads all
  notification counter shards with one `firestoreBatchGetDocs`; `messagesService
  ._fetchUnreadCounts` uses `getConversationUnreadCounts` for more than five conversations.
  Both routes fall back to the existing bounded per-shard/per-conversation read; the batch
  route is the fast path, not a second source of truth.
- **A profile snapshot timeout resolves the shell and starts one bounded point read.**
  `AuthContext` still keeps the live `users/{uid}` listener authoritative; the fallback
  `getDoc` exists only so profile surfaces do not wait for a 75 s transport callback.
- **Aether Liquid is deep navy, not a violet halo.** `TOKEN_VERSION` is 2.3.0; dark canvas
  is `#070B24`, raised surfaces are `#141B44`, `--arv-ambient` is near zero, Tailwind's
  default elevation utilities resolve through the token shadow scale, and glass blur is
  capped at the heavy tier. Keep `index.html`, `manifest.json`, `tokens.js`, `tokens.css`
  and `tokens.json` byte-aligned.

## Performance remediation invariants (2026-12-28)
- Boot diagnostics use one monotonic clock. `devLoadDiagnostics` stores `startedAtPerf`
  for active spans and `deltaMs` for milestone intervals; do not reintroduce
  `Date.now()` into an elapsed calculation. `clearDevLoadDiagnostics` must clear active
  spans/milestones and invalidate old epochs.
- Profile listener setup is single-flight per uid. `profileSetupInFlightRef` covers the
  window before `onSnapshot` returns, and every success/failure/teardown path clears it.
  Mark `realtimeProfileAttached` before registering the listener; a cache snapshot can be
  synchronous.
- A timed-out surface must abort its read: `useSparksFeed` and `getStoriesFeed` accept an
  `AbortSignal`, and `trackLoadSpan` closes the span on abort. Do not add a new feed loader
  that ignores the signal.
- Vibes discovery legs are optional. The public/peer/personalized legs use
  `STORY_CONFIG.FEED.OPTIONAL_LEG_WAIT_MS` for first paint and refresh late results through
  `arvdoul:vibes_updated`; do not await them unbounded.
- Inbox last-message hydration is bounded-concurrency (four workers, ten ids per Firestore
  request). The safety graph read is bounded and falls back to the warm both-direction
  snapshot; if neither is available the inbox fails closed.
- Edge routes: only retry aliases the checked-in gateway maps. `personalizeFeed` fallback is
  `/rpc/getPersonalizedVibes`; the unsupported `/rpc/personalizedFeed` path must not return.
- Post-commit poll notification/XP work runs after the response via
  `EdgeRuntime.waitUntil` when available; never hold a committed vote for secondary work.

## Hot-path invariants (2026-12-28)
- **The auth-listener effect must not depend on `navigate`.** React Router gives `navigate` a new identity per route; use the `navigateRef` held by `AuthProvider`, or every navigation tears down both auth listeners and the profile subscription.
- **`markAppMilestone` is first-write-wins.** A later token/reattach callback must not replace the boot row; re-recording is what made a healthy profile attach look like a 100 s+ stage.
- **The Vibes peer-audience full scan is a cache warmer, not a refresh publisher.** It must not invalidate the feed page or dispatch `arvdoul:vibes_updated`; that created a self-sustaining load/refresh/schedule loop.
- **Every Vibes load (forced or cache-first) registers its in-flight promise,** and the personalized callable is shared between the personalized and peer-audience legs (`_fetchPersonalizedCallable`). A cached public cursor is `{ id }`, never a serialized `DocumentSnapshot`.
- **A paid ad click is one delivery event.** Never call `trackAdConversion` from `recordAdClick`; conversion is a separate advertiser action.
- **The edge circuit key is `gateway::rpc`.** A failure in one callable (for example export) must not bypass every RPC on that gateway.
- **Unread badge hydration covers the whole inbox page.** `getTotalUnreadCount` reads the user's shard subcollection in one bounded `getDocs`; a failed read throws rather than returning a low total.

## Delivery cache and startup invariants (2026-12-28)

- **Firebase Hosting header rules are last-match-wins.** The catch-all `**` rule must stay
  first in `firebase.json`; a catch-all placed last overrides every specific
  `Cache-Control` and silently turns the immutable hashed assets into `no-cache`.
  `hostingCacheOrderGuard.test.js` resolves the final `Cache-Control` for an asset, the
  service worker, the manifest and an SPA route.
- **The service-worker cache namespace hashes content, not just filenames.** Unhashed
  public assets such as `/assets/default-profile.png` and a changed `public/sw.js` must
  invalidate `CACHE_NAME`; `serviceWorkerStampPlugin` in `vite.config.js` hashes the
  document, every emitted asset's bytes, `manifest.json` and the worker source.
- **PWA navigation is network-first but bounded.** `public/sw.js` races the network with
  `NAVIGATION_NETWORK_TIMEOUT_MS` and serves the cached `index.html` on timeout; it must
  return an explicit 503 when neither the network nor the cache has a response.
  `pwaNavigationFallbackGuard.test.js` pins it.
- **The profile listener waits only for Firestore.** `userService.initialize()` still
  resolves Auth for service methods, but the realtime profile attach uses
  `ensureFirestoreReady()`; awaiting `getAuthInstance()` there re-adds the up-to-1.5 s
  IndexedDB persistence wait to the startup critical path.
  `userServiceFirestoreInit.test.js` guards it.
- **Every feed read path must forward the caller's abort signal.** `getSmartFeed`, its
  latest branch and `_generateFeed` check the signal and rethrow `AbortError`; turning an
  abort into a fallback page reports a cancelled read as a successful one.
- `devLoadDiagnostics` exposes a test-only opt-in (`__ARVDOUL_TEST_DEV_DIAGNOSTICS__`)
  so `devLoadDiagnosticsLifecycle.test.js` exercises the real span store; it is inert
  outside Jest and must not be treated as a production feature flag.

## Delivery, SW update and warm-session invariants (2026-12-28)
- **A missing static asset must be a 404, never the SPA shell.** The Hosting
  rewrite is a negative glob over static extensions; the content-hash cache rule
  accepts Vite's full base64url hash charset (`_` and `-` included), and the PR
  workflow runs `scripts/verify-preview-assets.mjs` against the deployed preview
  (missing probes, every modulepreload/stylesheet, dotted deep links, fonts).
  `hostingCacheOrderGuard.test.js` pins the config and workflow; do not restore
  a bare `"source": "**"` rewrite or an alphanumeric-only hash class.
- **A cached response under an asset URL must not be HTML.** `public/sw.js`
  evicts an HTML entry before the network retry; a previous worker or Hosting
  rewrite could otherwise serve the shell as JavaScript forever. Bump
  `CACHE_NAME` with the build stamp on every SW change.
- **The update banner must survive late registration.** `main.jsx` registers on
  `window.load`; `SWUpdateBanner` waits for `navigator.serviceWorker.ready` when
  `getRegistration()` is still null, then attaches `updatefound`.
- **A warm session may not invent verification or retain the account email.**
  `resolveInitialWarmSession` treats a missing `emailVerified` as false, trusts
  only OAuth/phone providers, and leaves `email` empty for the live Firebase
  user. A null ID-token event refreshes only when a current user exists and
  otherwise signs out.
- **Only the current request releases a shared feed lock.** `HomeScreen`'s
  `finally` checks `requestId === requestIdRef.current` before clearing
  `isLoadingRef`/`preloadLockRef`; `useSparksFeed` uses an atomic
  `loadMoreInFlightRef` so two synchronous calls cannot abort each other.
- **The offline drain claim is transactional and heartbeated.** `_tryClaim`,
  `_refreshClaim` and `_releaseClaim` use one `readwrite` transaction on
  `META_STORE`; a handler that outlives `CLAIM_TTL_MS` refreshes ownership and a
  lost claim stops the batch before the next concurrency window.

## Internationalisation runtime (2026-12 hardening)

`src/i18n/index.js` initialises the English source bundle synchronously, so the
first React commit never throws. Every other shipped locale (`es`, `fr`, `de`,
`pt`, `hi`, `ar`) is a dynamic JSON chunk loaded by `loadLocale` /
`applyUserLanguage`; do not import a non-English catalog statically into
`src/i18n/index.js` or it returns to the entry bundle. `document.documentElement`
gets `lang` and `dir` from `SUPPORTED_LOCALES` metadata, not from a translated
string. The device fallback is `arvdoul_locale` then `navigator.languages` then
English; the signed-in account's `appearance.language` is canonical and is applied
by `useUserSettings` only after the real settings document loads.

`src/i18n/format.js` is the only locale-aware formatter for numbers, compact
numbers, dates, date-times, relative time and currency. Currency requires an
explicit currency argument; never infer one from the language. Use logical
Tailwind inset classes (`start-*` / `end-*`) for new RTL-sensitive chrome.

`PENDING_LOCALES` (`ha`, `yo`, `ig`, `sw`) are deliberately not selectable until
a reviewed catalog exists. Do not add a locale file and call it reviewed without
the review record. `i18nArchitecture.test.js`, `i18n.test.js`,
`i18nScopeHonesty.test.js` and `notificationText.test.js` pin the runtime,
parity, measured scope, missing-key fallback and render-time localization.

## Warm sessions are caches, not authentication

`resolveInitialWarmSession` rejects banned/suspended/deleted/deactivated/disabled
profiles and compares the uid against the Firebase auth persistence record when
the browser exposes it, so a shared device cannot paint account A while Firebase
restored account B. If a warm session is online and `onAuthStateChanged` never
resolves within the watchdog window, `AuthContext` purges the warm session and
marks the user unauthenticated instead of leaving a ghost login forever. Offline
keeps the warm shell usable. `startupAndDataLoadingReliability.test.js` pins both
behaviours.

## Offline queue ownership refresh

`OfflineQueue.process` must treat a failed post-batch `_refreshClaim` as lost
ownership and stop before the next batch. The heartbeat flag alone can fire
after a batch completes; without the synchronous check a second tab could replay
the next five operations concurrently.

## Notification sentences are render-time locale text

`formatNotificationActors(notification, t)` composes aggregated actor copy from
the active translator; notification documents never store a formatted English
sentence. `NotificationsScreen` routes its fallback action copy through
`notifications.actions.*`. A new notification type must add its action key in
every shipped locale, or it falls back to English (and is logged as a missing
key).
