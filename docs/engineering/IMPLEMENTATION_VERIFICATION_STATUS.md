# Implementation and Verification Status

Session: 2026-12-30. Environment: Node 24.22.3, npm 12.2.2.
**Java is absent** (Firestore emulator cannot start; firebase-tools 15 needs JDK 21+).
**Deno is absent** (`npm run check:edge` cannot run). Deployment is paused.

This document records what was actually executed and measured. Nothing below is
claimed complete because source exists.

## Checks executed (actual results)

| Check | Command | Result |
| --- | --- | --- |
| Production build | `npm run build` | **exit 0**; built in 7.12s; 301 chunks |
| Bundle budget | `postbuild` → `check-bundle-budget.mjs` | **pass**; total JS 10,268.4 KiB (< 11 MiB); largest chunk `firebase-firestore` 501.3 KiB (< 750 KiB) |
| Build artifact | `npm run validate:artifact` | **exit 0**; hashed bundle + service worker + manifest present |
| Deploy readiness | `npm run check:deploy-readiness` | **exit 0**; 165 composite indexes; 40 migrations; **WARNING: no scheduled-job owner** |
| Full test suite | `npm run test:record` | **443/443 suites; 4,288 passed; 5 skipped; 0 failed** (emulator suites skip — no Java) |
| Lint | `npm run lint` | **exit 0** (no errors) |
| Edge type-check | `npm run check:edge` | **NOT RUN** — Deno not installed (blocker) |
| Firestore emulator suites | `emulators:exec --only firestore` | **NOT RUN** — Java not installed (blocker) |

## Claims from the previous report — verified or refuted

1. **`trackLoadSpan` missing `setOutcome` — VERIFIED and now pinned.** Every
   `trackLoadSpan` caller uses only `span.setOutcome(...)`; the tracker and the
   production fallback both define it. Added `src/__tests__/loadSpanContract.test.js`
   (runtime call + static assertion on both interfaces). **2 tests pass.**

2. **Supabase inbox "fixed from inclusive `startAt` to `startAfter` — REFUTED, corrected.**
   Firestore REST `StructuredQuery` has `startAt`/`endAt` cursors and **no
   `startAfter` field** (see `google/firestore/v1/query.proto`: `Cursor start_at = 7`,
   `Cursor end_at = 8`). The `before` flag selects inclusive vs exclusive:
   `before:true` = "START BEFORE" (inclusive), `before:false` = "START AFTER"
   (exclusive). The previous change renamed the key to `startAfter`, which is an
   invalid field and would 400 (or silently drop the cursor and replay page 1).
   The original `startAt` + `before:false` was already exclusive and correct.
   **Restored `startAt: startAtClause` (keeping `before:false`)** and corrected the
   two guards that had been rewritten to expect the invalid shape
   (`notificationRoutingWiringGuard`, `mandateHardeningRegression`).

3. **Firestore index count "223 > 200 needs billing" — REFUTED.** `firestore.indexes.json`
   declares **165 unique** composites (0 exact duplicates) after pruning dead indexes.
   Corrected `indexBudgetGuard` to freeze 165 and updated AGENTS.md,
   `PRODUCTION_READINESS_2026-12-22.md` (N1109/B2) and `production-readiness.md`.
   35 slots of headroom remain under Spark's cap.

4. **Search hydration, partial overlays, live deeplink, Vibes peer cap, cache-hit
   telemetry** — retained from the previous session; the full suite exercises them.
   The cache-hit telemetry call now uses the real `markCacheHit()` method.

## New findings this session

- **Background jobs have no deployed owner.** `supabase/functions/outbox-worker`
  is request-driven; `supabase/migrations/` contains no `pg_cron`/`cron.schedule`/
  `pg_net`. The legacy `functions/` tree has 50 scheduled + 29 document-trigger
  jobs that CI does not deploy. Generated, reproducible evidence:
  `docs/engineering/BACKGROUND_JOB_OWNERSHIP.md` (via
  `scripts/generate-engineering-registers.mjs`; 61 of 79 jobs unowned).
  Mitigation: deploy-readiness now prints a loud WARNING, and
  `docs/runbooks/BACKGROUND_SCHEDULER.md` gives the exact, authorised-only
  `pg_cron`+`pg_net` SQL to schedule the worker. **Not applied.**

## New artifacts

- `scripts/generate-engineering-registers.mjs` → `docs/engineering/ARCHITECTURE_OWNERSHIP_MAP.md`,
  `docs/engineering/BACKGROUND_JOB_OWNERSHIP.md`.
- `docs/runbooks/BACKGROUND_SCHEDULER.md`.
- `scripts/cost-model.mjs` + `docs/economics/{model.json,rates.json,INFRASTRUCTURE_COST_MODEL.md}`.
  The calculator **refuses to print monetary totals** until every rate is verified
  from an official pricing page (it is refusing today; no pricing was fabricated).
