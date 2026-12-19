# Arvdoul Supabase Backend Architecture & Deployment Runbook

**Status:** Source implementation complete; remote database migration (`20261219000001`), Edge Function deployment, Vault cron setup, and Firebase service-account secret provisioning are **pending external CLI/secret access** (Firebase Spark plan preserved — zero Firebase Cloud Functions required).

## 1. Authoritative Data Ownership Matrix

| Data Domain | Authoritative Store | Derived / Coordination Copy | Notes |
| --- | --- | --- | --- |
| Identity & Auth sessions | Firebase Authentication (`arvdoul-8057b`) | Verified RS256 ID tokens in Edge Functions | Single canonical UID (`firebase_uid`) across all services |
| User profiles, social graph, posts, comments, Vibes, Sparks, conversations, calls, settings | Firestore `(default)` | Read-only REST checks from Edge Functions | Existing app contracts preserved untouched |
| Ephemeral typing / presence | Firebase Realtime Database | Capability channel IDs (`tc_<32 hex>`) in Firestore | Rotating on member removal |
| Static SPA & PWA | Firebase Hosting | `dist/ads.txt` generated at build when configured | Never serves SPA HTML for API requests when `VITE_SUPABASE_URL` is set |
| Push transport | Firebase Cloud Messaging (HTTP v1) | Supabase `notification_dispatch_queue` + `push_device_tokens` | Never uses legacy FCM server keys |
| In-app notification history | Firestore `users/{uid}/notifications` | Supabase `notification_dispatch_queue` (push retry/dedupe only) | Independent of push delivery |
| New media objects (22 buckets: 7 public, 15 private) | Supabase Storage (`pnwyyaqgmghlwkyxrgsu`) | Supabase `media_assets` registry | Legacy Firebase Storage URLs stay readable |
| Durable queues, idempotency, rate limits, worker runs | Supabase PostgreSQL | None | `cross_backend_outbox`, `cross_backend_inbox`, `api_rate_limits`, `worker_runs`, `scheduled_jobs` |
| Financial double-entry ledger & payment events | Supabase PostgreSQL | Firestore notifications on settlement | `wallet_balances`, `financial_ledger` (immutable), `payment_events` |
| Internal Advertising Center | Supabase PostgreSQL | None (strictly separate from Google AdSense) | `ad_accounts`, `ad_campaigns`, `ad_delivery_events`, `ad_billing_ledger` |

## 2. Supabase Edge Functions Suite

| Function | Responsibility | Auth Mechanism | Status |
| --- | --- | --- | --- |
| `media-gateway` | Signed uploads, confirm, signed download URLs, metadata, list, delete, temp cleanup | Firebase RS256 ID token + Firestore resource authz | Source ready / **Not deployed** (HTTP 404 live) |
| `media-lifecycle` | `media_assets` registration/confirm/delete, account delete queuing, temp cleanup | Firebase RS256 ID token + account status check | Source ready / **Not deployed** (HTTP 404 live) |
| `outbox-worker` | Outbox processing, `call.expire`, account deletion cleanup, FCM HTTP v1 queue drain, rate-limit pruning, `worker_runs` logging | Dedicated `OUTBOX_CRON_SECRET` (`x-outbox-secret` / Bearer) | Source ready / **Not deployed** (HTTP 404 live) |
| `notify-gateway` | Authoritative notification writes (source-event verified), mentions, read/list/stats/delete, multi-device FCM token register/unregister/list | Firebase RS256 ID token + source-event check | Source ready / **Not deployed** (HTTP 404 live) |
| `social-gateway` | `getAdminStatus`, SSRF-safe `scrapeLink`, calls lifecycle, Vibes reactions/replies/shares/insights/delete/highlights, group create/manage/settings/invites/join requests, Polls (`votePoll`, `votePostPoll`, `getMyPollVotes`), Q&A (`addAnswer`, `editAnswer`, `deleteAnswer`, `castAnswerVote`, `acceptAnswer`), `recordPostView`, `report*` aliases, `getMutualFriends`, `propagatePostPrivacy` | Firebase RS256 ID token + block/privacy/CAS checks | Source ready / **Not deployed** (HTTP 404 live) |
| `community-events-gateway` | Events (`registerForEvent`, `cancelEventRegistration`, `getUserEventRegistrations`, `checkInEventAttendee`, `promoteEventWaitlist`, `submitEventFeedback`, `getEventAttendees`, `notifyEventAttendees`) & Communities (`createCommunity`, `updateCommunitySettings`, `deleteCommunity`, `joinCommunity`, `leaveCommunity`, `requestToJoin`, `approveJoinRequest`, `rejectJoinRequest`, `assignCommunityRole`, `communityModerate`, `getMyCommunities`) | Firebase RS256 ID token + role/capacity/CAS checks | Source ready / **Not deployed** (HTTP 404 live) |
| `commerce-gateway` | Stripe HMAC webhook verification, atomic PostgreSQL wallet transfers/gifts, internal ad campaigns/delivery/billing, admin financial report | Stripe HMAC-SHA256 (webhook) / Firebase RS256 + revocation check (RPCs) | Source ready / **Not deployed** (HTTP 404 live) |

