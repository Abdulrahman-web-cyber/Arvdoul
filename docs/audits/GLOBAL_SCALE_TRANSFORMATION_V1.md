# Global Scale, Security, Cost and Revenue Transformation — V1

**Date:** 2026-12-21
**Scope:** `/workspace/project/Arvdoul` (Vite/React client, Firebase Spark, Supabase Edge/Postgres/Storage, Stripe commerce gateway)
**Method:** full-tree static review, schema-vs-code cross-check, test execution, production build, bundle inspection. No live project credentials, Stripe dashboard, Supabase logs, billing export or load-test environment were available.

## 1. Verdict

Arvdoul is **not ready for global scale**, and the gap is architectural, not cosmetic.

The product is a capable single-region Firebase application with a partially migrated Supabase backend. The migration is **not complete enough to be the authoritative backend**, yet parts of the client already treat it as authoritative. That produces three classes of defect:

1. **Dead features.** 97 of 235 client callables have no Supabase Edge route. On the Spark plan, Cloud Functions cannot be deployed, so those callables are unreachable in production.
2. **Split-brain finance.** The client reads coin balances and creator cash from Firestore; the Supabase ledger writes PostgreSQL. Only some paths mirror one to the other, and the mirror is best-effort.
3. **Schema drift.** Handlers wrote columns and tables no migration created. Ad funding credited balances without a ledger row; subscription renewals updated a table that did not exist.

This pass fixes several concrete P0 money defects and adds a hard-failing guard. It does **not** make the platform global-scale. The remaining work is a migration programme, not a patch set.

## 2. What was verified, and what was not

### Verified locally

- Full Jest suite: **387 suites, 3760 tests passed, 5 skipped** (`NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false`).
- Production build: **exit 0**, 15 MB `dist`, largest chunks 731 KB (ImageEditor), 579 KB (HLS), 514 KB (Firestore), 433 KB (TipTap), 399 KB (app index).
- Static schema audit: every `.from('table')` and `.rpc('fn')` in `supabase/functions` compared against `supabase/migrations`.
- Callable reachability audit: `src/services/callableService.js` `FUNCTIONS` keys compared with `src/services/supabaseEdgeClient.js` routes.
- Source-level guards added for the fixes in §5.

### Not verified

- No production Firestore/Postgres/Stripe/Supabase reads or writes.
- No deployed Edge function was invoked; no migration was applied.
- No load test, Core Web Vitals field data, billing export, p95/p99 latency, error-budget burn or revenue reconciliation was available.
- Emulator-backed suites were not run in this session (they require Java 21 + the Firestore emulator and skip themselves otherwise). A skipped emulator run is not evidence.

**Do not treat any fix here as shipped until the migration is applied and the Edge functions are redeployed.**

## 3. Architecture reality

| Domain | Claimed authority | Actual authority today | Consequence |
|---|---|---|---|
| Auth | Firebase Auth | Firebase Auth (verified in Edge via RS256 JWKS) | Sound |
| Posts/comments/social graph | Firestore | Firestore, client writes gated by rules | Sound, but client-writable counters remain |
| Coins | Supabase `financial_ledger` | Split: Supabase ledger + Firestore `users_private.coins` projection | Display and spend can diverge |
| Creator cash | Firestore `creator_balances` | Firestore | Supabase gifts credit coins, not cash |
| Subscriptions | Firestore `subscriptions` | Firestore | Webhook previously updated a missing Supabase table |
| Ads | Supabase `ad_*` + Firestore `ads` | Both | Schema drift caused unledgered credits |
| Media | Supabase Storage | Supabase Storage + Firestore rules for access | Private routing exists; public buckets still broad |
| XP/levels | Firestore `users` | Client-triggered callable + Firestore | Farmable within daily caps |
| Search | Firestore indexes + Algolia | Firestore; Algolia unconfigured | Discovery depends on backfills |

### The Spark constraint is the root cause

`docs/SUPABASE_BACKEND_ARCHITECTURE.md` states the Firebase Spark plan is preserved and “zero Firebase Cloud Functions required.” That is not true while 97 callables remain Firebase-only. Cloud Functions deployment requires Blaze. Therefore:

- The unmigrated callables are not “legacy”; they are **dead in production**.
- Any invariant enforced only in `functions/*.js` is not enforced.
- Any feature whose only writer is a Cloud Function has no writer.

The 97 unrouted callables include high-impact surfaces: `publishVibe`, `personalizeFeed`, `getVideoRecommendations`, `likeVideo`, `toggleVideoSave`, `recordVideoView`, `deleteVideo`, `moderatePost`, `moderateVideo`, `resolveUserReport`, `deleteUserData`, `applyVerificationDecision`, `bootstrapOwner`, `grantAdmin`, all collaboration project/milestone calls, all brand-partnership calls, all admin financial reconciliation calls, and several community channel calls.

Some are intentionally admin-only or externally blocked (Mux, Stripe Connect). Others are user-facing and simply unavailable.

## 4. P0 findings

### N901 — Ad funding credited real money without a ledger row

`handleFundAdAccount` updated `ad_accounts.balance_minor` first, then inserted `ad_billing_ledger` with `external_ref` and `stripe_payment_intent_id` — **columns that no migration created**. PostgREST rejected the insert; the error was ignored (`const { data: ledgerRow } = await ...`). The webhook had the same shape with `stripe_payment_intent_id`.

Result: an advertiser could pay, receive balance, and leave no accounting record. A retry or duplicate webhook could credit the same payment twice.

**Status:** fixed in this pass. New migration adds both columns, unique partial indexes, `platform_revenue_entries`, and `arvdoul_apply_ad_deposit` (row lock + `ON CONFLICT DO NOTHING` + balance move in one transaction). Both the RPC handler and the webhook now call the RPC and fail on error.

### N902 — Ad spend ledger inserts were rejected

`handleRecordAdDeliveryEvent` inserted into `ad_billing_ledger` without `idempotency_key`, which is `NOT NULL UNIQUE`. Every spend ledger row failed. Campaign/account spend counters still moved, so the advertiser was charged with no ledger entry.

**Status:** fixed. Spend inserts now carry `ad_spend_<event key>` and throw on error.

### N903 — Subscription renewals never granted their monthly coins

`invoice.payment_succeeded` read `user_subscriptions`, a Supabase table no migration created. The row was always absent, so `tierCfg` was always null and `creditPurchasedCoinPackage` never ran. `handleCreateSubscription` writes Firestore `subscriptions/{uid}`, not Supabase.

**Status:** fixed. The webhook now resolves the authoritative Firestore subscription by `stripeSubscriptionId` with Admin credentials, patches it, and fails closed (503) when Admin credentials are absent.

### N904 — Proration invoices granted a full month of coins

The old guard skipped only `subscription_create`; `subscription_update` (a proration delta) still passed and granted `coinsPerMonth`. A mid-cycle upgrade could mint a full month for a prorated charge.

**Status:** fixed. Only `subscription_cycle` and `manual` grant coins. The first month remains `handleCreateSubscription`’s `sub_first_<key>` grant.

### N905 — The financial health report fabricated zeros and a truncated total

`getFinancialHealthReport` read `platform_revenue_entries` (missing), ignored the error, and summed `.limit(500)` rows as `totalGrossMinor`. A failed read looked like “zero revenue”; a large platform looked like its first 500 rows.

**Status:** fixed. `platform_revenue_entries` is created; `arvdoul_financial_totals` returns exact sums; any read error returns 500 instead of zeros.

