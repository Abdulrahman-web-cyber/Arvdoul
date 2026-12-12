# Arvdoul — Platform Engineering, Performance, Cache, Reliability and Product Completion

This document is the working ledger for the platform-wide engineering pass. It is
written to be useful to the next engineer, not to claim that every runtime path
was exercised. Conclusions below cite the file that was inspected; runtime
claims are marked as code-path verified, not device-verified.

Repository inventory at the time of this pass:

| Area | Count |
|---|---|
| Screens | 70 |
| Services | 55 |
| Hooks | 19 |
| Components (files) | 101 |
| Cloud Functions modules | 52 |
| Jest suites | 312 |
| Firestore `match` blocks | 231 |

## 1. Preserved product decisions (do not violate)

These are constraints, not suggestions. A change that breaks one is a regression
even if it makes a local screen prettier or a query cheaper.

1. **Fix the existing product.** Do not rebuild or rename a shipped system, and do
   not replace a working surface with a new one.
2. **Single sources of truth stay single.** `settingsService`, `profileReadModel`,
   `profileCapabilityEngine`, `socialGraphService`, `levelConfig.cjs`,
   `CountersManager`, `callService`, `shareUtils`, and the design tokens remain
   canonical. No parallel settings store, level curve, gift price, gradient, or
   follow implementation.
3. **Low-end and mid-range Android first.** A desktop-only optimization is not a
   completion. No visual downgrade on capable devices; adaptive behavior must be
   explicit and reversible.
4. **PWA now; native mobile/desktop later.** Do not add a native shell or a
   desktop wrapper in this pass.
5. **Paid growth and monetization are later.** Do not invent a paid feature, a
   provider, or a fabricated success to fill a screen.
6. **Security and privacy must be real.** `firestore.rules`, `storage.rules`,
   `functions/rateLimit.js`, App Check, and Cloud Functions are controls. A
   browser-side WAF/CSRF/DDoS/key-issuer is theatre and stays removed.
7. **No fabricated data.** No fake standing, fake counts, fake URLs, fake
   upload success, fake analytics, or demo tracks. Missing data renders as
   unavailable, not as `0` or `Level 1`.
8. **Firebase cost is a guard.** A new unbounded read, listener, or runtime
   dependency is a billing change. `scripts/firebaseCostBaseline.json` may only
   shrink.
9. **No new dependency unless it replaces a real gap.** Prefer the existing
   `CacheManager`, warm-cache utilities, and service caches before adding a
   library.
10. **Accessibility is a floor.** Keyboard, labels, focus, contrast, reduced
    motion, and touch targets are part of "done".

## 2. System inventory

Status meanings:

- **healthy** — the writer, reader, rules and cache key agree on the inspected path.
- **hardened this pass** — a material defect was found and fixed, with a guard.
- **runtime-unverified** — the code path is coherent, but this environment cannot
  prove the deployed behavior (needs emulator, device, provider, or live project).
- **open** — a real gap remains; do not describe it as complete.

