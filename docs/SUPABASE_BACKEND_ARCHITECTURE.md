# Arvdoul Supabase Backend Architecture & Deployment Runbook

**Status (live read-only probe: 2026-12-26):** All seven Supabase Edge Functions are active in production, but their deployed versions are older than the current repository source and have not been redeployed for this Step 2 hardening. The client callable surface has **237 registered Edge routes for 237 callable keys**, with an empty `scripts/callableRoutingBaseline.json`; `callableService` has no Firebase Functions fallback. This completes callable-route registration, not the broader background-trigger migration. Firebase Auth/UID, Firestore social data, RTDB presence, FCM, and Firebase Hosting remain authoritative in their existing domains.

The live database still has only migrations through `20261221000002`; the twelve `20261225` repository migrations (`20261225000001`–`20261225000012`) and the new `20261226` repository migrations are **not applied**. `pg_cron` and `pg_net` are not installed, and their availability has not been confirmed; `vault` is installed, but the required `outbox_cron_secret` and `outbox_worker_url` Vault entries are absent. No `cron.job` table exists, all six existing `scheduled_jobs` rows have null run timestamps, and the outbox is currently empty. Therefore the production worker scheduler is **not running**. App Check verification and the newer worker code exist in source but are not live until the Edge Functions are redeployed.

The current changes preserve all seven bottom-navigation destinations and do not delete Firebase Functions. No production migration or Edge deployment has been performed. **Step 2 remains incomplete:** the Firebase scheduled/document-trigger inventory is only partially represented by Supabase workers, and several Firebase/Supabase execution paths still require ownership reconciliation. This runbook is future cutover guidance only; do not configure secrets, enable extensions, apply migrations, or deploy until the project owner explicitly authorizes deployment readiness.

### Safe production cutover order

