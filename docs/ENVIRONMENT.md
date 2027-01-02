# Arvdoul environment contract

Last reviewed: 2026-12-25. This file is the runtime matrix; `.env.example` is the
copyable template. A variable that no runtime reads must not be advertised, and a
variable a runtime needs must not be missing from this matrix.

## 1. Runtime split

| Runtime | Entry point | Reads | Secret handling |
| --- | --- | --- | --- |
| Browser SPA | `index.html` → `src/main.jsx` | `VITE_*` baked at build time | Public by design; rules/server enforce access |
| Express/WebSocket server | `server.ts` (`npm start`) | `process.env` + `.env*` | Server-only |
| Supabase Edge Functions | `supabase/functions/*/index.ts` | Supabase Dashboard → Edge Functions → Secrets | Server-only |
| Firebase CLI / GitHub Actions | `firebase.json`, `.github/workflows/*` | GitHub Environment secrets/vars | Server-only |
| Legacy Firebase Functions | `functions/` | Functions runtime config/env | **Not deployed by the current CI**; see §5 |
| Build tooling | `scripts/generate-crawler-files.mjs` | `SITE_ORIGIN` (optional) | Public origin only; never a secret |

## 2. Browser (`VITE_*`)

Required for a production build (enforced by `node scripts/validate-build-env.mjs --strict`):

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY` (legacy alias: `VITE_SUPABASE_ANON_KEY`)
- `VITE_FIREBASE_VAPID_KEY`
- Firebase web config: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
  `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`,
  `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` — or the committed
  public `firebase-applet-config.json` fallback.
- `VITE_FIREBASE_APPCHECK_SITE_KEY` when `ARVDOUL_REQUIRE_APP_CHECK=true` (the
  production workflow defaults it to true).
- `VITE_STRIPE_PUBLISHABLE_KEY` only when `ARVDOUL_REQUIRE_PAYMENTS=true`.
  Stripe is **not** a launch dependency; keep payments disabled until a provider
  is chosen and verified.

Optional integrations (empty disables the feature; the UI must fail honestly):

- `VITE_ALGOLIA_APP_ID`, `VITE_ALGOLIA_SEARCH_KEY` — indexed search; Firestore
  fallback exists.
- `VITE_GIPHY_API_KEY` — GIF search; a static fallback exists.
- `VITE_AI_GATEWAY_URL` — self-hosted AI gateway; the AI Studio flag is off.
- `VITE_SENTRY_DSN` — crash export; gated by `privacy.shareUsageData`.
- `VITE_LOG_ENDPOINT` — remote log sink; gated by `privacy.shareUsageData`.
- `VITE_SFU_ENDPOINT`, `VITE_REALTIME_WS_URL` — calls/live transport. Calls are
  off by default until TURN/SFU is provisioned.
- `VITE_MEDIA_API_BASE_URL` / `VITE_API_BASE_URL` — external media gateway.
- AdSense/AdMob ids and slots — the flags default off; no ad revenue is claimed.
- `VITE_VECTOR_SEARCH_ENABLED`, `VITE_VECTOR_API_KEY` — vector search; flag off.
- `VITE_ANALYTICS_RANKING_TOP_N`, `VITE_APP_VERSION`, `VITE_INVITE_BASE_URL`.

## 2b. Build tooling

- `SITE_ORIGIN` — canonical public origin used by
  `npm run generate:crawler` / the `prebuild` hook for `sitemap.xml` and
  `robots.txt`, and the Vite build for `index.html` canonical / Open Graph /
  Twitter / JSON-LD URLs. It must be an absolute `http(s)` URL. When unset, the
  build keeps the Firebase Hosting origin (`https://arvdoul-8057b.web.app`). Set
  it at deploy time once the custom domain is final.

## 3. Supabase Edge secrets

Set these in **Supabase Dashboard → Project Settings → Edge Functions → Secrets**.
Never put them in a `VITE_*` variable or a committed file.