| System | Client | Server | Data | Cache / state | Status | Material notes |
|---|---|---|---|---|---|---|
| Auth / session | `AuthContext.jsx`, `AuthContextValue.js`, `authService` | `functions/auth.js` | Firebase Auth, `users/{uid}` | session memory + warm profile | hardened this pass | Identity context split out of the provider graph to break an ESM cycle. MFA and redirect handling remain in `AuthContext`. |
| Onboarding / profile setup | `Signup`, `SetupProfile` screens | `userService.createUserProfile`, rules create pin | `users/{uid}` | form state, warm profile | healthy | `NEW_USER_DEFAULTS` and the rules create clause agree. |
| Profiles / privacy | `ProfilePublicScreen`, `ProfileMyScreen`, `ProfilePreviewScreen`, `AboutScreen` | `profileReadModel`, `profileCapabilityEngine` | `users/{uid}`, privacy scopes | `profileStore`, warm public profile | healthy | Fail-closed projection; no `?? true` capability defaults. |
| Social graph | profile/feed/search surfaces | `socialGraphService`, `userService` | `follows`, `follow_requests`, `blocks`, `mutes`, `restricts` | 30 s edge/page cache, warm graph | healthy | Graph reads use actor-equality + `in` lists, never id-list scans of safety edges. |
| Home feed | `HomeScreen`, `PostCard` | `functions/feed.js`, `feedService` | `posts`, `follows`, `counter_shards`, `boosted_posts` | IDB snapshot, warm feed, page cache | hardened this pass | Warm feed paints first; post listeners now fan out instead of replacing each other. |
| Post card | `PostCard.jsx` | `firestoreService`, `commentService` | `posts/{id}`, likes/saves/reactions | viewer-state 30 s cache + batch hydration | hardened this pass | Follow control moved beside the author name; viewer state is coalesced. |
| Post publishing | `CreatePost` composer | `firestoreService.createPost`, `functions/feed.js` | `posts`, `fanout_tasks`, Storage | optimistic queue, drafts | healthy | Scheduled posts have one publisher (`publishScheduledPosts`); no recurrence model. |
| Vibes / stories | `CreateStory`, `StoriesScreen`, story viewer | `storyService`, `functions/stories.js` | `stories`, `archived_stories`, `fanout_tasks` | warm stories, story cache | hardened this pass | Publish no longer waits 2.5 s for XP/achievements or 400 ms for settings; AI caption is backgrounded. |
| Sparks / video | `VideosScreen`, `ReelsScreen`, `VideoFeed`, `VideoCard` | `videoService`, `functions/video.js` | `videos`, `posts`, `live_streams` | warm Sparks, signed-URL store | healthy | One active playback window; adjacent progressive assets are bounded and skipped on Save-Data. |
| Video editor | `VideoEditor`, `audioEngine` | client-only media pipeline | IndexedDB project + Storage exports | IndexedDB handles, not blob URLs | healthy | Saved projects must not persist `blob:`/`data:` URLs. |
| Messaging | `MessagingScreen`, `ChatScreen` | `messagesService`, `functions/messaging.js` | `conversations/{id}/messages` | warm thread/inbox, owner-scoped queue | healthy | One message collection; no monthly shards. Direct thread block gate is enforced on fresh and cached reads. |
| Calls | `CallScreen`, `IncomingCallBanner` | `callService`, `functions/calls.js` | `calls/{id}`, `ice` | ring poll, signaling listener | hardened this pass | Teardown now preserves the server outcome; transient disconnect gets a reconnect window; remote audio retries `play()`. |
| Notifications | `NotificationsScreen`, `useNavBadges` | `functions/notifications.js`, `notificationWriter` | `users/{uid}/notifications`, `notification_counters` | warm notifications, one unread total | healthy | Every notification type must carry a destination; badge reads the sharded total once. |
| Search | `SearchScreen`, `useSearch` | `searchService`, `functions/search.js` | Algolia + Firestore fallback | 5 min TTL LRU, per-viewer key | healthy | Per-viewer cache key prevents block-filtered pages leaking between viewers. |
| Communities / groups | community screens, `CommunityChannels` | `communityService`, `functions/communities.js` | `communities`, `channels`, `joinRequests` | service cache + warm | healthy | Join approval is server-authoritative; mute is honoured by the fan-out. |
| Events | event screens | `eventService`, `functions/events.js` | `events`, `event_tickets` | service cache | healthy | `eventCounters.onEventWrite` maintains community event counts. |
| Economy / wallet | wallet, coins, creator finance screens | `monetizationService`, `functions/monetization.js`, `financialEngine` | `coin_ledger`, `creator_earnings_ledger`, `platform_revenue` | balance cache, offline queue | healthy | Coin grants, gift splits and withdrawals are server-side and ledgered. |
| Payments | store screens | Stripe webhook + `monetization.js` | `users_private`, `financial_journal_entries` | idempotency keys | runtime-unverified | Provider events need a live Stripe test; code-path guards exist. |
| Moderation / admin | admin screens | `functions/admin.js`, `moderation.js` | `moderation_logs`, report collections | admin cache | healthy | Admin mutations go through callables with `assertAdmin` + `writeAudit`. |
| Live streaming | `LiveScreen` | `liveService`, `functions/live.js` | `live_streams`, `live_viewers` | pollers + viewer shard | healthy | Join/leave is idempotent; viewer count is sharded. |
| Audio spaces | `SpacesScreen` | `spacesService` | `audio_spaces` | local room state | healthy | Real Web Audio graph; no fabricated meters. |
| AI studio | `AIStudioScreen` | `functions/ai.js` | `ai_creations` | job cache | runtime-unverified | Needs provider credentials to verify generation. |
| Marketplace | marketplace screens | marketplace service | marketplace collections | local cart | healthy | No fabricated checkout success. |
| PWA / offline | `public/sw.js`, offline screens | — | Cache Storage, IndexedDB, queues | owner-scoped queues | healthy | Worker waits for `SKIP_WAITING`; no silent self-activation. |
| Design system | `src/design-system` | — | tokens | CSS vars | healthy | Brand gradient and hexes are centralized; drift guard is hard-failing. |
| Observability | `Logger`, `metricsService` | `functions/logger.js` | logs/metrics | in-memory buffers | healthy | No `console.log` in `src`; real telemetry goes to metrics. |