1. Add `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD` as GitHub Actions secrets; never paste either value into chat or commit them.
2. Run the Supabase deployment workflow so migrations are applied before the seven Edge Functions are deployed.
3. Run `node scripts/verify-supabase-backend.mjs` with `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) available in the local environment and confirm all expected tables, RPCs, Storage buckets, CORS preflights, health routes, and unauthenticated rejection checks pass.
4. Add `outbox_cron_secret` and `outbox_worker_url` to Supabase Vault, then execute `supabase/cron/schedule_workers.sql`. Verify `cron.job`, worker run history, and scheduled-job timestamps before considering background processing active.
5. Keep `SUPABASE_CALL_EXPIRY_ENABLED=false` until the legacy Firebase call-expiry scheduler is confirmed inactive. Enable it only as an explicit cutover.
6. Deploy the frontend to Firebase Hosting only after the Edge Functions it calls are live and verified. Do not delete Firebase Functions or disable any remaining trigger until its replacement has passed production smoke tests and duplicate-ownership checks.

## 1. Authoritative Data Ownership Matrix

| Data Domain | Authoritative Store | Derived / Coordination Copy | Notes |
| --- | --- | --- | --- |
| Identity & Auth sessions | Firebase Authentication (`arvdoul-8057b`) | Verified RS256 ID tokens in Edge Functions | Single canonical UID (`firebase_uid`) across all services |
| User profiles, social graph, posts, comments, Vibes, Sparks, conversations, calls, settings, progression, profile analytics | Firestore `(default)` | Read-only / Admin REST checks from Edge Functions | Existing app contracts preserved untouched (`activeTitle` object, `counter_shards`) |
| Ephemeral typing / presence | Firebase Realtime Database | Capability channel IDs (`tc_<32 hex>`) in Firestore | Rotating on member removal; `database.rules.json` denies root read/write |
| Static SPA & PWA | Firebase Hosting | `dist/ads.txt` generated at build when configured | Security headers configured, including an enforced CSP with explicit Firebase/Supabase/Stripe/embed origins (no blanket `https:`) |
| Push transport | Firebase Cloud Messaging (HTTP v1) | Supabase `notification_dispatch_queue` + `push_device_tokens` | Never uses legacy FCM server keys |
| In-app notification history | Firestore `users/{uid}/notifications` | Supabase `notification_dispatch_queue` (push retry/dedupe only) | Independent of push delivery |
| New media objects (22 buckets: 7 public, 15 private) | Supabase Storage (`pnwyyaqgmghlwkyxrgsu`) | Supabase `media_assets` registry | Legacy Firebase Storage URLs stay readable |
| Durable queues, idempotency, rate limits, worker runs | Supabase PostgreSQL | None | `cross_backend_outbox`, `cross_backend_inbox`, `api_rate_limits`, `worker_runs`, `scheduled_jobs` |
| Financial double-entry ledger & payment events | Supabase PostgreSQL | Firestore notifications on settlement | `wallet_balances`, `financial_ledger` (immutable), `payment_events` |
| Internal Advertising Center | Supabase PostgreSQL | None (strictly separate from Google AdSense) | `ad_accounts`, `ad_campaigns`, `ad_delivery_events`, `ad_billing_ledger` |

## 2. Supabase Edge Functions Suite (Verified Live 2026-12-19)

| Function | Responsibility | Auth Mechanism | Live `/health` Status |
| --- | --- | --- | --- |
| `media-gateway` | Signed uploads, confirm, signed download URLs, metadata, list, delete, temp cleanup | Firebase RS256 ID token + Firestore resource authz | **LIVE (`HTTP 200`)** — `configured: true`, `22` buckets (`7` public, `15` private) |
| `media-lifecycle` | `media_assets` registration/confirm/delete, account delete queuing, temp cleanup | Firebase RS256 ID token + account status check | **LIVE** (deployed on Supabase) |
| `outbox-worker` | Outbox processing, `call.expire`, account deletion cleanup, FCM HTTP v1 queue drain, rate-limit pruning, `worker_runs` logging | Current source: Vault-backed `outbox_cron_secret` verified by `arvdoul_verify_outbox_cron_secret`; deployed version is older and has not been redeployed | **ACTIVE old version; scheduler not running** — Vault entries absent and pg_cron/pg_net not installed |
| `notify-gateway` | Authoritative notification writes (source-event verified), mentions, read/list/stats/delete, multi-device FCM token register/unregister/list | Firebase RS256 ID token + source-event check | **LIVE (`HTTP 200`)** — `firebaseAdmin: "unconfigured"`, `fcmV1: "unconfigured"`, `outboxCronSecret: "unconfigured"` (Vault-backed status; requires `outbox_cron_secret` and `outbox_worker_url`) |
| `social-gateway` | `getAdminStatus`, SSRF-safe `scrapeLink`, calls lifecycle, Vibes reactions/replies/shares/insights/delete/highlights, group create/manage/settings/invites/join requests, Polls (`votePoll`, `votePostPoll`, `getMyPollVotes`), Q&A (`addAnswer`, `editAnswer`, `deleteAnswer`, `castAnswerVote`, `acceptAnswer`), `recordPostView`, `report*` aliases, `getMutualFriends`, `propagatePostPrivacy`; **NEW (local, pending deploy):** `awardExperience`, `recordActiveDay`, `evaluateAchievements`, `claimTitle`, `setActiveTitle`, `applyForCreator`, `trackProfileView`, multi-device sessions (`registerDeviceSession`, `listDeviceSessions`, `revokeDeviceSession`, `revokeAllSessions`), and GDPR export (`exportUserData`) | Firebase RS256 ID token + block/privacy/CAS/Identity Toolkit checks | **LIVE (`HTTP 200`)** — `supabase: "configured"`, `firebaseAdmin: "unconfigured"`, `fcmV1: "unconfigured"`, `turnRelay: "unconfigured"` |
| `community-events-gateway` | Events (`registerForEvent`, `cancelEventRegistration`, `getUserEventRegistrations`, `checkInEventAttendee`, `promoteEventWaitlist`, `submitEventFeedback`, `getEventAttendees`, `notifyEventAttendees`) & Communities (`createCommunity`, `updateCommunitySettings`, `deleteCommunity`, `joinCommunity`, `leaveCommunity`, `requestToJoin`, `approveJoinRequest`, `rejectJoinRequest`, `assignCommunityRole`, `communityModerate`, `getMyCommunities`) | Firebase RS256 ID token + role/capacity/CAS checks | **LIVE (`HTTP 200`)** — `supabase: "configured"`, `firebaseAdmin: "unconfigured"` |
| `commerce-gateway` | Stripe HMAC webhook verification, atomic PostgreSQL wallet ledger, internal ad platform, admin financial report; **NEW (local, pending deploy):** full Advertising Center lifecycle/analytics/invoices/disputes/moderation (`createAdCampaign`, `updateAdCampaign`, `setAdCampaignStatus`, `submitAdCampaignForReview`, `getAdCampaignAnalytics`, `trackAdConversion`, `listAdInvoices`, `requestAdRefundOrDispute`, `listAdModerationQueue`, `reviewAdCampaign`, `adminResolveAdDispute`), Tips/Gifts/Boost (`sendCreatorTip`, `sendMessageGift`, `sendVibeGift`, `sendLiveGift`, `sendLiveTip`, `boostPost`) | Stripe HMAC-SHA256 (webhook) / Firebase RS256 + revocation + policy/admin checks (RPCs) | **LIVE (`HTTP 200`)** — `ledger: "postgresql_atomic"`, `stripeApi: "unconfigured"`, `stripeWebhook: "unconfigured"`, `internalAdPlatform: "configured"` |

All functions deploy with `--no-verify-jwt` (`supabase/config.toml`) because callers authenticate with Firebase Auth RS256 tokens verified inside `supabase/functions/_shared/firebaseAuth.ts`.

### Migration Coverage (`FUNCTIONS.*` → `SUPABASE_EDGE_ROUTES`)
- **Total `FUNCTIONS.*` keys:** `237`
- **Edge-routed:** `237`
- **UI-called but not Edge-routed:** `0`
- **Missing dispatch branches:** `0` in the last repository parity audit
- **Firestore composite indexes:** `198 / 200` in the current repository; two slots remain. These indexes stay in Firestore because Firestore remains the query authority for social data; they are not migrated to Supabase.
- **Callable fallback:** Firebase Functions are not invoked; an unavailable Edge route fails closed.
- Repository source now includes bounded replacements for feed fan-out, comment history/reaction retention, rate-limit shard pruning, the system health snapshot, mutual-friend count reconciliation, and post engagement counter aggregation, video metrics/ranking, share-event retention, and stable-cursor feed score refresh, flat rate-limit parent cleanup, AI usage retention, and PostgreSQL financial integrity auditing, the fenced Supabase media-deletion queue, and Supabase temp-bucket retention, Vibe story stats aggregation, stuck-story moderation recovery, and terminal call/signaling history cleanup in addition to the previously listed worker jobs. The `20261226` migrations add their schedule rows but are not applied; production scheduler configuration remains deferred.
- Background Firestore/Storage triggers and scheduler cutover remain separate migration gates; this document does not claim that every legacy trigger has been retired.

## 3. Environment Variable Matrix

| Variable | Runtime | Required | Visibility | Purpose |
| --- | --- | --- | --- | --- |
| `SUPABASE_URL` | Express / Edge (auto) | Yes | Server | Supabase project URL (`https://pnwyyaqgmghlwkyxrgsu.supabase.co`) |
| `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Express / Edge | Yes | **Secret** | Privileged PostgreSQL & Storage server access |
| `outbox_cron_secret` | Supabase Vault / pg_cron | Yes for scheduler | **Secret** | Dedicated worker invocation secret; validated by `arvdoul_verify_outbox_cron_secret` and never stored in frontend env — **absent in live Vault** |
| `outbox_worker_url` | Supabase Vault / pg_cron | Yes for scheduler | Server URL | Exact Supabase Edge worker endpoint used by the cron dispatcher — **absent in live Vault** |
| `FIREBASE_PROJECT_ID` | Express / Edge | Yes | Server | `arvdoul-8057b` |
| `FIREBASE_DATABASE_ID` | Express / Edge | Yes | Server | `(default)` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) | Edge Secrets | Required for Admin REST & FCM v1 | **Secret** | RS256 OAuth2 assertion for Firestore Admin REST & FCM HTTP v1; verify its current health after redeploy |
| `ALLOWED_ORIGINS` | Express / Edge | Optional | Server | Comma-separated extra CORS origins |
| `STRIPE_SECRET_KEY` | Edge Secrets | For live payments | **Secret** | Live payment intent creation (fails closed `503` when unset) — **currently unset live** |
| `STRIPE_WEBHOOK_SECRET` | Edge Secrets | For live webhooks | **Secret** | HMAC-SHA256 `Stripe-Signature` verification — **currently unset live** |
| `TURN_URLS` / `TURN_STATIC_AUTH_SECRET` | Edge Secrets | For NAT calling | Server / **Secret** | coturn REST credentials are minted per call with a 10-minute TTL; there is no static TURN username/credential — **currently unset live** |
| `VITE_SUPABASE_URL` | Frontend | Yes | Public | Base Supabase URL for `supabaseMediaClient` & `supabaseEdgeClient` |
| `VITE_SUPABASE_FUNCTIONS_BASE_URL` | Frontend | Optional | Public | Overrides `${VITE_SUPABASE_URL}/functions/v1` |
| `VITE_MEDIA_API_BASE_URL` | Frontend | Optional | Public | Overrides Express/Edge media gateway base URL |
| `VITE_FIREBASE_VAPID_KEY` | Frontend | For web push | Public | Browser FCM registration key |
| `VITE_FIREBASE_APPCHECK_SITE_KEY` | Frontend | Required when Edge App Check enforcement is enabled | Public | Firebase App Check reCAPTCHA site key; production builds must include it |
| `SUPABASE_CALL_EXPIRY_ENABLED` | Edge Secrets | Optional; default `false` | Server | Set `true` only after confirming the legacy Firebase call-expiry scheduler is inactive |
| `VITE_ADSENSE_PUBLISHER_ID` / `VITE_ADSENSE_CLIENT_ID` | Frontend build | For AdSense | Public | Emits `dist/ads.txt` at build time when configured |

## 4. Scheduler Configuration

File: `supabase/cron/schedule_workers.sql`
- Mechanism: Supabase `pg_cron` + `pg_net` reading `outbox_cron_secret` and `outbox_worker_url` from Supabase Vault.
- Frequency: `* * * * *` (every minute).
- Batches: `MAX_BATCH_SIZE = 25` outbox events + `25` FCM push rows + paginated user deletion (up to `10 x 100` objects/run).
- Verification: `SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;` and `SELECT * FROM public.worker_runs ORDER BY started_at DESC LIMIT 10;`.

## 5. Deployment Commands

```bash
# 1. Authenticate Supabase CLI (or set SUPABASE_ACCESS_TOKEN)
supabase login

