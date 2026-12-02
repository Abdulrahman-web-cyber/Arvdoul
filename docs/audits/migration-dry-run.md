# Arvdoul Migration & Dry-Run Verification Guide

**Scope:** Backfill, rules deployment, index readiness, and pre-production dry-run verification checklist covering Phases A–F remediations (`firestore.rules`, `storage.rules`, `firestore.indexes.json`, `functions/`, and `src/`).

---

## 1. Existing Data & Schema Compatibility

1. **Legacy Coin Balances (`users/{uid}.coins` vs `users_private/{uid}.coins`):**
   - `functions/coinBalance.js#readCoinBalance` reads `users_private/{uid}` first and falls back to `users/{uid}` when `users_private/{uid}.coins === undefined`.
   - `functions/xpAward.js` writes `nextCoins = privBal.coins + coinReward` alongside explicit `lockedCoins` backfill when creating/updating `users_private/{uid}` on level-up rewards.
   - `functions/withdrawalSettlement.js` handles legacy pre-migration accounts where `bal.data?.coins === undefined` cleanly during settlement debit and release.
   - **Migration Action:** Safe for progressive dual-schema operation; run/schedule `privacyMigration` backfill on staging before removing `fallbackToPublic` in a future major release.

2. **XP & Idempotency Ledger (`idempotency_ledger` + `users_private/{uid}`):**
   - Daily `xpAwards` and `xpCounters` migrated out of world-readable `users/{uid}` onto `users_private/{uid}`, with old fields pruned transactionally (`FieldValue.delete()`) inside `functions/xpAward.js`.
   - Long-horizon action/source dedupe writes `idempotency_ledger/xp_${uid}_${idempotencyKey}` with a 90-day `expireAt` TTL field.
   - **TTL Policy Dry-Run:** Verify Firestore TTL policy is enabled on `idempotency_ledger.expireAt` and `coin_transactions.expireAt` in GCP/Firebase Console for project `arvdoul-8057b`.

3. **Private Account Content & Post Privacy Denormalization:**
   - `posts/{id}.authorIsPrivate` is synchronized via `functions/privacyPropagation.js`.
   - Approved followers view private posts via `authorContentVisible()` (`followEdgeExists(uid(), authorId)`); public profile queries pass `constrainAuthorIsPrivate: true` backed by composite index `(authorId, authorIsPrivate, status, visibility, isDeleted, createdAt)`.

4. **Calls Unified Document Shape:**
   - `calls/{id}` requires `participants`, `calleeIds`, `callType`, `ringTimeoutMs`, and `expiresAt`.
   - Composite index `(status, expiresAt)` supports `functions/calls.js#expireStaleCalls` (1-minute pubsub sweeper).

5. **System Messages Query Compatibility:**
   - Historical group system messages written prior to Phase F without `isDeleted` will be excluded by `where('isDeleted', '==', false)` queries until backfilled, whereas all newly generated system messages via `messagesService._sendSystemMessage` explicitly write `isDeleted: false`.
   - **Optional One-Off Backfill (Dry-Run Script Pattern):** Query `conversations/{cid}/messages` where `isSystem == true` in bounded batches (`limit(250)`) and set `{ isDeleted: false }` where `isDeleted === undefined`.

---

## 2. Pre-Deploy Verification & Dry-Run Checklist

Execute in order against a Firebase staging/emulator environment with Java 17+ & `firebase-tools` installed:

1. **Sync & Verify Shared Configs:**
   ```bash
   npm run sync:shared
   NODE_OPTIONS=--experimental-vm-modules npx jest src/__tests__/sharedConfigSync.test.js
   ```
2. **Verify Static Build, Lint, Cost Baseline & Guard Suites:**
   ```bash
   npm run lint
   npm run build
   NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false --testPathIgnorePatterns=deployIntegrity
   NODE_OPTIONS=--experimental-vm-modules npx jest src/__tests__/deployIntegrity.test.js
   ```
3. **Storage & Firestore Rules Emulator Verification (Requires Java + `firebase emulators:start`):**
   - *Container limitation note:* Local container has no Java / Firebase Emulator runtime installed; rule-level emulator execution **must** run in CI (`.github/workflows/ci.yml` `rules` job) or on a local workstation with JDK 17+:
   ```bash
   firebase emulators:exec --only firestore,storage "NODE_OPTIONS=--experimental-vm-modules npx jest tests/ firestore.rules storageRulesPathAlignment"
   ```
4. **Indexes & Rules Dry-Run Deployment:**
   ```bash
   firebase deploy --only firestore:indexes --project arvdoul-8057b --dry-run
   firebase deploy --only firestore:rules,storage --project arvdoul-8057b --dry-run
   ```
5. **Cloud Functions Verification:**
   - Validate all `functions/index.js` exports via `deployIntegrity.test.js` before `firebase deploy --only functions`.
   - Confirm `functions/calls.js#expireStaleCalls`, `functions/scheduledPosts.js#publishScheduledPosts`, and `functions/postCounters.js#aggregatePostCounters` schedules deploy cleanly without duplicate triggers.

---

## 3. Rollback Plan

1. **Frontend SPA Rollback:** Re-deploy previous Firebase Hosting release (`firebase hosting:clone` from prior release version) — zero destructive DB schema coupling.
2. **Feature-Level Kill Switches:** Use admin-gated `setFeatureFlagOverride` callable (`functions/featureFlags.js`) for immediate runtime feature toggling (`messaging.e2ee`, etc.) without full redeploy.
3. **Rules / Functions Rollback:** Revert `firestore.rules`, `storage.rules`, or specific `functions/*.js` commits via Git and re-deploy; avoid loosening `SERVER_AUTHORITATIVE_FIELDS` or safety collection read rules under incident pressure.