## 3. Dependency direction

```mermaid
flowchart TD
  A[Auth / session] --> B[Profile read model]
  B --> C[Capability engine]
  C --> D[Social graph]
  D --> E[Feed / post cards]
  D --> F[Search]
  E --> G[Comments]
  E --> H[Vibes / Sparks]
  A --> I[Messaging]
  I --> J[Calls]
  A --> K[Notifications]
  A --> L[Economy / wallet]
  L --> M[Payments / ledger]
  A --> N[Communities / events]
  N --> O[Channels / live]
  K --> P[Deep links]
  Q[Admin / moderation] --> D
  Q --> E
  Q --> I
```

Rules of the graph:

- Lower layers (`services`, `store`, `hooks`, `utils`, `context`) never import
  `screens` or `components`.
- UI reaches the backend only through a service; no direct `firebase/*` import in
  a screen or component.
- A service method is not a feature until a surface calls it, and a callable is
  not reachable until it is merged into `functions/index.js`.

## 4. Cache and invalidation policy

| Data | Layer | TTL / bound | Invalidation |
|---|---|---|---|
| Auth identity | React context | session | `onAuthStateChanged`, account switch purge |
| Settings | service memory + warm localStorage | 5 min memory, 24 h warm | `updateSetting`, sign-out purge |
| Own profile | `profileStore` + warm profile | session + 24 h warm | profile mutation, `arvdoul:profile-updated` |
| Public profile | warm public profile | short warm TTL | follow/block/profile mutation |
| Feed page | `feedService` memory | 30 s | `invalidateViewerFeed(uid)` on graph mutation |
| Warm feed | localStorage + IDB | 24 h, schema versioned | post mutation, author invalidation, account switch |
| Viewer post state | `firestoreService` memory | 30 s, 500 entries | like/save/reaction patches, `clearCache` |
| Post stats | one listener per post | live | fanned out to every subscriber |
| Social edges | `socialGraphService` | 30 s per viewer | `invalidate(uid)` from `userService` |
| Search results | TTL LRU + CacheManager | 5 min, 50 entries | `invalidateSearchCache` on content mutation |
| Safety edges | graph spine | 60 s | graph mutation |
| Call history | warm cache + callable | short warm TTL | terminal call transition |
| Offline writes | IndexedDB queues | owner-scoped | `purge*ForOwner` on sign-out |

Invariant: every cache key that contains viewer-specific data includes the
viewer uid. A cache entry written for one account must never be replayed for
another.

## 5. Material defects fixed in this pass

Each item has a guard in `src/__tests__/performanceAndCachingFixes.test.js`,
`src/__tests__/postSubscriptionFanout.test.js`, or an existing invariant suite.

1. **ESM cycle broke hooks.** `useSearch` and `useNavBadges` imported the full
   `AuthContext.jsx` provider graph, which produced a `require(esm)` cycle in
   Jest and could make the hooks resolve an undefined context. Identity now
   lives in `src/context/AuthContextValue.js`; the provider re-exports it.
2. **Vibe publishing waited on secondary work.** `functions/stories.js`
   `publishVibe` awaited XP and achievement evaluation for up to 2.5 s after the
   authoritative batch had committed. The `stories/{id}` progression trigger
   already awards XP idempotently, so the callable now returns immediately.
