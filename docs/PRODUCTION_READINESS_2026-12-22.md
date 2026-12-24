# Arvdoul production-readiness review — 2026-12-22

Companion docs: `docs/ENVIRONMENT.md` (runtime matrix and provider ceilings),
`docs/audits/ARVDOUL_DEFECT_REGISTER.md` Batch 15 (N1099–N1118).

## Verdict

**Not production-ready.** The repository is a large, unusually well-guarded
social product, but a public launch today would fail on four independent classes
of blocker:

1. **Backend routing is split.** 99 `FUNCTIONS.*` keys the UI calls have no
   Supabase Edge route. The CI deploy does not deploy Firebase Functions. If
   those functions are absent, those surfaces are dead; if they are present, the
   app has two backends and two authorization models.
2. **The billing plan cannot carry the product.** Firestore Spark allows 50,000
   reads/day, 20,000 writes/day and 200 composite indexes; the repository declares
   223 indexes. Supabase Free allows 1 GB storage and 50 MB per object. A launch
   needs Blaze + Supabase Pro (or an external object store/CDN).
3. **No payment provider is live.** Paystack is the correct first provider for
   Nigeria, but it is not implemented; Stripe is optional and unconfigured. All
   paid features are off by default (gifts/tips remain for existing coin
   balances), so the product cannot earn new revenue.
4. **The operating entity and compliance are not in place.** No confirmed
   Arvdoul company, TIN, NDPC registration, Paystack KYB, AdSense approval,
   support rota, backups or on-call. A solo operator cannot run a 24/7 global
   social network with money flows without these.

This is a strong **private-beta** candidate for the core social loop (auth,
profiles, feed, posts, comments, Vibes, Sparks, chat, communities, events) after
the free-tier and callable-routing issues are resolved. It is not a
**public, monetized, international launch**.

## What this pass changed (N1099–N1118)

