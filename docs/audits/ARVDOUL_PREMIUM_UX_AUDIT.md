# Arvdoul Premium Experience — Phase 0 Repository Intelligence

Baseline: `main` @ `779bd3c3`. Audit work is on `audit/main-regression-recovery`.
This document records the actual repository state; it does not claim visual or native-platform verification.

## 1. Application shell and navigation

| Concern | Current owner |
| --- | --- |
| Shell / chrome | `src/layouts/MainLayout.jsx` (`MainLayoutShell`) |
| TopAppBar mount | `MainLayout.jsx:113-119` |
| Bottom navigation | `src/components/Shared/BottomNav.jsx`, mounted mobile-only in `MainLayout.jsx:167-169` |
| Desktop navigation | `src/components/Shared/DesktopNavRail.jsx` |
| Chrome visibility | `src/context/LayoutChromeContext.jsx` |
| Provider stack | `src/app/AppBootstrap.jsx:224-261` |

Findings:

- There is one `TopAppBar` and one mobile `BottomNav`; they are not duplicated.
- The bottom bar currently exposes **six** destinations: Home, Sparks, Chat, Profile, Vibes, Alerts. Create is a separate center FAB that routes to `/create-post`.
- `TopAppBar` is pathname-driven (`src/components/Shared/TopAppBar.jsx:489-654`), not configuration-driven. There is no `ROUTE_HEADERS` map.
- **27 screens render their own `sticky top-0` header** instead of the shared bar, including Chat, Messaging, Notifications, CreatePost, ProfilePublic, CommunityDetail, Rankings, VideoDetail, Gift and GroupInfo. This is the largest consistency gap.

## 2. Design system and materials

- Tokens: `src/design-system/tokens.js`, `tokens.css`, `tokens.json`.
- Shared state primitives: `Button`, `EmptyState`, `ErrorState`, `PermissionDenied`.
- Glass components: `src/components/UI/GlassCard.jsx`, `GlassButton.jsx`, `OfflineIndicator.jsx`.
- Reduced motion is handled in `tokens.css` and by `useReducedMotion()` in `TopAppBar`/`BottomNav`.
- `src/utils/deviceCapabilities.js` and `src/performance/optimizer.js` exist, but the glass components do not consult them. Adaptive material tiers are not yet implemented.

## 3. Cache and persistence ownership

| Layer | Current implementation |
| --- | --- |
| In-memory cache | `src/utils/CacheManager.js` (LRU + TTL, lost on reload) |
| Local content | `src/utils/localContentCache.js` (localStorage warm caches, 1.5k lines) |
| Zustand persistence | `searchStore` (`arvdoul-search-store`), `videoStore` (`arvdoul-video-store`) |
| IndexedDB | drafts, video offline media, E2EE keys, composer/feed/comment stores |
| Service worker | `public/sw.js`, `public/firebase-messaging-sw.js`; hashed assets and static media |
| Firestore persistence | **Enabled** in `src/firebase/firebase.js:62-75` with `persistentLocalCache` |

Findings:

- React Query is declared in `package.json` but has **no `QueryClient` and no imports** in `src`. Server-state caching is hand-rolled.
- Firestore persistence is enabled and is not automatically cleared between sessions. Application caches are logically uid-scoped, but this needs a documented shared-device policy.
- Persisted Zustand stores previously survived sign-out. Fixed in this batch with `clearSession()`.

## 4. Offline queues

All queues are owner-scoped and purge on sign-out/account switch:

- `src/offline/syncEngine.js`
- `videoService`, `storyService`, `messagesService`
- `notificationsService`, `monetizationService`

Drain triggers are `online` and `visibilitychange`. No Background Sync dependency; iOS Safari does not support it.

## 5. Media

- `LazyImage` adds `loading="lazy"` and `decoding="async"` only. No `srcSet`, no decode cache, no IntersectionObserver.
- `videoUtils.getPrefetchStrategy` returns configuration but no implementation of prefetch/eviction was found.
- Service worker caches hashed bundles and static assets, not runtime image/video ranges.

## 6. Listeners and states

- 26 `onSnapshot` calls, all in `src/services/*`; no component-level listeners. Error callbacks and unsubscribers exist, but there is no central listener registry.
- Shared skeletons exist in `src/components/UI/Skeleton.jsx`; `EmptyState` is used in 9 files, `ErrorState` in 18. About 32 screens still hand-roll `animate-pulse` or ad-hoc empty markup.

## 7. Duplicate surfaces

- Stories/Vibes: `StoriesScreen` and `src/screens/vibes` + `src/components/vibes/*`.
- Video: `src/components/Videos/*`, `ReelsScreen`, and the `/sparks` immersive path.
- `PostCard.jsx` and `PostCard/` directory; `CreatePost.jsx` and `CreatePost/` directory.
- Navigation: `BottomNav`, `DesktopNavRail`, `BottomStudioNav`, `AdminNavHeader`, plus 27 screen headers.

## 8. Highest-risk gaps

1. **Chrome fragmentation** — 27 bespoke headers bypass the shared bar.
2. **Six bottom destinations plus a Create FAB** against the stated five-item architecture.
3. **No React Query layer** despite the dependency; cache keys/dedupe/retry are ad hoc.
4. **No bounded media cache**; LazyImage is only a loading hint.
5. **Adaptive glass is not implemented**; device-capability utilities exist but glass components ignore them.
6. **Shared-device Firestore persistence policy is undocumented**; the cache is enabled and survives sessions.

