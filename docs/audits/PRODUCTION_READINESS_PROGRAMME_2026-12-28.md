# Production-readiness programme register — 2026-12-28

This is the execution register for the comprehensive engineering programme. It is an
index, not a replacement for the authoritative registers already in the repository. A
row is only `closed` when the code and its guard exist; deployment and provider state
remain `blocked` until an operator supplies evidence.

## Evidence grades

| Grade | Meaning |
| --- | --- |
| `code+guard` | Implemented in source and covered by a test/source guard. |
| `emulator` | Exercised against a local Firestore emulator or pure runtime test. |
| `deployed` | Observed against a deployed backend. **Not claimed in this workspace.** |
| `blocked` | Requires credentials, a provider, a billing plan, a legal entity or a human decision. |

## Workstreams

| Workstream | Entry point | Register / evidence | Status |
| --- | --- | --- | --- |
| A. Journey walk | Auth, feed, Sparks, Vibes, messaging, communities, events, wallet | `docs/frontend/FRONTEND_MASTER_BLUEPRINT.md`, route inventory | `code+guard`; no browser/device run in this container |
| B. Frontend correctness | `src/screens`, `src/components` | route/component inventories, a11y/AST guards, frontend token guards | `code+guard`; rendered mobile/desktop dark/light evidence remains outstanding |
| C. Core product | `src/services`, `functions`, `supabase/functions` | `docs/audits/PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md` | `code+guard`; provider-backed flows default off |
| D. Performance | boot/profile, inbox, Sparks, Vibes, counters, bundle | `docs/audits/PERFORMANCE_RELIABILITY_REMEDIATION_2026-12-28.md` (P01–P53) | `code+guard`; no deployed trace/benchmark |
| E. Security | `firestore.rules`, `storage.rules`, callables, App Check, Edge gateways | `docs/audits/ZERO_TRUST_PASS_V2.md`, `docs/PRODUCTION_READINESS_2026-12-22.md` | `code+guard`; App Check/attestation not live |
| F. Architecture | service singletons, boundary/reachability/cost guards, single-owner backend | `docs/SUPABASE_BACKEND_ARCHITECTURE.md`, `docs/FIREBASE_BACKGROUND_TRIGGER_MIGRATION.md` | callable routing `code+guard`; background scheduler ownership only partially proven |
| G. Reliability | timeout/abort lifecycle, retries, queues, offline replay | `src/__tests__/startupAndDataLoadingReliability.test.js`, lifecycle guards | `code+guard`; transport-level Firestore cancellation is not possible |
| H. Error handling | fail-closed reads, no fabricated successes, honest unavailable states | `noFabricatedData`, `noSwallowedErrors`, error-state guards | `code+guard` |
| I. Data/ownership | Firestore ↔ Supabase double-write ownership, counters, ledgers | `docs/audits/REPOSITORY_RECONSTRUCTION_V1.md`, migration ledger | mostly `code+guard`; migrations are not applied in the live project |
| J. Launch gate | deploy, scheduler run, App Check, payments, TURN, backups, legal | `docs/PRODUCTION_READINESS_2026-12-22.md` B1–B10 | `blocked` on operator evidence |

## Changes in this pass

| ID | Area | Change | Evidence |
| --- | --- | --- | --- |
| P14 | Reliability | Warm-profile fallback now closes the profile-attach span on every early return; the observed 240 s span was the warm `initialProfileLoaded` path, not a live network read. | `startupAndDataLoadingReliability.test.js` |
| P15 | Reliability | Migrated bare timeout races to `raceWithTimeout` in auth, profile, bootstrap, Firestore, search, Storage, Splash, SetupProfile and ad sync so timers are cleared when the work wins. | startup contract test; adaptive-timeout/source tests |
| P16 | Performance | A warm boot no longer holds the auth callback open while Firestore/IndexedDB initializes the live listener; the listener attaches in the background behind the same single-flight/generation guard. | startup contract test |
| P17 | Performance | Sparks abort now stops downstream work (`assertActive`), rethrows `AbortError`, binds the caller signal once and releases the active controller in `finally`. | startup contract test |
| P18 | Observability | Diagnostics carry `DIAGNOSTICS_SCHEMA_VERSION = 4`, a session epoch and optional per-span stage marks, so a copied trace is comparable and a slow stage is visible. | startup contract test + `devLoadDiagnosticsSpanOrigin.test.js` |

## Verification executed here

- Full Jest: **485/485 suites, 4,691 passed, 5 skipped, 0 failed**.
- Coverage: **34.37% statements / 30.58% branches / 32.17% functions / 36.25% lines**, above the 32/28/28/33 floors.
- ESLint: **0 errors**.
- Firestore emulator and deployed-backend evidence are not available in this container;
  do not promote any row to `deployed` from this document.

## Remaining launch blockers (not code-only)

The authoritative list remains `docs/PRODUCTION_READINESS_2026-12-22.md` B1–B10:

1. Deploy the Supabase Edge gateways and run the authenticated smoke tests.
2. Move off free-tier Firestore/Supabase limits and configure budget alerts.
3. Configure App Check site key and `ENFORCE_APP_CHECK=true`, then test a replayed token.
4. Provision coturn/TURN and smoke-test calls on two networks before enabling calls.
5. Configure payments only after KYB and the server-verified ledger path are live.
6. Complete legal/company/NDPC/privacy/refund/creator-tax work.
7. Deploy monitoring, alert routing, backups and a restore drill.
8. Confirm the canonical domain for sitemap, share links and email.

## What this register does not claim

- It does not claim a deployed backend, a scheduler run, a live payment provider, a live
  TURN relay, App Check attestation, or a measured production latency improvement.
- It does not mark a UI surface `visually-verified` without rendered mobile/desktop and
  dark/light evidence.