- Measured structural cost drivers: **0 unbounded Firestore reads**, **30
  `onSnapshot` listeners across 15 files** (`firebaseCostAnalyzer.analyze()`).

## Remaining blockers (not complete, with reason)

| Item | Why blocked | Impact |
| --- | --- | --- |
| Firestore emulator suites (5) | No Java 21+ in environment | rules/journey claims unproven locally |
| `check:edge` | No Deno | Edge TypeScript not type-checked here |
| Background scheduler | Deployment paused; no authorisation; no pg_cron | push outbox / call expiry / rate-limit cleanup do not run |
| Provider pricing | Not verified this session | cost model cannot print $ yet |
| Load / stress / DR | No infra access; deployment paused | scalability claims remain unproven |

## Session 2 addendum (2026-12-30)

### Corrected finding: the scheduler gap is narrower than first reported
`supabase/functions/outbox-worker` **imports and calls all 30** replacement jobs
exported by `_shared/firestoreScheduledJobs.ts` (verified: 30 exports, 30 called).
The earlier register framing ("no scheduled-job owner") was too broad: the
implementations exist and are wired. The real gaps are (1) nothing invokes
`outbox-worker` on a clock — no `pg_cron`/`cron.schedule`/`pg_net` — and (2) ~61
legacy jobs have **no same-name replacement** at all. `BACKGROUND_JOB_OWNERSHIP.md`
now states both precisely (`node scripts/generate-engineering-registers.mjs`).

### New enforceable guard: server-side Firestore read budget
The client `firebaseCostGuard` only measured `src/**`. Added
`scripts/edgeCostAnalyzer.mjs` (resolves declarations, TS type annotations,
shorthand `limit`, spread bases; fails closed) and
`src/__tests__/edgeQueryBudgetGuard.test.js` (baseline `{}` + negative control).
Measured: **0 unbounded `firestoreRunQuery`** across `supabase/functions`.
Bounded the `reconcileUserFriendCounts` reverse-`follows` query explicitly
(`limit: chunk.length * 10`) so legacy duplicate edges cannot make it unbounded.

### Verified provider limit
Firebase docs (Cloud Firestore quotas): "Maximum number of composite indexes for
a database: 200 when you have not enabled billing". https://firebase.google.com/docs/firestore/quotas
(retrieved 2026-12-30). Repo declares 165 → 35 below the cap.

### Other audits performed
- All **53** distinct client `collection(...)` names appear in `firestore.rules`.
- Client N+1 scan (`scripts/firestore-cost-audit.mjs`): genuine hits are bounded
  (pagination, capped cache fills, justified fallbacks); no unbounded loop found.
- New doc: `docs/engineering/FIREBASE_COST_RISK_REGISTER.md`.

## Session 3 addendum (2026-12-30): revenue & deployment gating

- **No live paid rail by default.** Only `monetization.gifts_and_tips` is on;
  coin purchases/subscriptions, payouts, ads, PPV, marketplace, paid events,
  brand collabs are default-OFF and enforced server-side (`isFlagEnabled` in
  `functions/monetization.js`). Coins cannot be bought by default → $0 revenue
  by default. Gifts record a real `platformShareMinor` to `platform_revenue`.
- **Price constants** (`levelConfig.cjs`): COINS_PER_DOLLAR=200; packages
  100/500/1200/2500/5000 coins at 99/479/999/1999/3999 cents; tiers
  basic/pro/premium 499/999/1999 with 400/1200/3000 coins. Grants are worth less
  than price (anti-arbitrage invariant).
- **New engine (refusal-first):** `scripts/unit-economics.mjs` +
  `docs/economics/unit-economics.json` computes per-DAU revenue/cost/contribution
  and break-even, and refuses until all 15 rates are verified.
  Test `src/__tests__/unitEconomicsModel.test.js` (3) passes.
- **New deployment gate:** `scripts/deploy-readiness-report.mjs` derives
  PASS/FAIL/BLOCK/UNKNOWN per phase from repo evidence. Current Phase 1 = **NO-GO**
  (single blocker: no scheduler). `docs/DEPLOYMENT_PHASES.md` is the plan.
- **Revenue model doc:** `docs/economics/REVENUE_AND_PROFITABILITY_MODEL.md`.

## Session 4 addendum (2026-12-30): arithmetic fix, register reconciliation, protections

- **Revenue arithmetic bug fixed.** The hand-computed after-fee figures were
  wrong for three packages. `scripts/revenue-margins.mjs` now computes the
  waterfall from `levelConfig.cjs`; `revenueMarginsModel.test.js` (4) pins the
  corrected net ($1.85 / $3.40 / $6.61 / $13.53). Fee is labelled an assumption.
