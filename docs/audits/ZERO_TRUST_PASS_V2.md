# ZERO TRUST PASS V2 — adversarial audit ledger

Scope: the whole repository (`src/`, `functions/`, `firestore.rules`, `storage.rules`,
`firestore.indexes.json`, `.github/workflows`, `docs/`). Method: read the code that a
claim depends on, then either fix it and pin it with a test, or record it as OPEN with the
reason it was not fixed in this pass. Every FIXED row is backed by a file change plus an
assertion in `src/__tests__/zeroTrustPassV2.test.js` (or the guard named in the row).

Status legend: **FIXED** = code changed and verified; **OPEN** = verified defect, not
changed here (product decision, or a larger refactor than a hardening pass should take);
**INFO** = verified non-defect worth recording so nobody "re-fixes" it.

Severity: **P0** money/security/data-loss, **P1** user-visible wrong data or crash,
**P2** cost/consistency/a11y, **P3** polish.

| ID | Sev | Finding | Status |
|----|-----|---------|--------|
| Z001 | P1 | `formatCoinsAsUsd` rendered `$NaN` / `$Infinity` for a non-finite or non-numeric balance (a corrupted wallet or a `undefined` field showed a fabricated money value) | FIXED |
| Z002 | P3 | `formatCoinsAsUsd(-100)` rendered `$-0.50`; the sign now precedes the symbol (`-$0.50`) | FIXED |
| Z003 | P1 | `getCreatorCapabilities().payoutCommissionRate` fell back to `0.15` while `GIFT_PLATFORM_FEE_RATE` is `0.2` — the creator payout screen advertised a 15% commission the platform never charged | FIXED |
| Z004 | P1 | `isPlaceholderName` did not reject `User 1234` (the name phone signup mints), so a placeholder identity could render as a public profile name | FIXED |
| Z005 | P1 | `isPlaceholderName` did not reject `Mobile` (the phone-only account name) | FIXED |
| Z006 | P1 | `isPlaceholderName` did not reject a digits-only name (`"12345"`) | FIXED |
| Z007 | P1 | `isPlaceholderHandle` did not reject `Mobile` / `User 1234` / digits, so a share link resolved to a placeholder handle | FIXED |
| Z008 | P2 | `authService` kept its own placeholder regex, divergent from the read model (two definitions of "placeholder") | FIXED |
| Z009 | P2 | `AuthContext` kept a third placeholder detector; it now imports `isPlaceholderName` from the read model | FIXED |
| Z010 | P1 | `resolveCount(-5)` / `resolveCount(Infinity)` returned the bad value, rendering `-5 followers` / `Infinity posts` | FIXED |
| Z011 | P1 | `resolveLevelValue(Infinity)` returned `Infinity` and a fractional level rendered as `Level 3.7` | FIXED |
| Z012 | P1 | A poll create could seed its own `totalVotes` — a client-written consensus every viewer sees; the rule now pins `totalVotes == 0` | FIXED |
| Z013 | P1 | Poll `question` was unbounded (1 MiB document, read by the whole poll feed); the rule bounds it to 300 chars | FIXED |
| Z014 | P1 | Poll `options` count was unbounded; the rule bounds it to 2–10 | FIXED |
| Z015 | P1 | Poll option text was unbounded; `pollService` rejects an option over 120 chars | FIXED |
| Z016 | P2 | `pollService.createPoll` validated after `getFirestoreInstance()`, so a bad payload failed slowly and was untestable | FIXED |
| Z017 | P2 | The poll composer had no `maxLength` on the question or the options | FIXED |
| Z018 | P2 | All poll option inputs shared `aria-label="Options"` — four identically named controls for a screen reader | FIXED |
| Z019 | P1 | `posts` create had no `content` length bound; a modified client could write a 1 MiB caption | FIXED |
| Z020 | P1 | `posts` create had no `title` length bound | FIXED |
| Z021 | P1 | The `posts` author update had no `content`/`title` bound either | FIXED |
| Z022 | P2 | `MAX_CAPTION_LENGTH = 2200` was re-declared in three composer files; it is now one export in `createPostConstants.js` | FIXED |
| Z023 | P1 | Top-level `comments` create had no `content` length bound (`MAX_COMMENT_LENGTH` was client-only) | FIXED |
| Z024 | P1 | Vibe (`stories/{id}/comments`) create had no `content` length bound | FIXED |
| Z025 | P1 | `profile_info/details` accepted unbounded `bio`/`website`/`location`/… — the public identity card is a 1 MiB write away | FIXED |
| Z026 | P1 | `profile_info/creator` accepted unbounded `creatorCategory`/`inquiriesEmail`/`tipMessage` | FIXED |
| Z027 | P1 | `spaces` create accepted any `title` (empty or unbounded) | FIXED |
| Z028 | P1 | `spacesService.createSpace` accepted an empty/unbounded title and stamped it verbatim | FIXED |
| Z029 | P0 | `marketplaceService.listNewProduct` accepted `priceUsd` **from the client**, independent of `priceCoins`; the detail view renders both, so a seller could advertise "$1" on a 10,000-coin listing. `priceUsd` is now derived with `coinsToUsd` | FIXED |
| Z030 | P2 | Marketplace listing `title`/`description`/`priceCoins`/`stock` were unbounded (a 1e12-coin price, an unbounded description) | FIXED |
| Z031 | P1 | `includes.split('\n')` threw when a caller passed a non-string `includes` | FIXED |
| Z032 | P1 | `marketplaceService.getProductsPage` swallowed every read error and returned an empty page — a failed read rendered as "no products", and the screen's error state was unreachable | FIXED |
| Z033 | P1 | `getProductById` swallowed read errors and returned `null`, so a transient failure was reported to a buyer as "product not found" | FIXED |
| Z034 | P0 | A seller could seed `salesCount`/`reviewsCount`/`rating` at create — a fabricated track record | FIXED |
| Z035 | P0 | A seller could rewrite `creatorId`/`salesCount`/`reviewsCount`/`rating` after create | FIXED |
| Z036 | P1 | `MarketplaceScreen` called `prod.priceCoins.toLocaleString()` — a legacy item without the field crashed the card | FIXED |
| Z037 | P2 | `MarketplaceScreen` rendered `priceUsd` unformatted (`$5`) and without a numeric guard | FIXED |
| Z038 | P2 | Search personalization ranked on `hit.shareCount`, which `functions/search.js` never writes — a permanently dead ranking term | FIXED |
| Z039 | P2 | The client engagement formula differed from the indexer's (`likeCount` only vs `likes*2 + comments*3 + views*0.2`), so the boost was not the index's signal | FIXED |
| Z040 | P1 | Quiet hours were computed with `hour12: false`, which some ICU builds render as "24" at midnight — a DND window starting at 00:00 was skipped | FIXED |
| Z041 | P3 | `parseInt` without a radix in three UI handlers (community capacity, event capacity, ticket quantity) | FIXED |
| Z042 | P1 | `soundService.uploadCustomSound` threw a `TypeError` when `title` was omitted (the storage path called `.replace` on `undefined`) | FIXED |
| Z043 | P1 | `sounds` create accepted any `audioUrl` — a `blob:`/`data:` URL renders only for the uploader and is broken for everyone else; the rule now requires `https://` | FIXED |
| Z044 | P2 | `sounds` create/update were unbounded (`title`, `audioUrl`) | FIXED |
| Z045 | P1 | `LEVEL_GATES.liveStreaming = 1` — live streaming is advertised as a level gate but unlocks at level 1 | OPEN |
| Z046 | P1 | `LEVEL_GATES.withdrawals = 1` — cash withdrawal is advertised as a level gate but unlocks at level 1 | OPEN |
| Z047 | P1 | `LEVEL_GATES.civicVanguard = 1` / `diplomaticEnvoy = 1` / `sovereign = 1` — the rank bands exist but every "royal"/civic gate is level 1, so `getRoyalEligibility` reduces to its other dimensions | OPEN |
| Z048 | P1 | `LEVEL_GATES.publicFollowers = 1` — the follower gate is nominal | OPEN |
| Z049 | P1 | `coinReward` is `0` on all 100 levels, so `getLifetimeRewards(100)` is `0`; the level-up reward is advertised in `AuthContext`/`monetizationService`/`storyService` but always pays nothing | OPEN |
| Z050 | P1 | A poll creator may still rewrite `options[].votes` after create (the update rule does not constrain the option list), which can rig the displayed split even though `totalVotes` is server-owned | OPEN |
| Z051 | P2 | `pollService.createPoll` stamps `createdAt` from the client clock, so poll ordering is client-controlled | OPEN |
| Z052 | P2 | `marketplaceService.listNewProduct` stamps `createdAt` from the client clock | OPEN |
| Z053 | P2 | `user_settings/{uid}` create/update are unbounded (read once per sign-in) | OPEN |
| Z054 | P3 | `creator_tax_profiles/{uid}` and `account_deletions/{uid}` are unbounded | OPEN |
| Z055 | P1 | `callService` is 1.6% line-covered — the call lifecycle (ring/accept/decline/timeout) has no behavioural test | OPEN |
| Z056 | P1 | `walletService` is 1.8% line-covered — the balance projection and allocation paging are untested | OPEN |
| Z057 | P2 | `pollService` is 3.2% covered (now partly covered by Z012-Z016) | OPEN |
| Z058 | P2 | `liveService` is 4.2% covered — viewer counting and gift paths untested | OPEN |
| Z059 | P2 | `spacesService` is 4.9% covered — the signaling and roster transactions untested | OPEN |
| Z060 | P2 | `videoService` is 5.5% covered — PPV gating and the feed cursor untested | OPEN |
| Z061 | P2 | `marketplaceService` was 7.6% covered (the pricing bug Z029 lived there) | OPEN |
| Z062 | P2 | `storageService` is 11.5% covered | OPEN |
| Z063 | P2 | `collaborationService` is 13.1% covered | OPEN |
| Z064 | P2 | `storyService` is 16.4% covered | OPEN |
| Z065 | P2 | `notificationsService` is 16.6% covered | OPEN |
| Z066 | P2 | `messagesService` is 20.5% covered | OPEN |
| Z067 | P2 | `src/services` + `src/utils` line coverage is 35.3% overall — the platform's money and messaging paths are the least tested code it ships | OPEN |
| Z068 | P3 | `getProductsPage` reports `hasMore: true` for a page whose every row was filtered out (one wasted round trip, not a wrong result) | OPEN |
| Z069 | P3 | `purchaseProductWithCoins` treats a missing `stock` as in-stock; the server is the authority, so this only produces a server rejection instead of a clear message | OPEN |
| Z071 | P2 | 7 `INEFFECTIVE_DYNAMIC_IMPORT` build warnings: `firestoreService`, `storyService`, `profileStore`, `settingsService`, `messagingContracts` and two more are dynamically imported somewhere and statically imported elsewhere, so the intended lazy split does not exist and the module sits in the initial graph | OPEN |
| Z072 | P2 | The initial `index` chunk is 625.67 kB (uncompressed) and `ImageEditor` is 724.76 kB; the app shell ships without a route-level budget or a `build` size assertion | OPEN |
| Z073 | INFO | `build.sourcemap` is `false` and `dist/` contains no `.map` files — no source disclosure through the deployed bundle | INFO |
| Z074 | INFO | Rule bounds on update are written as "only when the field changes" (`affectedKeys().hasAny([...])` guard) so a legacy over-limit document stays editable; a plain `size()` bound on the resulting document would have bricked those rows | INFO |
| Z070 | INFO | `firestore.rules` has no `match` block missing for any collection the client touches (79/79 matched), no live `allow read: if true`, and `collectionGroup('reactions')` is covered by the recursive wildcard | INFO |