Required for the current backend:

- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY` (canonical) or `SUPABASE_SERVICE_ROLE_KEY` (alias)
- `FIREBASE_PROJECT_ID` (`arvdoul-8057b`)
- `FIREBASE_PROJECT_NUMBER` (`892956185588`)
- `FIREBASE_DATABASE_ID` (`(default)`)
- `ENFORCE_APP_CHECK` — defaults to `true` in Edge code; set `false` only for local development
- `FIREBASE_APP_CHECK_APP_IDS` — optional comma-separated App ID allowlist
- `SUPABASE_CALL_EXPIRY_ENABLED` — keep `false` until the legacy Firebase `expireStaleCalls` schedule is confirmed inactive; set `true` only during the explicit call-expiry cutover.
- `FIREBASE_SERVICE_ACCOUNT_JSON` — or `FIREBASE_CLIENT_EMAIL` +
  `FIREBASE_PRIVATE_KEY`; needed for Firestore Admin REST and FCM HTTP v1
- `ALLOWED_ORIGINS` — extra CORS origins for a custom domain

Optional / feature-specific:

- `TURN_URLS`, `TURN_STATIC_AUTH_SECRET` — coturn REST credentials are minted
  server-side with a 10-minute TTL. There is no static TURN username/credential.
- `SFU_ENDPOINT` — SFU media server; P2P still works without it.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — disabled until payments launch.
- `PAYSTACK_SECRET_KEY`, `PAYSTACK_NGN_PER_USD` — Paystack is the initial Nigerian
  rail. The NGN conversion rate is server-side only; a zero/missing rate fails
  closed. The webhook validates `x-paystack-signature` (HMAC-SHA512).
- `AI_OPENAI_API_KEY`, `AI_MODEL`, `AI_DAILY_BUDGET_USD`,
  `AI_RATE_LIMIT_PER_MIN`, `AI_DAILY_REQUEST_CAP` — AI gateway; AI Studio is off
  by default. The Edge `generateAIContent` route enforces the daily request cap
  in addition to its per-minute limiter.
- `ALLOW_INSECURE_MEDIA_FALLBACK` — keep `false` in production.

## 3b. Supabase Vault (database secrets, not Edge environment variables)

- `outbox_cron_secret` — generate a random value of at least 32 characters and store it in Vault.
- `outbox_worker_url` — `https://pnwyyaqgmghlwkyxrgsu.supabase.co/functions/v1/outbox-worker`.
- The worker validates `x-outbox-secret` through the service-role-only
  `arvdoul_verify_outbox_cron_secret` RPC. Do not duplicate this secret in
  Edge Function environment variables or the Express process.
- `supabase/cron/schedule_workers.sql` installs the one-minute `pg_cron` dispatcher
  after both Vault secrets and the Vault verifier migration exist.

## 4. Express server (`server.ts`)

`npm start` is a separate Node runtime, not the Firebase Hosting path:

- `PORT` (default 3000), `NODE_ENV`
- `GEMINI_API_KEY` — Google Gemini key for `/api/ai/*`
- `ALLOWED_ORIGINS`
- `SUPABASE_*`, `FIREBASE_*` as above
- `STRIPE_*` only if the Express Stripe routes are enabled

## 5. Legacy Firebase Functions (`functions/`)

The current deploy workflow deploys Hosting + Firestore/Storage/RTDB rules and
indexes, **not** `functions/`. `firebase.json` no longer declares a `functions/` deploy block; the source is kept for
local emulation and manual operations only. Do not treat a `functions/` change
as deployed until it is either:

1. migrated to a Supabase Edge route, or
2. explicitly deployed with a documented, approved `firebase deploy --only functions`.

The client callable registry currently has 237 operations and the
Supabase Edge route registry covers all 237; the checked-in
`scripts/callableRoutingBaseline.json` is empty. The client callable service
does not fall back to Firebase Cloud Functions when Edge routing is unavailable
or fails. This removes the Spark dependency for callable requests.