- **Job register reconciled (one authoritative source).** `BACKGROUND_JOB_OWNERSHIP.md`
  now states: 79 legacy jobs = 50 scheduled + 29 triggers; 30 Supabase exports,
  all 30 called by `outbox-worker`; 17 legacy jobs exact-match a wired export,
  1 referenced-only, **61 no replacement** (17+1+61=79). "30/30 wired" is export
  wiring, **not** execution; nothing runs (no clock).
- **Protections implemented:** per-user `enforceRateLimit` added to
  `handleGetVideoRecommendations` (60/60, fail-open),
  `handleProcessVideoEvent` (120/60), `handleTrackAdConversion` (30/60,
  fail-closed, money-adjacent); `edgeRateLimitCoverage.test.js` (5) pins it.
- **Analyzer coverage expanded:** `scripts/firestore-cost-surface.mjs` inventories
  getDoc/getDocs/getCount/listeners. Measured 235/275/5/30; listeners 14 doc /
  5 bounded / 7 collection-candidate / 4 unknown-parameter. Signaling
  collection listeners (`calls/ice`, `signaling_rooms` candidates,
  `live_rooms` participants/signals) are documented exposures with a bounded-fix
  plan (not changed blind — an over-tight limit breaks WebRTC).
- Deployment gate unchanged: **NO-GO** (no scheduler) with 3 UNKNOWN verification
  gates still unresolved (not passed).

## Session 5 addendum: verification environments + scheduler execution owner

- **Edge type-check now verified locally** (Deno 2.9.10 downloaded to /tmp, not
  committed): `npm run check:edge` exit 0 — Deno lint, 11 runtime tests, and
  **7/7 entrypoints type-check cleanly** (includes the new rate-limit edits).
- **Firestore emulator now verified locally** (Temurin JDK 21 in /tmp):
  `twoAccountJourneys` 14/14, then **21 emulator suites / 224 tests pass** — the
  5 previously-skipped tests run and pass; rules validated on the real emulator.
- **Scheduler execution owner implemented:** `.github/workflows/outbox-scheduler.yml`
  (free GitHub cron, 5-min) POSTs to the authenticated idempotent `outbox-worker`
  with `concurrency` overlap prevention, `--retry 3`, non-2xx failure, and step
  summary. Seeded `scheduled_jobs` (37) exactly match worker claims (37);
  `schedulerExecutionWiring.test.js` pins both directions + the workflow contract.
  It is NOT running until `SUPABASE_URL`/`OUTBOX_CRON_SECRET` are configured, and
  readiness stays BLOCKED on `scheduler-active` (honest).
- Readiness report is now mechanism-vs-active precise and NO-GO (FAIL/BLOCK +
  3 UNKNOWN). Deployment remains paused.

## Session 6 addendum: ad-campaign financial lifecycle completed

- **Root cause:** the atomic `arvdoul_charge_ad_delivery` RPC re-checked campaign
  status and account standing but ignored the campaign schedule window, so a
  campaign left `active` past `ends_at` could still be charged by any caller that
  skipped the handler's eligibility read. Nothing transitioned expired `active`
  campaigns out of `active`, so their state was wrong forever.
- **Implemented** `supabase/migrations/20261226000015_ad_campaign_lifecycle.sql`:
  the charge RPC now also refuses `starts_at > now()` / `ends_at <= now()`;
  `arvdoul_expire_ad_campaigns()` idempotently completes due campaigns; seeded
  `ad_campaign_expiry` (`*/15`) with `ON CONFLICT DO NOTHING`.
- **Wired** `expireDueAdCampaigns()` in `_shared/firestoreScheduledJobs.ts` into
  `outbox-worker` (claim/complete, failure recorded, response summary).
  Exports 31/31 wired; seeded jobs 38 == claimed 38.
- **Verified on a real Postgres engine** (PGlite/WASM, /tmp only, not a repo
  dependency): expired blocked, in-window charged (balance 10000→9900),
  future-start blocked, expiry ended 1 then idempotent 0.
- Edge: `check:edge` 7/7 entrypoints, **13 Deno runtime tests** (2 new behavioural
  ad-expiry tests). Jest: 448 suites / 4,308 passed / 5 skipped (emulator-only;
  those pass under the emulator). Lint/build clean.

## Session 7 addendum: measured low-end performance pass

Measured with real Lighthouse 11 against the production build, mobile throttling
(4x CPU / slow 4G) and a compressed server (production-like):

| metric | before | after |
|---|---|---|
| Performance score | 50 | 54 |
| First Contentful Paint | 6.7 s | 3.7 s |
| Speed Index | 8.7 s | 4.9 s |
| Total transfer | 1,151 KiB | 1,024 KiB |
| Unused JavaScript | 368 KiB | 293 KiB |

