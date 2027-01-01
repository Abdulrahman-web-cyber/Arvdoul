# Deployment Phases to the Real World

Generated/updated 2026-12-30. Reproduce the technical gates with
`node scripts/deploy-readiness-report.mjs` (offline; UNKNOWN means "not
verifiable from the repository"). Deployment is currently **paused**; nothing
here authorises a deploy.

Current verdict (measured): **Phase 1 = NO-GO**, single technical blocker =
**no scheduler** (no `pg_cron`/`cron.schedule`/`pg_net`; `outbox-worker` has no
clock). Everything else in Phase 1 passes.

## Phase 0 — Decisions only the owner can make (blocks everything)

| # | Decision | Why it blocks | Status |
| --- | --- | --- | --- |
| 0.1 | Business model: which revenue rails to enable? | All monetisation flags are **off** except gifts/tips; coins cannot be bought, so there is no live revenue | OPEN |
| 0.2 | Firebase plan + budget ceiling (Spark vs Blaze) | Spark caps and has no billing alerts; Blaze risks unbounded spend without a cap | OPEN |
| 0.3 | Payment provider + KYC (Stripe vs Paystack) | Code is Stripe-first; Paystack only referenced as a ledger provider value | OPEN |
| 0.4 | Legal entity, ToS, Privacy Policy, GDPR/DPDP, age gating | Cannot launch a social/money product without these | OPEN |
| 0.5 | Creator payout policy + tax handling | `monetization.creator_payouts` off; payout/tax model undefined | OPEN |
| 0.6 | Moderation staffing/vendor + content policy | Auto-hide threshold exists; human review/appeals undefined | OPEN |
| 0.7 | SMS/email/AI vendors (phone auth, notifications, AI) | Each is a per-use cost and a privacy decision | OPEN |
| 0.8 | Domain, app-store/Play accounts, support channel | Launch logistics | OPEN |

## Phase 1 — Technical correctness blockers (engineering)

Gate: `node scripts/deploy-readiness-report.mjs` → Phase 1 GO.

| Gate | Status | Note |
| --- | --- | --- |
| Firestore index budget ≤ 200 | PASS (165) | 35 slots headroom; prune before adding |
| Client unbounded reads = 0 | PASS | `firebaseCostGuard` |
| Server unbounded reads = 0 | PASS | `edgeQueryBudgetGuard` |
| Supabase export wiring 30/30 | PASS | `outbox-worker` calls every export — **not** legacy-job ownership |
| Legacy job replacement | BLOCK | 61 of 79 legacy jobs have no replacement (register) |
| Env template complete | PASS | `.env.example` |
| Secret scan present | PASS | `scripts/scan-secrets.mjs` |
| Scheduler mechanism | PASS | GitHub Actions cron `.github/workflows/outbox-scheduler.yml` (no Firebase Functions) |
| Scheduler active | BLOCK | Needs `SUPABASE_URL` + `OUTBOX_CRON_SECRET`; not configured/verified here |
| Emulator rules/journeys | PASS (local) | JDK 21 + Firestore emulator: 21 suites / 224 tests pass |
| Edge type-check | PASS (local) | Deno 2.9.10: 7/7 entrypoints + 11 runtime tests |
| Emulator rules/journeys | UNKNOWN | Needs Java 21+ (`twoAccountJourneys`, rules suites) |
| Edge type-check | UNKNOWN | Needs Deno (`npm run check:edge`) |

## Phase 2 — Cost safety (engineering + console)

| Gate | Status | Note |
| --- | --- | --- |
| Verified provider rates | BLOCKED | Fill `docs/economics/{rates,unit-economics}.json`; engines refuse until then |
| Provider budget alert | UNKNOWN | Configure in Firebase/Stripe/Supabase consoles (alert, not a hard cap) |
| App Check enforcement | UNKNOWN | Set `ENFORCE_APP_CHECK=true` at deploy + site key |
| Per-feature budgets | PARTIAL | CI guards freeze read/listener counts; no runtime spend cap |
| Incident response for a spend spike | MISSING | Documented runbook still needed |

## Phase 3 — Revenue pilot (engineering + finance)

| Gate | Status | Note |
| --- | --- | --- |
| Paid coin/subscription rail | BLOCKED | `monetization.coin_purchases` default OFF |
| Payment provider wired + webhooks verified | UNKNOWN | Not visible from repo |
| Ledger reconciliation job | BLOCKED | No Supabase `auditCoinBalanceDrift` equivalent |
| Refund/chargeback handling | PARTIAL | Stripe reversal code exists; not verified end-to-end |
| Creator payout settlement | BLOCKED | Flag off; policy open |

## Phase 4 — Scale (infrastructure)

- Load test exists (`tests/load/k6-health.js`) but has **not been run**.
- Realtime listener cost under concurrency is unmeasured at scale (30 listeners).
- No multi-region plan verified; Supabase/Firebase region choice is an open decision.

## Phase 5 — Internationalisation & compliance

- i18n catalog is small (not a localized product) — `i18nScopeHonesty` pins this.
- Data residency, regional privacy law, and payment-method coverage per country are open.

## Definition of "production verified"

A gate is only **production verified** with evidence from the real environment
(a real deploy, a real emulator run, a real billing screenshot). This repository
currently has **locally verified** and **implemented** states only; no production
verification is claimed.
