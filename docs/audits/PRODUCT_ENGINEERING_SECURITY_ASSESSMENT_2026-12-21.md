# Arvdoul — Platform-Wide Product, Engineering, Architecture, Security, Performance, Financial-Integrity and Global-Scale Assessment

**Repository:** `/workspace/project/Arvdoul`  
**Commit inspected:** `5c8076b`  
**Assessment date:** 2026-12-21/22  
**Scope:** every route, screen family, service, Cloud Functions module, Supabase migration/Edge Function, Firestore/Storage rule, CI workflow, deploy path and money path reachable from the tree.

> **State note.** The working tree is dirty: it already contains a large in-progress hardening batch. Nothing in this assessment was committed. No production deploy, migration or data change was performed. The test numbers describe the working tree, not `HEAD` alone.

---

## 0. Verdict

**Arvdoul is an unusually ambitious, unusually well-guarded codebase — and it is not production-ready for a global public launch or for real-money operation.**

The engineering culture is real: deny-by-default Firestore rules, sharded counters, two-account emulator journeys, PII projection, financial ledgers with idempotency, 391 Jest suites, lint/build/audit gates, and a large body of "this claim must have a writer/reader" guard tests. That is far above a typical social-app prototype.

The blockers are in the gap between **what the repository describes** and **what the deployed product actually runs**:

1. **The production build is not given the environment variables the product needs.** The production workflow builds with only six Firebase variables. There is no `.env.production`. The bundle has no Supabase URL, no Stripe publishable key, no VAPID key, no App Check site key, no Algolia keys, no media-gateway URL and no TURN/SFU config. Supabase Edge routing is disabled, the media gateway resolves to Firebase Hosting's SPA fallback, payments cannot initialise, push cannot subscribe, App Check is inert and search falls back.
2. **There are two independent production deployment paths.** `firebase-hosting-merge.yml` deploys hosting on every push to `main` with no test/guard dependency. `ci.yml` also has a production deploy behind tests and an environment. A failing commit can ship through the first path.
3. **Rules and Storage rules are not guaranteed to deploy.** The rules step treats "does not have permission" as a warning; `storage:rules` is never invoked by the workflow. The app can ship with stale or absent security rules while CI is green.
4. **The Firestore index file declares 223 composites.** The no-billing quota is 200; the project is described as Spark. Even with billing, 223 indexes is a large write-amplification and cost surface.
5. **The money fallback can double-charge.** Financial callables are retried against Firebase when the Supabase Edge call throws 500/502/503/504, but not when it throws 501, other 5xx, a network error, an HTML fallback, a timeout or an unparseable response. If a debit committed before the ambiguous failure, the Firebase retry can debit again.
6. **Several product controls are client-only.** `enableComments`/`commentMode`, `enableGifts`, `allowReposts` and `enableShares` are checked by client services, but the relevant Firestore creates do not consult the parent post. A signed-in client can write straight to `comments`, `shares` or a repost-shaped `posts` document.
7. **The Supabase Edge/Postgres runtime has no runtime test layer.** CI reads the TypeScript source with static guards and then deploys seven Edge Functions with `--no-verify-jwt`. No `deno test`, no local invocation, no smoke test.
8. **The Supabase storage bucket/RLS file is not applied by the migration job.** `supabase/storage_rls.sql` exists, but `supabase db push` only applies `supabase/migrations/**`.

**Recommendation:** do not open public registration, creator payouts, ads, marketplace or paid gifts until P0-1 through P0-8 in §12 are closed and re-verified. A private alpha on Firebase-only features is defensible after P0-1/P0-2/P0-4.

### Scorecard (judgement, not a self-assigned quality certificate)

| Dimension | Grade | Why |
|---|---|---|
| Product breadth | A− | Auth → feed → Vibes → Sparks → chat/calls → live/Spaces → communities/events → creator economy → ads → marketplace → AI/audio/editors. |
| Architecture | B− | Clean service/UI boundaries, but a dual backend with two implementations of the same money/social operations, 245 function triggers and 62 services. |
| Security engineering | B | Rules are broad and deny-by-default; verified-session, viewer-scoped likes/saves, block filtering, PII split and server-authoritative fields are strong. Deployment/rules gaps and client-only controls keep it from A. |
| Privacy | B | PII boundary, privacy scopes, projection, consent, export/deletion and cache purge are real. Remaining: unencrypted local caches, broad CSP, ad surface, App Check inert. |
| Financial integrity | C+ | Ledger design, allocations, webhook verification, payout hold/release and refund reversal are serious. Ambiguous fallback and cross-backend mirroring are unacceptable for real money. |
| Reliability | C | Offline queues, retries, idempotency and sweeps are good. Deploy coupling, test-handle leaks, Edge runtime gaps and stale rules/docs pull this down. |
| Performance / scale | C | Bounded queries and batching are widespread, but 223 indexes, 31 listeners, shard fan-in, 245 cold-start functions and a large SPA bundle are real ceilings. |
| UX / accessibility | B+ | Design tokens, glass, reduced motion, focus-visible, ARIA guards and touch targets are consistent. i18n covers 2 screens; a few dead controls/links remain. |
| Testing | B− | 391 suites/3,866 passing is exceptional breadth, but much is static source-shape checking; Edge/Postgres, browser E2E, load and live-provider integration are thin. |
| Deployment / ops | D+ | Real CI gates exist, but the production path bypasses them, build env is incomplete, rules deploy is advisory, index count exceeds the plan. |
| Documentation / honesty | C− | The audit ledger is candid; README/readiness/status contain stale counts and claims. |

---

## 1. Evidence baseline

| Measurement | Value | Evidence |
|---|---:|---|
| Jest suites | **391 / 391 passed** | `npm test` (working tree, 2026-12-22) |
| Jest tests | **3,866 passed, 5 skipped, 3,871 total** | same run |
| Test wall time | ~44.7 s default; ~120 s `--runInBand` | test log |
| Jest exit behaviour | default exits 0 but force-exits a worker; `--runInBand` did not exit within 600 s | open-handle warning + observed run |
| ESLint | **0 errors, 0 warnings** | prior full run |
| TypeScript | **0 errors** | `npx --no-install tsc --noEmit` |
| Production build | **exit 0** | prior full run |
| `npm audit` | **0 vulnerabilities** | user-context baseline |
| Route path strings | **179** | `grep -o 'path="…"' src/routes/AppRoutes.jsx` |
| Screen JSX files | **158** | `find src/screens -name '*.jsx'` |
| Component JSX files | **102** | `find src/components -name '*.jsx'` |
| Client services | **62** | `find src/services -maxdepth 1 -name '*.js'` |
| Cloud Functions modules | **63** | `find functions -maxdepth 1 -name '*.js'` |
| Function export keys / trigger sites | **363 keys / 361 unique; ~245 trigger sites** | user-context inventory |
| Firestore rules | **210,252 bytes** | `wc -c firestore.rules` |
| Composite indexes | **223** | `jq '.indexes | length' firestore.indexes.json` |
| Supabase migrations | **13** | `supabase/migrations/*.sql` |
| Supabase tables | **22** | schema review |
| Supabase Edge Functions | **7** | `supabase/functions/*` |
| Supabase storage buckets | **21** | `supabase/storage_rls.sql` |
| Runtime dependencies | **59** direct | `package.json` |
| Dev dependencies | **33** direct | `package.json` |
| Largest JS chunk | **731 KB** (`ImageEditor`) | prior build report |
| Next chunks | 261 KB index, 219 KB `useAuthorStanding`, 212 KB chat | prior build report |
| Client `onSnapshot` sites | **31** across 16 files | `firebaseCostAnalyzer.analyze('.')` |
| Unbounded reads detected | **0** | same |
| Indexes vs no-billing limit | **223 > 200** | Google Cloud quota |

### 1.1 What the test count proves and does not prove

It proves a lot about source shape, service contracts, rules text, counter formulas and screen wiring. It does not prove that deployed rules/indexes match the repository, that Edge handlers execute against the real schema, that a production build initialises every provider, that two browsers complete a call/live/Stripe flow, or that money is safe when a callable fails ambiguously.

The default `npm test` prints:

> `A worker process has failed to exit gracefully and has been force exited... Active timers can also cause this.`

and `--runInBand` stayed alive after "Ran all test suites." Firestore gRPC listeners and timers remain active. That is a test-hygiene defect, not a product defect, but it hurts local debugging and CI reliability.

---

## 2. The vision, reconstructed

Arvdoul is not "a feed with likes". The tree describes a **privacy-first digital nation / creator economy**:

- **Identity and standing:** Firebase Auth identity, verified-email sessions, profile privacy scopes, passport, levels/XP, reputation, achievements, titles, royal/creator standing.
- **Social graph:** follows, friends, followers/following lists, blocks, mutes, restricts, privacy gates, private-account follow requests, mutual-friend counts.
- **Content:** text/image/video/audio posts, polls, questions, links, events, scheduled posts, drafts, reposts, saves, reactions, comments/replies, Vibes, highlights, Sparks, live, audio Spaces.
- **Conversation:** direct/group messaging, channels, group joins/approvals, calls, live-room signalling, typing/presence, read receipts, offline queues.
- **Creator economy:** coins, coin packages, subscriptions, gifts/tips, paid Sparks (PPV), marketplace, boosts, creator earnings, cash payouts, tax/verification, revenue reporting.
- **Advertising:** ad accounts, campaigns, creatives, review, prepaid balance, delivery billing, disputes/refunds, AdSense/AdMob mediation, house ads.
- **Civic / nation layer:** communities, events/tickets, polls, questions, challenges, predictions, citizenship, civic standing, rewards, rankings.
- **Tools:** AI Studio, audio editor, video editor, image editor, thumbnail designer, QR scanner, sound library, collections, offline/PWA.
- **Trust and safety:** reports, auto-hide thresholds, moderation queues, admin callables, audit logs, support tickets, device sessions, data export/deletion, legal pages, consent.
- **Operations:** Cloud Functions, Supabase Edge/Postgres, Firebase Hosting, Stripe, Algolia, Prometheus/Grafana, k6 load test, CI guards.

