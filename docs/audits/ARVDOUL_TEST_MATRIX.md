# Arvdoul — Test Matrix

Baseline: `main` @ `52334c9`. Audit branch: `audit/platform-wide-reliability`.

## Static verification

| Check | Command | Result |
| --- | --- | --- |
| ESLint (edited files) | `npx eslint <files> --quiet` | exit 0 |
| Production build | `npm run build` | exit 0, built in 4.86 s |
| Dependency install | `npm install` | exit 0 (lockfile regenerated) |
| Full Jest suite | `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` | 283/283 suites, 2874 passed, 5 skipped |

## Unit / contract tests added or extended

| Suite | Test | Covers |
| --- | --- | --- |
| `feedService.test.js` | keeps every organic post when ads are present | N659 |
| `feedService.test.js` | caps organic posts at the requested limit | N659 |
| `feedService.test.js` | deduplicates an ad with an organic post id | N659 |
| `lifecycleIntegrityGuards.test.js` | late unread trigger honours `lastRead` | N657 |
| `lifecycleIntegrityGuards.test.js` | live inbox snapshot merges into paged list | N658 |
| `lifecycleIntegrityGuards.test.js` | follow status resolves the reverse edge | N661 |
| `lifecycleIntegrityGuards.test.js` | mutual friends keep total/truncated | N662 |
| `lifecycleIntegrityGuards.test.js` | Following feed uses recency-ordered follows | N660 |
| `lifecycleIntegrityGuards.test.js` | Vibes consume the pull-model callable | N663 |
| `lifecycleIntegrityGuards.test.js` | typing listener has a failure callback | N665 |
| `googleAuthProfileUiFixes.test.js` | avatar upload never reports an unpersisted success | N664 |
| `functionsInventoryGuard.test.js` | baseline shrinks when `personalizeFeed` is wired | N663 |

## Integration / emulator tests

| Suite | Status | Reason |
| --- | --- | --- |
| `firestoreRulesCompile.test.js` | Not run (emulator) | Java 21+ unavailable in this environment |
| `twoAccountJourneys.test.js` | Not run (emulator) | Java 21+ unavailable |
| `counterShardForgeryGuard.test.js` (emulator half) | Not run | Java 21+ unavailable |
| `messageDedupeGuard.test.js` (emulator half) | Not run | Java 21+ unavailable |
| `storyShardForgeryGuard.test.js` (emulator half) | Not run | Java 21+ unavailable |
| `storageRulesPathAlignment.test.js` (live half) | Not run | no Storage emulator |

Static halves of those suites run in the full Jest pass and are green.

## Multi-account journeys

| Journey | Status | Evidence |
| --- | --- | --- |
| New account → profile → avatar | Automated unit only | avatar persistence contract (N664) |
| Profile editing | Automated unit | `profileReadModel` / `userServicePrivacyProjection` guards green; avatar reset syncs Auth (N675) |
| Friend request → accept → counts | Automated unit | mutual/total contract (N662); two-account emulator blocked |
| Post → like → comment → notify | Automated unit | existing lifecycle guards green |
| Messaging send/receive | Automated unit + static | N657/N658/N665; two-account emulator blocked |
| Stories publish → view | Automated unit | N663; two-account emulator blocked |
| Sparks playback/interaction | Not run | needs browser/device |
| Live viewer count | Automated static | join/leave idempotency (N677); real WebRTC session needs a device |
| Notifications navigate | Static contract + unit | N682 gift destinations; N683 push deep links (9 unit cases); N667 outstanding for digest/bulk |
| Profile views | Source read | callable is the only writer; dedupe transaction present |
| Offline recovery | Automated unit | existing offline queue guards green |
| Blocking / privacy | Automated unit | `userServicePrivacyProjection`, `commentBlockFiltering` green; emulator blocked |
| Communities / channels | Automated unit + static | N679/N680/N684/N685 guards green; two-account channel chat needs emulator/device |
| Economy integrity | Automated unit | existing monetization guards green; gift policy enforced on post/chat/live/tip (N676) and Vibes (N678) |

| CI unit job | Scoped | `platformSystemsJourneys` runs only in the `guards` emulator step (N686) |
| CI rules (allowDMs) | Emulator-only | N029 seeded `users/dave` `none` (N687) |

## Manual / production verification

Not attempted. No deployment authorisation was requested or granted, and no
production credentials or data were used.

## Known gaps

- No Java runtime: rules and two-account emulator suites cannot be executed.
- No browser/device session: Spark playback, gestures, and visual regressions
  are unverified.
- The `vendor` chunk (1.28 MB) is measured but not optimised in this batch.

---

# Batch 3 — final local run (2026-12-03)