- **Root cause 1 (real bug):** `react-konva` was grouped into the eager
  `react-vendor` chunk, so the 287 KB Konva canvas engine was fetched on every
  route (242 KB unused). Removing the forced `konva-vendor` split lets it stay in
  the lazy `ImageEditor` chunk; Konva left the first-load closure entirely.
- **Root cause 2:** `#root` was empty and nothing painted until the render-
  blocking CSS+JS arrived. Added a neutral, content-shaped first-paint skeleton
  (`index.html`, `.app-loading`) with a “Loading…” label (text is required for
  FCP; brand marks are forbidden here — SplashScreen stays the only branded
  startup renderer). `main.jsx` removes it after React's first committed frame.
- Verified end-to-end in a real browser: the skeleton is removed and the Intro
  screen renders correctly.
- Guards `uiFoundationGuard`, `designTokenDriftGuard`, `cspHardeningGuard`,
  `publicAssetIntegrity` pass (38). Full suite 448/4,308, lint/build clean.
- **Remaining LCP (~10 s)** is dominated by first-load JS (Firebase ≈300 KB gz:
  auth+firestore+storage+database+extras). Next architectural step is splitting
  the auth SDK from the Firestore/storage SDKs so the splash loads only auth.

## Session 8 addendum: search latency, honest progress, storage crash

- **Search typed per keystroke.** `SearchScreen`/the top-bar `arvdoul:search_query`
  event called the full multi-index `search()` on every character (only
  suggestions were debounced). Added an explicit `debounce: true` path in
  `useSearch` (280 ms) used by the two typing call sites; Enter, tab, filter,
  suggestion and URL searches stay immediate and cancel any pending typing
  search. Scoped as an explicit option so `search()`'s existing synchronous
  contract (pagination tests call it directly) is unchanged.
- **Dishonest publish progress.** The Vibe composer seeded 8% → 14/20% before any
  upload measurement, and `VibePublishOverlay` rendered those as a real percent.
  The overlay is now indeterminate (`arv-progress-indeterminate`, no percentage)
  until `onProgress` reports a measured value; the seeded values are removed.
- **Unguarded storage parse (crash).** `VerifyEmailScreen` parsed
  `sessionStorage`/`localStorage` outside `try`; corrupt/truncated JSON threw and
  blocked post-verification navigation. Added `src/utils/safeJson.js` and used it.
- **Chat re-render source.** A per-message inline `onDelete` handler defeated
  `React.memo(MessageBubble)`; replaced with a stable `useCallback`.
- Guards: `searchDebounceAndHonestProgress.test.js`,
  `safeJsonStorageResilience.test.js`. Full suite 450/4,316, lint/build clean.

Still open (measured, not claimed fixed): first-load JS/LCP (Firebase auth vs
data SDK split), chat thread virtualization, and real-device evidence for
authenticated Home/Sparks/Chat.

## Session 9 addendum: Vibe publish no longer holds the user hostage

- `VibePublishOverlay` now renders a **Continue in background** action while an
  upload is in flight. It hides the HUD (`VIBE_UPLOAD_STATES.IDLE`) and shows a
  toast; it does **not** abort the upload.
- `CreateStory` tracks `isMountedRef`. A publish/queue/failure that resolves
  after the composer unmounted now only notifies (`toast.success/error`) and
  never calls `navigate('/stories')` on a screen the user already left. A
  failure while still mounted re-surfaces the failed HUD with Retry.
- Guard: `vibeBackgroundPublish.test.js`. Vibe-related suites 32/239 pass.
  Full suite 451/4,319, lint/build clean.

Not done in this pass (honest status): chat virtualization, Firebase SDK split,
and the deep per-subsystem passes for Profile/Communities/Monetization/Settings/
Notifications. Design identity (Aether Liquid / deep navy) was not changed this
pass; the existing token system and its guards remain authoritative.

## Session 10 addendum: app-wide background publishing (mandate batch)

- **Reused the existing global channel** instead of adding a parallel indicator.
  `src/utils/syncProgress.js` (`emitSyncProgress`) dispatches the
  `arvdoul:sync_progress` event that `UnifiedSyncProgressBar` (mounted in
  `MainLayout`) already listens to. It shows an honest indeterminate line.
- **Vibe publishing** brackets the task (`vibe_publish` active true/false in a
  `finally`), so a publish the user chose to continue in the background stays
  visible app-wide after the composer closes.