3. **Vibe publishing waited on a settings round trip.** `createStory` raced a
   Firestore settings read with a 400 ms timeout after the upload. It now reads
   the already-loaded settings cache synchronously.
4. **AI caption blocked publication.** The image-caption callable ran before the
   story document existed. It now runs after publish and patches the document,
   cache, and `arvdoul:vibes_updated` event when it completes.
5. **Follow control was separated from the author name.** `PostCard` rendered
   Follow in the far-right action cluster. It now sits in the same name row,
   immediately after the verified/creator marks; the overflow menu remains on
   the right.
6. **Post stats listeners replaced each other.** `subscribeToPost` unsubscribed
   the previous listener for the same post before registering a new one, so only
   the last card received live counts. It now keeps one underlying listener per
   post and fans out to every subscriber; stats overlay runs once per snapshot.
7. **Viewer-state reads were repeated per card.** `getPostViewerState` issued
   three point reads on every mount with no coalescing. It now coalesces
   in-flight reads, caches for 30 s keyed by `uid:postId`, and patches the entry
   on like/unlike/save/unsave/reaction changes.
8. **Call teardown overwrote the server outcome.** `finishCall` always wrote a
   bare local `ended` after the server callable, turning `rejected`/`cancelled`
   into a normal hang-up. The local write is now only a fallback when the
   callable is unreachable.
9. **Call screen treated a transient disconnect as a failure.** A single
   `disconnected` event set "Connection lost." immediately. It now shows
   `Reconnecting`, waits 6 s for recovery, and only fails if the peer connection
   does not return; `connected` is recorded once, and remote audio retries
   `play()` for mobile autoplay policies.
10. **Warm-cache sweep skipped account-scoped namespaces.** Settings, graph, and
    call-history warm entries were written but never swept. They are now in the
    sweep and account-scoping checks.

## 6. Verification performed

| Check | Result |
|---|---|
| `npm run lint` | pass (0 errors) |
| `performanceAndCachingFixes.test.js` | pass, 12 tests |
| `postSubscriptionFanout.test.js` | pass, 1 test |
| `postCardFieldRealityGuard.test.js` | pass |
| `viewerLikeStateRealityGuard.test.js` | pass |
| `xpWiring.test.js` | pass |
| `platformReliabilityBatch.test.js` | pass |
| `directiveHookRegression.test.jsx` | pass |
| `searchPaginationWiring.test.js` | pass |

Not verified in this environment:

- Live Stripe webhook settlement.
- Real TURN/SFU call quality across NATs.
- Deployed push delivery and deep links.
- Low-end Android frame timing and memory on a physical device.
- Full Firestore emulator journeys (requires Java 21 and the emulator).

These are called out as open, not silently marked complete.

## 7. Open work (honest backlog)

1. **Real-device performance profile.** The code avoids the known expensive
   patterns (unbounded reads, per-card listeners, eager routes, module timers),
   but a physical low-end Android trace is still required before claiming a
   frame/memory budget.
2. **TURN credential minting.** `callService.getIceConfiguration` accepts server
   ICE config and falls back to environment TURN credentials. Production should
   mint short-lived TURN credentials server-side rather than shipping static
   credentials in a Vite variable.
3. **E2EE messaging.** There is no key provisioning, so the UI must not claim
   encryption. This remains a product/security project, not a UI toggle.
4. **Profile privacy as a data boundary.** `profile.privacy.*` is applied by the
   read model, but scoped fields still live on the world-readable `users/{uid}`
   document. Moving them behind a guarded subcollection is a schema migration.
5. **Deployed-provider verification.** Stripe, push, AI, and live media need
   live/staging credentials to prove end-to-end behavior.
6. **Search index freshness.** Algolia sync is server-driven; a content mutation
   that is not indexed will not appear in search until the sync runs. The
   Firestore fallback is the safety net, not a replacement for indexing.

## 8. How to extend this pass

- Add a guard in the same change as the fix. A fix without a test is a future
  regression.
- Prefer deleting a dead path over allowlisting it.
- When adding a query, add the composite index and update the index coverage
  guard.
- When adding a listener, give it an error callback and a teardown path.
- When adding a cache entry, write down its key scope, TTL, bound, and
  invalidation trigger in the table above.
