# Arvdoul competitive parity audit — 2026-12-28

**Verdict: a strong private-beta social product, not a peer of Facebook,
WhatsApp, Messenger, Instagram, TikTok or Snapchat at public global scale.**

This is a static repository review, not a penetration test, load test or live
deployment verification. I read the tracked client, Cloud Functions, Supabase
Edge, rules, Android shell, tests and readiness docs; I did not prove that every
line executes. No deployed backend, device farm, payment provider, TURN relay,
push credential or App Check attestation was available in this container.

The repository already says most of this in
`docs/PRODUCTION_READINESS_2026-12-22.md`. This audit exists so a reader cannot
mistake a feature flag, a service method or a compliance sentence for a working
product.

## Parity matrix

`Yes` means the repository contains a wired path, not that it is deployed.
`Partial` means the path exists but a dependency, surface or policy is missing.
`No` means there is no honest claim to parity.

| Capability | Facebook | WhatsApp | Messenger | Instagram | TikTok | Snapchat | Arvdoul (measured) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Identity and profile | Yes | Phone-first | Yes | Yes | Yes | Yes | **Yes** — Firebase Auth, profile privacy projection, rules-backed identity subdocs |
| Text/photo/video posting | Yes | Status | Yes | Yes | Yes | Yes | **Yes** — posts, comments, media upload, expiry, scheduled publish |
| Private messaging | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — direct/group threads, receipts, block/restrict; no E2EE provisioning |
| Group chat at scale | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — 250-member cap, approval queue, one message collection; no verified scale run |
| Stories / short video | Yes | Status | Stories | Reels/Stories | Yes | Yes | **Yes (code)** — Vibes and Sparks; playback and moderation need device evidence |
| Short-video discovery | Yes | No | No | Reels | Yes | Spotlight | **Partial** — deterministic ranking, durable not-interested, creator diversity; no trained recommender or watch-time model |
| Live video / audio spaces | Yes | No | No | Live | Live | Live | **Partial** — signaling and UI exist; calls/live flags default off; no TURN/SFU proof |
| Voice/video calling | Yes | Yes | Yes | Yes | No | Yes | **Partial** — call documents and client signaling; relay is not provisioned |
| Communities/groups/pages | Yes | Communities | Communities | Yes | No | No | **Yes (core)** — communities, channels, events, roles |
| Events/ticketing | Yes | No | No | No | No | No | **Partial** — event and ticket paths; paid events off without a live provider |
| Creator monetization | Yes | Business | No | Yes | Yes | Yes | **Partial** — coins, gifts, subscriptions, payouts; no live Paystack/Stripe, paid flags off |
| Advertising | Yes | Business | No | Yes | Yes | Yes | **No (by policy)** — house fallback only; ad delivery flags off |
| Search and discovery | Yes | Limited | Limited | Yes | Yes | Yes | **Partial** — indexed search and bounded fallback; no vector/search-at-scale proof |
| Push notifications | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — FCM/APNs queue and collapse; credentials not deployed here |
| Moderation and appeals | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — reports, auto-hide threshold, admin queue; no 24/7 review rota or appeals SLA |
| Accessibility | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — AST guards and focus traps; no assistive-technology test evidence |
| Localization | Yes | Yes | Yes | Yes | Yes | Yes | **No** — 230 keys, 3 screens plus navigation/notification chrome; most UI is English |
| Offline and weak networks | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — IndexedDB queues, service worker, warm snapshots; conflict UX is basic |
| Native mobile shells | Yes | Yes | Yes | Yes | Yes | Yes | **Partial** — Capacitor Android/iOS shells; no signed store build, no device evidence |
| Global compliance | Yes | Yes | Yes | Yes | Yes | Yes | **No** — no confirmed entity, NDPC filing, DPO, support rota, backups or on-call |
| Scale proof | Yes | Yes | Yes | Yes | Yes | Yes | **No** — no production load test; provider free tiers cannot host launch traffic |

## What is genuinely strong

- The authorization model is unusually explicit: `firestore.rules` covers
  identity subdocs, viewer-scoped likes/saves, private-account follow requests,
  blocks in both directions, message participant gates and policy-only fields.
- The codebase has real invariant guards for dead service methods, dead store
  keys, unread notifications, unfiltered content surfaces, index coverage,
  storage-path alignment, design-token drift and fabricated data. That is ahead
  of most startup repositories.
- Feed, comment and notification paths generally distinguish a failed read from
  an empty result, use bounded queries and respect block/mute state.
- The readiness documents already refuse to call an unconfigured provider live.

## Brutal gaps that a competitor would exploit