# 2. Set required secrets in Supabase Dashboard -> Edge Functions -> Secrets
#    - OUTBOX_CRON_SECRET (random 32+ bytes, distinct from service key)
#    - FIREBASE_SERVICE_ACCOUNT_JSON (for Firestore Admin REST + FCM HTTP v1)
#    - TURN_URLS, TURN_STATIC_AUTH_SECRET (for reliable NAT calling; credentials are minted per call)
#    - ALLOWED_ORIGINS (if custom domains added)
#    - STRIPE_SECRET_KEY & STRIPE_WEBHOOK_SECRET (when activating live payments)

# 3. Redeploy updated Edge Functions (especially social-gateway for progression + trackProfileView)
bash scripts/deploy-supabase.sh

# 4. Run supabase/cron/schedule_workers.sql after adding Vault secrets.
```

## 6. Security & Design Token Audit Notes (2026-12-19)

- **`database.rules.json`:** Solid — denies root `.read`/`.write`, scopes user paths to `auth.uid == $userId`, and requires `tc_<32 hex>` capability tokens on typing/presence channels.
- **`firebase.json`:** Includes `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, immutable `/assets/**`, `sw.js` `no-cache`, and an enforced CSP whose meta tag and Hosting header are identical (`cspHardeningGuard.test.js`).
- **`outbox-worker`:** Verified fail-closed `HTTP 503` when `OUTBOX_CRON_SECRET` is unset (never falls back to `SUPABASE_SERVICE_ROLE_KEY`).
- **Aether Glass tokens (`src/design-system/tokens.css`):** Added non-breaking additive `--arv-aether-*` tokens preserving canonical `--arv-brand-*` (`#8B1EF3 → #4431F7 → #055BFB`) guarded by `designTokenDriftGuard.test.js`. Note: no reference image was attached during the 2026-12-19 turn, so the canonical brand gradient was intentionally left untouched.