All functions deploy with `--no-verify-jwt` (`supabase/config.toml`) because callers authenticate with Firebase Auth RS256 tokens verified inside `supabase/functions/_shared/firebaseAuth.ts`.

## 3. Environment Variable Matrix

| Variable | Runtime | Required | Visibility | Purpose |
| --- | --- | --- | --- | --- |
| `SUPABASE_URL` | Express / Edge (auto) | Yes | Server | Supabase project URL (`https://pnwyyaqgmghlwkyxrgsu.supabase.co`) |
| `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Express / Edge | Yes | **Secret** | Privileged PostgreSQL & Storage server access |
| `OUTBOX_CRON_SECRET` | Edge / pg_cron Vault | Yes | **Secret** | Dedicated secret for `outbox-worker` (never equal to service key) |
| `FIREBASE_PROJECT_ID` | Express / Edge | Yes | Server | `arvdoul-8057b` |
| `FIREBASE_DATABASE_ID` | Express / Edge | Yes | Server | `(default)` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) | Edge Secrets | For Admin REST & FCM v1 | **Secret** | RS256 OAuth2 assertion for Firestore Admin REST & FCM HTTP v1 |
| `ALLOWED_ORIGINS` | Express / Edge | Optional | Server | Comma-separated extra CORS origins |
| `STRIPE_SECRET_KEY` | Edge Secrets | For live payments | **Secret** | Live payment intent creation (fails closed `503` when unset) |
| `STRIPE_WEBHOOK_SECRET` | Edge Secrets | For live webhooks | **Secret** | HMAC-SHA256 `Stripe-Signature` verification |
| `TURN_URLS` | Edge Secrets | For NAT calling | Server | Optional TURN capability indicator on `/health` |
| `VITE_SUPABASE_URL` | Frontend | Yes | Public | Base Supabase URL for `supabaseMediaClient` & `supabaseEdgeClient` |
| `VITE_SUPABASE_FUNCTIONS_BASE_URL` | Frontend | Optional | Public | Overrides `${VITE_SUPABASE_URL}/functions/v1` |
| `VITE_MEDIA_API_BASE_URL` | Frontend | Optional | Public | Overrides Express/Edge media gateway base URL |
| `VITE_FIREBASE_VAPID_KEY` | Frontend | For web push | Public | Browser FCM registration key |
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

# 2. Push migration + deploy all 7 Edge Functions + run live probe
bash scripts/deploy-supabase.sh

# 3. Set required secrets in Supabase Dashboard -> Edge Functions -> Secrets
#    - OUTBOX_CRON_SECRET (random 32+ bytes, distinct from service key)
#    - FIREBASE_SERVICE_ACCOUNT_JSON (for Firestore Admin REST + FCM HTTP v1)
#    - ALLOWED_ORIGINS (if custom domains added)
#    - STRIPE_SECRET_KEY & STRIPE_WEBHOOK_SECRET (when activating live payments)

# 4. Run supabase/cron/schedule_workers.sql after adding Vault secrets.
```

## 6. Rollback Procedure