- It does not hide residual risk: Firestore reads are not transport-cancellable,
  client-writable counter shards remain a documented residual risk, and the live
  Supabase migrations/scheduler are not applied in the observed project.


## Fifth pass: trace provenance (2026-12-28)

| ID | Area | Change | Evidence |
| --- | --- | --- | --- |
| P43 | Observability | Span origins now reject zero/negative/future `startedAtPerf` and derive the relative value from the monotonic clock; a broken coalesced origin can no longer make unrelated spans look like one 3-minute operation. | `devLoadDiagnosticsSpanOrigin.test.js` |
| P44 | Observability | Aborted work is `cancelled`, not a successful coalesced request. | same |
| P45 | Observability | A span left active beyond 120 s becomes `stale` evidence instead of a permanent blocker. | same |
| P46 | Observability | `reactMount` is now stamped after React's first commit, not before `root.render()`. | same |

The Android/native launch lifecycle cannot be measured here: a Capacitor Android
shell is now checked in, but this container has no JDK, Android SDK, emulator or
device, so no APK/AAB could be built or exercised. That remains an external
evidence gap, not a verified native implementation. See `docs/MOBILE.md`.

## Sixth pass: delivery cache and bounded startup (2026-12-28)

| ID | Area | Change | Evidence |
| --- | --- | --- | --- |
| P47 | Delivery | Firebase Hosting header rules are last-match-wins; the catch-all `**` rule now precedes `/assets/**`, so the immutable cache is no longer overridden by `no-cache`. The unhashed default avatar gets a 24 h override. | `hostingCacheOrderGuard.test.js` |
| P48 | Delivery | The service-worker cache stamp hashes asset contents, the manifest and the worker source, not only asset filenames. | `npm run build`; `dist/sw.js` stamp |
| P49 | Startup | Installed-PWA navigation races the network against 1.2 s and serves the cached shell on timeout, with an explicit 503 when neither is available. | `pwaNavigationFallbackGuard.test.js` |
| P50 | Startup | The profile listener resolves Firestore without waiting for Auth persistence; service methods still resolve Auth through `initialize()`. | `userServiceFirestoreInit.test.js` |
| P51 | Reliability | The Home feed forwards and checks its abort signal; an abort is rethrown, never converted into a fallback page. | `startupAndDataLoadingReliability.test.js` |
| P52 | Observability | Edge errors retain the deployed endpoint, gateway function and a `contractMismatch` flag for 404s. | startup contract test; `supabaseGatewayDispatchCoverage.test.js` |
| P53 | Observability | The real span store is exercised in Jest (done/cancelled/hit/coalesced), not only through source-string assertions. | `devLoadDiagnosticsLifecycle.test.js` |

These remain `code+guard`; no deployed Hosting response, device trace or gateway
version is available in this container.


## Seventh pass: privacy cache, notification locale and native shell (2026-12-28)

| ID | Area | Change | Evidence / remaining limit |
| --- | --- | --- | --- |
| P54 | Privacy | `writeWarmProfile` is now a projection, not a copy of the profile document. Identity fields are persisted only when the canonical `profileInfo` scope is `EVERYONE`; location is additionally gated by `locationPrivacy`; creator fields by `creatorInfo`; links by `links`; coins/xp/level/metrics/privacy are never persisted. A private profile cannot retain its bio/contact/economy data in device localStorage for the next offline boot. | `instantBootAndWarmCache.test.js`; no browser storage inspection was possible in this container. |
| P55 | i18n | Notification action copy now composes a single actor in the active locale; unknown/disabled notification types no longer render a server-authored English title as localised copy; trusted system notices keep their server body. Filters and time groups are translated, and aggregate counts use locale compact formatting. | `notificationText.test.js`, notification wiring suites, `i18nScopeHonesty.test.js`; provider push/email templates remain English. |
| P56 | i18n/offline | A loaded non-English catalog is cached for 30 days under `arvdoul_locale_bundle_<code>`. A lost chunk/offline start can paint the last selected language; the cache is not user content and is not a substitute for shipping a reviewed catalog. | `i18nArchitecture.test.js`; no real offline device run. |
| P57 | Recommendation safety | Sparks watch-next no longer fails open when hidden-author resolution fails. A blocked/muted creator can no longer reappear because a safety read rejected; the screen shows its existing error state instead. | `integrationWiring.test.js`; actual two-account feed behaviour still needs the Firestore emulator. |
| P58 | Android | Capacitor 9 shell added: `capacitor.config.json`, Gradle Android project, HTTPS WebView scheme, backup disabled, cleartext disabled, manifest camera/mic/notification permissions, Android back-to-WebView-history, debug build workflow. No APK/AAB was built here. | `androidShellGuard.test.js`; `docs/MOBILE.md` records missing JDK/SDK, `google-services.json`, native credential providers, native push setup, App Links domain and signing. |
| P59 | Ownership evidence | The generated background-job register now distinguishes an applied pg_cron migration, the checked-in unapplied `supabase/cron/schedule_workers.sql`, and the GitHub Actions workflow whose execution is unverified. It no longer calls scheduling simply "unowned" while hiding the checked-in mechanisms. | `node scripts/generate-engineering-registers.mjs`; no scheduler run observed. |
| P60 | iOS | Capacitor 9 Xcode project added with camera/microphone/photo usage descriptions, SPM plugin package and an unsigned simulator compile workflow. No IPA was built; Apple signing, push entitlements and App Store Connect remain operator-owned. | `androidShellGuard.test.js`; `docs/MOBILE.md`. |

This pass remains `code+guard`. It does not claim a deployed native app, a
successful Android build, a live scheduler, a reviewed translation catalogue or
a device-level privacy test.