## 7. Rollback Procedure

- **Edge Functions:** Redeploy prior git commit via `supabase functions deploy <fn> --no-verify-jwt`. Frontend `callableService.js` fails closed cleanly when an Edge route returns `404`/`503`.
- **Database Migration `20261219000001`:** Purely additive; only revert new tables after exporting any `financial_ledger` or `payment_events` rows.

## 8. Interactive & Progression Feature Functionality Matrix

| Feature | Frontend Entry | Server Route (Supabase Edge) | Persistence | Status (Honest) |
| --- | --- | --- | --- | --- |
| XP, Levels, Ranks, Active Days, Achievements, Titles, Creator Onboarding | `levelSystemService.js`, `titleService.js`, `achievementService.js`, `creatorService.js`, `LevelRoadmapScreen.jsx`, `PassportScreen.jsx` | `social-gateway`: `awardExperience`, `recordActiveDay`, `evaluateAchievements`, `claimTitle`, `setActiveTitle`, `applyForCreator` | Firestore `users`, `users_private`, `active_days_ledger`, `achievements`, `titles`, `creator_profiles`, `idempotency_ledger` | Source complete & parity-tested; **pending deploy** (`bash scripts/deploy-supabase.sh`) + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Profile View Analytics (`trackProfileView`) | `analyticsService.js` | `social-gateway`: `trackProfileView` | Firestore `profile_views`, `profile_analytics`, `counter_shards` | Source complete & hash-parity-tested; **pending deploy** + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Standalone Polls (create, list, refresh, vote, expiry, up to 10 options, duplicate rejection + `civic_vote_cast` XP) | `PollsScreen.jsx`, `pollService.js` | `social-gateway`: `votePoll`, `getMyPollVotes` | Firestore `polls`, `poll_votes` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` (XP hook pending redeploy) |
| Post-Embedded Polls (single & multi-choice, expiry, sum-to-100%, reconciliation + `civic_vote_cast` XP) | `CreatePoll.jsx`, `PollCard.jsx`, `PostCard.jsx`, `firestoreService.js` | `social-gateway`: `votePostPoll` | Firestore `posts/{id}`, `posts/{id}/poll_votes` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` (XP hook pending redeploy) |
| Q&A Posts (ask, answer w/ idempotency, edit, delete, up/down toggle, accept best + `answer_created`/`answer_accepted` XP) | `CreateQuestion.jsx`, `QuestionCard.jsx`, `PostCard.jsx`, `firestoreService.js` | `social-gateway`: `addAnswer`, `editAnswer`, `deleteAnswer`, `castAnswerVote`, `acceptAnswer` | Firestore `posts/{id}`, `answer_votes`, `answer_idempotency` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` (XP hooks pending redeploy) |
| Events (RSVP, waitlist, cancel, check-in, promote, feedback, notify attendees; paid tickets fail closed) | `eventService.js`, `EventCard.jsx` | `community-events-gateway` | Firestore `events`, `event_feedback` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Communities (create, settings, soft delete, join/request/approve/reject, roles, ban/slow mode) | `communityService.js` | `community-events-gateway` | Firestore `communities` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Messaging Groups (create, manage members, settings, invites, join requests) | `messagesService.js` | `social-gateway` | Firestore `conversations`, `group_invites`, `group_join_requests` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Vibes / Stories (react, reply, share, insights, delete, highlights reorder) | `storyService.js` | `social-gateway` | Firestore `stories`, `highlights` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Post View Dedupe & Safety Reports (11 target types, deduped per reporter) | `firestoreService.js`, `PostCard.jsx`, `commentService.js`, `userService.js` | `social-gateway`: `recordPostView`, `report*` | Firestore `posts/{id}/views`, `reports` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Calls Signaling & Expiry | `callService.js` | `social-gateway` + `outbox-worker` | Firestore `calls`, Supabase `cross_backend_outbox` | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON`, `OUTBOX_CRON_SECRET`, `TURN_*` |
| Notifications & FCM HTTP v1 Push | `notificationsService.js` | `notify-gateway` + `outbox-worker` | Firestore `users/{uid}/notifications`, Supabase queue | Live on Supabase; **blocked by missing** `FIREBASE_SERVICE_ACCOUNT_JSON`, `OUTBOX_CRON_SECRET` |
| Multi-Device Security Sessions & GDPR Article 20 Export | `SettingsScreen.jsx`, `DataUsageScreen.jsx` | `social-gateway`: `registerDeviceSession`, `listDeviceSessions`, `revokeDeviceSession`, `revokeAllSessions`, `exportUserData` | Firestore `user_devices/{uid}/sessions`, `moderation_logs`, Firebase Auth `validSince` revocation | Source complete & parity-tested; **pending deploy** (`bash scripts/deploy-supabase.sh`) + `FIREBASE_SERVICE_ACCOUNT_JSON` (for writes & revocation) |
| Wallet / Gifts / Tips / Boost / Internal Ads / Stripe Webhooks | `monetizationService.js`, `advertisingService.js`, `creatorEarningsService.js`, `GiftScreen.jsx` | `commerce-gateway` (full ad lifecycle, analytics, invoices, disputes, admin moderation, tips/gifts/boost) | Supabase PostgreSQL ledger & ad tables (`16/16` live) + Firestore content sync | Source complete & parity-tested; **pending deploy**; Stripe live checkout blocked by missing `STRIPE_*` |
| Media Uploads (22 buckets) | `supabaseMediaClient.js` | `media-gateway`, `media-lifecycle` | Supabase Storage (`7` public, `15` private) | **LIVE (`HTTP 200`, configured)** |
| Direct Posts, Comments, Likes, Saves, Follows, Blocks, Mutes, Search (Spark Firestore) | `firestoreService.js`, `commentService.js`, `socialGraphService.js`, `ExploreScreen.jsx`, `SearchScreen.jsx` | Direct Firestore (rules-enforced) | Firestore `(default)` | Operational under existing Spark rules; cross-screen follower counts synchronized |
| Remaining Specialized Callables (`99/237`) | `collaborationService.js`, `videoService.js`, community channels, admin subsets | Not yet migrated to Supabase Edge | Mixed | **Blocked** until migrated or Firebase Functions are explicitly deployed; `callableRoutingCoverage.test.js` freezes the set |