### N906 — Gift policy failed open

`assertRecipientGiftPolicy` read `user_settings/{recipientUid}` with the **caller’s** token. Those settings are owner-readable only, so the read was denied and `.catch(() => null)` defaulted the policy to `everyone`. A recipient who chose `none` could still be gifted.

**Status:** fixed. The read uses server credentials and throws 503 when the policy cannot be verified. A genuinely absent settings document still means the default (`everyone`), which is correct for a new account.

### N907 — Post gifts were completely broken and trusted a client amount

The client sends `{ postId, giftType }`. The inline `sendGift` route expected `{ recipientId, amount }`, so `recipientUid` was empty and every post gift returned 400. The route also accepted any positive amount up to 1,000,000 from the client.

**Status:** fixed. `handleSendPostGift` resolves the post author, rejects self-gifts and unavailable posts, prices the gift from `GIFT_VALUES`, enforces the recipient’s gift policy, debits the sender through the ledger, credits the author, updates `posts/{id}.stats.gifts`/`giftValue`, writes a `gift_transactions` row, and sends a routed notification.

### N908 — Recipient balance projection never moved

`applyCoinDebitToLedger` mirrored only the sender’s `users_private.coins`. A recipient’s displayed balance stayed stale after a gift; the next Supabase spend used the real balance, so the UI and the ledger disagreed.

**Status:** fixed. Both sender and recipient projections are written in one Firestore commit after a successful ledger entry.

### N909 — Money handlers accepted payments the product could not show

Every money handler writes a Firestore projection. With `FIREBASE_SERVICE_ACCOUNT_JSON` unset, those writes are unauthenticated and fail; the PostgreSQL ledger still moved. Purchases, gifts, subscriptions, PPV and payouts could take value and leave the product unchanged.

**Status:** mitigated. All value-moving handlers now call `requireFirebaseAdminForMoney()` and return 503 when Admin credentials are absent. This is a readiness gate, not a substitute for a single ledger.

## 5. P1 findings

### N910 — The dual ledger is still a dual ledger

Supabase `financial_ledger` is append-only and double-entry; Firestore `users_private.coins`, `creator_balances`, `coin_allocations`, `creator_earnings_ledger` and `platform_revenue` remain authoritative for parts of the product. `creditPurchasedCoinPackage` mirrors to Firestore only when Admin is configured; `applyCoinDebitToLedger` mirrors best-effort. There is no reconciliation job for the Supabase ledger and no outbox for projection repair.

**Impact:** a failed mirror leaves a user with coins they cannot see, or a displayed balance they cannot spend. A reconciliation report cannot prove the platform’s liability.

**Required:** one authoritative ledger. Either move the remaining Firestore finance documents into Postgres with a backfill, or declare Firestore authoritative and make Supabase a read-only projection. Add a daily reconciliation that compares ledger balances with the projection and alerts on drift. Do not run live payments until this is decided.

### N911 — Creator cash earnings are not credited on the Supabase path

`handleSendCreatorTip`, `handleSendMessageGift`, `handleSendVibeGift`, `handleSendLiveGift`, `handleSendLiveTip` credit the recipient’s **coin** balance and return `creatorEarningsMinor`, but never credit `creator_balances` or `creator_earnings_ledger`. Creators earn non-redeemable coins, not cash. The Firebase model credits cash from purchased allocations.

**Impact:** creators cannot be paid what the UI implies; the platform’s payout liability is understated.

**Required:** settle gifts/tips into `creator_balances.pendingMinor` (or a Postgres USD wallet) in the same transaction that debits the sender, and record platform commission in `platform_revenue_entries`. Until then, do not label coin gifts as cash earnings.

### N912 — XP is farmable

`awardExperience` accepts any `XP_RULES` action from the client with `count` up to 100. Daily caps limit the damage, but a user can earn the full daily cap of `post_created`, `comment_created`, `story_created` and similar actions without performing them. The server does not verify the underlying event for self-credit actions.

**Impact:** leaderboards, levels, royal eligibility and reputation can be gamed. The same defect exists in `functions/levelSystem.js`, so migrating it would not fix it.

**Required:** award XP inside the mutation that proves the action (post create trigger, comment create, story publish, follow edge), or require a server-verifiable source id. Keep the callable only for actions the server can prove (`daily_login`, `streak_milestone`).

### N913 — Client-writable counter shards are a bounded forgery surface

`counter_shards` allows a signed-in client to increment by ±100. The rule prevents an absolute mint, but the shard id is not bound to the writer, so a client can grind repeated writes and inflate any post’s likes/comments/saves/shares. The real fix is server-side counter mutations and `allow write: if false`.

**Impact:** engagement numbers, feed ranking and advertiser metrics are not trustworthy against a motivated attacker.

**Required:** move counter mutations into the Edge gateway (or Firestore triggers on a Blaze plan) and make the collection read-only to clients.

### N914 — Unread badges and notification totals still depend on client-maintained shards

The client writes notification and message counters. A missed decrement leaves a permanent badge. The existing guards catch shape drift, not lost updates.

**Required:** server-side unread counters keyed by the conversation/message write, with a periodic reconciliation.

### N915 — Search and discovery depend on manual backfills

`searchTokens`, `usernameLower`, `displayNameLower` and `authorIsPrivacy` are only present on documents written after the relevant change. Legacy accounts and posts are reachable only through a bounded directory sweep. The two backfill scripts are operations, not code, and have not been run against production in this session.

**Impact:** “same country, different state, cannot find each other” remains reproducible for legacy data.

**Required:** run `node scripts/backfill-search-tokens.mjs --apply` and `node scripts/backfill-post-author-privacy.mjs --apply`, then add a scheduled drift check.

### N916 — Private media is only as private as its bucket

Private posts/videos are routed to `post-images`/`post-videos`, but `avatars`, `posts`, `videos`, `thumbnails`, `sounds`, `comments` and `events` are public buckets. Any media written to a public bucket is readable by URL forever, regardless of later privacy changes. The media gateway checks visibility on the private path, not on a public object.

**Impact:** a user who changes a post to private does not revoke a previously public object URL. Deleting the post does not delete the object unless the lifecycle worker runs.

**Required:** route every post/video object through a private bucket by default; use public buckets only for genuinely public assets (avatars, event covers) with an explicit lifecycle. Add an object-deletion check to post deletion.

### N917 — The CSP is broad and meta-only

`index.html` sets `default-src 'self' https: data: blob:` and `connect-src https: ws: wss:`. Any HTTPS origin can be contacted; `script-src` allows several third-party origins. There is no HTTP `Content-Security-Policy` header in `firebase.json`, so `frame-ancestors`, `report-uri` and `sandbox` cannot be used. `X-Frame-Options: DENY` covers clickjacking but not the rest.

**Impact:** an injected script can exfiltrate to any HTTPS host; the policy is not a meaningful XSS containment boundary.

**Required:** move the policy to `firebase.json` headers, enumerate the exact Firebase/Supabase/Stripe/AdSense origins, drop `https:` from `default-src`/`connect-src`, and add a report-only rollout before enforcement.

### N918 — App Check is opt-in and unverified in production

`callableOptions()` enforces App Check only when `ENFORCE_APP_CHECK=true` at deploy. No deployment in this session proved that variable was set. Supabase Edge functions verify Firebase ID tokens but have no App Check equivalent.

**Impact:** scripted abuse of callables and Edge routes is possible with a valid token.

