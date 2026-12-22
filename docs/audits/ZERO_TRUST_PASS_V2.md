# Zero-trust pass V2 (Z001-Z044)

Scope: every client-writable content document, every displayed aggregate, and
every read that could fail open.

Status: the invariants below are enforced by `src/__tests__/zeroTrustPassV2.test.js`
(static, hard-failing `guards` job). Rules bounds are additionally exercised by
the emulator suites in CI, but those suites are **skipped** when no emulator is
available, so a local green run does not prove the rules.

## Closed

- **Z001-Z010 content bounds.** `posts.content <= 2200`, `title <= 200`,
  `comments.content <= 1000` (top-level and Vibe), `polls.question <= 300` with
  2-10 options, `spaces.title <= 120`, `sounds.title <= 120` and an `https://`
  `audioUrl`, `profile_info/details` (`bio 500`, `website 200`, `location 100`),
  `profile_info/creator` (`creatorCategory 100`, `inquiriesEmail 200`,
  `tipMessage 300`).
- **Z011-Z016 fabricated consensus.** `polls.totalVotes == 0` at create and
  unchanged on update; `marketplace_items` forbids seeding/rewriting
  `salesCount`/`reviewsCount`/`rating`; the only writers are callables.
- **Z017-Z021 derived prices.** A listing's `priceUsd` is
  `coinsToUsd(priceCoins)`; an independent second currency is banned.
- **Z022-Z026 read honesty.** `marketplaceService.getProductsPage` and
  `getProductById` rethrow a read failure instead of returning `[]`/`null`.
- **Z027-Z031 identity.** `isPlaceholderName`/`isPlaceholderHandle` live once in
  `profileReadModel.js`; `authService` and `AuthContext` import them.
- **Z032-Z036 numeric honesty.** `resolveCount` clamps at 0 and truncates;
  `resolveLevelValue` returns a positive integer or `null`, never `Infinity`.
- **Z037-Z040 quiet hours.** `hourCycle: 'h23'` on both the client and the
  server; `hour12: false` is banned because some ICU builds render midnight
  as 24.
- **Z041-Z044 search ranking.** Ranking reads `engagementScore` (or the
  indexer's own fields), never a field nothing writes.

## Open

- Emulator-backed rules assertions are not run in this environment.
- The `answer_idempotency` and `counter_shards` residual risks are documented in
  `docs/SCALE_CEILINGS.md`.