## 9. Recommended phase sequence

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| 1 | Header/shell consolidation | Shared header configurations for nested screens; no duplicate global header; scroll transition and safe areas verified |
| 2 | Navigation alignment | Five destinations plus Create action; preserve per-section scroll and history |
| 3 | Adaptive material engine | Crystal/liquid/frosted tiers derived from tokens and device capability; reduced-transparency fallback |
| 4 | Cache ownership | Decide React Query adoption or document the existing owner; add bounded media cache and shared-device policy |
| 5 | Screen states | Adopt shared skeletons, empty/error/offline states across all major routes |
| 6 | Media and messaging | Single video infrastructure; prefetch bounds; message shape normalization |
| 7 | Accessibility and performance | WCAG 2.2 AA checks, CWV measurements, listener/resource lifecycle audit |

## 10. This batch

- Fixed the production `participantDetails.map` crash with a shared `asArray()` normaliser.
- Cleared persisted search/video stores on sign-out and account switch.
- Added `collectionShape` and `accountStoreIsolation` tests.
- No deploy, rules change or schema migration was performed.

## 11. Batch 12 — implemented foundation

- Added `useAdaptiveMaterial` (`src/hooks/useAdaptiveMaterial.js`) with liquid/frosted/solid tiers from lite mode, backdrop-blur capability and `prefers-reduced-transparency`.
- `GlassCard` and `GlassButton` now gate hover/tap motion on the adaptive tier and expose `data-material-tier`.
- Added `ScreenHeader` (`src/components/Shared/ScreenHeader.jsx`) and migrated the conversation-settings fallback header.
- Bottom-nav badges are decorative to assistive tech; the nav button accessible name now includes unread counts.
- Existing six-destination navigation was preserved as requested.

Still outstanding: five-item navigation restructuring (preserved at six destinations per active navigation contract), remaining route headers inside full-bleed editors/checkouts, and native Capacitor iOS/Android runtime profiling.

## 12. Batch 13 — adaptive materials, bounded media cache, messaging controls & header consolidation

- **Adaptive Glass & Motion Engine**: Wired `useAdaptiveMaterial()` (`src/hooks/useAdaptiveMaterial.js`) across shared shell chrome (`TopAppBar`, `BottomNav`, `ScreenHeader`), messaging surfaces (`ChatScreen`, `MessageInput`, `GroupInfoScreen`, `ConversationSettingsScreen`), and nested sub-toolbars (`RankingsScreen`, `CreatorDashboardScreen`, `PerksRewardsScreen`, `CommunitySettingsScreen`, `CommunityDetailScreen`, `CommunityDirectoryScreen`, `EventDiscoveryScreen`). Components expose `data-material-tier`, gate blur filters on `blurEnabled` with high-contrast opaque fallbacks, and honor reduced motion (`effectiveReducedMotion = reducedMotion || !motionEnabled`).
- **Bounded LRU Media Cache (`src/utils/mediaCache.js` & `LazyImage.jsx`)**: Replaced passive loading hints with an explicit bounded LRU image cache tuned to `getAdaptiveTuning().maxCachedImages` (30 in Lite Mode / 150 standard), respecting Data Saver, Lite Mode, `messaging.mediaAutoDownload`, and explicit `priority` hints (`fetchPriority="high"` / `loading="eager"`). Cache is cleared via `settingsService.clearApplicationCache()` and on account sign-out (`AuthContext`).
- **Header Consolidation**: Migrated standalone bespoke sticky headers (`BlockedAccountsScreen`, `GiftScreen`, `ProfilePreviewScreen` when `!hasTopAppBar`, `AboutScreen` when `!hasTopAppBar`, `LevelRoadmapScreen` when `!hasTopAppBar`, `VideoAnalyticsScreen` when `!hasTopAppBar`, `VideoDetailScreen` when `!hasTopAppBar`, `LiveScreen`, `CommunityDirectoryScreen`, `CommunityDetailScreen`, `CommunitySettingsScreen`, `EventDiscoveryScreen`) onto shared `ScreenHeader`, while preserving single-authority `TopAppBar` ownership on `MainLayout` routes.
- **Messaging & Group Feature Parity**: Fixed moderator `group_invites` permission mismatch in `GroupInfoScreen.jsx`, added reusable `AddGroupMembersModal.jsx` (Friends/Recents/Suggestions + presence + search), Group Photo upload, `whoCanEditInfo` / `whoCanModerate` / Broadcast Mode controls, invite expiry/max-uses/Share, per-chat wallpaper themes (`src/utils/chatThemes.js`), E2EE Safety Code verification (`SafetyNumberModal.jsx`), `.txt` transcript export (`messagesService.exportConversationText`), and wired `messaging.enterToSend` + `messaging.mediaAutoDownload` settings cleanly into `SettingsScreen.jsx`, `MessageInput.jsx`, and `LazyImage.jsx`.
- **Cache Ownership Decision**: Client caching is explicitly owned by `localContentCache` (`localStorage` warm caches), in-memory `CacheManager`, Firestore `persistentLocalCache`, and bounded `mediaCache.js` (purged on sign-out/account switch). Unused `@tanstack/react-query` remains unimported rather than adding a parallel `QueryClient` layer.
- **Verification Scope**: Verified via web Vite production build and ESLint; native Capacitor iOS/Android builds and live physical-device thermal/blur profiling remain unverified in this environment.