The vision is coherent. The problem is not ambition; it is **surface area versus verification depth**. There are 158 screens and 62 services for a team-sized product, and the dual backend doubles the number of places a contract can drift.

---

## 3. Actual architecture (runtime, not the aspirational diagram)

```
Browser (React 18 + Vite SPA)
  ├─ Firebase Auth (email/password, Google, Apple, phone, MFA/TOTP)
  ├─ Firestore (profiles, posts, comments, Vibes, Sparks metadata, graph,
  │              conversations, notifications, counters, admin/moderation)
  ├─ Firebase RTDB (typing/presence; some live-room fallback)
  ├─ Firebase Storage (legacy/alternate media paths)
  ├─ Supabase Storage (primary hybrid media: public + private buckets)
  ├─ Supabase Edge Functions (7):
  │    media-gateway, media-lifecycle, outbox-worker, notify-gateway,
  │    social-gateway, commerce-gateway, community-events-gateway
  ├─ Firebase Cloud Functions (63 modules, ~245 trigger sites):
  │    feed, messaging, monetization, creators, ads, moderation, admin,
  │    stories, video, live, calls, search, notifications, XP/levels, etc.
  ├─ Stripe (PaymentIntents, subscriptions, transfers/payouts, webhooks)
  ├─ Algolia (optional search index; Firestore fallback)
  ├─ Gemini / AI provider (via callable or gateway; no client key)
  └─ AdSense/AdMob (optional; consent-gated)

Hosting:
  Firebase Hosting (SPA rewrite ** → /index.html, no /api proxy)
  Express server.ts + /api/media + WebSocket (local/dev/self-host only;
  not part of the Firebase Hosting production path)
```

### 3.1 Source-of-truth map

| Domain | Authoritative source | Mirrors / caches | Main risk |
|---|---|---|---|
| Identity | Firebase Auth | Firestore `users/{uid}` | verified-session bypass if a callable reads `context.auth.uid` directly; guards exist |
| Social graph | Firestore `follows`, `blocks`, `mutes`, `restricts`, `friend_pairs` | viewer-scoped warm snapshots | warm cache must remain display-only; access decisions must use `getRelationship` |
| Posts / engagement | Firestore `posts`, `comments`, `shares` | sharded `counter_shards`; `stats.*` mirror | raw `stats.*` / `likeCount` reads fabricate zeros; guards exist |
| Vibes | Firestore `stories` | Supabase `stories` bucket; archive | private bucket + signed URLs; media path and expiry |
| Sparks | Firestore `posts` (Sparks shape) + legacy `videos` | sharded counters; purchases | legacy `videos` is server-write-only; paid metadata must be gated |
| Messaging | Firestore `conversations/{id}/messages` | sharded unread counters; notification queue | no E2EE; block gate must precede cache; dedupe idempotency |
| Calls | Firestore `calls/{id}` signalling + WebRTC | call log message | client must not create/overwrite call docs; TURN must be real |
| Live / Spaces | Firestore `live_rooms/*` transport (default) or WS opt-in | RTDB presence fallback | unauthenticated WS = impersonation; room joinability |
| Coin ledger | Supabase Postgres ledger + allocations | Firestore `users.coins`, `coin_allocations`, totals | cross-store mirror drift; ambiguous retry |
| Payments | Stripe | Supabase `payment_orders`, ledger, revenue entries | webhook replay/refund/chargeback |
| Ads | Supabase ad accounts/campaigns/deliveries/ledger | Firestore ad cache/feed | prepaid balance vs spend; IDOR on funding lookup |
| Subscriptions | Stripe + `subscriptions/{uid}` | Firestore `users` premium mirror | mirror expiry/grace; client cannot mint |
| Creator payouts | Supabase `creator_balances` / `creator_payouts` | Firestore legacy payout queue | hold/release atomicity; admin gate |
| Search | Firestore tokens (`searchTokens`, `usernameLower`, `displayNameLower`) | Algolia index (optional) | legacy accounts missing fields; bounded directory sweep |
| Media | Supabase Storage + Edge Gateway | Firestore `media_assets`, local cache | bucket provisioning/RLS; HTML fallback; public/private bucket choice |
| Notifications | Firestore inbox + sharded unread | Supabase dispatch queue, push | deep link must exist; DND/consent; push keys |
| AI | Server callable / gateway | none | relative `/api/ai` only works with Express, not static Hosting |
| Analytics | Client metrics/RUM; Firestore counters | Prometheus scrape | consent gate; no fabricated totals |

### 3.2 The dual-backend reality

The tree supports **both** Firebase callables and Supabase Edge functions for the same operation names. `callableService.js` maps a set of names (`FINANCIAL_FUNCTIONS`, social/community/notify names) to Edge routes and falls back to Firebase. That creates three risks:

1. **Double execution** when the Edge call is ambiguous and the Firebase retry succeeds (N1052).
2. **Semantic divergence:** the Supabase gift path checks post `status`; the Firebase gift path does not (N1059). The Supabase path has the allocation ledger; Firebase has the older transaction.
3. **Deployment divergence:** Edge functions deploy from a separate workflow with `--no-verify-jwt` and no runtime tests; Firebase functions deploy from another job, possibly at a different commit.

A migration like this can work only with an operation registry, shared idempotency keys and a single release train. The repository has none of those as a hard invariant.

---

## 4. Production deployment: the most important finding

### 4.1 What CI actually builds

`ci.yml` passes exactly six variables to `npm run build`:

```
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_STORAGE_BUCKET
VITE_FIREBASE_MESSAGING_SENDER_ID
VITE_FIREBASE_APP_ID
```

`firebase-hosting-merge.yml` passes **none**:

```yaml
- name: Build project
  run: npm run build
```

`firebase-hosting-pull-request.yml` also passes none. There is no committed `.env.production`; `ls .env*` shows only `.env.example`. `.env.example` documents dozens of client keys, but documentation is not build configuration. `firebase-applet-config.json` supplies only the public Firebase web config.

### 4.2 Consequence matrix for a production build without those variables

| Capability | Code path | Production result |
|---|---|---|
| Supabase Edge routing | `isSupabaseEdgeRoutingEnabled()` requires `VITE_SUPABASE_URL` | disabled → every callable uses Firebase Functions |
| Media upload/download | `getConfiguredSupabaseUrl()` / `getMediaApiBaseUrl()` | same-origin `/api/media/*` → Hosting rewrite → `index.html` → `storage/backend-unconfigured` |
| Stripe card / Apple Pay / Google Pay | `PaymentModal` / `monetizationService` read `VITE_STRIPE_PUBLISHABLE_KEY` | payment UI cannot initialise; purchases fail |
| Web push | `notificationsService` reads `VITE_FIREBASE_VAPID_KEY` | `getToken` cannot subscribe; push unavailable |
| App Check | `firebase.js` initialises only with `VITE_FIREBASE_APPCHECK_SITE_KEY` | no attestation; bot/abuse control inert |
| Algolia search | `searchService` reads `VITE_ALGOLIA_APP_ID` | Firestore fallback |
| GIF search | `GIFPicker` reads `VITE_GIPHY_API_KEY` | picker unavailable |
| AdSense / AdMob | ad loaders read `VITE_ADSENSE_*` / `VITE_ADMOB_*` | house/fallback only or unavailable |
| TURN / SFU | `callService` reads the server-minted `iceServers`; `VITE_SFU_ENDPOINT` is optional | no relay for restrictive NATs until coturn/SFU is provisioned (N1110); calls are off by default |
| AI Gateway | `aiStudioService` reads `VITE_AI_GATEWAY_URL` | callable path only; relative Express path is not served by Hosting |
| Supabase media base | `VITE_MEDIA_API_BASE_URL` | no external gateway; same-origin HTML fallback |

If the operator manually builds locally with a populated `.env`, the deployed artifact differs from the CI artifact. That is worse: the tested artifact is not the shipped artifact.

### 4.3 The Spark-plan conflict

The repository is described as Firebase **Spark** (no billing). That makes several current designs impossible:

- **245 Cloud Functions trigger sites** cannot be deployed on Spark. Cloud Functions requires Blaze for outbound network/Cloud Build.
- **223 composite indexes** exceed the 200-index no-billing quota. The index deploy will fail on Spark.
- If the escape hatch is Supabase Edge, the production build must set `VITE_SUPABASE_URL`; today it does not.
- If the escape hatch is Firebase callables, the project must be on Blaze and the index count must be under quota.

The product currently reads as "Supabase architecture in development, Firebase fallback in production, Spark plan in the billing console." Those three cannot all be true at once.

---

## 5. Feature coverage register

Status: **Real** = UI + service + persisted data + backend enforcement with tests; **Partial** = works but a known gap; **Guarded** = real plus invariant test; **Thin** = mostly UI/static tests; **Risk** = feature exists but a blocker is documented in §9.