- **Post publishing** brackets the same channel (`post_publish`).
- Guard: `syncProgress.test.js` (event shape + wiring + listener).
- Shell/token verification for the mandate: dark canvas is `#010220`, TopAppBar
  uses `--arv-surface-inset` `#030633`, bottom nav uses navy `#080F2E` /
  `rgba(3,7,27,.65)`. The seven bottom-nav items are unchanged (Home, Sparks,
  Chat, Create, Profile, Vibes, Alerts).
- Full suite 452/4,324, lint/build clean.

Honest scope: this batch covers the app shell's background-work surface plus the
Vibe/post publish lifecycle. The screen-by-screen Aether Liquid pass and the
remaining subsystem deep-dives are not done and are not claimed.

## Session 11 addendum: labeled background task + deep-navy shell palette

- `emitSyncProgress(source, active, label)` now carries a human label.
  `UnifiedSyncProgressBar` shows a small `arv-glass-d` status pill
  ("Publishing Vibe…" / "Publishing post…") above the bottom nav, keyed by
  source (a single `active:false` removes only its own source). Still one
  existing channel; no parallel indicator.
- Aligned the shell to the brand palette: removed the near-black
  `dark:border-[#060816]` in `BottomNav` (now `#030633`, the navy inset surface)
  and replaced off-palette slate `rgba(15,23,42,…)` / `rgba(17,24,39,…)` borders
  and shadows in `BottomNav`/`TopAppBar` with brand-ink `rgba(20,18,46,…)`.
- Guard: `shellNavyConsistency.test.js` (no near-black/slate in the shell, navy
  surface token on the bar, seven destinations preserved).
- Full suite 453/4,328, lint/build clean.

Still not done (not claimed): chat virtualization, Firebase auth/data SDK split,
screen-by-screen state/visual passes, real-device verification.

## Session 12 addendum: chat thread re-render stability

- `React.memo(MessageBubble)` was receiving three inline arrow handlers
  (`onReport`, `onMessageInfo`, `onOpenMediaLightbox`) that changed identity on
  every ChatScreen render, so the whole loaded thread re-rendered on typing,
  receipt and new-message state changes. They are now stable `useCallback`s
  (`handleReportRequest`, `handleMessageInfoRequest`,
  `handleOpenMediaLightboxRequest`).
- Guard: `chatMemoStability.test.js` (memo present, stable handlers, no inline
  arrows for those three, delete handler stable).
- Chat-related suites 9/66 pass. Full suite 454/4,331, lint/build clean.

Still open: full chat windowing/virtualization (this pass only makes memo
effective; every loaded row still stays in the DOM), Firebase auth/data SDK
split, remaining screen passes.

## Session 13 addendum: Sparks + Home feed memo stability