| ID | Severity | Finding | Fix | Guard |
| --- | --- | --- | --- | --- |
| N1099 | Medium | The architecture runbook still instructed operators to set static `TURN_USERNAME`/`TURN_CREDENTIAL`, while the code had moved to minted coturn REST credentials. | Runbook now documents `TURN_URLS` + `TURN_STATIC_AUTH_SECRET`; credentials are minted per call. | `turnCredentials.test.js` checks the Edge gateway and rejects the static names. |
| N1100 | Medium | `.env.example` omitted `VITE_SENTRY_DSN`, and the coverage guard only matched `import.meta.env.VITE_*`; a helper holding `const env = import.meta.env` was invisible. | Template documents the DSN; guard matches `env.VITE_*`. | `envTemplateCoverage.test.js`. |
| N1101 | High | Spark video and audio accepted 100 MB, but the Supabase upload path rejects >50 MiB. A 51–100 MB upload passed validation and failed after the user waited. | `videoConfig.cjs` and the synced Functions copy use 50 MiB; the audio screen reads the same constant. | `sparksArchitecture.test.js`, `sharedConfigSync.test.js`. |
| N1102 | High | 16 flags gating unconfigured providers defaulted **on** (AI, E2EE, calls, ads, PPV, coin purchases, payouts, marketplace, paid events, brand collabs, vector search). | Defaults are off for every provider-dependent feature; gifts/tips stay on for existing coin balances. | `launchFlagDefaults.test.js` (guards job). |
| N1103 | High | The remote `Logger` sink shipped warn+ entries to `VITE_LOG_ENDPOINT` regardless of `privacy.shareUsageData=false`; metrics and crash reporting were gated, logs were not. | `Logger.setTelemetryEnabled()` gates the network sink; `useUserSettings` applies the same consent switch to all three sinks. | `loggerTelemetryConsent.test.js`. |
| N1104 | Medium (partial) | CSP used blanket `default-src 'self' https: data: blob:` and `connect-src 'self' https: ws: wss:`. | `default-src 'self'` and `connect-src` are explicit; meta/header match. **Residual:** `img-src`/`media-src` still accept any HTTPS host (user media), so an XSS can still exfiltrate via a pixel. | `cspHardeningGuard.test.js`, `securityHeadersGuard.test.js`. |
| N1105 | **Critical** | 99 UI-called callables have no Edge route; the CI deploy never deploys `functions/`. | Frozen the set in `scripts/callableRoutingBaseline.json`; a new unmigrated callable fails CI. | `callableRoutingCoverage.test.js` (guards job). |
| N1106 | High | Supabase Edge gateways verify Firebase ID tokens but do not verify App Check; only the Firebase callable path does. | Documented as open; do not claim App Check protection for Edge traffic. | `docs/ENVIRONMENT.md`. |
| N1107 | **Critical (business)** | Paystack has no implementation, webhook, verification or UI. Stripe exists but is unconfigured. | Checkout/purchase/payout flags default off; gifts/tips stay on for existing balances; no screen claims checkout is available. | `launchFlagDefaults.test.js`. |
| N1108 | **Critical (capacity)** | Free tiers cannot host the product: Firestore 50k reads/day, Supabase 1 GB / 50 MB object, Hosting 360 MB/day, 200-index cap. | Documented with official sources; recommendation is Blaze + Supabase Pro. | `docs/ENVIRONMENT.md` §6. |
| N1109 | High | The 223 composite indexes exceed the 200 no-billing cap (existing N1056). | Still open: prune 23+ or enable billing. | `indexBudgetGuard.test.js`. |
| N1110 | High | Calls are disabled by default because TURN/SFU is not provisioned. | Keep `messaging.calls=false` until coturn and `TURN_STATIC_AUTH_SECRET` are configured and smoke-tested. | `turnCredentials.test.js`; manual smoke test. |
| N1111 | High | No confirmed company, TIN, NDPC registration, Paystack KYB, AdSense approval, support rota, backups or on-call. | Checklist below; do not use a relative’s company without a written assignment/licence. | Manual/legal review. |
| N1112 | Medium | One 50 MB video is 5% of Supabase Free; 100 users × 10 videos can exceed 1 GB. | Model storage before video cohorts; use Supabase Pro or an external object store/CDN. | `docs/ENVIRONMENT.md` §6. |
| N1113 | Medium | Nominatim and MyMemory are still called directly from the browser; MyMemory sends post text to a third party. Nominatim is now globally paced at 1.1 s, cached for 10 minutes and disclosed in the UI, but the viewer IP is still exposed. | Add a server proxy if the privacy requirement demands it; keep the notice. | `nominatimClient.test.js`; provider review. |
| N1114 | Low | SendGrid code is legacy; Firebase Auth already sends verification/reset email. | Use Firebase Auth templates for launch; do not deploy SendGrid. | `docs/ENVIRONMENT.md` §6. |
| N1115 | Medium | `firebase.json` still declares `functions/`; an operator can accidentally deploy a second backend. | CI deploy is scoped to rules/indexes/Hosting; remove the block when the last callable migrates. | `ciDeployGate.test.js`. |
| N1116 | Low | The sitemap and document-head canonical/og:url now follow `SITE_ORIGIN`; the checked-in default remains the Firebase app origin. | Set `SITE_ORIGIN` at deploy time once the canonical domain is live. | `sitemapPublicRoutesGuard.test.js`. |
| N1117 | Low | The entry is 342.1 KiB and 299 chunks total 10,188.8 KiB; ImageEditor is 191.2 KiB after replacing its dynamic icon namespace with named imports (N1071). | Dependency audit and route-level payload budgets remain; selective preload is done. | `bundleBudgetGuard.test.js`. |
| N1118 | High | No deployed monitoring, alert routing, backup/restore drill or on-call. | Deploy `healthCheck`/`systemMetrics`, alert routes, backups and a restore drill. | Manual ops review. |

## Launch blockers (must be true before public registration)