### 1. Messaging is not WhatsApp-grade

- There is **no end-to-end encryption**. The product correctly avoids a false
  lock badge, but users who expect WhatsApp privacy do not get it. Server
  operators and anyone who can read Firestore data can read message content.
- Delivery is online-first with an IndexedDB replay queue. There is no
  multi-device message sync protocol, no sender-key ratchet, no disappearing
  message enforcement beyond a per-conversation policy, and no verified
  backup/restore story.
- Group policy and member caps are implemented, but 250 members in one Firestore
  document plus a `lastRead` map is still close to the 1 MiB document limit.
  WhatsApp groups are not a Firestore-document design.
- Message search, forwarding limits, contact discovery, phone-number identity,
  and abuse reporting at WhatsApp scale are not equivalent.

### 2. Calling and live are not launch features

- Calls are disabled by default; without a TURN relay and SFU, two users behind
  symmetric NAT will not connect reliably. Firestore signaling is not an SFU.
- Live video/audio spaces share the same WebRTC transport and have no proven
  multi-peer capacity. The UI must not advertise "live" as reliable until a
  two-network, multi-peer test exists.
- There is no PSTN/SMS fallback, no call recording consent flow, no emergency
  calling, and no carrier-grade compliance.

### 3. Recommendations are ranking, not a recommender

- The For You/Sparks score is a deterministic mix of freshness, engagement,
  affinity tokens and a stored ranking score. There is no collaborative
  filtering, embedding retrieval, watch-time model, negative-feedback model at
  scale, or exploration/exploitation policy.
- TikTok's advantage is not "sort by likes"; it is a dense feedback loop,
  candidate generation and online experimentation. Arvdoul has none of those.
- The new durable `user_feedback` path fixes a real cross-device defect, but it
  is one bounded signal source. It is not a recommendation platform.
- Creator/category diversity caps prevent a single account filling a page; they
  do not create a diverse candidate pool if the underlying queries return the
  same popular authors.

### 4. Money is intentionally off, and the code is not a payment company

- Paystack is not implemented; Stripe is optional and unconfigured. Paid flags
  default off.
- Coins are non-cash credits. Creator payouts are cash-only, but the operating
  entity, KYB, tax reporting, chargeback handling and reconciliation rota do not
  exist.
- Marketplace, PPV, boosts, subscriptions and gifts have ledger/refund logic,
  but a live money path needs provider webhooks, idempotency, dispute handling,
  payout holds and accounting review. The repository has those in code in
  places; it does not have them in operations.

### 5. Trust and safety is a queue, not a team

- Report thresholds, auto-hide, admin queues and audit logs exist. There is no
  evidence of a 24/7 moderation rota, appeals SLA, CSAM escalation path,
  law-enforcement process, age assurance, or regional policy matrix.
- A global social network without those is not a global social network. It is a
  beta with an admin screen.
- The moderation UI is English-only, which makes reviewer throughput worse in
  non-English markets.

### 6. Localization is scaffolding, not a product

- The catalog has 230 keys across seven locales. It is consumed by the 404,
  Settings, Offline status, bottom navigation and notification action/filter
  chrome. Most screens, forms, errors, admin tools and legal flows are English.
- There is no professional translation review, no plural/gender QA beyond
  placeholder parity, no locale-specific content policy, and no RTL visual
  regression suite.
- The Arabic catalog sets `dir="rtl"`, but RTL layout is not proven across
  editor, media and data-table surfaces.

### 7. Mobile is a shell, not a shipped app

- The Android shell is hardened (`allowBackup=false`, no cleartext, HTTPS scheme,
  modern back dispatcher, keyboard resize). It is still a Capacitor WebView.
- There is no committed release keystore, no store listing, no signed AAB, no
  Play/App Store review evidence, no push certificate proof, and no device
  matrix run. The debug workflow builds an unsigned artifact only.
- iOS has privacy usage strings and a simulator build path, but no signing,
  TestFlight or review evidence.
- Native parity for camera, share sheet, background upload, Bluetooth, widgets
  and OS-level notifications is not demonstrated.

### 8. Reliability and cost are not at social-network scale

- Firestore is single-region by default. The repository has not demonstrated
  multi-region failover, point-in-time recovery, a restore drill or a backup
  retention policy.
- Free tiers cannot carry launch: 50k Firestore reads/day, 1 GB Supabase
  storage, 50 MiB per object, 200 composite indexes. The index count is under
  the cap now, but reads/writes still require Blaze and a real media plan.
- A 50 MiB video is 5% of Supabase Free. A short-video product needs an object
  store and CDN with lifecycle rules, transcoding, signed URLs and egress
  budgets.