Baseline `origin/main` @ `45ad43c`; branch `audit/platform-reliability-and-economy`.

| Check | Command | Result |
| --- | --- | --- |
| ESLint | `npm run lint` | **0 errors**, 723 warnings |
| Production build | `npm run build` | **exit 0**, 5.12 s |
| Full Jest | `npm test -- --silent` | **289/289 suites, 2966 passed, 5 skipped, 0 failed** (35.2 s, exit 0) |
| Invariant guards | 7 targeted suites | 100/100 passed |
| Revenue ledger | `npx jest src/__tests__/revenueLedgerGuard.test.js` | 3/3 passed |
| Functions syntax | `node --check functions/*.js` (modified files) | pass |

## Suites repaired in batch 3

| Suite | Before | After | Repair |
| --- | --- | --- | --- |
| `comprehensivePlatformFixes.test.js` | import-time failure | 16/16 | ESM mock now exports `default`, `firestoreService`, `getFirestoreService` |
| `noSwallowedErrors.test.js` | 1 failure | 3/3 | empty catch replaced with `logIgnored` |
| `postCardFieldRealityGuard.test.js` | 1 failure | 9/9 | follow status read directly through `userService` |
| `semanticColorRatchetGuard.test.js` | 1 failure | 4/4 | stale baseline entry removed |
| `connectionsAndProgressionFixes.test.jsx` | 1 failure | 8/8 | call signatures aligned with the screen |
| `messagingSupportGuard.test.js` | 1 failure | 6/6 | source slice widened |
| `reelsAndMessagesWiring.test.js` | 1 failure | 22/22 | TTL guard follows the shared helper |
| `revenueLedgerGuard.test.js` | new | 3/3 | pins both revenue writers and the admin-only rule |

## Blocked verification

| Suite | Status | Reason |
| --- | --- | --- |
| `firestoreRulesCompile.test.js` (emulator half) | Blocked | Java 21+ unavailable |
| `twoAccountJourneys.test.js` | Blocked | no Firestore emulator |
| `counterShardForgeryGuard.test.js` (emulator half) | Blocked | no Firestore emulator |
| `messageDedupeGuard.test.js` (emulator half) | Blocked | no Firestore emulator |
| `storyShardForgeryGuard.test.js` (emulator half) | Blocked | no Firestore emulator |
| `storageRulesPathAlignment.test.js` (live half) | Skipped | no Storage emulator |
| Production journeys 1-12 | Blocked | no deployment authorization or production credentials |

Passing tests are not a substitute for those runs. No production claim is made.


---

# Batch 5 — current branch (2026-12-03)

Baseline `origin/main` @ `7260b284`; branch `audit/create-post-performance`.

| Check | Command | Result |
| --- | --- | --- |
| ESLint (errors only) | `npm run lint -- --quiet` | exit 0 |
| Production build | `npm run build` | exit 0, 6.02 s |
| Lockfile install | `npm ci --dry-run` | exit 0 |
| Full Jest | `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` | 295/295 suites, 3003 passed, 5 skipped, 0 failed (44.3 s) |
| New guards | `feedTimeoutLifecycle`, `messageExpiry`, `staleClosureGuards` | 15/15 passed |
| Join guard | `groupJoinLifecycleGuard` | 14/14 passed |
| Routing guard | `notificationRoutingWiringGuard` | 5/5 passed |
| Warm cache | `instantBootAndWarmCache` | 9/9 passed |

Blocked as before: Java 21+ emulator suites, two-account device journeys,
Storage emulator, and any production verification.

---

# Batch 6 — comments, live, stories, alerts, menu, search (2026-12-03)

Branch `audit/create-post-performance`.

| Check | Command | Result |
| --- | --- | --- |
| ESLint (errors only) | `npm run lint -- --quiet` | exit 0 |
| Production build | `npm run build` | exit 0 |
| Functions syntax | `node --check` on every changed `functions/*.js` | pass |
| Rules compile (static half) | `npx jest src/__tests__/firestoreRulesCompile.test.js` | 2/2 |
| Service contract | `npx jest src/__tests__/serviceContract.test.js` | 48/48 |
| Hook/context contracts | `hookContract`, `contextContract` | pass |
| Firebase cost guard | `firebaseCostGuard` | pass |
| Deploy integrity | `deployIntegrity` | pass |
| Live guards | `liveWiringGuard`, `liveMonetizationGuard`, `livePresenceAndHealthPrivacyRules` | pass |
| Comment guards | `commentBlockFiltering`, `commentAndMediaLifecycleGuards`, `commentPaginationWiring` | pass |
| Creator economy | `creatorEconomyAndPayouts` | pass |
| Search block filter | `searchBlockFiltering` | pass |
| Post visibility | `postVisibilityEnforcement` | 9/9 |
| Read-scope privacy | `readScopePrivacyRules` | pass (static half) |
| Full Jest | `NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false` | **295/295 suites, 3003 passed, 5 skipped, 0 failed** |