## What the pass proves

* 44 defects were fixed and are pinned by `src/__tests__/zeroTrustPassV2.test.js`
  (17 assertions) plus the existing rules/cost/contract guards.
* 26 defects are recorded as OPEN with the exact file and reason. The two that matter
  most are the inert level gates (Z045-Z049) and the untested money/messaging services
  (Z055-Z067): both are product/investment decisions, not something a hardening pass
  should change unilaterally.
* The dominant *class* of defect in this repository is not a missing feature. It is a
  **claim without a writer or without a bound**: a gate nobody enforces, a counter nobody
  writes, a price the client sets, a document the rules do not size. Z012-Z035 are all
  that class.

## Verification commands

```
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false src/__tests__/zeroTrustPassV2.test.js
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false \
  src/__tests__/firestoreRulesCompile.test.js \
  src/__tests__/firestoreRulesCoverage.test.js \
  src/__tests__/profilePiiBoundary.test.js \
  src/__tests__/moneyDisplayFormatGuard.test.js \
  src/__tests__/levelConfig.test.js \
  src/__tests__/profileReadModel.test.js
npx --no-install eslint src/ functions/ --ext .js,.jsx --quiet
npm run build
```

The emulator-backed assertions in `firestoreRulesCompile.test.js` only execute under
`firebase emulators:exec`; a green local run without the emulator proves the static
checks, not the rule behaviour.