- The client has warm caches and offline queues, but cache invalidation is
  spread across services and account switches. The guards cover many known
  paths; they do not prove a shared-device privacy guarantee.
- No load test has run against the real deployment. `tests/load/k6-health.js`
  measures the health endpoints, not feed, chat or media delivery.

### 9. Security residuals

- Client-writable `counter_shards` are value-bounded but still not bound to a
  writer identity. The documented residual is real.
- App Check enforcement is implemented but not live until the site key and
  `ENFORCE_APP_CHECK=true` are deployed.
- The CSP still allows broad `img-src`/`media-src` HTTPS hosts because user
  media comes from arbitrary storage. An XSS can exfiltrate through an image
  request unless media is proxied through one origin.
- Nominatim and MyMemory are called from the browser; MyMemory receives post
  text. That is a third-party processor disclosure and privacy risk, not a
  decorative integration.
- A browser cannot be a WAF, CSRF authority or DDoS scrubber. The repository
  correctly removed that theatre; the real controls still depend on provider
  configuration and operational response.
- Admin bootstrap is a documented manual claim step. A deployment that skips it
  has no administrator, and `admins/{uid}` is not client-readable by design.

### 10. Product gaps competitors have already solved

- No contact importer / address-book friend discovery comparable to WhatsApp or
  Messenger.
- No phone-number-first identity or SMS OTP path in the reviewed product.
- No mature live shopping, creator subscriptions with tax handling, brand
  collaboration workflow or ad auction.
- No mature recommendation explanations, "why am I seeing this", or
  ad/algorithmic transparency controls.
- No family/supervision tools, teen safety defaults, or age assurance.
- No mature data export/portability workflow or one-click account migration.
- No public developer platform, bots, mini-apps or business messaging APIs.
- No end-to-end encrypted backup, secret chats, or disappearing-media guarantees
  equivalent to Snapchat/WhatsApp.
- No proven search quality, entity graph, trend detection or spam/SEO resistance
  at web scale.

## Changes made in this parity pass

These are real, narrow improvements, not parity:

1. **Durable recommendation feedback.** `feedService.demotePost` now persists
   owner-scoped `user_feedback` with post/topic/tag/creator signals; the feed
   session reloads them, so "not interested" survives reinstall and a second
   device. `feedService.test.js`/`recommendationFeedbackPersistence.test.js`
   pin the shape; the merged session state is capped at 200 post ids and 200 signals so a remote `feed_sessions` document cannot grow without bound, and `user_feedback` create/update bounds `postId`, `authorId` and topic/tag arrays in `firestore.rules`. `round5UpdateHardening` pins the rule bounds.
2. **Sparks feedback and diversity.** `videoService` reads the same bounded
   feedback source, suppresses the exact Spark/creator, demotes disliked
   topics, and caps a page at two items per creator while still filling a sparse
   page.
3. **Community recommendations are surfaced and diversified.** Explore now
   calls `getRecommendedCommunities`, which bounds the candidate pool and caps
   one owner/category at two slots with a real fallback. The method is no longer
   dead service code.
4. **Offline status is localized.** The shared offline/sync surface now uses the
   catalog in all seven locales; the measured catalog is 230 keys consumed by
   three screens plus navigation/notification chrome.
5. **Android shell hardening.** Modern `OnBackPressedCallback`, keyboard
   `adjustResize`, configurable version code/name, optional operator-provided
   release signing (never a committed key), and a guard for each.

## Known limits and blockers (not fixed here)

- No deployed Supabase/Firebase backend, App Check attestation, payment
  provider, TURN/SFU, push credentials or store-signed mobile build was
  available.
- No load, device, screen-reader, RTL visual or restore drill was run.
- No professional translation review; the non-English catalog is parity-tested
  but not certified.
- No entity, NDPC filing, support rota, moderation team or on-call.
- Firestore/Supabase free tiers cannot host launch traffic.
- E2EE, AI generation, ads, paid events, marketplace, PPV and vector search
  remain off or partial by design.
- Recommendation quality is deterministic ranking, not a trained recommender.
- A commit, test run and PR do not make any of the above live.

## Verification for this pass

Targeted tests: `recommendationFeedbackPersistence`, `androidShellGuard`,
`i18n`, `i18nScopeHonesty`, `i18nArchitecture`, `feedService`,
`communityPrivacyRules`, `top20FrontendPolish`,
`storiesHomeExploreSearchMenuHardening`. Full-suite and lint results are recorded
in `docs/verification/latest-run.json` after `npm run test:record`; do not treat
an earlier count as evidence for this diff.
