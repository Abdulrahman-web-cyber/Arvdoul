# Platform scale pass V3

Scope: notification fan-out, push delivery, group receipts, callable input
bounding, money reconciliation, feed diversity and device-local state.

Status: enforced by `src/__tests__/platformScalePassV3.test.js` (static,
hard-failing `guards` job) plus the existing behavioural suites for the
notification writer and feed.

## Invariants

- **Social notifications aggregate; transactional ones never do.**
  `functions/notificationWriter.js` collapses a repeat on the same
  `(type, target)` into `agg_{type}_{target}`, keeps at most three `actors`, and
  counts a distinct actor once. Payout/security/verification types are excluded
  by `AGGREGATABLE_TYPES`. The inbox sentence is composed at render time.
- **A push collapses per `(type, target)`.** `deriveCollapseKey` feeds
  `android.collapseKey`, `apns-collapse-id`/`aps.threadId` and the Web Push
  `Topic` (32-char limit).
- **Group read receipts are per-message counts.** `resolveGroupReceipts` and
  `countWatermarkReaders` in `src/config/messagingContracts.js`; blue ticks
  require every other participant.
- **Money and admin callables opt into App Check.** They use
  `callableOptions()`; `ENFORCE_APP_CHECK=true` (legacy alias
  `ENFORCE_APPCHECK`) turns enforcement on for all of them.
- **The coin ledger is reconciled, not trusted.**
  `functions/ledgerReconciliation.js#auditCoinBalanceDrift` compares the newest
  `coin_transactions.balanceAfter` per user with `users/{uid}.coins` over a
  bounded 24-hour window, writes a `reconciliation_findings/coin_balance_drift`
  finding and never repairs a balance.
- **A feed page caps one author.** `MAX_SAME_AUTHOR_PER_PAGE = 2`.
- **A persisted store is purged on sign-out.** Every
  `persist({ name: 'arvdoul-…' })` key is in `PERSISTED_STORE_KEYS`.
- **Sparks playback follows the tab.** `VideoCard` pauses on
  `visibilitychange` and resumes the active Spark.
- **A global shortcut ignores text fields.** `VideoFeed` skips its handler for
  input/textarea/select/contentEditable and modifier keys.

## Open

- The notification aggregation window and the push collapse key are covered by
  static guards; no emulator test drives a burst of real notifications.
- The coin-drift job reports; it does not prove that every coin writer records
  `balanceAfter` (some legacy rows may not).
