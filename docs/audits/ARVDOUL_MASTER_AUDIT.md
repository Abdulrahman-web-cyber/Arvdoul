# Arvdoul — Master Platform Audit

Status: audit complete for the local environment; emulator/production verification blocked
Branch: `audit/create-post-performance`
Baseline: `origin/main` @ `7260b284`
Audit date: 2026-12-03 (batch 5)

## 1. Repository baseline

| Item | Value |
| --- | --- |
| Remote | `Abdulrahman-web-cyber/Arvdoul` |
| Baseline branch | `main` |
| Baseline commit | `45ad43c` |
| Audit branch | `audit/platform-reliability-and-economy` |
| Prior audit branch | `audit/n634-message-shards` (merged into `main` by PR #61) |
| Node | v24.22.3 |
| npm | 12.2.2 |
| Java | not installed — Firestore emulator suites cannot run in this environment |

### Prior audit work

`audit/n634-message-shards` is already merged into `main`. Its history
(`f39628c`, `9109b91`) carries T01/T03/T06/T07 and T19/T20. Those fixes are
present in the baseline and were not re-created. The only pre-existing failure
observed before any edit was `src/__tests__/deployIntegrity.test.js`, caused by
`functions/` dependencies not being installed in this workspace; it passes once
`functions/npm install` is run. No source change was needed for it.

### Environment integrity

`npm ci` failed against the committed lockfile because it did not contain the
platform-optional `@parcel/watcher-*` packages required by Vite's watcher.
`npm install` regenerated `package-lock.json` (58 entries, +1128/−53). This is a
build-reproducibility repair, not an application change.

## 2. Scope

Full repository: frontend (`src/`), Cloud Functions (`functions/`), Firestore
and Storage rules, indexes, scripts, CI, tests, and documentation. The audit
prioritises defects that break cross-surface behaviour (writer/reader contract
drift), fabricated success, and silent data loss.

## 3. Architecture overview

- **Client**: Vite + React SPA, Zustand stores, service singletons under
  `src/services`, Firebase Auth/Firestore/Storage/RTDB.
- **Server**: Firebase Cloud Functions (`functions/index.js` merges every
  module), Firestore/Storage rules, composite indexes, pubsub jobs.
- **Data spine**: `users`, `posts`, `comments`, `stories`, `conversations`,
  `follows`, `notifications`, sharded counters, read models.

## 4. System inventory and coverage

| System | Status | Notes |
| --- | --- | --- |
| Auth / account lifecycle | inspected | MFA, reCAPTCHA, session restore covered by existing guards |
| Profiles / avatar / editing | inspected, repaired | N664 |
| Social graph | inspected, repaired | N661, N662, N660 |
| Feed distribution | inspected, repaired | N659, N660 |
| Posts / likes / saves | inspected | Idempotent transaction + sharded counters verified |
| Comments / replies | inspected | Existing guards cover block filtering and shard overlays |
| Stories / Vibes | inspected, repaired | N663 |
| Sparks / video | inspected | One canonical video path; no duplicate implementation added |
| Messaging | inspected, repaired | N657, N658, N665 |
| Notifications | inspected, repaired | N667 (low), N682, N683 |
| Profile analytics | inspected | Callable is the only writer; client wired |
| XP / levels / achievements | inspected | Server-authoritative; no client mint found |
| Coins / wallet / monetization | inspected | Ledger and gift paths are server-authoritative |
| Search / discovery | inspected | Private/blocked filters present |
| Communities / events / groups | inspected, repaired | N679, N680, N684, N685 |
| Navigation / shell | inspected | Notification routing contract mapped |
| Settings / privacy / safety | inspected | Scopes resolve through the capability engine |

## 5. Confirmed defects

See `ARVDOUL_DEFECT_REGISTER.md`. Batch 1 repaired: N657–N665, N671–N673. Batch 2 repaired: N674–N677 (live signalling, avatar reset, gift privacy, live viewer count). Batch 3 repaired: N678–N685 (Vibe gift policy, community mute/live thread/delete/moderation, gift and push destinations). Batch 4 repaired: N686–N688 (CI unit job scoping, allowDMs decline seed, jsdom prefetch isolation).
Batch 5 repaired: N697–N703 and partially N704; N666 and N667 closed with guards.
Remaining suspected / blocked: N668 (fail-open trade-off), N704 (semver-major dependency upgrades). N670 closed by the `stories/{id}` fanout-task trigger (`functions/storyFanout.js`, `storyFanoutFallbackGuard.test.js`).

## 6. Verification status

| Gate | Result | Evidence |
| --- | --- | --- |
| Repository integrity | Passed | baseline `origin/main` @ `7260b284`; batch 5 on `audit/create-post-performance` |
| System coverage | Passed | inventory above |
| Defect discovery | Passed | 47 findings recorded (N657–N704; N681 is unused) |
| Root-cause analysis | Passed for confirmed defects | register |
| Security | Partially verified | no rules loosened; emulator blocked (no Java) |
| Data integrity | Passed for repaired paths | writer/reader contract tests |
| Regression protection | Passed | new tests in feed/lifecycle/avatar suites |
| Build | Passed | `npm run build` exit 0 (6.02 s, batch 5) |
| Lint | Passed | `npm run lint -- --quiet` exit 0 |
| Tests | Passed | 295/295 suites, 3003 passed, 5 skipped, 0 failed (batch 5) |
| Emulator / two-account | Blocked | Java 21+ unavailable |
| Production verification | Not attempted | no deployment authorisation |

## 7. Blocked / unresolved

- **N666** — ephemeral message auto-delete is an empty timer. No UI creates an
  ephemeral conversation today; a correct fix needs a server TTL job and a
  product decision.
- **N667** — digest/bulk notifications carry no destination. Tapping marks them
  read and navigates nowhere. Low impact, needs a product destination.
- **N668** — hidden-author reads fail open on a graph error. Documented
  availability/privacy trade-off in `AGENTS.md`; not changed.
- **N670** — fixed after this batch: `functions/storyFanout.js` ensures a
  `fanout_tasks/story_{id}` row for every published public story, so the
  callable-unavailable direct fallback reaches follower feeds.
- **Emulator suites** — `twoAccountJourneys`, rules compile and adversarial
  shard checks require Java 21+. Not run.

---

# Batch 3 — final local verification (2026-12-03)

## Baseline and branch

| Item | Value |
| --- | --- |
| Remote | `Abdulrahman-web-cyber/Arvdoul` |
| Baseline | `origin/main` @ `45ad43c` (`feat: enhance XP system, user cleanup, and UI`) |
| Audit branch | `audit/platform-reliability-and-economy` |
| Shallow clone | yes (`git rev-parse --is-shallow-repository` → `true`); no history rewrite performed |
| Working tree | application changes uncommitted at the time of this report |

## What was verified locally

| Gate | Result | Evidence |
| --- | --- | --- |
| ESLint | Passed (0 errors, 723 warnings) | `npm run lint` |
| Production build | Passed | `npm run build`, exit 0, built in 5.12 s |
| Cloud Functions syntax | Passed | `node --check` on every modified `functions/*.js` |
| Full Jest suite | **289/289 suites passed; 2966 passed, 5 skipped, 0 failed** | `/tmp/jest-full2.log`, exit 0, 35.2 s |
| Invariant guards | 7 suites / 100 tests passed | rules compile (static), cost, architecture, service surface, XP wiring, brand hex, deploy integrity |
| New revenue guard | 3/3 passed | `revenueLedgerGuard.test.js` |

The 5 skipped tests are the live Storage-emulator half of
`storageRulesPathAlignment.test.js`; no Storage emulator is available here.

## Repairs completed in this batch

| Finding | Repair |
| --- | --- |
| N689 | Level-cache invalidation now logs through `logIgnored` instead of an empty catch |
| N690 | `platform_revenue` ledger for settled coin purchases and subscription invoices; admin-read-only, client-write-denied |
| N691 | Removed the stale `PostCard.jsx` semantic-hex baseline |
| N692 | Corrected the ESM service-mock export shape |
| N693 | Corrected the progression call-signature assertions |
| N694 | Widened the FCM guard's source slice |
| N695 | Re-pointed the TTL guard at the shared expiry helper |
| N696 | Removed the 365-day TTL from `platform_revenue` rows so financial history is retained |

Earlier batches on this branch also carry the profile, messaging, search,
notification, community, live, gift-policy and avatar repairs recorded in the
defect register (N657-N688).

## Still blocked

| Item | Reason |
| --- | --- |
| Firestore rules emulator suite | Java 21+ is not installed; `firebase-tools` rejects older runtimes |
| Two-account journey suite | Requires the Firestore emulator and two authenticated contexts |
| Storage rules live enforcement | Requires the Storage emulator |
| Production behaviour | No deployment or production credentials were used; this is deliberate |
| Stripe live-mode revenue | No live Stripe event was sent; the ledger is proven by source guard and unit logic only |

## Economy blueprint

The full target-state economy, creator-business, advertising and global
profitability design is in
[`ARVDOUL_MASTER_ECONOMY_BLUEPRINT.md`](./ARVDOUL_MASTER_ECONOMY_BLUEPRINT.md).
It separates implemented capability (§2) from proposed work.

## Remaining risk

- Revenue is gross cash only. Refunds, chargebacks, tax, Stripe fees and creator
  payouts are not netted in `platform_revenue`; the blueprint defines the next
  accounting layer.
- Profile privacy scopes are still not a hard data boundary for the identity
  fields that remain on the world-signed-in-readable `users/{uid}` document
  (N640 phase 3).
- A production deploy, rules publish and index build remain manual steps that
  require explicit authorization.


---

# Batch 5 — current branch verification (2026-12-03)

| Item | Value |
| --- | --- |
| Baseline | `origin/main` @ `7260b284` |
| Audit branch | `audit/create-post-performance` |
| Pre-batch HEAD | `e1c5c622` |
| New findings | N697–N704 |
| Closed findings | N666, N667 |
| Lint | exit 0 |
| Build | exit 0 (6.02 s) |
| `npm ci --dry-run` | exit 0 |
| Full Jest | 295/295 suites, 3003 passed, 5 skipped, 0 failed |
| Emulator / production | blocked (no Java 21+, no deployment authorization) |

## Batch 5 repairs

- N697: one `raceWithTimeout` helper with `finally` cleanup, used by feed, auth,
  notifications and Firebase init.
- N698: approval-required group invites now propagate `pendingApproval`; the
  screen renders the pending state instead of navigating into a forbidden group.
- N699–N701: stale callback dependency arrays (comment viewer uid, batched
  reaction, tagged refresh).
- N702: warm public-profile cache strips all contact/economic/Stripe fields.
- N703: channel history ignores a response for a channel that is no longer active.
- N704: DOMPurify patched to 3.5.1, gRPC and websocket-driver overridden to
  their fixed lines, and the lockfile resynchronised; React Router 7 and the
  ESM-only cross-spawn 8 remain a dedicated follow-up.

---

## Batch 6 status — comments, live, stories, alerts, menu, search (2026-12-03)

- Repository baseline: `audit/create-post-performance` @ `6f2729dd` before this batch.
- Confirmed defects closed in this batch: N705–N720 (see defect register and repair log).
- Repairs: comment/live read visibility, live deep-link + delete + start fan-out +
  stale sweep, story feed index + fan-out cleanup, block/mute cache invalidation,
  push block gate, notification allowlist hardening, request/video routing,
  coin-transfer inbox record, search pagination/mute/privacy/error state,
  creator/payout/analytics authorization, offline route protection.
- Verification: full Jest **295/295 suites, 3003 passed, 5 skipped, 0 failed**;
  build and lint pass; functions syntax pass.
- Still blocked: emulator-backed rules/two-account/Storage suites, Algolia index
  rebuild, live fan-out runtime check, production verification.
- No deploy, migration or production data change was performed.

## Batch 9 checkpoint — revenue, admin and notifications

Confirmed and repaired: 18 defects (N721–N738), including four Critical (proration coin mint, dead withdrawal cooldown, fake moderation takedown, stale admin claim). The largest revenue leak was the combination of N721 (cash-negative subscription grants), N724 (unrecorded gift commission) and N725 (rewarded-ad payout above ad revenue). Admin mutations now have a single authority (`admins/{uid}`), a server-only support-ticket path, real content removal and a complete pending-report KPI. Stories/Vibes and editors were re-audited; no new confirmed defect was found there beyond the already-fixed batch-6 items.

Status: fixed and automated-test verified. Production verification is still required for Stripe webhooks and the deployed rules/functions.

## Batch 10 checkpoint — post-merge regression recovery

Pulled `origin/main` at `779bd3c3` (28 commits after the previous audit branch). The new main failed 21 suites / 25 tests. Root causes were a mix of real regressions (message paging stopped early, real zero scores collapsed, Vibes fallback missed active rows, sponsored stories had no index, likes overlay omitted sharded fields) and hygiene/test drift (empty catches, `console.error`, raw image, raw colors, undocumented env var, stale guard strings). All are repaired in N739–N749. Full Jest is now 3055 passed / 5 skipped / 3060 total (298 suites), lint is clean and the build passes. No deploy or production data change was made.

## Batch 11 checkpoint — production crash and account isolation

Fixed the deployed `participantDetails.map` crash with a shared `asArray()` normaliser, and cleared persisted search/video stores on sign-out and account switch. Added the Phase 0 Premium UX inventory at `docs/audits/ARVDOUL_PREMIUM_UX_AUDIT.md`. Full Jest is 3061 passed / 5 skipped / 3066 total (300 suites), lint is clean and the build passes. The production TypeError is fixed in source; the deployed `ConversationSettingsScreen` chunk will update on the next authorized deploy.
