# 🏛️ Arvdoul

**The privacy-first social platform** — feed, stories, reels, messaging,
live streaming, audio spaces, AI studio, marketplace, and creator
monetization. The runtime is Firebase Auth + Firestore + Hosting plus Supabase
Edge Functions/Storage; the legacy `functions/` tree is **not deployed by the
current CI**.

> Production readiness: **not launch-ready — see
> [Production Readiness 2026-12-22](docs/PRODUCTION_READINESS_2026-12-22.md)**.
> No self-assigned quality scores; the gates below and the audit ledger are the
> source of truth.

---

## Quick start

```bash
npm install
npm run dev          # http://localhost:3000 (binds 0.0.0.0)
npm test             # 4,715 unit/integration/a11y tests across 487 suites
npm run test:coverage # same + enforced coverage floor (see jest.config.cjs)
npm run lint         # ESLint (0 errors is the CI gate)
npm run build        # production bundle (dist/)
```

Legacy Cloud Functions live in [`functions/`](functions/); they are not part of
the current deploy. The callable routing baseline is empty: every client-used
callable is registered to Supabase Edge (`scripts/callableRoutingBaseline.json`).
Firebase Functions is not a production fallback.

## What's inside

| Area | Highlights |
|---|---|
| **Core** | 48 services (feed, messaging, monetization, moderation, wallet…) under `src/services/`, shared toolkit in `src/utils/` (CacheManager, RateLimiter, IdempotencyKey, Logger, AuditLogger) |
| **Security** | Server-enforced controls — `firestore.rules`, Edge Firebase ID-token verification, `functions/rateLimit.js`, an explicit-origin CSP, App Check on the Firebase callable path and default-on Edge App Check verification (attestation is only live once the site key is deployed and `ENFORCE_APP_CHECK=true`). Messaging is **not** end-to-end encrypted: no key provisioning exists, so no lock badge or E2EE claim is rendered. Browser-side WAF/CSRF/DDoS "services" were removed as theatre (§11). |
| **Observability** | Prometheus-format metrics + RUM web vitals (`metricsService`, `rumService`), `ops/` stack (Prometheus + Grafana + alerts) — see [OBSERVABILITY.md](docs/OBSERVABILITY.md) |
| **Feature flags** | `src/services/featureFlagService.js` — Firebase Remote Config with static fallback and admin kill-switches |
| **i18n** | Scaffolding, not a localized product: a 230-key catalog (en, es, fr, de, pt, hi, ar — key-parity tested, Arabic sets `dir="rtl"`, non-English bundles lazy-loaded) wired into the 404, Settings, Offline status, bottom-navigation, notification action/filter/group copy and feed/comment date-number surfaces. A loaded non-English catalog is copied to a bounded 30-day device cache so an offline first paint can use the last selected locale. Most UI copy is still hardcoded English. `src/i18n/` |
| **CI/CD** | `.github/workflows/` — lint, test (coverage-gated), build, `npm audit`, Firebase rules syntax check, staging/production deploys |
| **Infra** | `firestore.rules`, `firestore.indexes.json`, `storage.rules`, Firebase configs |

## Engineering gates (CI)

1. **Tests** — `npm test` must pass. The `test` job also runs `--coverage`;
   global and per-file coverage floors are enforced (`jest.config.cjs`, floor
   is currently low and ramps up over time).
2. **Lint** — ESLint errors are the gate (`no-unused-vars` warnings are expected).
3. **Build** — production bundle must compile.
4. **Security** — `npm audit` (high/critical fail) plus a Firebase rules syntax check.
5. **Accessibility** — axe-core gates on core UI primitives (WCAG 2.1 AA).
6. **i18n parity** — every locale must contain every English key.
7. **`guards` job (hard-failing)** — the invariant suites: architecture
   boundaries, Firebase cost, security-services, deploy integrity, shared-config
   sync and Firestore rules compile. Add new invariant suites here.

## Docs

- [Production Readiness 2026-12-22](docs/PRODUCTION_READINESS_2026-12-22.md)
- [Fifty-bug hardening round 2026-12-28](docs/audits/FIFTY_BUG_ROUND_2026-12-28.md)
- [Competitive parity audit 2026-12-28](docs/audits/FULL_PLATFORM_PARITY_AUDIT_2026-12-28.md)
- [Environment contract](docs/ENVIRONMENT.md)
- [Engineering Readiness & roadmap](docs/ENGINEERING_READINESS.md)
- [Observability stack (Prometheus/Grafana)](docs/OBSERVABILITY.md)
- [Disaster recovery](docs/DISASTER_RECOVERY.md)
- [Cost budget](docs/COST_BUDGET.md)
- [Messaging](src/MESSAGING_README.md)
- [Native mobile delivery decision and status (Android/iOS)](docs/MOBILE.md)