**Required:** enforce App Check for money/admin callables, add attestation or a server-side risk signal to Edge, and verify the deployed environment.

### N919 — Rate limiting fails open

`enforceRateLimit` logs and returns when the `arvdoul_check_rate_limit` RPC is unavailable. For money and auth-adjacent routes, a missing migration or database blip removes the limit.

**Impact:** a deployment mistake silently disables abuse controls on the highest-value endpoints.

**Required:** fail closed for money/admin routes; keep fail-open only for read-only routes.

### N920 — The Cloud Functions deploy path is untested in this environment

`deployIntegrity.test.js` verifies exports and declared dependencies, but no `firebase deploy --only functions` was run. The Spark plan makes it impossible. Any change that relies on a Firestore trigger (`postCounters`, `userCounters`, `eventCounters`, `scheduledPosts`, moderation) has no production writer.

**Impact:** counters and scheduled publication are client-maintained or stale.

**Required:** either upgrade to Blaze and deploy the triggers, or move each trigger to a Supabase Edge cron/queue with an equivalent idempotency key.

## 6. P2 findings and hygiene

- **N921 — Build emits four `INEFFECTIVE_DYNAMIC_IMPORT` warnings.** `CountersManager`, `settingsService`, `messagingContracts` and `BackgroundSyncService` are both dynamically and statically imported, so the dynamic import does not split a chunk. Pick one import shape per module.
- **N922 — `modulePreload: false`.** Fixed: module preload now emits the shell dependency graph (34 chunks in the measured build) while a `resolveDependencies` filter keeps Konva/tiptap/HLS/Stripe/ImageEditor out of the first paint.
- **N923 — `chunkSizeWarningLimit: 1000` hides a 731 KB chunk.** `ImageEditor` and `hls-vendor` are large. Keep them lazy, but add a budget check (e.g. 350 KB gzip per route chunk) and a visual-regression smoke test for the editor.
- **N924 — `useAuthorStanding` is a 219 KB chunk.** A hook should not pull a chunk that large. Inspect its transitive imports; likely a barrel file or an icon set.
- **N925 — Cost governance is a comment, not a model.** `docs/COST_BUDGET.md` states per-user budgets but nothing computes or enforces them. This pass adds `scripts/costModel.cjs` and `docs/COST_MODEL.md`; wire the model to real billing exports and alert on variance.
- **N926 — No SLOs or error budgets.** `prometheus.yml` and alert rules exist, but no SLO document defines availability, latency, freshness or durability targets. Define them before claiming reliability.
- **N927 — No disaster-recovery exercise.** Firestore export/import, Supabase PITR, Storage replication and Stripe replay procedures are undocumented as tested runbooks.
- **N928 — Account deletion is a Cloud Function.** `deleteUserData` is unrouted and undeployable on Spark. A user cannot exercise erasure end-to-end. Supabase `account_lifecycle_jobs` exists but is not the client path.
- **N929 — The client still imports Firebase SDK directly in no UI file, but many services depend on Firebase being reachable.** A Supabase-only deployment would break auth, profile, feed and storage reads. The migration is not severable.
- **N930 — The architecture document overstates completion.** It says 16/16 tables and “zero Cloud Functions required.” The code references tables the migrations did not create, and 97 callables are unrouted. Update the document or the code; do not let the claim stand.

## 7. Fixes applied in this pass

| File | Change |
|---|---|
| `supabase/migrations/20261221000001_financial_integrity_hardening.sql` | New ad ledger columns/indexes, `platform_revenue_entries`, atomic `arvdoul_apply_ad_deposit`, exact `arvdoul_financial_totals`, RLS/grants |
| `supabase/functions/_shared/stripeAndMonetization.ts` | Firestore subscription/payout lookup helpers; webhook-safe admin guard; atomic ad deposit; money-handler readiness gate |
| `supabase/functions/commerce-gateway/index.ts` | Atomic ad deposit in webhook; Firestore subscription lifecycle; cycle/manual-only grants; exact financial totals; post gift route |
| `supabase/functions/_shared/commerceHandlers.ts` | `handleSendPostGift`; gift-policy fail-closed admin read; recipient balance mirror; ad spend idempotency key; money-handler readiness gate |
| `supabase/functions/_shared/firebaseAdminRest.ts` | `firestoreRunQuery` now returns `__id` for patch-by-query |
| `src/__tests__/financialIntegrityHardening.test.js` | New hard-failing guard for all of the above |
| `.github/workflows/ci.yml` | New guard added to the hard-failing `guards` job |
| `scripts/costModel.cjs`, `docs/COST_MODEL.md` | Configurable unit-economics model |

## 8. Cost model

`docs/COST_MODEL.md` and `scripts/costModel.cjs` provide a transparent model. The defaults are **assumptions**, not invoices. At 1M DAU and $1.20 ARPU, with the default assumptions:

- Gross revenue: **$1.2M/month**
- Variable cost: **~$79.4k/month**
- Fixed cost: **$5k/month**
- Gross margin: **~93%**
- Cost per DAU: **~$0.084/month**

The largest variable lines are payment fees (~$43.8k), AI (~$12k), media/Supabase egress (~$10.8k), hosting (~$3.6k), Firestore reads (~$4.5k) and Firestore egress (~$1.8k). These are model outputs, not measurements. Replace every rate with the current provider invoice before using the number in a board deck.

**Financial sustainability cannot be claimed from this model.** It assumes 3% paid conversion and $1.20 ARPU, neither of which is measured. It also excludes creator payouts, refunds, chargebacks, fraud losses, support, tax and compliance. A real P&L needs those lines.

## 9. Performance

Measured build output (gzip):

| Chunk | Raw | Gzip |
|---|---:|---:|
| ImageEditor | 731 KB | 189 KB |
| hls-vendor | 579 KB | 181 KB |
| firebase-firestore | 514 KB | 147 KB |
| tiptap-vendor | 433 KB | 139 KB |
| app index | 399 KB | 110 KB |
| konva-vendor | 292 KB | 90 KB |
| firebase-extras | 253 KB | 74 KB |
| ChatScreen | 231 KB | 55 KB |

What is good: route-level code splitting, vendor chunks, lazy HLS/editor, no source maps in production, immutable asset caching, service-worker update banner.

What needs work:

- Enable module preload for the shell’s likely next routes and measure the effect.
- Resolve the four ineffective dynamic imports.
- Add a per-route gzip budget (suggest 250 KB) and fail CI above it.
- Measure real Core Web Vitals (LCP/INP/CLS) on mid-range Android; no field data exists.
- The feed’s Firestore read volume is bounded by guards, but the cost analyzer only counts unbounded `getDocs`; it does not measure per-item reads or listener fan-out. Add a read-budget test based on the cost model.

## 10. Security

Strong points:

- Firestore rules are extensive and tested; server-authoritative fields are pinned; admin grants are server-only.
- Edge auth verifies Firebase RS256 tokens against the project JWKS; App Check is available for money/admin callables.
- Stripe webhook verifies HMAC and replay timestamps; unconfigured secrets return 503.
- Media gateway authorizes private objects against Firestore membership/visibility and blocks direct client writes.
- Storage RLS is service-role only for private buckets.
- Secret scan and `npm audit --omit=dev --audit-level=high` are hard gates.

Open risks, in order:

