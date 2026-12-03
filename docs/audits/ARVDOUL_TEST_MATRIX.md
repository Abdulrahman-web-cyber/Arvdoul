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