- **Sparks (`VideoFeed` → `VideoCard`)**: `VideoCard` is memoized but received
  seven fresh inline arrows per feed render. `VideoCard` now forwards the video
  to `onLike/onComment/onShare/onSave/onGift/onReport` (and `onFollow(video,
  state)`), and `VideoFeed` passes its existing stable `useCallback` handlers
  plus a new `handleFollowChange`. Backward compatible for consumers that ignore
  the argument (e.g. `PostCard`'s `VideoCard` usage).
- **Home feed (`PostCard` → `InlineComments`)**: `InlineComments` is memoized but
  got an inline `onViewAll`; it now gets `handleInlineViewAllComments`
  (`useCallback`).
- **Profile edit**: verified the memoized sections already receive stable
  handlers (`onChange={setField}`, `handlePrivacyChange`, …); no change needed.
- Guards: `sparksMemoStability.test.js`, `homeFeedMemoStability.test.js`.
- Sparks/video suites 13/80; home/feed/comment suites 17/155. Full suite
  456/4,336, lint/build clean.

Still open: full chat windowing, Firebase auth/data SDK split, remaining screens.

## Session 14 addendum: unread badge freshness + midnight/skeleton navy

- **Messages unread badge was mostly missing / blinking.** `useNavBadges`
  force-refreshed the badge but called `messagesService.getTotalUnreadCount(uid)`
  without `force`, so it served the 45 s cache: a new message produced no badge
  until the cache expired. The hook now passes `{ force }`, and a forced refresh
  that arrives during an in-flight read marks `sharedInFlight.refetchAfter` so a
  fresh read runs once the old one settles (it cannot publish a count that
  predates the event). This also covers notification stats.
- **Midnight theme painted light on first frame.** `index.html`'s pre-hydration
  script treated only `saved === 'dark'` as dark, so a `midnight` user got
  `light` classes and the lavender `#E7E6FD` canvas until React mounted — the
  sky-blue flash. It now recognises `midnight`, adds the class and `data-theme`.
- **Dark skeletons read blue.** `Skeleton` dark blocks used `bg-white/[0.05…0.11]`
  over navy; they now use `color-mix(... var(--arv-bg-dark-glass) ...)` navy
  glass.
- `SignupStep1Personal` resolved `isDark` from `theme === 'dark'` only; now uses
  the theme context `isDark` (midnight included).
- Guards: `unreadBadgeFreshness.test.js`, `themeMidnightSkeleton.test.js`.
  Notification/theme suites 17/102. Full suite 458/4,342, lint/build clean.

Caveat: the sky-blue fix targets the two traced causes (midnight
misclassification + white skeleton overlays). It is guard-verified, not
visually re-checked in an authenticated browser session.

## Session 15 addendum: span crash hardening + inbox safety-read overlap

From a captured load trace:
- **`span.setOutcome is not a function` aborted the Vibes strip and safety-graph
  spans** (5 spans errored). `trackLoadSpan` does define `setOutcome` on both the
  dev and production trackers, so the trace came from a stale/foreign tracker
  instance. All 15 call sites are now optional-called (`span?.setOutcome?.(...)`),
  so a tracker that lacks the method can never abort a surface. Guard:
  `spanCallHardening.test.js` (no bare `span.setOutcome(` in `src`).
- **`Load conversations` took 7.6 s.** `getUserConversations` awaited the safety
  graph read (`_getBlockedPairs`) *before* the four hydration batches
  (participant details, presence, last messages, unread counts), adding its full
  latency serially. It now starts `blockedPromise` first and runs it inside the
  same `Promise.all`; the block filter is applied after the await. Behaviour is
  unchanged (blocked conversations still dropped; fails closed when incomplete).
- Boot findings from the same trace: `systemInit` (1.3 s) is diagnostic only —
  `SystemInitializer` is invisible and `AppRoutes` renders immediately, so it does
  not gate first paint. The real boot cost is Firebase Auth IndexedDB persistence
  (`setPersistence`, ~2.2 s) and server-side Edge cold starts, which are not
  client-fixable without changing auth behaviour.
- Full suite 459/4,344, lint/build clean.

Still open: per-conversation unread-counter reads (~one query per visible
conversation; total-shard shortcut only zeroes a fully-read inbox), and Edge
cold-start latency (server/plan).

## Session 16 addendum: adaptive timeouts + auth-wait fixes

- **One adaptive timeout budget.** `src/utils/networkQuality.js` publishes the
  measured quality (`navigator.connection.effectiveType` via
  `deviceCapabilities`): factor 1 good, 1.6 moderate, 2.5 poor, and always 1 in
  tests. `raceWithTimeout` applies it by default (`options.adaptive === false`
  opts out), so every screen/service that already used the helper scales on
  2G/3G instead of failing a healthy read.
- **Custom timers now scale too:** feed primary/secondary
  (`adaptiveTimeoutMs(REQUEST_TIMEOUT)` / `adaptiveTimeoutMs(2200)`), social-graph
  query/fallback (4000/4500), Edge defaults (8s/12s/25s), Home feed safety abort
  (12s), Sparks/search (via `raceWithTimeout`).
- **Auth waits no longer fail in ~1 s.** `firestoreService` raced
  `authStateReady` with **1000 ms** (and a second 1000 ms `onAuthStateChanged`
  race); with auth persistence measured at ~2.2 s this failed an early post
  closed. Now adaptive 15 s. `storageService` raced persistence/auth/token at
  1.5–2.5 s before uploads; now adaptive 15 s.
- Guard: `adaptiveTimeoutPolicy.test.js`; `mandateHardeningRegression` updated to
  the new adaptive Edge contract (no assertion weakened).
- Full suite 460/4,350, lint/build clean.

Known scope: the Network Information API is absent on Safari/iOS, so quality
stays `good` (factor 1) there — the raised auth/storage budgets cover the real
failure there, but the generic scaling does not apply. Edge cold starts are
server-side; the adaptive budget gives them room rather than eliminating them.

## Session 17 addendum: profile system + social graph robustness

- **Profile side reads scale with network quality.** `userService._raceTimeout`
  (private profile 3.5s, relation 6s, profile_info/creator 3s, presence 2.5s,
  counters 3s, auth 2s) and `profileStore.withStoreTimeout` (follow status 1.2s,
  mutuals/friend count 4.5s) now apply `adaptiveTimeoutMs`; the mandatory profile
  document read (12s) does too. Fixed budgets silently dropped relation/privacy
  data on 3G, which presented as a masked profile.
- **A failed profile read is now an error, not a fabricated shell.**
  `profileStore.loadProfile` passes `throwOnReadError: true`, so a timeout
  surfaces the public screen's “Could Not Load Profile” + Retry card instead of a
  `user xxxxxx` placeholder built from the uid.
- **Non-critical chunks no longer gate the profile read.** monetization/analytics
  modules used to be awaited in the same `Promise.all` before `getUserProfile`;
  they now start in parallel and are consumed by background view-tracking /
  balance / position work. The profile document read starts immediately.
- **Safety-graph fallback was lossy and latched on timeouts.** The single-field
  `_actorScopedIds` fallback read only 500 rows and cached that truncated set, so
  a block/mute beyond row 500 could be missed. It now pages with `startAfter` to
  exhaustion, caches only a complete pass, fails closed when a safety collection
  hits the 10k-row cap without resolving every requested target, and a **transient
  timeout no longer permanently latches** the fallback (only a missing index does).
- Guards: `profileHardeningSession17.test.js`, `socialGraphSafetyFallback.test.js`.
- Full suite 462/4,355, lint/build clean.

Trace notes: `Attach realtime profile snapshot` (1.44s, cache hit) is the
Firestore SDK's first `onSnapshot` delivery from IndexedDB, not app logic;
`Load profile` (1.88s) is the profile document + relation read (now adaptive and
no longer gated by secondary chunks); the `Load conversations` / `setOutcome`
entries predate the Session 15/16 fixes already in the tree.

Still open: no real-device throttled benchmark, Firestore cold-attach latency,
and per-conversation unread queries.

## Session 18 addendum: notifications end to end

### Delivery correctness
- **One alert per push.** The worker showed an OS banner *and* posted
  `PUSH_RECEIVED` (in-app toast), and foreground FCM showed an OS banner *and* a
  toast. `public/sw.js` / `public/firebase-messaging-sw.js` now show a system
  banner only when **no visible client** exists; the client suppresses the OS
  banner while visible and suppresses the toast/sound for a hidden tab that
  already received the worker banner. SW cache bumped to `arvdoul-v8`.
- **Account switching revokes the departing device token.**
  `purgeDepartingAccountQueues` now calls `removePushToken(departingUid)`; before
  this the old account's pushes still arrived on the device after the next user
  signed in.
- **Preference categories were incomplete.** `like`/`post_like`/`story_like`/
  `vibe_like`/`reaction` and `follow`/`follow_request`/`follow_accepted`/
  `friend_request`/`friend_accepted` had **no category**, so Likes/Followers
  toggles could not exist. Added `notifications.likes` and
  `notifications.followers` (defaults + Settings switches) and mapped the types
  in both pipelines.
- **The two preference maps drifted.** Firestore and Supabase now share an exact
  40-key `CATEGORY_PREF_MAP`, and Supabase's DND-exempt set matches
  `functions/notificationWriter.js` (payouts, verification, tips and support
  replies are no longer silenced by quiet hours on one path only).
- **Test Push reports a queued push honestly** (`activeDeviceCount > 0 ||
  pushQueued`), instead of claiming only a local check when a Firestore-fallback
  token was queued.

### Inbox UI
- A reconnect snapshot no longer discards an already-loaded older page: the
  merge keeps entries older than the page-1 window and only removes in-window
  rows that are truly gone.
- Inbox safety timer uses the adaptive budget instead of a fixed 2.4 s.
- Rows wrap long messages (`break-words line-clamp-3`), get a brand-gradient
  unread accent, and foreground toasts last 6 s and replace by notification id.
- Token/SW waits (`getToken`, SW activation, `serviceWorker.ready`) are adaptive.

### Verification
- `notificationDeliveryCompleteness.test.js` pins map parity, DND parity,
  category wiring, single-alert behavior, paging preservation and the
  account-switch revoke.
- Full suite **463 suites / 4,361 passed / 5 skipped**, lint 0, build 0,
  `npm run check:edge` 7/7 entrypoints clean.

### Operational requirement (not code)
Device push still requires `VITE_FIREBASE_VAPID_KEY` (or the
`notify-gateway/health` runtime key) and server FCM credentials
(`FIREBASE_SERVICE_ACCOUNT_JSON`). Without them the pipeline reports
`vapid-key-missing` / `fcmConfigured: false` in Settings → Alert Diagnostics; it
never claims delivery. No real phone/OS push was exercised in this sandbox.

## Session 19 addendum: profile system and social graph

### Privacy and identity correctness
- **Missing accounts are not fabricated.** `profileStore.loadProfile` turned a
  null `getUserProfile` result into a shell identity built from the raw uid
  (fake name, zeroed counts). A non-owner now gets `profile: null` plus an
  explicit "unavailable or may have been deleted" state; a failed read no longer
  assigns a visitor shell either.
- **A one-scope privacy edit no longer resets the rest.** `validateProfileUpdate`
  seeded every scope from defaults, so changing `presence` rewrote
  `profileInfo`/`lists` back to their defaults on `users/{uid}`. The validator
  now supports `{ partialPrivacy: true }` (used by `updateUserProfile`), which
  returns only supplied scopes; the service deep-merges them onto the stored
  map before writing and before rebuilding search tokens. The store's optimistic
  update deep-merges `privacy` too.
- **Blocks now gate profile sections and presence.** `profileSectionReadable`
  denies every scoped subdocument read (identity card, links, friends, presence)
  to a blocked pair, and `canReadPresence` rejects `isBlocking`/`isBlockedBy`/
  `isBlocked` even when the presence scope is `EVERYONE`.
- **List scopes are enforced by the service, not only by the UI.**
  `getFollowers`, `getFollowing`, `getFriends` and `getMutualFriends` resolve the
  target's capabilities through `_connectionListGate`; a hidden
  `followersList`/`followingList`/`friendsList` scope returns
  `permissionDenied` with no rows. `follows` is list-readable, so hiding the tab
  was not an access control.

### Social-graph correctness
- **Mutual lists filter through the resolved viewer.** `listMutualConnections`
  used the optional `viewerId` argument for hidden-author filtering; owner-path
  callers that omitted it got no filter. It now uses `effectiveViewerId`.
- **A partial friend page is not a total.** `ConnectionsScreen` wrote
  `max(existing, loadedFriends.length)` as the owner's friend count while more
  pages remained. It now leaves the authoritative count untouched until the last
  page loads.
- **Recommendations cache is limit-scoped and does not cache failures.** The
  cache key was the bare uid, so a 6-row request poisoned a later 20-row request;
  a transient failure was cached as an empty success. `getSuggestions` now
  propagates the real success state.
- **Suggestions exclude the real followed set and pending requests.**
  The following exclusion read only the first 100 uid-ordered follows; it now
  uses `listFollowingIdsByRecency(300)`, and pending `friend_requests` are
  excluded alongside pending `follow_requests`.

### Verification
- Full suite **463 suites / 4,371 passed / 5 skipped**, lint 0, build 0
  (302 chunks, 10,281.8 KiB JS).
- Guards extended in `profileCachePrivacyGuard`, `profileSystemHardening`,
  `followPermissionsAndDownload` (presence blocks) and the N240 static check.
- Firestore rules compile and `profilePiiBoundary` pass. Emulator-backed
  two-account journeys were not run in this sandbox; the new block scope should
  be exercised there before claiming it verified on the deployed rules.

## Session 20 addendum: social-graph safety and cache truth

- **Block closes pending friend requests.** Friend-request rows cannot be deleted
  (`allow delete: if false`), so a pending row survived a block and stayed
  actionable from a stale notification. `blockUser` now transitions the
  outgoing request to `cancelled` and the incoming request to `blocked` in the
  same transaction (the only transitions each party is allowed to make).
- **Legacy edge ids are removable.** Rules do not pin `mutes`/`restricts` ids,
  and older clients could write arbitrary ids. `unmuteUser`, `unrestrictUser`
  and `unblockUser` now find every actor-scoped document for the pair (bounded
  single-field query, canonical id fallback) and delete all of them instead of
  only `{actor}_{target}`.
- **Recommendation cache invalidation follows the new key.** After scoping the
  cache by limit, `_invalidateUserCache` still deleted the bare uid, leaving
  every `${uid}_${limit}` entry stale after a follow/block/mute. It now clears
  all keys for the user.
- **Graph mutations clear the profile SWR projection.** A block/mute/follow
  changed capabilities but the profile store kept a fresh 60 s cached
  projection, so a pre-block view could render. `_invalidateUserCache` now calls
  `invalidateProfileCache(uid)`.
- **A denied mutual-friends read is unresolved, not empty.** The store no longer
  records `mutualFriendsResolved: true` with `[]` when the service reports
  `permissionDenied`/`success:false`; the card stays hidden rather than claiming
  “no mutual friends”.
- Verification: lint 0, build 0 (302 chunks, 10,283.3 KiB JS), full suite
  **463/463 suites, 4,375 passed, 5 skipped**.

## Session 21 addendum: identity rename and deletion cleanup

- **Rename updates the availability cache.** `updateUserProfile` deleted the
  old `usernames/{old}` document but left the 60 s `usernameCache` entry saying
  the old handle was taken and the new one free. It now drops the old entry and
  claims the new one immediately.
- **Account deletion removes previous-handle redirects.**
  `functions/user.js#deleteUserData` deleted the current `usernames/{name}` row
  but left every `previous_usernames/{old}` row pointing at the deleted uid.
  Those rows are now paged out through `deleteByField` and offloaded honestly if
  the direct-deletion budget is exhausted.
- Verification: lint 0, build 0 (302 chunks, 10,283.4 KiB JS), full suite
  **463/463 suites, 4,377 passed, 5 skipped**.