| # | Area | Representative routes / entry points | Backing code | Status | What needs attention |
|---:|---|---|---|---|---|
| 1 | Auth | `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/otp-verification`, `/email-verification`, `/change-password` | `authService`, `AuthContext`, `functions/auth.js` | Real / Guarded | MFA UI per AGENTS; App Check inert; unverified sessions correctly blocked |
| 2 | Onboarding / profile setup | `/intro`, `/onboarding`, `/setup-profile`, `/signup/step1`, `/signup/step2` | `AuthContext`, `userService`, profile contracts | Real | verification → profile creation deliberate; no recovery if `pending_profile_creation` is lost |
| 3 | Feed / For You / Following | `/`, `/home`, `/posts`, `/discover`, `/explore`, `/trending` | `feedService`, `functions/feed.js`, ranking | Guarded / Risk | shard fan-in (10 shards/field) is a read ceiling; global discovery added |
| 4 | Post composer | `/create`, `/create-post`, `/create_post`, `/edit/:postId` | `CreatePost.jsx` + sections + `postPublishPipeline` | Real / Partial | post controls not server-enforced (N1058–N1060); scheduled posts only one publisher |
| 5 | Comments / replies / reactions | post drawer, `/post/:postId` | `commentService`, `functions/comments.js`, rules | Guarded / Risk | `enableComments`/`commentMode` client-only; sharded reactions; moderation `pending` |
| 6 | Likes / saves / shares / reposts | post card, video card, detail | `firestoreService`, `CountersManager`, rules | Guarded | viewer-scoped truth correct; repost/share rules do not check creator flags (N1060) |
| 7 | Vibes / stories / highlights / archive | `/vibes`, `/stories`, `/story/:storyId`, `/highlight/:highlightId`, `/create-story` | `storyService`, `vibeDraftService`, `functions/stories.js` | Real / Guarded | private bucket + signed URLs; expiry/visibility/block gates; server-owned archive |
| 8 | Sparks / video / reels | `/sparks`, `/sparks/:videoId`, `/sparks?view=reels`, `/videos`, `/video/:videoId`, legacy `/reels` | `videoService`, `useSparksFeed`, `VideoCard`, `functions/video.js` | Real / Guarded | paid metadata gated; legacy `videos` server-write-only; cursor fixed |
| 9 | Video engagement | action rail, bottom sheet, analytics | `videoService` | Real | viewer-scoped saves/likes; shared flags forbidden |
| 10 | Messaging: DM/group/channels | `/messages`, `/messages/:id`, `/chat/:id`, `/inbox`, `/dm`, `/message` | `messagesService`, `ChatScreen`, `MessagingScreen` | Real / Guarded | block gate covers thread + cache; unread watermark; shared caps |
| 11 | Group policy / joins / invites | `/join-group`, group info/settings | `messagesService`, `functions/messaging.js` | Real / Guarded | approval real; admins/mods notified; 250 cap |
| 12 | Calls | `/call/:conversationId` | `callService`, `functions/calls.js`, `CallScreen` | Real / Partial | call doc server-authoritative; static TURN; fallback can hit signalling |
| 13 | Live / Spaces | `/live`, `/spaces`, `/audio-spaces` | `liveService`, `spacesService`, `realtimeRoomClient` | Real / Threat-model gap | Firestore signalling safer than old dead WS; joinability rules; no media server claim |
| 14 | Communities / channels | `/community`, `/community/:id`, `/community/:id/settings`, `/community/create` | `communityService`, `CommunityChannels`, `functions/communities.js` | Real / Guarded | mute honored server-side; announcements deep-link; secret-community rules |
| 15 | Events / tickets / RSVP | `/event`, `/event/:id`, `/event/:id/edit`, `/event/create` | `eventService`, `functions/events.js` | Real | counters server-maintained; hidden-author roster; ticket refunds |
| 16 | Coins / wallet / store | `/coins`, `/wallet`, `/store`, `/shop`, `/subscription`, `/creator-payout`, `/payouts` | `walletService`, `monetizationService`, `creatorService`, Supabase commerce | Real / Risk | money fallback (N1052), Stripe key missing (N1053), cross-store mirrors (N970) |
| 17 | Gifts / tips / PPV / marketplace | `/gift/:userId`, gift sheets, `/marketplace`, `/saved` | `monetizationService`, `creatorFinance`, `commerceHandlers`, `marketplaceService` | Real / Risk | gift policy exists; post giftable state missing (N1059); derived price |
| 18 | Subscriptions / earnings / payouts | `/subscription`, `/creator/dashboard`, `/creator/onboarding`, `/creator-payouts` | `creatorService`, Stripe, Supabase | Real / Partial | hold/release; N970 legacy→SQL; N1010 provider payload |
| 19 | Ads / AdSense / AdMob | `/ads`, `/ads/campaigns`, `/ads/create`, `/ads/billing`, `/ads/analytics`, `/ads/review` | `advertisingService`, `adMobService`, `adsense*`, Supabase RPCs | Real / Partial | billing/disputes strong; production ad keys missing; N1065 |
| 20 | Creator / post analytics | `/creator/dashboard`, `/post/:postId/analytics`, `/video-analytics`, `/analytics` | `postAnalyticsService`, `analyticsService` | Real | views via sharded counter; no fabricated zeros |
| 21 | Profile / passport / standing | `/profile`, `/profile/:id`, `/profile/:id/about`, `/passport`, `/passport/:id`, `/profile/preview` | `userService`, `profileCapabilityEngine`, `profileReadModel`, `passportService` | Real / Guarded | PII split; fail-closed projection; `activeTitle` object handling |
| 22 | Levels / XP / achievements / titles / rankings | `/levels`, `/progress`, `/achievements`, `/titles`, `/rankings`, `/reputation`, `/badges`, `/perks` | `levelSystemService`, `levelConfig.cjs`, `rankingService` | Real / Guarded | XP triggers guarded; real aggregates; some level gates inert by config |
| 23 | Notifications / push | `/notifications`, `/requests` | `notificationsService`, `notificationWriter`, `pushQueue`, `sw.js` | Real / Partial | inbox paging/deep links; production VAPID missing; aggregation works |
| 24 | Search / discovery / suggestions | `/search`, `/explore`, `/network`, `/connections`, `/followers`, `/following`, `/friends` | `searchService`, `socialGraphService` | Real / Guarded | indexed tokens + bounded sweep; Algolia optional; production keys missing |
| 25 | Media / uploads | composer, avatar, voice notes, chat media, exports | `storageService`, `supabaseMediaClient`, `mediaAuth.mjs`, `media-gateway` | Risk | env/provisioning gaps (N1053/N1057); HTML fallback honest but breaks uploads |
| 26 | AI Studio | `/ai`, `/ai-studio` | `aiStudioService`, `functions/ai.js` | Real / Partial | callable is deployed-safe; relative `/api/ai` only Express; budget/rate limit |
| 27 | Audio Studio / music / sounds | `/audio-editor`, `/audio-library`, `/music`, `/sounds`, `/voice` | `audioEditorService`, Web Audio graph, `soundService` | Real | real transport/meters/export; no demo seed; `idb://` projects |
| 28 | Editors / thumbnails / QR | `/editor`, `/video-editor`, `/thumbnail-designer`, QR flows | `ImageEditor`, `VideoEditor`, `ThumbnailDesigner`, `jsQR` | Real | real blob/canvas exports; blob previews session-scoped by design |
| 29 | Collections / saved | `/collections`, `/saved` | `collectionsService` | Real / Guarded | contents listed/removable; not a dead folder link |
| 30 | Settings / privacy / blocked / data usage | `/settings`, `/settings/blocked`, `/settings/data-usage`, `/privacy` | `settingsService`, `SettingsScreen`, `consentService` | Real / Guarded | settings read once per sign-in; profile privacy on profile; consent persisted |
| 31 | Account lifecycle | delete/export/device sessions | `userService.deleteAccount`, `deleteUserData`, `exportUserData`, `deviceSessionSecurity` | Real / Guarded | server-owned device sessions; media deletion queue; auth deletion default |
| 32 | Admin / moderation / support / audit | `/admin/*`, `/admin/access`, `/admin/moderation`, `/admin/economy`, `/admin/tickets`, `/admin/flags`, `/admin/health` | `adminService`, `functions/admin.js`, `moderation.js`, `writeAudit` | Real / Guarded | `assertAdmin` + audit; support server-only; reversible auto-hide |
| 33 | Legal / support / public pages | `/about`, `/terms`, `/privacy`, `/cookies`, `/help`, `/contact`, `/roadmap`, `/conflicts`, `/sync-conflicts` | public screens, legal docs | Real | consent + legal copy; not jurisdiction-specific counsel |
| 34 | Offline / PWA / sync | service worker, offline queue, `/offline` | `OfflineQueue`, `syncEngine`, `sw.js` | Real / Partial | owner-scoped queues/purge; user-driven SW update; dead manifest shortcut (N1069) |
| 35 | Observability / ops | health, `/metrics`, RUM, alerts | `metricsService`, `rumService`, `functions/observability.js`, `ops/` | Partial | Prometheus/alerts; no Sentry/Firebase Performance; load only health |
| 36 | CI/CD / release | `.github/workflows/*` | CI, guards, deploys | Risk | two production paths, missing env, advisory rules deploy, index conflict (N1053–N1057) |

---

## 6. Security and privacy assessment

### 6.1 What is genuinely strong