This does **not** by itself complete the background-trigger migration. Firestore
document triggers, Storage triggers, and scheduled jobs must each have a
verified Supabase event producer/consumer or a documented retirement decision
before the legacy `functions/` source can be removed. Firebase Admin
credentials are still required for privileged Firestore REST operations and
FCM HTTP v1 delivery.

## 6. Free-tier facts (checked 2026-12-22)

These are the published no-cost ceilings, not a quote. Verify in the provider
console before launch.

| Service | No-cost ceiling | Source |
| --- | --- | --- |
| Firestore | 1 GiB stored; 50,000 reads/day; 20,000 writes/day; 20,000 deletes/day; 10 GiB/month egress; **200 composite indexes** without billing | https://firebase.google.com/docs/firestore/quotas |
| Firebase Hosting | 10 GB stored; 360 MB/day transfer | https://firebase.google.com/pricing |
| Firebase Storage | 5 GB stored; 1 GB/day download; 20K uploads/day; 50K downloads/day (legacy bucket); 5 GB-months + 100 GB/month for new buckets | https://firebase.google.com/pricing |
| Realtime Database | 100 simultaneous connections; 1 GB stored; 360 MB/day download | https://firebase.google.com/pricing |
| FCM | No-cost | https://firebase.google.com/pricing |
| Supabase Free | 500 MB database; 1 GB file storage; 5 GB egress; **50 MB max object**; 50,000 MAU; 500,000 Edge invocations; 2M realtime messages; 200 peak connections; 1-day logs; 2 active projects; pauses after 1 week inactivity | https://supabase.com/pricing |
| Supabase Pro | $25/month; 8 GB disk; 100 GB file storage; 250 GB egress; 100,000 MAU; 2M Edge invocations | https://supabase.com/pricing |
| Paystack | Per-transaction pricing; Nigerian local headline is commonly 1.5% + ₦100 capped at ₦2,000, but the public page was Cloudflare-blocked at review time. Confirm the signed rate card in the Paystack dashboard before modelling revenue. | https://paystack.com/pricing |
| Stripe | Per-transaction; not a launch dependency | https://stripe.com/pricing |
| AdSense / AdMob | No fee; revenue share and approval are provider-controlled; current account is not configured/approved | https://support.google.com/adsense/answer/180195 |
| Giphy | Free API key with rate limits; no key means static fallback | https://developers.giphy.com/docs/api |
| Nominatim | Free, but usage policy requires an identifiable application and max ~1 request/second; direct browser use is not a production SLA | https://operations.osmfoundation.org/policies/nominatim/ |
| Algolia / Pinecone | Optional paid search/vector; Firestore fallback exists; flags off | https://www.algolia.com/pricing, https://www.pinecone.io/pricing/ |
| Sentry | Optional; free developer tier has a monthly error quota | https://sentry.io/pricing/ |
| SendGrid | Optional; legacy digest email only. Firebase Auth handles verification/reset email for launch. | https://sendgrid.com/pricing/ |
| Mux | Optional/legacy; Spark video falls back to Supabase; no Mux credentials are required for the current path | https://www.mux.com/pricing |

**Binding conclusion:** the free tiers cannot host a public social network.
Firestore's 50k reads/day and 20k writes/day, Supabase's 1 GB storage / 50 MB
object ceiling, and the 200-index cap are all below this product's normal load.
A launch needs at least Firebase Blaze (for indexes/billing and any legacy
Functions) and Supabase Pro (or an external object store + CDN).

## 7. Validation

```bash
node scripts/validate-build-env.mjs --strict
npm run check:bundle
npm run check:edge
node scripts/scan-secrets.mjs
npm test -- --runInBand
```

`src/__tests__/envTemplateCoverage.test.js` fails if `.env.example` and the code
drift. It now also catches `env.VITE_*` helper reads, which is how
`VITE_SENTRY_DSN` was missed.