- **Edge Functions:** Redeploy prior git commit via `supabase functions deploy <fn> --no-verify-jwt`. Frontend `callableService.js` automatically falls back cleanly when an Edge route returns `404`/`503`.
- **Database Migration `20261219000001`:** Migration is purely additive and does not modify existing tables (`media_assets`, `cross_backend_outbox`, `cross_backend_inbox`, `notification_dispatch_queue`, `push_device_tokens`, `account_lifecycle_jobs`). Only revert new tables after exporting any `financial_ledger` or `payment_events` rows.

## 7. Interactive Feature Functionality Matrix

| Feature | Frontend Entry | Server Route (Supabase Edge) | Persistence | Status (Honest) |
| --- | --- | --- | --- | --- |
| Standalone Polls (create, list, refresh, vote, expiry, up to 10 options, duplicate rejection) | `PollsScreen.jsx`, `pollService.js` | `social-gateway`: `votePoll`, `getMyPollVotes` | Firestore `polls`, `poll_votes` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Post-Embedded Polls (single & multi-choice, expiry, sum-to-100%, already-voted reconciliation) | `CreatePoll.jsx`, `PollCard.jsx`, `PostCard.jsx`, `firestoreService.js` | `social-gateway`: `votePostPoll` | Firestore `posts/{id}`, `posts/{id}/poll_votes` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Q&A Posts (ask, answer w/ idempotency, edit, delete, up/down toggle, accept best, notifications) | `CreateQuestion.jsx`, `QuestionCard.jsx`, `PostCard.jsx`, `firestoreService.js` | `social-gateway`: `addAnswer`, `editAnswer`, `deleteAnswer`, `castAnswerVote`, `acceptAnswer` | Firestore `posts/{id}`, `answer_votes`, `answer_idempotency` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Events (RSVP, waitlist, cancel, check-in, promote, feedback, notify attendees; paid tickets fail closed) | `eventService.js`, `EventCard.jsx` | `community-events-gateway` | Firestore `events`, `event_feedback` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Communities (create, settings, soft delete, join/request/approve/reject, roles, ban/slow mode) | `communityService.js` | `community-events-gateway` | Firestore `communities` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Messaging Groups (create, manage members, settings, invites, join requests) | `messagesService.js` | `social-gateway` | Firestore `conversations`, `group_invites`, `group_join_requests` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Vibes / Stories (react, reply, share, insights, delete, highlights reorder) | `storyService.js` | `social-gateway` | Firestore `stories`, `highlights` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Post View Dedupe & Safety Reports (11 target types, deduped per reporter) | `firestoreService.js`, `PostCard.jsx`, `commentService.js`, `userService.js` | `social-gateway`: `recordPostView`, `report*` | Firestore `posts/{id}/views`, `reports` | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Calls Signaling & Expiry | `callService.js` | `social-gateway` + `outbox-worker` | Firestore `calls`, Supabase `cross_backend_outbox` | Source complete & unit-tested; **blocked live** until Edge deploy + `OUTBOX_CRON_SECRET` / `TURN_URLS` |
| Notifications & FCM HTTP v1 Push | `notificationsService.js` | `notify-gateway` + `outbox-worker` | Firestore `users/{uid}/notifications`, Supabase queue | Source complete & unit-tested; **blocked live** until Edge deploy + `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Wallet / Gifts / Internal Ads / Stripe Webhooks | `monetizationService.js`, `advertisingService.js` | `commerce-gateway` | Supabase PostgreSQL ledger & ad tables | Source complete & unit-tested; **blocked live** until migration `20261219000001` + Edge deploy + `STRIPE_*` |
| Direct Posts, Comments, Likes, Saves, Follows, Blocks, Mutes, Search (Spark Firestore) | `firestoreService.js`, `commentService.js`, `socialGraphService.js` | Direct Firestore (rules-enforced) | Firestore `(default)` | Operational under existing Spark rules |
| Remaining Specialized Callables (collaboration milestones, paid event refunds, Mux video upload, payouts, bulk notification jobs, AI captioning) | `collaborationService.js`, `videoService.js`, `creatorEarningsService.js` | Not yet migrated to Supabase Edge | Mixed | **Partially implemented / blocked** pending external provider keys (Mux/Stripe Connect) & further Edge migration |