- **Deny-by-default Firestore rules** with explicit collection blocks. `isSignedIn()` is tied to a verified session (`email_verified`, phone, or custom provider), so an unverified email signup cannot write a profile or upload before verification.
- **Viewer-scoped engagement truth.** Likes/saves/reactions live in the viewer's documents; shared posts/videos carry aggregate counters only.
- **Block/mute is a first-class safety model.** Client surfaces union outgoing + reverse blocks; mutes are honored by the feed; server content reads filter both directions; a direct thread is blocked on both fresh and cached paths.
- **PII boundary.** Descriptive profile fields live in `users/{uid}/profile_info/details`; creator fields in `.../creator`; public `users/{uid}` is separately readable.
- **Server-authoritative fields.** Coins, XP, level, premium mirror, verification, role, follower/post counters, boosts and aggregates are denied to clients by rules.
- **Counter forgery bounds.** Counter shards, story shards, daily-upload counters and message-dedupe keys are bounded to relative deltas and owner/actor shapes.
- **Financial server controls.** Stripe webhook signature verification, idempotency keys, allocation-backed economics, payout hold/release, refund/chargeback reversal, ad-deposit clawback and atomic delivery billing exist.
- **Admin surface.** Admin mutations go through callables with `assertAdmin`, rate limits and `writeAudit`; `admins/{uid}` is not client-readable; support tickets are server-only.
- **Secret hygiene.** `.env.example` is tracked; no real `.env*` is present. `secretScanGuard` scans live keys/PEM/tracked env. `npm audit` is clean. `firebase-applet-config.json` contains only the public Firebase web config.
- **Storage.** Path ownership is provable from `{namespace}/{uid}/...`; deletes are separate owner-only gates; MIME/size caps are enforced; message media is participant-scoped.
- **CSP baseline.** `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, explicit script hosts.

### 6.2 What is not strong enough yet

| Issue | Evidence | Impact |
|---|---|---|
| CSP `unsafe-inline` | `index.html`/`firebase.json` now use `default-src 'self'` and explicit origins, but `script-src`/`style-src` still allow `'unsafe-inline'` (no nonce/hash pipeline) | Inline-script injection is still possible; the exfiltration boundary is narrower but not complete |
| App Check inert in production | `firebase.js` requires `VITE_FIREBASE_APPCHECK_SITE_KEY`; CI does not pass it; enforcement opt-in | advertised bot/abuse control is not active |
| Client-only content controls | comments, gifts, reposts, shares (N1058–N1060) | creator choices bypassed; safety/product integrity issue |
| Edge functions untested at runtime | `supabase/functions/*`; CI only static JS guards | auth/SQL/RPC can break on deploy without a failing test |
| Storage provisioning not in migrations | `supabase/storage_rls.sql` outside `supabase/migrations` | missing buckets/policies; wrong visibility |
| Rules deploy can be skipped | `firebase-hosting-merge.yml:65-82` | production can run stale/absent rules while CI is green |
| Unencrypted device caches | `localContentCache` stores posts/feeds/profiles in `localStorage` | shared/stolen-device risk; purges on sign-out but plaintext at rest |
| TURN relay not provisioned | coturn/SFU credentials are minted server-side (`TURN_STATIC_AUTH_SECRET`), but no relay is live | calls are disabled by default; enabling them without a relay fails on NAT |
| Ad funding metadata IDOR | existing ledger entry returned by `stripePaymentIntentId` without owner check | leaks coin/balance metadata for another payment intent |
| No browser E2E security test | strong emulator rules tests, no Playwright/Cypress adversarial suite | a UI-only control can regress without a denial test |

### 6.3 Threat-model caveats

- **No E2EE.** The code correctly does not render an E2EE claim; messaging is server-readable. State that in the privacy policy and threat model.
- **Client-writable counter shards remain the largest residual integrity risk.** Rules bound the delta, not the identity. A malicious user can inflate a shard within the ±100 bound if they can guess the id. Moving counters server-side is the real fix.
- **Private media is only as private as the signed URL.** Public buckets (`posts`, `videos`, `thumbnails`, `avatars`, etc.) are world-readable. A private post whose media was uploaded to a public bucket is not private. `media-gateway` chooses visibility buckets; legacy/public paths need an audit.
- **Admin compromise is game over.** Admin callables are powerful and audited, but there is no second-person approval for high-risk economy actions.

---

## 7. Financial-integrity assessment

### 7.1 Money paths

| Path | Writer | Idempotency | Reconciliation | Verdict |
|---|---|---|---|---|
| Coin purchase (Stripe) | `handlePurchaseCoins` / `purchaseCoins` | Stripe event/PaymentIntent; package + amount validation | ledger, payment orders, revenue entries | Strong, but production key missing (N1053) and fallback risk (N1052) |
| Subscription | Stripe invoice → mirror + grant | invoice key; server-derived first-month key | users premium mirror; refund/chargeback reversal | Strong after N1032/N1043/N1044; verify provider payload (N1010) |
| Gift / tip | `sendGift`, `sendMessageGift`, `sendLiveGift`, `sendLiveTip`, Edge commerce | ledger key + owner scope; shared gift policy | revenue + creator earnings + mirror | Strong policy; Firebase post-state gate missing (N1059) |
| Paid Spark | `purchaseVideoAccess` / `payPerView` | purchase row; access gate | video purchases; paywall metadata gated | Strong metadata gate |
| Marketplace | `purchaseMarketplaceItem` | purchase record; seller aggregates | marketplace orders; balance invalidation | Price derived; aggregates server-owned |
| Boost | `boostPost` | `boost_effects/{key}` marker | boosted_posts + posts.boostData | Strong after N1030 |
| Ad deposit | `fundAdAccount` | PaymentIntent unique | ad ledger + revenue | Strong billing; metadata IDOR (N1065) |
| Ad delivery | atomic delivery RPC | delivery event/viewer/day key | balance + spend + revenue in one RPC | Strong after N976/N1037/N1047 |
| Ad dispute/refund | atomic dispute RPC | claim/refund ledger | balance, total spend, revenue reversal | Strong after N1029/N1033/N1034 |
| Creator payout | `requestCreatorPayout` / admin handlers | payout row / availableMinor hold | creator payouts/balances; admin approve/reject | Strong, but N970 and no second approver |
| Coin→cash withdrawal | retired | n/a | legacy `withdrawal_requests` only | Correctly retired |

### 7.2 What can still go wrong

1. **Ambiguous Edge failure → Firebase retry double debit/credit (N1052).** Highest-severity financial defect. A shared idempotency key honored by both backends, or no fallback after the Edge attempt begins, is required.
2. **Cross-store mirror drift (N970).** SQL is authoritative; Firestore balances/allocations are mirrors. A crash between SQL commit and mirror write leaves spendable Firestore coins. Reconciliation alerts but does not repair.
3. **No user-visible ledger integrity statement.** Users see balances/receipts, not the immutable ledger reference or payout hold status.
4. **Refund/chargeback edge cases.** Many fixed (N1032–N1035, N1043–N1044); remaining risk is provider-version shape (N1010) and duplicate consumers.
5. **Payout approval is admin-only, not dual-control.** A single compromised admin can approve a payout.
6. **Ads prepaid vs postpay semantics.** Keep the guard that prevents spend increments from a client watch duration.
7. **Marketplace dual-currency display.** `priceUsd` must derive from `priceCoins`.
8. **Gifts on unpublished/deleted content.** Supabase checks `status = 'published'`; Firebase does not (N1059).

### 7.3 Launch gate for money

Do not enable real-money checkout until:

- N1052 is closed with a shared idempotency contract and fault-injection tests.
- N1053 is closed: the exact production artifact is built with validated Stripe/Supabase/env values.
- N1059/N1060 are closed: server-side post state/permission gates.
- N970 has a defined reconciliation/repair runbook.
- Stripe webhook endpoint/signing secret/API version are verified in the production project (N1010).
- Daily ledger reconciliation is human-reviewed; high-value payouts need a second approver.
- Refund/chargeback/negative-balance behavior is exercised in staging with test clocks or test charges.

---

## 8. Performance, cost and global-scale assessment

### 8.1 Hard ceilings

| Ceiling | Current state | Why it matters |
|---|---|---|
| Firestore composite indexes | 223 | 200 limit on no-billing; write amplification and deploy cost even with billing |
| Firestore reads/day on Spark | 50k | one feed page + shard overlays can consume thousands |
| Firestore writes/day on Spark | 20k | chat/notifications/counters exceed this quickly |
| Cloud Functions | ~245 trigger sites | Spark cannot deploy; Blaze cold starts and concurrency need tuning |
| Client listeners | 31 sites | each mount can create persistent reads |
| Feed shard fan-in | 10 shards × multiple fields/post | cold feed can issue many point reads; N998 partly fixed |
| Inbox snapshot | per-conversation unread query | N999 unresolved |
| SPA bundle | 731 KB largest chunk; 59 runtime deps | mobile first load/parse cost |
| Static Hosting | no `/api` proxy | relative API/media/AI paths return `index.html` |
| Load testing | health/systemMetrics only | no realistic feed/chat/money load |
| Backups / PITR | not verified in tree | global platform needs tested restore |

### 8.2 What is well done

- Bounded pagination is the default; the cost analyzer reports zero unbounded reads.
- Viewer engagement state is cached (30 s), deduped and patched optimistically.
- Feed/profile/community/event warm caches are uid-scoped and compacted; graph mutations invalidate.
- Counters are sharded and batched; reads use `getAll` chunks.
- Scheduled aggregators use cursors, reset on a short page, and isolate per-document failures.
- Media is on Supabase Storage/CDN, not Firestore base64.
- Images are compressed; `LazyImage`; intersection observer; virtualized lists in places.
- Service worker caches the shell; hashed assets immutable; `sw.js` no-cache.

### 8.3 What breaks first at global scale

1. **Index quota/deploy** — already over the no-billing limit.
2. **Feed cold-start reads** — shard overlays + author standing + viewer state + boosts + ads.
3. **Chat fan-out** — group messages + unread counters + notifications + push.
4. **Cloud Functions cold starts** — 245 functions, many Gen1.
5. **Storage egress** — video dominates cost; free-tier bandwidth limits.
6. **Search** — Firestore token search is small-scale; Algolia optional/not configured.
7. **Moderation** — auto-hide at 3 reports is a start; human queues/appeals need capacity.
8. **Operational visibility** — no evidence of production alert routing/on-call/SLO ownership.

---

## 9. New defect register (N1052–N1073)

All IDs are new and unique. Existing open findings are carried forward in §10. No code fix was made in this assessment pass.

| ID | Area | Severity | Status | Defect | Evidence | Impact | Recommended fix / verification |
|---|---|---|---|---|---|---|---|
| **N1052** | Financial / callable routing | **Critical** | Open | Edge→Firebase fallback can double-execute a money operation on an ambiguous failure | `src/services/callableService.js:520-543`; `FINANCIAL_FUNCTIONS`; fallback excludes 501/other 5xx/network/HTML/timeout | double debit/credit, duplicate gift/purchase/boost, wrong balance | make money routes non-fallback after the Edge attempt starts; share one idempotency key across both backends; add `financialFallbackGuard.test` with "commit then 500" and "commit then timeout" |
| **N1053** | Build / deployment | **Critical** | Open | Production build lacks required client env vars | `ci.yml:130-178` passes 6 Firebase vars; `firebase-hosting-merge.yml:29-30` passes none; no `.env.production` | Supabase routing disabled, media uploads hit SPA HTML, Stripe/push/App Check/Algolia/Giphy/ads unavailable; tested artifact ≠ shipped artifact | add `scripts/validate-build-env.mjs`; pass all prod secrets in one reusable build job; upload `dist` once and deploy the same artifact; add `buildEnvContract.test` |
| **N1054** | Release governance | **High** | Open | Two independent production hosting deploys; one bypasses tests/guards/approval | `firebase-hosting-merge.yml` on `push: main` with no `needs`/environment; `ci.yml:149-186` also deploys production | a failing commit can reach production through the ungated workflow | delete `firebase-hosting-merge.yml` or make it a reusable workflow requiring CI + environment approval; one release train for hosting/functions/rules/indexes/Supabase |
| **N1055** | Rules / deployment | **High** | Open | Rules deploy may silently skip on permission error; Storage rules never deployed | `firebase-hosting-merge.yml:51-82`: permission → warning + `return 0`; `storage:rules` absent | production can run stale/absent rules while CI is green | grant Firebase Rules Admin; fail closed; deploy `storage:rules`; add `deployRulesGate.test` and post-deploy rules smoke |
| **N1056** | Firestore / billing | **High** | Open | 223 composite indexes exceed the 200 no-billing quota; no index-budget guard | `firestore.indexes.json` 223; project described as Spark | index deploy fails on Spark; with billing, high write amplification/cost | prune unused composites; add `indexBudgetGuard.test`; if billing is intended, make it explicit and cap/prune |
| **N1057** | Supabase / storage | **High** | Open | Bucket + storage RLS provisioning is outside migrations and CI | `supabase/storage_rls.sql` exists; `supabase-deploy.yml` runs `supabase db push`, which applies `supabase/migrations/**` only | fresh env: missing buckets/policies; wrong visibility; uploads fail | move buckets/policies into a migration or a dedicated apply step; add `supabaseStorageProvisioning.test` and post-deploy health |
| **N1058** | Comments / rules | **High** | Open | `enableComments` / `commentMode` are only enforced client-side; comment create rule does not check parent post | `commentService.js:197-224`; `firestore.rules` comments create | signed-in client can comment on a post whose creator disabled comments | add a `firestore.get(posts/$(postId))` check to the create rule or route creates through a callable; add emulator direct-write denial |
| **N1059** | Gifts / post state | **High** | Open | Firebase `sendGift` checks self/block/policy but not `enableGifts`, existence, `published`, or deleted state; Supabase checks status but not `enableGifts` | `functions/monetization.js:423-490`; `stripeAndMonetization.ts` gift handler | user can pay to gift a deleted/scheduled/private post or a gifts-disabled post; backend semantics differ | shared `assertPostGiftable(postId, recipientUid)` for both paths; fail before ledger move; both-backend tests |
| **N1060** | Reposts / shares / rules | **High** | Open | `allowReposts` / `enableShares` are client-only; `posts` create (repost shape) and `shares` create do not verify parent flags | `firestoreService.js:2061`; `firestore.rules` shares/post creates | creator cannot prevent reposts/shares; modified client writes directly | enforce in rules (cross-doc get) or move to callable; add direct-write emulator tests |
| **N1061** | Supabase Edge / testing | **High** | Open | Seven Edge Functions deploy with no runtime tests; CI only checks source text | `supabase/functions/*`; `supabase-deploy.yml` deploys `--no-verify-jwt`; no `deno test`/smoke | auth/SQL/RPC regressions ship silently | add Deno tests + local integration + post-deploy smoke; keep `--no-verify-jwt` only with explicit internal auth tests |
| **N1062** | Server runtime / packaging | **High** | Open | `npm start` runs `node server.ts`; `firebase-admin` is a devDependency; `engines` allows Node 22.0 which cannot run TS | `package.json:5-10`; `server.ts`; `firebase-admin` devDep | production `--omit=dev` or Node 22.0–22.5 cannot start the server; media/AI/WS unavailable | remove `server.ts` from production or move `firebase-admin` to deps, use TS loader/type stripping, pin Node ≥22.18; add startup test |
| **N1063** | App Check | **Medium** | Open | App Check is inert unless a site key is built in; enforcement opt-in | `src/firebase/firebase.js:89-95`; `functions/callableOptions.js`; no site key in CI | advertised bot/abuse protection not active in production | ship site key, initialise App Check, set `ENFORCE_APP_CHECK=true` on money/admin callables, monitor; add `appCheckWiring.test` |
| **N1064** | Reliability / lazy chunks | **Medium** | Open | Several optional/large panels use bare `React.lazy`, not `lazyWithRetry` | `HomeScreen.jsx:31-32`; `CreatePost.jsx:114-118`; similar panels | stale tab after deploy can crash when opening comments/editor | replace with `lazyWithRetry`; wrap optional overlays in `OptionalChunkBoundary`; guard bare `lazy(() => import(` |
| **N1065** | Ads / IDOR | **Medium** | Open | Existing ad-funding ledger entry returned by `stripePaymentIntentId` without caller ownership check | `stripeAndMonetization.ts` `handleFundAdAccount` existing-entry lookup | leaks coin amount/balance metadata for another payment intent | add `advertiser_uid = uid` to lookup; return not-found on mismatch; two-account IDOR test |
| **N1066** | Calls / TURN | **Medium** | Fixed | Static TURN username/credential exposed as public Vite vars | `callService.js`; `.env.example` | anyone could use the relay; no per-user rotation | short-lived TURN credentials are minted server-side; `TURN_STATIC_AUTH_SECRET` is the only secret; calls stay off until a relay is live (`N1110`) |
| **N1067** | Test infrastructure | **Medium** | Open | Jest workers leak Firestore gRPC listeners/timers; default force-exits, `--runInBand` does not exit | `npm test` warning; `--runInBand` alive after 600 s; detect-open-handles shows Firestore Listen streams | flaky CI, slow local runs, hidden async races | make tests hermetic, close listeners in `afterAll`, prune module timers; add detect-open-handles job or forceExit only as last resort |
| **N1068** | Documentation / honesty | **Medium** | Open | Readiness/status/README counts and claims are stale or contradictory | `README.md` 3500/347; `ENGINEERING_READINESS.md` 17 suites/3522/103 indexes; `ARVDOUL_STATUS.md` 135 indexes and 386/3756; actual 391/3866 and 223 | operators/reviewers cannot trust readiness claims | generate counts/index count in CI and fail docs on drift; date-stamp each number |
| **N1069** | PWA / navigation | **Low** | Open | Manifest shortcut points to `/creator-dashboard`, not a route | `public/manifest.json`; actual `/creator/dashboard` at `AppRoutes.jsx:1299` | PWA shortcut opens 404/splash | change to `/creator/dashboard`; add manifest shortcut route guard |
| **N1070** | CSP / privacy | **Low** | Partial | CSP is a broad compatibility allowlist | `index.html`/`firebase.json`: `default-src 'self'`, explicit origins; `unsafe-inline` remains | weaker XSS boundary than nonce/hash; broad third-party load | add nonces/hashes and remove `unsafe-inline`; `cspHardeningGuard` pins the explicit-origin half |
| **N1071** | Bundle / performance | **Low** | Open | 731 KB largest chunk, 261 KB entry, `modulePreload:false`, 59 deps, no budget | prior build report; `vite.config.js`; `package.json` | slow first load on low-end mobile | split editors/Konva/tiptap/charts; selective modulePreload; bundle budget; audit deps |
| **N1072** | Functions / latency | **Low** | Open | ~245 trigger sites with no `minInstances`/concurrency plan | `functions/*`; `functions/index.js` | cold-start latency on first feed/chat/money action | group hot callables, set minInstances for top paths, measure p95, add SLO |
| **N1073** | SEO / routing | **Low** | Open | Sitemap/robots advertise `/explore` (protected) and use the `web.app` origin | `public/sitemap.xml`, `public/robots.txt` | crawlers hit login redirects; custom-domain SEO split | generate sitemap from public routes + canonical domain; exclude protected routes |

### 9.1 Second-pass review — checked and rejected or narrowed

- **"`shares` is client-writable with no validation."** Rejected as stated: the rule pins `userId == uid()` and `postId`; share writes are immutable. The real gap is creator policy (N1060).
- **"`repostPost` is fabricated."** Rejected: deterministic-id transaction, existing-repost check, new post and share increment. The gap is direct-client bypass, not a fake service.
- **"`sendGift` has no idempotency."** Rejected: owner-scoped ledger key and transaction. Gap is post state/policy (N1059).
- **"Supabase RLS is missing."** Rejected: 22 tables have RLS enabled and service-role grants; no client policies is deny-all, consistent with Edge-only service-role design. Gap is storage policy deployment/runtime testing.
- **"Storage rules permit SVG."** Rejected: `isSafeImage()` rejects SVG; message media rejects HTML/SVG/JS/executables.
- **"Profile bio is public."** Rejected for current writers: identity fields split to `profile_info/details`, rules reject them on the public doc.
- **"The app claims E2EE."** Rejected: no lock badge/E2EE copy; plaintext is documented.
- **"Sitemap `/explore` is a security bug."** Narrowed to SEO/UX (N1073).
- **"223 indexes means every deploy fails."** Narrowed: fails on no-billing; with billing it is a cost/scale problem.
- **"`npm test` always hangs."** Narrowed: default parallel exits 0 with a force-exit warning; `--runInBand` hung.
- **"Missing VITE vars break everything."** Narrowed: Firebase features work from `firebase-applet-config.json`; the broken/degraded set is Supabase/media, Stripe, VAPID, App Check, Algolia, Giphy, ads and TURN.

---

## 10. Existing open findings that remain relevant

| ID | Area | Severity | Status | Why it still matters |
|---|---|---|---|---|
| N970 | Creator economy / cross-backend | Critical | Partly fixed | Gateway spend decrements mirrored allocations; legacy→SQL direction open; same lot can be spent twice across backends. |
| N991 | App Check | High | Unresolved | No site key and partial callable coverage; production build makes it worse (N1063). |
| N994 | RTDB typing / presence | Medium | Unresolved | Auth-only rule lets a removed member read/inject typing; needs participant check. |
| N999 | Inbox performance | High | Unresolved | Every snapshot runs one unread query per conversation; read-amplification ceiling. |
| N1008 | Bundle / dynamic imports | High | Partly fixed | Vendor split P3; 731 KB editor chunk; `modulePreload:false` (N1071). |
| N1010 | Stripe provider payload | High | Verify-on-provider | Renewal event shape depends on Stripe API version; check in the production dashboard. |
| N1014 | Push retention | Medium | Unresolved | New expire field needs live observation after deploy. |
| N1015 | Coverage depth | Low | Partly fixed | Money/messaging services remain least-covered; N1052/N1059 need real tests, not static guards. |
| N1050/N1051 | Gift allocation / counter shape | Medium | Fixed in working tree | Keep the shared allocation writer and sharded counter shape; do not re-fork. |

### 10.1 Why these survived

1. **Source-text guards** can pass while a runtime path is broken. N1059 is the example: both source shapes look correct, but the Firebase handler does not gate post state.
2. **Mock-reachability** in ESM/Jest means a mocked `.js` service may not be the binding the consumer holds; many assertions never execute the real backend.
3. **Emulator-only rules tests** prove rules, not the deployed rules. N1055 means deployed rules can differ.
4. **No browser E2E** means a UI-only control can be bypassed without a test seeing it. Add Playwright tests that attempt direct Firestore writes from the browser with the real SDK.

---

## 11. UX, accessibility, design and product honesty

### 11.1 Strengths

- **Design system:** tokens own the brand gradient/palette; `designTokenDriftGuard` bans the old violet/blue family. Signup/login keep their own geometry by policy.
- **Glass/Aether material:** `GlassCard`/`GlassButton` adapt to device capability and motion preference; no expensive blur on weak devices.
- **Accessibility:** skip link, nav landmarks, `aria-current`, focus-visible rings, reduced-motion collapse, focus trap, icon-button labels, form-control labels, 44px targets, axe-core gates.
- **Content states:** skeletons, empty states, error boundaries, permission-denied/error primitives, retry/refresh, offline states.
- **Honesty:** no fabricated standing, no fake "secure/E2EE" badge, no invented cross-post URLs, no fake ad success, no `Math.random` meters, no placeholder export success.
- **Mobile:** `100dvh` shell, safe areas, full-height feed screens own their scroll, bottom nav reachable.
- **Privacy UX:** consent banner, privacy scopes, blocked/muted management, data-usage settings, account deletion/export, legal pages.

### 11.2 Gaps that affect the product experience

| Gap | Impact | Suggested action |
|---|---|---|
| i18n covers 2 screens (164 keys) | language switcher changes almost nothing; non-English users see English | label as preview or migrate high-traffic screens; do not claim localization |
| Age rating/mature-content gate is display-only | minors can ignore a warning | persist birth date/age gate server-side; enforce on feed/detail; parental control or remove claim |
| Creator content controls client-only | creator thinks comments/gifts/reposts are off, direct client bypasses | N1058–N1060 |
| PWA shortcut `/creator-dashboard` dead | 404 | N1069 |
| Manifest shortcut icons use `icon.png` declared 192 but file is 512 | launcher scaling | generate dedicated 192/512 shortcut icons or declare real size |
| No visible "why am I seeing this?" for ads/ranking | privacy-first users cannot inspect personalization | add explainer/control; link to consent |
| No offline read-only indicator on every cached surface | warm cache can look live when stale | show offline/cached state with timestamp |
| No data-saver/low-bandwidth mode | metered users autoplay heavy media | honor `saveData`/connection and a setting |
| Data export/delete may be buried | GDPR/NDPA promise hard to find | surface in Settings |
| No 2FA recovery codes surfaced | MFA lockout | show one-time recovery codes at enrollment |
| No explicit moderation appeal flow | auto-hidden content looks deleted | add "request review" |

### 11.3 Product honesty verdict

The code is unusually honest: AGENTS, audit ledger and status doc explicitly call out removed theatre, no E2EE, i18n scope, fabricated-data bans and "a feature is not a feature until a surface calls it." That is a real strength.

The remaining honesty problem is **stale claims**: README says 3,500 tests/347 suites; readiness says 17 suites/3,522 tests/103 indexes; status says 135 indexes in one place and 386/3,756 in another. The live tree is 391/3,866 and 223 indexes. Generate those numbers; do not hand-write them.

---

## 12. Prioritized remediation plan

### P0 — block public launch and all real-money flows

1. **Make the production artifact deterministic (N1053).** Add `scripts/validate-build-env.mjs` with a required matrix (Firebase 6, Supabase URL/publishable key, media gateway, Stripe, VAPID, App Check; optional Algolia/Giphy/ads/TURN). Build once, upload `dist`, deploy the same artifact to staging and production. Fail the build when the selected architecture requires a missing key.
2. **Close the double-charge hole (N1052).** No fallback after an Edge request is sent; or one shared `operationId` honored by both backends plus an `operation_attempts` row. Ambiguous → "pending reconciliation", never a second charge. Fault-inject commit-then-500, commit-then-timeout, 501, HTML, and successful retry.
3. **Single production release train (N1054/N1055).** Delete/gate `firebase-hosting-merge.yml`; one workflow: lint → typecheck → test → guards → build (validated env) → staging → smoke → approval → production → smoke → rollback. Deploy hosting/functions/rules/indexes/Storage/RTDB/Supabase in a defined order. Make rules fail closed; grant Firebase Rules Admin.
4. **Fit the plan or change the plan (N1056).** Spark: prune ≤200, move critical backend to Supabase Edge, select it in the build. Blaze: state it, enable billing, prune, add index budget.
5. **Provision Supabase storage in code (N1057).** Move `storage_rls.sql` into migrations or an explicit step; verify bucket visibility/size/MIME in smoke.
6. **Server-enforce creator controls (N1058–N1060).** Parent-post checks for comments/shares/reposts; shared `assertPostGiftable`; direct-write emulator tests.
7. **Test the Edge runtime (N1061).** Deno tests + local Supabase integration + post-deploy smoke; no deploy without auth and happy-path assertions.
8. **Fix the server runtime story (N1062).** Remove `server.ts` from production or support it: `firebase-admin` in deps, TS loader/type stripping, Node ≥22.18, startup test.

### P1 — before public beta

8. Route or migrate the 99 UI-called callables that have no Edge route (N1105).
9. App Check end-to-end (N1063).
10. Replace bare lazy imports (N1064).
11. Fix ad-funding IDOR (N1065) with a two-account test.
12. Provision a TURN relay (N1110); credentials are already ephemeral (N1066 fixed).
13. Hermetic tests/close handles (N1067).
14. Generate docs from measurements (N1068).
15. Browser E2E for signup → profile → post → comment → like/save/share; follow request/approve; block denial; gift/tip/PPV/boost/purchase → ledger → refund; call/live join/teardown; admin/moderation/audit.
16. Real load tests for feed/chat/notifications, not just `/health`.

### P2 — polish and scale

17. Bundle/dependency budget (N1071).
18. Functions grouping/min-instances (N1072).
19. Manifest/sitemap/robots cleanup (N1069/N1073).
20. CSP nonces/hashes; the explicit-origin half is done and guarded (N1070).
21. Localize high-traffic screens or label preview.
22. Age gate/parental controls or remove the mature-content claim.
23. Cache-age/offline indicators and data-saver.
24. Second-approver flow for high-value payouts.

---

## 13. Verification plan (after fixes)

### 13.1 Local gates

```bash
npm ci
npm test                       # expect 391+ suites; confirm process exits cleanly
npm run test:coverage
npm run lint
npx --no-install tsc --noEmit
npm run build                  # with the real env matrix
npm audit --omit=dev
```

### 13.2 Rules / two-account gates

```bash
JAVA_HOME=<jdk21> npx firebase emulators:start --only firestore --project demo-arvdoul
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false \
  src/__tests__/twoAccountJourneys.test.js \
  src/__tests__/firestoreRulesCompile.test.js \
  src/__tests__/commentAndMediaLifecycleGuards.test.js
```

Add and run:

- `postEngagementRules.test.js` — direct comment/share/repost denied when creator disabled.
- `financialFallbackGuard.test.js` — ambiguous Edge failure does not double-debit.
- `buildEnvContract.test.js` — missing required env fails.
- `supabaseStorageProvisioning.test.js` — buckets/policies match client paths.
- `indexBudgetGuard.test.js` — index count under plan limit.
- `deployRulesGate.test.js` — permission failure fails workflow.
- `serverRuntime.test.js` — server starts under the pinned runtime.

### 13.3 Supabase / Stripe gates

```bash
supabase db diff --linked        # no unexpected drift
supabase db push --dry-run       # migrations apply cleanly
deno test supabase/functions     # new runtime tests
supabase functions invoke media-gateway --body '{"action":"health"}'
```

Stripe: verify webhook URL/signing secret/API version; replay `payment_intent.succeeded`, `invoice.paid`, `charge.refunded`, `charge.dispute.created`, `customer.subscription.updated` in staging; confirm one ledger entry per event, one grant per invoice month, reversal on refund/chargeback.

### 13.4 Production smoke

- `/` loads, login works, feed loads.
- Upload avatar + post image; public and private signed URLs resolve.
- DM with attachment; recipient reads, third account cannot.
- Private profile as non-follower; projection and rules denial.
- Call/live join/teardown.
- Every notification type navigates to a real destination.
- Test-mode coin purchase/gift/boost/payout; ledger and UI agree.
- `/health` and `/metrics` respond correctly (503 unconfigured, 401 wrong token).

---

## 14. What was not verified (explicit limits)

No production credentials were available. The following are **not verified**:

- Firebase project plan, deployed rules/indexes/functions, quotas and billing.
- Supabase schema, applied migrations, bucket visibility, RLS state and Edge versions.
- Stripe account mode, webhook endpoint, API version, tax/payout capabilities, test clocks.
- Algolia index/keys/relevance.
- DNS/custom domain, TLS, HSTS, CDN, backups/PITR and restore time.
- App Check console registration/enforcement.
- AdSense/AdMob approval, consent mode and policy compliance.
- Resend/SendGrid deliverability, SPF/DKIM/DMARC.
- Real-device camera/mic, WebRTC NAT traversal, TURN capacity.
- Legal/compliance per jurisdiction (NDPA, GDPR, COPPA, app-store rules).
- Real load, cost, retention and failure injection at scale.

The Spark statement comes from the task context; the repository does not encode the plan. If the project is actually on Blaze, N1056 remains a cost/scale issue rather than a hard deploy blocker, but the 223-index count and the production-env gap still stand.

---

## Appendix A — Route inventory (179 path strings)

Exact set extracted from `src/routes/AppRoutes.jsx` (including aliases, legacy redirects, nested relative paths and `*`):

```text
*  /  /404  /about  /achievements  /admin  /admin/access  /admin/audit-logs
/admin/communities  /admin/content  /admin/economy  /admin/flags  /admin/health
/admin/moderation  /admin/tickets  /admin/users  /admin/verification  /ads
/ads/analytics  /ads/billing  /ads/campaigns  /ads/create  /ads/review  /ai
/ai-studio  /analytics  /audio-editor  /audio-library  /audio-spaces  /auth
/badges  /call/:conversationId  /challenges  /change-password  /chat
/chat/:conversationId  /citizen  /citizen/:userId  /citizenship
/citizenship/:userId  /coins  /collaboration  /collaboration/:projectId
/collections  /community  /community/:communityId
/community/:communityId/settings  /community/create  /conflicts  /connections
/contact  /cookies  /create  /create-highlight  /create-post  /create-story
/create_post  /creator-payout  /creator-payouts  /creator/dashboard
/creator/onboarding  /discover  /dm  /edit/:postId  /editor  /email-verification
/event  /event/:eventId  /event/:eventId/edit  /event/create  /explore
/followers  /following  /forgot-password  /friends  /gift/:userId  /help
/highlight/:highlightId  /home  /inbox  /intro  /join-group  /levels  /live
/login  /marketplace  /menu  /message  /messages  /messages/:conversationId
/music  /network  /notifications  /offline  /onboarding  /otp-verification
/passport  /passport/:userId  /payouts  /perks  /polls  /post/:postId
/post/:postId/analytics  /posts  /predictions  /privacy  /profile
/profile/:userId  /profile/:userId/about  /profile/:userId/connections
/profile/:userId/followers  /profile/:userId/following  /profile/:userId/friends
/profile/:userId/posts  /profile/about  /profile/achievements
/profile/analytics  /profile/connections  /profile/edit  /profile/followers
/profile/following  /profile/friends  /profile/highlights  /profile/levels
/profile/me  /profile/passport  /profile/perks  /profile/preview
/profile/progress  /profile/public/:userId  /profile/rewards
/profile/settings  /profile/titles  /profile/wallet  /progress  /rankings
/reels  /reputation  /reputation/:userId  /requests  /reset-password  /rewards
/roadmap  /saved  /search  /settings  /settings/blocked  /settings/data-usage
/setup-profile  /shop  /signup  /signup/step1  /signup/step2  /sounds  /spaces
/sparks  /sparks/:videoId  /store  /stories  /story/:storyId  /subscription
/sync-conflicts  /terms  /thumbnail-designer  /titles  /trending  /verify-email
/vibes  /video-analytics  /video-editor  /video/:videoId  /videos  /voice
/vote  /wallet  :conversationId  :conversationId/info
:conversationId/settings  new
```

Notes:

- `/messages`, `/chat`, `/inbox` are three entry points into messaging; `/dm` and `/message` are aliases. Consolidation would reduce surface, but redirects are intentional.
- `/reels` redirects to `/sparks?view=reels` (preserving `reelId`); do not resurrect a second player URL.
- `:conversationId`, `:conversationId/info`, `:conversationId/settings`, `new` are nested under the messages route.
- `*` is the 404 route.

---

## Appendix B — Service inventory (62 client services)

```text
BackgroundSyncService.js  ServiceKit.js  achievementService.js
adDecisionEngine.js  adMobService.js  adSafetyService.js  adminService.js
adsenseEligibilityEngine.js  adsenseEligibilityStateMachine.js
adsenseLoaderService.js  advertisingService.js  aiStudioService.js
analyticsService.js  audioEditorService.js  authService.js  callService.js
callableService.js  collaborationService.js  collectionsService.js
commentService.js  communityService.js  consentService.js
crashReportingService.js  creatorEarningsService.js  creatorService.js
eventService.js  featureFlagService.js  feedService.js  firestoreService.js
levelSystemService.js  liveService.js  marketplaceService.js  messagesService.js
metricsService.js  monetizationService.js  notificationsService.js
passportService.js  pollService.js  postAnalyticsService.js  postService.js
profileCapabilityEngine.js  profileReadModel.js  rankingService.js
realtimeRoomClient.js  reputationService.js  rumService.js  searchService.js
settingsService.js  socialGraphService.js  soundService.js  spacesService.js
storageService.js  storyService.js  supabaseEdgeClient.js
supabaseMediaClient.js  supportAutomationService.js  supportTicketService.js
titleService.js  userService.js  vibeDraftService.js  videoService.js
walletService.js
```

Boundaries to protect:

- `firestoreService` is the post/feed write/read spine; do not bypass from UI.
- `callableService` is the only callable gateway; no inline `httpsCallable`.
- `socialGraphService` is the only graph read spine; no new graph scans.
- `profileReadModel` + `profileCapabilityEngine` are the only privacy projection.
- `settingsService` is the only persisted settings owner.
- `CountersManager` is the only client shard layout; server hash must stay byte-identical.
- `localContentCache` is the only uid-scoped warm snapshot; register persisted store keys.
- `OfflineQueue` is one singleton.

---

## Appendix C — Cloud Functions modules (63)

```text
admin.js  advertising.js  ai.js  analytics.js  auth.js  callableOptions.js
calls.js  civicStanding.js  coinBalance.js  collaboration.js  comments.js
communities.js  communityPostCounters.js  concurrency.js  creatorFinance.js
dmPolicy.js  eventCounters.js  events.js  featureFlags.js  feed.js
financialEngine.js  giftPolicy.js  graphHelpers.js  index.js  ledgerReconciliation.js
levelSystem.js  live.js  liveRooms.js  logger.js  mediaCosts.js  messaging.js
moderation.js  monetization.js  notificationWriter.js  notifications.js
observability.js  polls.js  postAccess.js  postCounters.js  postLifecycle.js
privacyMigration.js  privacyPropagation.js  progressionTriggers.js  pushLinks.js
pushQueue.js  questions.js  rateLimit.js  retention.js  saml.js
scheduledPosts.js  search.js  searchTokens.js  storageCleanup.js  stories.js
user.js  userCounters.js  userExport.js  userMetrics.js  validation.js
video.js  videoMigration.js  withdrawalSettlement.js  xpAward.js
```

`functions/index.js` must **merge** every module's exports (`merge(require('./x.js'))`). Requiring without merging does not deploy functions. `deployIntegrity.test.js` and `functionsInventoryGuard.test.js` guard it.

---

## Appendix D — Supabase schema, tables, buckets and functions

### D.1 Migrations (13)

```text
20261217000001_arvdoul_dual_backend_core.sql
20261218000001_grant_service_role_table_privileges.sql
20261219000001_arvdoul_supabase_backend_complete.sql
20261221000001_financial_integrity_hardening.sql
20261221000002_platform_audit_phase1.sql
20261221000003_coin_allocation_ledger.sql
20261221000004_ad_deposit_idempotency.sql
20261221000005_atomic_ad_delivery_billing.sql
20261221000006_atomic_ad_dispute_resolution.sql
20261221000007_ad_deposit_reversal.sql
20261221000008_enforce_ad_daily_budget.sql
20261221000009_revenue_refund_reversals.sql
20261221000010_ad_campaign_reach.sql
```

### D.2 Tables (22, migration-covered set)

```text
media_assets  cross_backend_outbox  cross_backend_inbox
notification_dispatch_queue  push_device_tokens  account_lifecycle_jobs
coin_ledger  coin_allocations  payment_orders  platform_revenue_entries
creator_balances  creator_payouts  subscriptions  video_purchases
event_tickets  orders  ad_accounts  ad_campaigns  ad_creatives
ad_delivery_events  ad_billing_ledger  ad_deposit_reversals
```

### D.3 Edge Functions (7)

```text
media-gateway  media-lifecycle  outbox-worker  notify-gateway
social-gateway  commerce-gateway  community-events-gateway
```

All deploy with `verify_jwt = false` and authenticate Firebase ID tokens in `_shared/firebaseAuth.ts`, except `outbox-worker` (dedicated `OUTBOX_CRON_SECRET`) and the Stripe webhook (HMAC). That is valid only if every handler calls the verifier; N1061 is the test gap.

### D.4 Storage buckets (21)

Public-read: `avatars`, `posts`, `videos`, `thumbnails`, `sounds`, `comments`, `events`.

Private (signed URL): `stories`, `messages`, `communities`, `group-photos`, `audio_exports`, `temp`, `users`, `post-images`, `post-videos`, `vibes-media`, `sparks-media`, `audio-media`, `chat-attachments`, `verification-documents`, `moderation-evidence`.

The list lives in `supabase/storage_rls.sql`, not in a migration. That is N1057.

---

## Appendix E — CI workflows and deployment order

| Workflow | Trigger | What it does | Risk |
|---|---|---|---|
| `ci.yml` | push/PR main/develop | lint + tsc, build, tests on Node 22/24, guards, staging/prod hosting, functions deploy | production needs build/test/guards; functions separate; no coordinated release |
| `firebase-hosting-merge.yml` | push main | build + hosting + rules/index (advisory) | bypasses CI, no env, rules can skip |
| `firebase-hosting-pull-request.yml` | PR | build + preview hosting | no env; preview features degraded |
| `supabase-deploy.yml` | push on `supabase/**` or manual | db push + 7 Edge deploys | no runtime tests/smoke; `--no-verify-jwt` |
| `security.yml` | schedule/PR | CodeQL, secret scan, audit | no deployed-rule verification |
| `load-test.yml` | manual | k6 health/systemMetrics | does not exercise feed/chat/money |

Recommended release order:

1. Validate env and build once.
2. Apply Supabase migrations (backup/snapshot first).
3. Deploy Supabase Edge Functions; smoke each.
4. Deploy Firebase functions.
5. Deploy Firestore indexes (wait), then rules; deploy Storage/RTDB rules.
6. Deploy hosting from the same artifact.
7. Smoke; rollback hosting/functions/rules on failure.

Do not deploy hosting before rules/functions when a release adds a callable or collection.

---

## Appendix F — Test suite families (391 suites)

Highest-value families:

- **Rules:** `firestoreRulesCompile`, `readScopePrivacyRules`, `communityPrivacyRules`, `storyReplyPrivacyRules`, `serverAuthoritativeFieldsRules`, `counterShardForgeryGuard`, `messageDedupeGuard`, `notificationCounterRuleShape`.
- **Money:** `financialIntegrityHardening`, `financialAndScaleHardening`, `platformAuditPhase1`, `commerceAndSessionsParity`, `ledgerReconciliation`, `creatorFinance`.
- **Social graph:** `socialGraphService`, `searchBlockFiltering`, `rankingBlockFiltering`, `feedService`, `messagingInboxBlockFiltering`, `messagingThreadBlockGate`, `twoAccountJourneys`.
- **Media:** `storageRulesPathAlignment`, `supabaseMediaIntegration`, `supabaseBackendMigration`, `platformSystemsJourneys`.
- **Lifecycle:** `lifecycleIntegrityGuards`, `commentAndMediaLifecycleGuards`, `scheduledJobHygieneGuard`, `retentionSweep`, `accountDeletionTruthGuard`.
- **UI/a11y:** `a11yInteractiveGuard`, `iconButtonA11yGuard`, `formControlA11yGuard`, `sharedStatePrimitivesGuard`, `uiFoundationGuard`.
- **Contracts:** `serviceContract`, `storeContract`, `contextContract`, `hookContract`, `deadWiringGuard`, `deadPropsGuard`, `orphanModuleGuard`, `serviceReachability`.
- **Delivery:** `deployIntegrity`, `functionsInventoryGuard`, `callableAuthGate`, `sharedConfigSync`, `firebaseCostGuard`, `publicAssetIntegrity`, `envTemplateCoverage`.

Gaps: Deno Edge tests, browser E2E, live provider integration, load, and money fault injection.

---

## Appendix G — Evidence trail

| Claim | Evidence |
|---|---|
| 391 suites / 3,866 passing / 5 skipped | `npm test`, 2026-12-22 |
| Jest worker leak | force-exit warning; `--runInBand` alive after 600 s |
| 0 lint errors/0 warnings | prior run |
| 0 TS errors | `npx --no-install tsc --noEmit` exit 0 |
| 0 npm vulnerabilities | `npm audit` |
| 223 composite indexes | `jq '.indexes | length' firestore.indexes.json` |
| 179 route strings | `grep -o 'path="…"' src/routes/AppRoutes.jsx | sort -u | wc -l` |
| 62 services / 63 function modules / 158 screens / 102 components | `find … | wc -l` |
| 21 storage buckets | `supabase/storage_rls.sql` |
| 22 tables | migration/schema review |
| 7 Edge Functions | `supabase/functions/*` |
| 31 listeners / 0 unbounded reads | `firebaseCostAnalyzer.analyze('.')` |
| Production build env gap | `ci.yml:130-178`, `firebase-hosting-merge.yml:29-30`, no `.env.production` |
| Duplicate prod deploy | `firebase-hosting-merge.yml` vs `ci.yml:149-186` |
| Rules deploy advisory | `firebase-hosting-merge.yml:65-82`, no `storage:rules` |
| Financial fallback | `src/services/callableService.js:520-543` |
| Client-only controls | `commentService.js:197-224`, `monetization.js:423-490`, `firestoreService.js:2061`, rules |
| Manifest dead shortcut | `public/manifest.json` vs `AppRoutes.jsx:1299` |

**Assessment conclusion:** Arvdoul has the hard parts of a social platform mostly built and the verification culture to keep it honest. It does not yet have a trustworthy production delivery path or a safe cross-backend money path. Fix the deployment and money blockers first; then the product can be judged on its actual UX rather than on a bundle that is missing half its configuration.

---

## Batch 13 status update (2026-12-21)

`docs/audits/ARVDOUL_DEFECT_REGISTER.md` Batch 13 is the authoritative status after the
verification/hardening pass. Summary:

- **Fixed in-repo:** N1053, N1054, N1055, N1057, N1058, N1059, N1060, N1062, N1064, N1065,
  N1066, N1069.
- **Partially fixed / residual work:** N1056 (index budget frozen; billing or pruning still
  required), N1061 (module graph only, no Deno runtime smoke), N1063 (production build now
  requires App Check, site key and server enforcement still operational), N1068 (counts
  refreshed, no generated-count guard), N1070 (explicit origins served; `unsafe-inline` remains),
  N1071 (lazy chunks split, no bundle budget), N1073 (protected `/explore` removed, sitemap
  still hand-written).
- **Still open:** N1067 (Jest worker does not exit gracefully), N1072 (no Functions
  `minInstances`/latency SLO).

No production deploy, data migration, provider configuration change, or load test was run.