| # | Blocker | Evidence | Minimum acceptable outcome |
| --- | --- | --- | --- |
| B1 | Callable routing | 99/237 UI-called functions have no Edge route; `functions/` is not deployed by CI | Migrate the core set or explicitly deploy Functions with a written decision. At minimum: `publishVibe`, `likeVideo`, `shareVideo`, `toggleVideoSave`, `recordVideoView`, `getVideoRecommendations`, `createCommunityPost`, channel read/send, `searchGlobalUsers`, `generateFriendRecommendations`, `getPersonalizedFeedML`, `deleteUserData`. |
| B2 | Billing plan | 223 > 200 indexes; Firestore 50k reads/day | Enable Firebase Blaze (or prune to ≤200 and remove Functions fallback). Set budget alerts. |
| B3 | Supabase plan | 1 GB storage, 50 MB object | Supabase Pro (100 GB) or external object store/CDN; align the UI limit to the real object ceiling. |
| B4 | Payments | No Paystack/Stripe implementation or credentials | Keep all paid flags off. If monetizing: implement Paystack initialize/verify/webhook + ledger idempotency, KYB, refunds, reconciliation, support. |
| B5 | App Check on Edge | Edge gateways verify ID tokens only | Add App Check verification to the Edge gate (or document that Edge relies on ID token + rate limits; do not claim App Check). |
| B6 | Calls relay | No TURN/SFU | Deploy coturn with `TURN_STATIC_AUTH_SECRET`, set `TURN_URLS`, smoke-test on two networks; then enable `messaging.calls`. |
| B7 | Legal/company | No confirmed entity/TIN/NDPC | Incorporate Arvdoul (or a new entity), register TIN, NDPC/NDPA compliance, published privacy/terms, refund policy, support contact. |
| B8 | Operations | No on-call/backups/alerts | Deploy monitoring, alert routes, backups and a restore drill; define incident and abuse-response ownership. |
| B9 | Media/email processors | Nominatim/MyMemory direct browser calls | Proxy/rate-limit or replace; disclose processors; add consent where required. |
| B10 | SEO/canonical | Sitemap uses Firebase origin | Publish from the canonical domain with a generated sitemap. |

## Provider decisions

### Payments: Paystack first, Stripe later

- **Paystack** is the right first provider for a Nigeria-based social product:
  NGN collection, local cards/transfers/USSD, and a dashboard for refunds and
  disputes. It is **not implemented**. The schema already allows
  `payment_orders.provider='paystack'`, but `payment_events` still only allows
  `stripe|manual|internal`, so a Paystack webhook needs a migration.
- **Stripe** is already wired for cards/subscriptions, but it is unconfigured
  and is not a launch dependency. Keep `ARVDOUL_REQUIRE_PAYMENTS=false` and
  `monetization.coin_purchases=false` until a provider is live.
- Do **not** claim either provider is live. The public Paystack pricing page was
  Cloudflare-blocked during this review; confirm the signed rate card in the
  Paystack dashboard before modelling fees. The commonly published Nigerian
  local headline is 1.5% + ₦100, capped at ₦2,000; treat that as unverified.
- If payments are implemented, the only acceptable path is: initialize →
  verify transaction server-side → idempotent ledger credit → webhook with
  signature verification → reconciliation. Never credit coins from a client
  callback alone.

### Ads: off until approval

- AdSense is an individual account; it cannot simply be transferred to a future
  company. AdMob requires a published mobile app; this is a web SPA.
- `ads.adsense_web`, `feed.ads`, `ads.campaign_delivery` and
  `search.sponsored_ads` are off by default. Do not count ad revenue in the
  launch model.
- If ads return: apply under the operating entity, publish consent/CMP, keep
  house-ad fallbacks clearly labelled, and never record house impressions as
  billable.

### Email: Firebase Auth for launch

- Firebase Auth sends verification and password-reset email. That is enough for
  launch and avoids a new processor/secret.
- The SendGrid code lives in legacy `functions/` and is not deployed. Do not
  wire SendGrid into the launch path.
- If product digests return, evaluate Resend/Brevo/SendGrid on deliverability,
  EU/NG data location, and free-tier limits; add the processor to the privacy
  policy first.

### AI, music, E2EE, vector search: off

- No AI key, no licensed music catalogue, no E2EE key provisioning, no Pinecone
  index. The flags default off. Do not add a “secure/encrypted” or “AI-powered”
  claim until the capability is real and tested.

## Cost model (honest floor, not a quote)

The repository has no production usage telemetry, so an “actual cost at 100 /
1k / 10k / 100k users” would be fabricated. The only defensible numbers are the
provider ceilings and fixed plan prices:

| Scenario | Minimum plan | Why | Order-of-magnitude monthly floor |
| --- | --- | --- | --- |
| Private beta (≤100 users) | Supabase Pro $25 + Firebase Blaze usage + domain | Free Supabase pauses after 1 week inactivity; 223 indexes need billing; media >1 GB | ~$30–80 + payment fees |
| 1,000 users | Supabase Pro + Small compute + Blaze | 100 GB storage, 250 GB egress, 2M Edge calls; Firestore reads/writes grow | ~$80–250 + media egress + fees |
| 10,000 users | Supabase Pro/Team + Medium compute + Blaze + CDN | Media storage/egress dominates; search/feed reads grow | ~$300–1,200 + media + fees |
| 100,000 users | Supabase Team/Enterprise + Firebase Blaze + CDN + on-call | Multi-region media, support, moderation, backups | ~$2,000–10,000+; measure with load test |

Binding free-tier facts and sources are in `docs/ENVIRONMENT.md` §6. The old
`docs/COST_BUDGET.md` numbers (100K reads/day/user, 100MB/day/user) were not
provider quotas and are replaced with measured ceilings.

## Business / legal / operations checklist

These are not code and are not done. Do not launch a monetized public platform
without them.

- [ ] Incorporate the operating entity (CAC) and obtain a TIN with FIRS.
- [ ] Open a business bank account and a Paystack business account; complete KYB.
- [ ] Register with the Nigeria Data Protection Commission (NDPC) / NDPA
      compliance; publish privacy policy, terms, cookies/consent, data-subject
      request process, retention and deletion policy.
- [ ] Publish refund, chargeback, payout and creator-tax policies.
- [ ] Appoint a data protection officer/contact and an abuse/moderation contact.
- [ ] Obtain AdSense/AdMob approval only under the operating entity; do not
      transfer an individual account.
- [ ] Set up support (email/ticketing), on-call, incident response and a
      status page.
- [ ] Backups: Firestore export, Supabase PITR/backup, Storage inventory, and a
      tested restore drill.
- [ ] Budget alerts and hard caps on Firebase/Supabase; a daily cost review.
- [ ] Domain/DNS/SSL under the entity, with the canonical domain used in
      sitemap, share links and email.

Official starting points (verify at filing): CAC https://www.cac.gov.ng/,
FIRS https://www.firs.gov.ng/, NDPC https://ndpc.gov.ng/, Paystack
https://paystack.com/, Google AdSense https://support.google.com/adsense/.

## Verification evidence

- Targeted suites added/updated in this pass:
  `envTemplateCoverage`, `turnCredentials`, `launchFlagDefaults`,
  `loggerTelemetryConsent`, `cspHardeningGuard`, `callableRoutingCoverage`,
  `sparksArchitecture`, `sharedConfigSync`, `monetizationFlows`.
- Full Jest: **417/417 suites, 3,976 passed, 5 skipped, 0 failed**
  (`npm run test:record`, 2026-12-22; `docs/verification/latest-run.json`).
- Coverage (`npm run test:coverage`): 33.87% statements / 30.69% branches /
  30.75% functions / 35.7% lines, above the 32/28/28/33 floors.
- ESLint crash-bug gate: 0 errors. `npm run check:edge`: 7/7 Edge entrypoints
  type-check cleanly, 11 Edge pure-logic tests pass. `npm run build`: clean;
  bundle budget passes at 10,188.8 KiB total JS (650 KiB per chunk / 10.25 MiB total ceiling).
- **Not verified in this container:** a deployed Supabase project, Firebase
  Functions deployment, App Check enforcement, Paystack/Stripe checkout, TURN
  relay, Firestore emulator journeys, browser/device UI, load test, backup
  restore. Do not mark those green from this report.

## Recommendation

Run a **closed beta** with the core social loop, all paid/AI/ads/calls flags off,
Supabase Pro + Firebase Blaze, and a written decision on the 99 unmigrated
callables. Do not open public registration or take money until B1–B10 are closed.
The strongest part of this repository is its invariant/guard culture; the weakest
part is the gap between “the code has a path” and “the deployed product has a
working, paid, legally operable path.”