1. **Dual ledger and best-effort projection** (N910). This is a financial-integrity risk, not just a bug.
2. **XP farming** (N912) and **counter forgery** (N913).
3. **CSP breadth** (N917) and **App Check not proven enforced** (N918).
4. **Rate-limit fail-open** (N919).
5. **Public media buckets** (N916).
6. **No end-to-end erasure** (N928).
7. **No production dependency/SBOM or container scan** for the Express dev server; the server is not part of the Firebase deploy, but it is shipped in the repo.

## 11. Reliability and operations

- No SLOs, error budgets, on-call runbooks or DR exercise (N926/N927).
- Scheduled jobs exist as Firebase pubsub functions, which cannot deploy on Spark. The Supabase `scheduled_jobs` table and outbox worker exist, but there is no proof they run every job the Firebase code defines.
- Reconciliation: Firebase has `ledgerReconciliation`; Supabase has no equivalent. Add one before enabling live payments.
- Observability: `healthCheck` and `systemMetrics` exist, but no dashboard/alert was verified against a real deployment.

## 12. Revenue and financial controls

Revenue lines in code: coin packages, subscriptions, ads (internal + AdSense boundary), PPV Sparks, marketplace, gifts/tips, boosts, brand partnerships, creator payouts.

Controls that are real:

- Server-side prices from shared config.
- Stripe idempotency keys and webhook signature verification.
- Atomic ledger RPC for coin debits/credits.
- Ad deposit RPC (new).
- Payout approval/rejection is admin-gated and audited in the Firebase path.

Controls that are missing or unproven:

- Creator cash settlement on the Supabase gift/tip path (N911).
- Daily ledger-vs-projection reconciliation (N910).
- Reserve/commission accounting for every gift path; some paths write only metadata.
- Refund/chargeback state transitions for Supabase payments.
- Tax/VAT handling beyond a creator tax profile.
- Payout velocity limits and fraud scoring.

## 13. Privacy and compliance

- PII is separated into `users_private` and scoped `profile_info` documents; rules enforce the scopes. This is a genuine strength.
- Account deletion is not reachable on Spark (N928).
- Data export (`exportUserData`) is in the Supabase gateway but not proven deployed.
- Analytics/telemetry consent is gated by `privacy.shareUsageData` in the Firebase path; verify the Supabase path.
- Retention: `docs/RETENTION.md` and `functions/retention.js` define sweeps, but they are undeployable on Spark. The Supabase side has no equivalent retention job for `payment_events`, `ad_delivery_events` or `api_rate_limits`.

## 14. Scale model (explicit assumptions)

The platform cannot serve “billions” on the current architecture. The binding constraints are:

| Subsystem | Current ceiling | Why |
|---|---|---|
| Firestore writes | ~1 write/s per document | Client counter shards help, but hot posts still contend |
| Firestore listeners | 1M concurrent per database (hard limit) | Each chat/feed listener consumes one; no fan-out tier |
| Firestore reads | Cost, not capacity | 250 reads/DAU/day is affordable at 1M; at 1B it is ~$4.5M/month in reads alone |
| Supabase Postgres | Single primary | No sharding/partitioning plan for ledger or ads |
| Media | Object storage + CDN | Egress is the dominant cost; no multi-CDN or transcoding ladder |
| Search | Firestore + Algolia (unconfigured) | No proven index at 1B documents |
| Messaging | Firestore subcollections | No partition strategy beyond the removed shards; 1 MiB document limit caps group size |
| Payments | Single Stripe account | No multi-processor failover or regional acquiring |

A 1B-user target requires a different data plane: partitioned messaging, a dedicated graph service, a search cluster, a ledger database with horizontal partitioning, and a media pipeline with multi-CDN. That is a multi-quarter programme.

## 15. Prioritized roadmap

### Phase 0 — Stop the bleeding (days)

1. Apply `20261221000001_financial_integrity_hardening.sql`.
2. Redeploy `commerce-gateway`; verify `sendGift`, `fundAdAccount`, `getFinancialHealthReport` against a staging Stripe test clock.
3. Set `FIREBASE_SERVICE_ACCOUNT_JSON`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` in Supabase; confirm money handlers return 503 until set.
4. Run both backfill scripts against staging; verify search and For You.
5. Enforce App Check on money/admin callables in staging.

### Phase 1 — One ledger (weeks)

1. Decide the authoritative ledger (recommend Postgres for finance, Firestore for content).
2. Move `creator_balances`, `coin_allocations`, `creator_earnings_ledger` and `platform_revenue` into Postgres, or declare Firestore authoritative and make Postgres a read model.
3. Backfill with a dry-run report and a reconciliation checksum.
4. Add a daily reconciliation job with `platform_alerts` on drift.
5. Remove every best-effort mirror; use an outbox for projections.

### Phase 2 — Server-authoritative engagement (weeks)

1. Move XP awards into the mutation paths; delete client self-award for provable actions.
2. Move counter shards server-side; set `allow write: if false`.
3. Move unread counters server-side.
4. Add a read-budget test and per-route cost budgets.

### Phase 3 — Complete the migration or upgrade Firebase (months)

1. Route the remaining 97 callables to Edge, or upgrade to Blaze and deploy the triggers.
2. Replace Firestore-trigger jobs with Edge cron/queue jobs if staying on Spark.
3. Implement account deletion and data export on the live path.
4. Add retention for Postgres operational tables.

### Phase 4 — Scale architecture (quarters)

1. Partition messaging and the ledger.
2. Add a dedicated search cluster and a graph service.
3. Multi-CDN media with transcoding ladder.
4. Multi-region read replicas and a DR exercise.
5. SLOs, error budgets, load tests at 10× projected peak.

## 16. Verification commands

```bash
# Full unit/integration suite
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false

# New financial-integrity guard
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false src/__tests__/financialIntegrityHardening.test.js

# Production build + chunk sizes
npm run build

# Unit economics (assumptions, not invoices)
node scripts/costModel.cjs --dau 1000000 --arpu 1.2