## Blocked verification

- Emulator-backed rules checks (Java 21+ unavailable locally).
- Two-account messaging/blocking journeys.
- Storage emulator.
- Algolia index rebuild and production search verification.
- Live-stream fan-out runtime verification (requires deployed function).
- Production journeys 1-12.

No production verification is claimed.

## Batch 9

| Area | Test | Type | Status |
| --- | --- | --- | --- |
| Subscription revenue | `platformReliabilityHardening` | Unit/static | Pass |
| Gift commission + creator earnings | `platformReliabilityHardening`, `revenueLedgerGuard` | Static | Pass |
| Withdrawal cooldown/review threshold | `platformReliabilityHardening` | Static | Pass |
| Ad reward cap | `platformReliabilityHardening` | Static | Pass |
| Admin takedown + report spoofing | `platformReliabilityHardening` | Static | Pass |
| Admin user pagination + report summary | `platformReliabilityHardening` | Static | Pass |
| Support ticket rules | `firestoreRulesCompile` | Static/emulator when available | Pass |
| Tip notification routing | `platformReliabilityHardening` | Static | Pass |
| Editor media durability | `platformReliabilityHardening`, `videoEditorWiring` | Static | Pass |
| Legacy comment targets | `platformReliabilityHardening`, `firestoreRulesCompile`, `platformSystemsJourneys` | Static/emulator | Pass |
| Full suite (batch 9) | Jest | All | 3040 passed, 5 skipped |
| Build | `npm run build` | Static | Exit 0 |
| Lint | `npm run lint` | Static | 0 errors, 0 warnings |
| Stripe proration/payment-failure replay | manual, test mode | Production-like | Requires deploy + Stripe test mode |

## Batch 10 — post-merge recovery

| Area | Test | Type | Status |
| --- | --- | --- | --- |
| Message paging raw `hasMore` | `lifecycleIntegrityGuards` | Static | Pass |
| Real zero personalization score | `platformReliabilityBatch` | Static | Pass |
| Bounded Vibes fallback | `platformReliabilityBatch`, `firestoreIndexCoverage` | Static | Pass |
| Sponsored stories index | `firestoreQueryIndexMap`, `firestoreIndexCoverage` | Static | Pass |
| Full post counter overlay | `postCounterSourceGuard` | Static | Pass |
| Empty catches removed | `noSwallowedErrors` | Static | Pass |
| Functions logging | `functionsLoggingGuard` | Static | Pass |
| Lazy image preview | `imageLoadingGuard` | Static | Pass |
| Design token ratchets | `semanticColorRatchetGuard`, `brandVioletRgbaRatchetGuard` | Static | Pass |
| Env template coverage | `envTemplateCoverage` | Static | Pass |
| Full suite | Jest | All | 3055 passed, 5 skipped, 3060 total |
| Build | `npm run build` | Static | Exit 0 |
| Lint | `npm run lint` | Static | 0 errors, 0 warnings |

## Batch 11 — production crash and account isolation

| Area | Test | Type | Status |
| --- | --- | --- | --- |
| Participant list shape (array/object/null) | `collectionShape` | Unit | Pass |
| Persisted search/video store reset | `accountStoreIsolation` | Unit/static | Pass |
| Full suite | Jest | All | 3061 passed, 5 skipped, 3066 total |
| Build / lint | `npm run build`, `npm run lint` | Static | Exit 0 / 0 warnings |

## Batch 12 — adaptive materials and navigation a11y

| Area | Test | Type | Status |
| --- | --- | --- | --- |
| Material tier resolution | `adaptiveMaterial` | Unit | Pass |
| Hook contract | `hookContract` | Static | Pass |
| Bottom-nav accessible labels | `iconButtonA11yGuard`, `a11yInteractiveGuard` | Static | Pass |
| Full suite | Jest | All | 3065 passed, 5 skipped, 3070 total |
| Build / lint | `npm run build`, `npm run lint` | Static | Exit 0 / 0 warnings |

## Batch 13 — zero-glow and material tokens

| Area | Test | Type | Status |
| --- | --- | --- | --- |
| Glow regression | `zeroGlowGuard` | Static | Pass |
| Token structure/parity | `designTokens`, `designTokenDriftGuard` | Static | Pass |
| Full suite | Jest | All | 3070 passed, 5 skipped, 3075 total |
| Lint / build | `npm run lint`, `npm run build` | Static | 0 warnings / exit 0 |