# Callable reachability audit
node - <<'JS'
const fs=require('fs');
const src=fs.readFileSync('src/services/callableService.js','utf8');
const names=[...src.match(/export const FUNCTIONS = \{([\s\S]*?)\n\};/)[1].matchAll(/^\s*[A-Z0-9_]+:\s*'([^']+)'/gm)].map(m=>m[1]);
const edge=fs.readFileSync('src/services/supabaseEdgeClient.js','utf8');
const routed=new Set([...edge.matchAll(/^\s*(\w+):\s*\{\s*fn:/gm)].map(m=>m[1]));
console.log(names.length, names.filter(n=>routed.has(n)).length, names.filter(n=>!routed.has(n)).length);
JS
```

## 17. Honest conclusion

The codebase has unusually strong static discipline: hundreds of guards, real rules tests, no fabricated counters in the newest paths, and a culture of deleting dead controls. That discipline is why the defects above were findable.

It is not a global-scale platform yet. The two things that matter most are not UI polish:

1. **Finish the backend migration, or upgrade Firebase and deploy the functions.** Until one of those happens, a large part of the product is dead code.
2. **Make one ledger authoritative and reconcile it.** Until that happens, every revenue number is a guess.

Everything else — performance, cost, growth, retention — is downstream of those two.

## 18. Additional finance-race fixes (same pass)

These were found while reviewing the payout and marketplace paths after the first
draft. They are part of the same change set.

### N931 — Payout approval could pay more than was held, and two admins could decrement twice

`handleApproveCreatorPayout` transferred `payout.amountMinor` to Stripe before
checking that `creator_balances.heldMinor` covered it, and the balance write had
no precondition. Two admins approving the same payout could both pass the status
check, both call the (idempotent) Stripe transfer, and both decrement
`heldMinor`, driving it negative. The rejection path had the same double-decrement
shape.

**Fixed:** the approval now rejects when `heldMinor < amountMinor`; both approval
and rejection write with the payout and balance `updateTime` as a precondition;
a lost race re-reads the payout and returns the paid/rejected record instead of
decrementing again.

### N932 — Marketplace stock could be oversold

Two buyers could read `stock = 1`, both pass the pre-check, both transfer coins,
and both decrement stock to `-1`.

**Fixed:** the stock/sales transform carries the listing's `updateTime`
precondition. If the commit loses the race, the buyer is refunded through a
distinct `mp_refund_<key>` ledger entry and receives a 409.

### N933 — A retry could open a second Stripe subscription

`handleCreateSubscription` created the Stripe subscription before writing the
local document. A failed local write left no active record, so a retry with a new
idempotency key could create a second subscription and charge twice.

**Fixed:** before creating, the handler lists the customer's active Stripe
subscriptions. If one exists for the same tier, it reconciles the local document
and returns it; a different tier returns 409. The client still reuses one key per
logical purchase, but the server no longer relies on that.

### N934 — Ad delivery budget is still a read-modify-write race (open)

`handleRecordAdDeliveryEvent` reads `ad_campaigns.spent_minor` and
`ad_accounts.balance_minor`, then writes `current + billed`. Two concurrent
deliveries can both pass the budget check and overrun the campaign cap. The event
insert is idempotent, but the budget is not.

**Required:** move delivery settlement into one `arvdoul_record_ad_delivery` RPC
that locks the campaign and account rows, checks the cap, inserts the event, and
writes the ledger/revenue rows in one transaction.

### N935 — Ad campaign counters are read-modify-write (open)

The same handler writes `spent_minor`, `impressions`, `clicks` and `conversions`
as absolute `current + n` values. Concurrent events lose increments. Use a
transactional `+n` update (or the RPC above).

### N936 — `platform_revenue_entries` was missing `creator_share_minor`

The ad-delivery and subscription upserts wrote `creator_share_minor`, but the
new table did not define it. The upsert would have failed and been swallowed.

**Fixed:** the column is in the migration with a non-negative check.

### N937 — Firestore reads did not expose `updateTime`

The optimistic-concurrency fixes above need the document's `updateTime`.
`firestoreGetDoc` and `firestoreRunQuery` now return `__updateTime` alongside
`__id`.

### N938 — Recipient projections were missing on the PPV/tip/marketplace path

`applyInternalCoinSpend` mirrored only the sender, so a creator's displayed coin
balance did not move after a PPV unlock, a Spark tip or a marketplace sale.

**Fixed:** both sender and recipient projections are written in one commit, on
replay as well as first application.

### N939 — Ad campaign serialization referenced an undefined variable

`serializeAdCampaign` returned `spentCents` but the local was `spendCents`, so
every campaign serialization threw `ReferenceError`. A Deno-side type check
(`tsc --noResolve` filtered for non-Deno/import diagnostics) caught it; the Jest
suite never executes the TypeScript.

**Fixed:** return `spentCents: spendCents`, simplify the unreachable `draft`
branch, and cast the blocked-owner id. The ad handlers are now type-clean apart
from the expected Deno/import diagnostics.

### N940 — A viewer could mint unlimited billable ad events

`handleRecordAdDeliveryEvent` used `body.idempotencyKey || defaultKey`, so one
signed-in viewer could send unique keys and bill 120 impressions/clicks per minute
against any active campaign. The event insert was idempotent only for keys the
client chose.

**Fixed:** the dedupe key is server-owned — one impression/click per campaign per
viewer per minute, one conversion per day. A client key is ignored.

### N941 — Supabase campaign creation accepted any authorization string

`handleCreateAdCampaign` treated any non-empty `adAuthorizationCode` as consent to
promote another creator's post. The Firebase callable already resolves
`ad_authorizations` by post + code + active, checks the partner and the expiry;
the Supabase path did not.

**Fixed:** the Supabase handler performs the same lookup and rejects a missing,
wrong-partner or expired authorization.

### N942 — Ad disputes and refunds could never be written, and could double-refund

`ad_billing_ledger.idempotency_key` is `NOT NULL UNIQUE`, but the dispute and
refund inserts omitted it, so every submission failed at the database. Resolution
also read the dispute, added the refund to the balance, and only then wrote the
ledger; two admins could both add the refund before the second insert hit the
unique key.

**Fixed:** both inserts supply a key (`ad_dispute_<uid>_<uuid>`,
`ad_refund_<disputeId>`), and resolution claims the row with a conditional
`status = 'disputed'` update before moving money. A failure rolls the balance and
the status back.

### N943 — A replayed rewarded-ad impression billed the campaign again

`handleWatchAd` wrote `ad_impressions/watch_<key>` and incremented `ads.spentCents`
in one commit, but without an `exists: false` precondition on the impression
document. Replaying the same idempotency key billed the advertiser again.

**Fixed:** the impression write requires `currentDocument.exists == false`, so a
replay fails the whole commit and the spend increment does not land.

### N944 — A blocked advertiser's ad was still served

`handleGetAd` returned a requested ad without checking the advertiser, and its
fallback picked the first eligible ad from any advertiser. Every other content
surface filters the mutual block set; ads did not.

**Fixed:** both branches resolve `checkBlockedPairServer` against the advertiser
and skip a blocked one.

### N945 — A marketplace refund could fail after the buyer paid

The purchase debited the buyer and credited the seller in one ledger entry, then
decremented stock. If the stock precondition failed, the compensation debited the
seller — which fails when the seller has already spent the coins — and the error
was swallowed while the response claimed "Your coins have been returned".

**Fixed:** the buyer's coins go to `system:marketplace_escrow`; the seller is
settled by a second idempotent entry after the stock/order commit. A stock conflict
refunds from escrow, which cannot fail on a user balance. A retry after a
successful stock commit settles the seller through the duplicate branch.

### N946 — A paid Spark could debit coins without granting access

`handlePayPerView` debited the buyer, then wrote `video_purchases/{uid}_{id}`
with `.catch(() => null)` and only when `ledger.applied`. A failed entitlement
write returned success with no access; a retry found no purchase, saw
`applied: false`, and skipped the write again. The free path had the same swallow.

**Fixed:** the entitlement is written whenever the ledger row exists (including a
duplicate call) and a write failure is surfaced so the client retries.

### N947 — Gifts bypassed a block, and one path fabricated the sender

`sendPostGift`, `sendMessageGift`, `sendVibeGift`, `sendLiveGift` and
`sendLiveTip` moved coins without checking the mutual block set, so a blocked
account could still pay the person who blocked them. `sendVibeGift` also labelled
an unresolvable sender as "Someone".

**Fixed:** every gift/tip path rejects a blocked pair (the same 403 as messaging),
and the sender label falls back to "A member" instead of inventing an identity.

### N948 — A creator tip always opened the wallet

The Supabase tip handler stamped `actionUrl: '/coins'` regardless of the content
it was sent on. The Firebase path routes a post tip to `/post/{id}` and a Spark
tip to `/sparks/{id}`.

**Fixed:** the tip notification derives `/post/{contextId}` or
`/sparks/{contextId}` and falls back to `/wallet` only when there is no target.

### N949 — Unresolvable actors were labelled "Someone"/"Unknown"

Notification copy, Vibe/message gifts, call banners, missed-call pushes and the
message-sender hydration fallback invented an actor name when the profile could
not be resolved. That is a fabricated identity in a trusted surface.

**Fixed:** every such fallback is the neutral role label "A member". No screen or
server path claims to know who an unresolvable account is.

### N950 — A stale `admin` custom claim outranked the canonical grant

`checkIsAdminCaller` returned true for `caller.claims.admin === true` before it
read `admins/{uid}`. Revoking the grant therefore did not revoke authority for a
token that still carried the claim — while `firestore.rules` and
`functions/auth.js` treat the document as canonical.

**Fixed:** the document is the only authority on the Supabase gateways; a claim
no longer grants admin, and an unavailable Firestore fails closed.

### N951 — A GDPR export could be silently incomplete

`handleExportUserData` swallowed every read failure into `[]`/`null` and still
returned `status: 'export_complete'`. A denied collection or a missing index
produced a truncated export that the user would treat as their full record.

**Fixed:** read failures propagate, so an incomplete export is an error, not a
false "complete" claim. The per-collection cap remains explicit.

### N952 — Device sessions were uncapped and a revoke reported `revoked: false`

The Supabase `registerDeviceSession` appended without the 20-session cap the
Firebase path enforces, and `revokeDeviceSession` wrote `revoked: true` but
returned `revoked: false` to the caller.

**Fixed:** new sessions prune the oldest beyond `MAX_DEVICE_SESSIONS` (20), and
the revoke response reports the state it actually wrote.

### N953 — A failed edge money call was replayed against Firebase

`callFunction` fell back to the Firebase callable for every edge error that was
not one of four codes. `functions/failed-precondition`, `already-exists` and a
500 from a handler that had already committed a ledger write therefore re-ran the
same money operation on the other backend.

**Fixed:** authoritative 4xx codes and a 500 from a `FINANCIAL_FUNCTIONS`
callable are hard failures; only transport/5xx-before-handler failures fall back.

### N954 — Supabase gifts/tips/PPV/marketplace paid creators in coins, not cash

The Firebase paths settle creator value into `creator_balances` and
`creator_earnings_ledger` (cash), but the Supabase handlers credited the
recipient's *coin* balance. A creator could never withdraw those coins, the
platform's 20% was never recorded, and the receipt fields
(`creatorEarningsMinor`) described a credit that did not exist.

**Fixed:** every coin-consuming creator path debits to
`system:platform_revenue`, then calls `creatorEarnings.ts` which writes the
ledger row, the `creator_balances` pending/lifetime increment and a
`platform_revenue_entries` record atomically (deterministic idempotency key).
A retry is a no-op; a failed commit is retried.

The ledger row carries `amountMinor`/`availableAt`, so the existing Firebase
`releaseCreatorEarnings` job can move the pending share into
`creator_balances.availableMinor`; without those fields the job would release a
zero amount and the creator could never withdraw.

### N955 — The GDPR export exported posts but not the person

`handleExportUserData` returned profile, posts, videos, comments, stories, follows
and saved/liked posts. It omitted direct messages, notifications, saved videos,
the identity/creator subdocuments, device sessions, follow requests, mutes,
restricts, support tickets, coin/gift/order/purchase ledgers, creator earnings,
reports and advertising accounts. A user exercising a data-subject request got
an incomplete file.

**Fixed:** the export now includes all of those, with a bounded conversation
message read and per-collection `warnings` instead of failing the whole export
when one collection is unavailable.

### N956 — Account deletion left every `users/{uid}` subcollection behind

The cascade deleted the `users/{uid}` root document but never its subcollections,
so a "deleted" account kept notifications, liked/saved posts, saved videos,
saved messages, close-circle rows, chat themes, story templates, seen markers
and the `profile_info` identity card readable. Comment likes/dislikes and post
like/save/poll-vote rows were also left behind.

**Fixed:** `USER_SUBCOLLECTIONS` is swept before the root delete, and the
content subcollection lists now include likes, saves, votes, voice and story
analytics shards.

### N957 — A failed Firestore projection was silently swallowed after the ledger moved

Every Supabase money handler debited/credited PostgreSQL first, then mirrored the
balance and wrote the content projection. The mirror and the gift/tip stats
commits ended in `.catch(() => null)`, and the content side effects were gated on
`ledger.applied`. On a replay `applied` is false, so a first-attempt projection
failure was never repaired: the buyer lost coins while the balance, gift row and
counter stayed stale, and the API still returned success.

**Fixed:** balance mirrors now throw a retryable `503`; gift/tip/impression
projections use a deterministic marker and `applyMoneySideEffectsOnce` /
`commitDedupedWrite`, so a retry repairs a missing projection and a duplicate
cannot increment the same counter twice. Coin purchases mirror on `ledger_id`,
not `applied`.

### N958 — A Supabase report was a label with no consequence, and its id was a path

`handleReportContent` wrote one `reports` row and returned. It did not count
distinct reporters, did not hide anything at the threshold, and accepted
`targetId`/`targetType` straight from the caller, so a value containing `/` or
`..` became part of a Firestore document path.

**Fixed:** reports now commit with a `report_counts/{type}_{id}` increment (the
deterministic report id makes a repeat a no-op), a 3-distinct-reporter threshold
flips `posts`/`videos` to `under_review` or `comments` to `isHidden` (only when
the target is not already removed), and `targetId`/`targetType` are validated.

### N959 — Supabase gifts moved coins but never granted gift XP

`XP_RULES` registers `gift_sent`/`gift_received`, and the Firebase gift paths
award them. The four Supabase gift handlers (`sendGift`, `sendMessageGift`,
`sendVibeGift`, `sendLiveGift`) debited and credited coins, recorded revenue and
sent the notification, then returned — no XP on either side. With Supabase edge
routing enabled the rule had no trigger.

**Fixed:** each path awards `gift_sent` to the sender and `gift_received` to the
recipient with the gift id as the idempotency source.

### N960 — A gift idempotency key was not scoped to the gift it paid for

Supabase used the client key alone as the ledger key (`post_gift:${key}`) and as
the gift document id. Reusing that key on a different post/Vibe/stream returned
the original ledger row, then the marker check skipped the new side effect — the
call reported success and delivered nothing. The Firebase callables reject a
reused key with a different recipient/amount.

**Fixed:** every gift/tip derives an `operationKey` from the key plus its target
(post, Vibe, stream, conversation), gift type and recipient, and uses it for the
ledger, marker, earnings, notification and content ids.

### N961 — Supabase notification aggregation was read-modify-write without a precondition

The aggregator read the notification, then committed a new `actors`/`actorCount`.
Two concurrent likes on the same post both read `actorCount: 1` and both wrote
`2`, so the inbox showed two actors as one; a concurrent first write also threw
an uncaught `ALREADY_EXISTS` instead of aggregating.

**Fixed:** the update carries `currentDocument.updateTime` from the read, both
the create and the update retry on a conflict (re-reading), and an exhausted
retry is logged rather than silently reported as persisted.

### N962 — "Mark all read" stopped at 200, and the unread decrement overwrote concurrent increments

`notify-gateway` marked one 200-row page and returned `hasMore`, which the client
ignores: the badge was zeroed while rows past 200 stayed unread. The shard
decrement read a count and wrote `current - take` absolutely, so a notification
that arrived between the read and the write was erased. The inbox cursor also
used inclusive `startAt`, repeating the boundary row on every page.

**Fixed:** the handler pages unread rows to exhaustion (bounded at 4,000), the
cursor is exclusive, and the decrement is a transactional `increment(-take)`
guarded by the shard's `updateTime` with retries.

### N963 — Vibe reaction and reply notifications opened a route that does not exist

`social-gateway` stamped `actionUrl: /vibes/{storyId}`. `AppRoutes` only has
`/vibes`; the parameterised path falls through, so tapping either notification
marked it read and navigated nowhere. Firebase stamps
`/stories?vibeId=…`, which `StoriesScreen` opens.

**Fixed:** both Supabase links use the real deep link, and the routing guard now
scans every server gateway for a `/vibes/` link.

### N964 — Event capacity trusted a denormalised count that can drift

`registerForEvent` compared capacity against `event.stats.attendeeCount`. A
cancelled registration, a failed write or a legacy event leaves that number
below the real attendee map, so a full event accepted more registrations.

**Fixed:** registration and waitlist counts are derived from the attendee map
itself before choosing `registered` or `waitlisted`.

### N965 — A community admin could remove the owner, and approval did not require a request

`leaveCommunity` only blocked the owner from leaving voluntarily; an admin
passing `targetUserId` could delete the owner's membership and leave the
community without an owner. `approveJoinRequest` also added any uid the caller
named, whether or not a pending request existed.

**Fixed:** any removal of the owner is refused, and approval requires a real
pending request. Rejection stays idempotent.

### N966 — Standalone poll voting ignored a block

`getPolls` hid a blocked creator's polls, but `votePoll` read the poll with
admin credentials and never resolved the block, so a hidden poll's id could
still be voted on (and its results read) through the callable.

**Fixed:** the transaction resolves both block directions against
`creatorId`/`authorId` and denies the vote.

### N967 — Firebase event capacity still trusted the denormalised counter

N964 fixed the Supabase gateway to count seats from the attendee map, but the
Firebase `registerForEvent` and `promoteNextWaitlisted` paths still read
`stats.attendeeCount`. A drifted counter overfills a capped event or promotes a
waitlisted user into a full room.

**Fixed:** both paths now use `countRegisteredSeats(event)` over the attendee
map; the mirror remains a display counter.

### N968 — Event cancellation refunded only the first 500 tickets

`cancelEventAndRefundTickets` read one `limit(500)` page, marked the event
cancelled, and stopped. Every ticket past the 500th stayed `active` and its
buyer was never refunded.

**Fixed:** the loop pages `event_tickets` with `startAfter` until the last short
page; each ticket still goes through the idempotent refund transaction.

### N969 — Sponsored search and ad delivery stopped hiding after 500 blocks

`getSponsoredSearchResult` read one 500-row page per block direction, and
`advertising.resolveMutualBlockedIds` capped at ten pages. Past the cap a
blocked advertiser's ad was eligible again — the same failure N774 fixed for the
feed, still present in the ad path.

**Fixed:** both now use `graphHelpers.readMutualBlockIds`, which pages both
directions to exhaustion.

### N970 — A failed cleanup step still reported the account completely deleted

`deleteUserData` caught and logged failures for `users/{uid}` subcollections,
`users_private`, `user_settings`, push tokens, device sessions, friend pairs,
recommendations and (when enabled) the auth user, then returned
`completely_deleted`. The subcollection helper also stopped at 100 pages
(50,000 documents) and reported nothing.

**Fixed:** every failure records a retry marker, the helper pages by cursor to
exhaustion, and the handler enqueues a durable deletion task whenever any marker
remains. The status can now only be `completely_deleted` when nothing was left
behind.

### N971 — A report id could be a path, and duplicate reports raced

`reportContent` built `reports/{uid}_{targetId}` from an unvalidated client
`targetId`. A value containing `/` turned the id into a nested document path,
and the read-then-`set` dedupe let two concurrent submissions from one reporter
both pass and both increment the target's report count.

**Fixed:** `targetId` must be a slash-free string of at most 128 characters, and
the report is written with `create()` so only one submission wins.

### N972 — The GDPR export still labelled a partial record "complete"

`handleExportUserData` reintroduced `safeCollect` warnings but always returned
`status: 'export_complete'`, read messages for only the first 20 conversations,
and truncated every collection at 500 documents without saying so. The client
downloaded the file and toasted success regardless.

**Fixed:** the export reports `export_partial` whenever a section failed or hit
the page cap, the warnings list names each truncated collection, every
conversation is exported, and `DataUsageScreen` warns instead of claiming a
clean success.

### N973 — A participant could raise a fake "Message from …" notification

`sendNotification` checked that sender and recipient were both in the
conversation but never that the referenced message existed or that the sender
wrote it. Any participant could raise up to 20 arbitrary message notices an hour
with a chosen title and body.

**Fixed:** a `message`/`group_message` notification requires a slash-free
`messageId` whose stored `senderId` matches the caller.

### N974 — Close-circle and connection Vibes stopped at 500 recipients

The story fan-out read one 500-row page of `users/{uid}/close_circle` and one
500-row page of `friend_pairs`, so a creator with more than 500 close friends or
connections delivered the Vibe to only part of the intended audience.

**Fixed:** both reads page with `startAfter` until the last short page.

### N975 — Expired-story subcollection deletion stopped at 50,000 rows

`deleteSubcollection` capped at 100 pages and returned silently. A viral Vibe
with more than 50,000 view/reaction/analytics shards kept the remainder after the
parent story was deleted.

**Fixed:** the helper pages with a `startAfter` cursor until the last short page.

### N976 — Clients could mint server-only notice types

`CLIENT_SOCIAL_NOTIFICATION_TYPES` still accepted `community_announcement`,
`event_update`, `event_rsvp`, `event_invite`, `poll_ending`, `vibe_milestone`,
`community_activity` and `channel_mention`, although no client code sends any of
them. Any signed-in account could therefore post a fake community/event/poll
notice into another inbox.

**Fixed:** the client allowlist is limited to the types `src` actually sends;
the removed types are now asserted server-only.

### N977 — Only the first ad impression of the day was ever billable

`recordAdDeliveryEvent` defaulted its idempotency key to
`viewer_campaign_event_day`, and every client call omits a key. The second and
third impressions allowed by the campaign's frequency cap all hit the same
ledger row and returned the first result, so advertisers were charged for one
impression a day per viewer.

**Fixed:** the default key includes a per-minute bucket. A retry inside the same
minute still collapses; distinct deliveries bill.

### N978 — The callable GDPR export was a partial record labelled complete

The screen calls the Firebase `exportUserData` callable, not the richer Supabase
route. That callable read 12 collections, swallowed every failed read as an empty
array, capped at 2,000 rows without saying so, and returned `export_complete`. It
omitted messages, notifications, coin and gift ledgers, purchases, tickets,
orders, earnings and the user's own reports.

**Fixed:** reads page with a cursor, report each failure/truncation, add every
owned collection (messages, notifications, coin/gift ledgers, purchases, tickets,
orders, creator earnings, all eleven report collections), and return
`export_partial` with a `warnings` list. The screen already warns on partial.

### N979 — Admin user finance reported 50 allocations as the user's whole balance

`adminInspectUserFinance` read at most 50 `coin_allocations` and summed them
into `activeAllocatedCoins`, and a failed read became an empty array — a
fabricated zero for the administrator reviewing a payout. It now pages every
allocation and fails the inspection when the read fails.

### N980 — Billing history showed a truncated page as the whole history

`getUserBillingHistory` returns at most 30 orders, 20 invoices and 30 content
purchases, with no indication that older rows exist. It now returns
`billingHistoryTruncated` and the wallet says when it is showing only the most
recent page.

### N981 — Wallet "purchased coins" was the first 200 allocations

`getUserBillingHistory` summed at most 200 `coin_allocations` into
`purchasedAllocatedCoins` and then reported the remainder as
`promotionalOrUnallocatedCoins`. A user with more purchases saw a fabricated
promotional balance. It now pages every allocation and fails the read rather
than returning a zero.

### N982 — The 6-hourly digest ran one user at a time

After fixing its first-1,000-users cap, the digest still issued each user's
notification query and each email serially. A 500-user page took minutes and
would time out on a real account base, so the "every user" fix only moved the
failure. Per-user queries and email sends now run with bounded concurrency
(20 and 8).

### N983 — In-chat search said "No results" after reading 100 messages

The local message search scans the newest 100 messages (server fallback: 200)
and the drawer rendered an empty result as "No results" for the whole thread.
It now returns `truncated`/`scanned` and the screen says the search covered only
the most recent window.

### N984 — A failed report collection read looked like an empty queue

`adminListModerationReports` swallowed each collection read failure and returned
the rest, so a moderator could clear the queue believing no reports existed for
that type. It now returns `partial`/`failedTypes` and the queue shows an
incomplete-list alert.

### N985 — Post views counted each viewer only once, ever

`recordPostView` documented "one view per (post, viewer) per day" but tested
`viewerSnap.exists`, so a returning viewer was never counted again and
`daily_stats` only ever recorded a first visit. The daily chart under-reported
every repeat view. The viewer document now records `lastViewedDate` and the
mirror derives the authoritative total from the daily buckets instead of the
distinct-viewer count.

### N986 — Account deletion left analytics, presence and push rows behind

`deleteUserData` deleted profile documents and graph edges but never touched
`profile_views`, `profile_viewers`, `profile_analytics/{uid}`,
`user_presence/{uid}`, `notification_counters/*` or the user's `push_queue`
rows. A deleted account stayed in other users' view counts and demographics and
could still appear online. All of those are now deleted, with budget-aware
offload.

### N987 — Deleted accounts stayed inside other users' likes and saves

Account deletion removed the author's own posts/comments but never the
viewer-scoped rows this user created on other people's content. Every liked or
saved post kept `posts/{id}/likes|saves|saved_by/{uid}` and the aggregate
counter still counted it. The deletion walk now removes those rows and
decrements the shard once per row, offloading if the budget is hit.

### N988 — Financial health hid failed aggregates and capped anomaly counts

`runFinancialReconciliationInternal` fell back to the system coin supply when
the wallet aggregate failed (so supply drift could never be reported), treated
a failed allocation aggregate as zero, and counted negative balances / open
payment exceptions from 20/100-row samples as if they were totals. It also
sampled only 50 processing payouts. Core aggregates now fail the run when they
are unavailable, anomaly counts use `count()`, processing payouts are paged, and
the report records the remaining truncation flags.

### N989 — Vibe insights showed a capped list length as the viewer/reply total

`getVibeInsights` read 100 viewers/reactors/replies and the sheet rendered
`items.length` as "N viewers", the tab labels, and (when `stats.replies` was
missing) the reply total. A Vibe past 100 entries displayed a fabricated 100.
The header/tabs now read the aggregate totals, an unavailable total renders
"—" instead of a list length, and the reply fallback is a real `count()`.

### N990 — Deletion left scheduled sends, Vibe replies and share rows behind

`deleteUserData` also missed pending `scheduled_messages` (they still sent
after deletion), `story_replies` authored by the account, and the top-level
`shares` rows that keep a post's share counter inflated. All three are now
removed, with the share counter decremented once per row.

### N991 — Account deletion left other users' follower counters inflated

`deleteUserData` deleted every `follows` edge naming the account without
touching the sharded follower/following counters. A deleted account's followers
kept it in their count forever. Each removed edge now decrements the surviving
side's shard (the deleted side is skipped).

### N992 — Event attendee roster showed a capped list as the whole roster

`getEventAttendees` sliced the attendee map to 200 and the screen rendered at
most 16 with no indication. The callable now returns `totalCount`/`truncated`,
the service carries them, and the tab states "Showing 16 of N" (and notes the
200-row server cap).

### N993 — Financial health reported a capped payment-exception list as a count

The health report read at most 50 `payment_reconciliation` exceptions and
rendered `payReconSnap.size` as "Open Payment Issues", so 50+ looked like
exactly 50 (and a failed read looked like 0). It now uses an aggregate count
when available, returns `null` when it could not measure, and exposes
`openPaymentExceptionsTruncated`; the card renders "—" or "N+".

### N994 — Coin drift audit compared the ledger against the public balance field

`auditCoinBalanceDrift` read `users/{uid}.coins`, but the authoritative balance
was moved to `users_private/{uid}` (N324) and the migration blanks the public
copy. Every migrated account could look drifted. The audit now reads
`users_private`, records whether its 500-row window was truncated, and resolves
the `coin_balance_drift` finding on a clean, complete sweep (a truncated sweep
leaves it open). The double-entry audit gets the same truncation flag and
resolves its `double_entry_audit` finding on a clean complete pass.

### N995 — The GDPR export omitted the scoped profile identity card

`bio`/`location`/`website`/creator suite were moved to
`users/{uid}/profile_info/{details,creator}` (N640), but `exportUserData` only
returned the public `users` doc and `users_private`. The user's own export now
includes both scoped documents as `profileInfo` and `creatorInfo`.

### N996 — Mutual-friends relation and block checks used canonical edge ids only

`getMutualFriends` read `follows/{a}_{b}` and `blocks/{a}_{b}` directly. Legacy
edges with arbitrary ids were invisible, so a real follower could be treated as
a stranger (denying a private profile's friends list) and a real block could be
ignored. It now resolves both directions by `followerId`/`followingId` (the
indexed pair) and uses `readMutualBlockIds` for the block gate.

### N997 — Server access gates still trusted canonical graph ids

`postAccess.assertVisible` (poll/Q&A votes, post-view analytics) and
`votePoll` read `blocks/{a}_{b}` and `follows/{a}_{b}` directly. Legacy edges
with arbitrary ids made the gate both over-permissive (a blocked viewer could
still vote on a poll and inflate post views) and under-permissive (a real
follower was denied a followers-only post). The gate now resolves blocks in
both directions and follows forward/reverse through the indexed actor-field
pairs. `trackProfileView`/`recordPostView` block checks use the same shape.

### N998 — Server graph gates, friend pairs and fan-out missed legacy edge ids

The same canonical-id assumption fixed on the client (N842) remained in server
authorization and fan-out paths: call blocking (`functions/calls.js`), DM
friends scope and push (`functions/messaging.js`), gift policy
(`functions/giftPolicy.js`), notification delivery
(`functions/notificationWriter.js`, `functions/notifications.js`), Vibe access
(`functions/stories.js`), Spark access (`functions/video.js`), Vibe gifts
(`functions/monetization.js`), follow XP (`functions/levelSystem.js`), and the
`friend_pairs` trigger/reconciler (`functions/userCounters.js`). A legacy block
row was ignored (blocked users could call, gift, notify and view), and a legacy
follow row was ignored (real friends were denied or never received a
connections-only Vibe). All of these now resolve edges by their indexed actor
fields. The friend-pair delete path also no longer removes a pair while the
reverse edge still exists. Added the reverse `restricts` composite index used by
the bidirectional restrict gate.
