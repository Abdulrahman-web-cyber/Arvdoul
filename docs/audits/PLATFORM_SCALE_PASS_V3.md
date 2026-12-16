# PLATFORM SCALE PASS V3 — WhatsApp / Facebook / Snapchat parity work

Pinned by `src/__tests__/platformScalePassV3.test.js` (guards job) and
`src/__tests__/lifecycleIntegrityGuards.test.js`.

| # | Task | Status | Evidence |
|---|------|--------|----------|
| 1 | Notification aggregation ("Alice and 3 others liked your post") | DONE | `functions/notificationWriter.js` deterministic `agg_{type}_{target}` id, `actors[]` (cap 3), `actorCount`, 7-day window, distinct-actor guard |
| 2 | Unread counter moves with the aggregated row | DONE | `bumpUnread` on create **and** on a read→unread re-raise, inside the same transaction |
| 3 | Aggregated inbox copy composed from actors, never stored | DONE | `src/utils/notificationText.js`, wired in `NotificationsScreen` |
| 4 | Push collapse keys per (type, target) | DONE | `deriveCollapseKey` → `android.collapseKey`, `apns-collapse-id`/`threadId`, Web Push `Topic` (32 chars) |
| 5 | Transactional notices never aggregated | DONE | `AGGREGATABLE_TYPES` allowlist; payout/security/verification excluded |
| 6 | Group read receipts are per-message counts | DONE | `countWatermarkReaders` / `resolveGroupReceipts` |
| 7 | Blue ticks only when every group member read | DONE | `resolveMessageDeliveryState` group branch |
| 8 | Direct chats keep the watermark path | DONE | `isDirectConversation` gate in `ChatScreen` |
| 9 | Group receipts bounded to the last own message | DONE | `groupReceiptsByMessageId` (one computation per render) |
| 10 | Server-side payload bounds for callables | DONE | `functions/validation.js` (`assertString/Number/Array/HttpsUrl`) |
| 11 | One `cleanText` definition | DONE | removed the duplicated copies in `communities.js` / `collaboration.js` |
| 12 | App Check enforceable on money callables | DONE | 29 monetization callables through `callableOptions()` |
| 13 | App Check enforceable on admin callables | DONE | 19 admin callables through `callableOptions()` |
| 14 | Enforcement is a deploy switch, not a code change | DONE | `ENFORCE_APP_CHECK=true` → `enforceAppCheck: true` |
| 15 | Coin ledger vs wallet drift detection | DONE | `functions/ledgerReconciliation.js` (daily, bounded 500 tx, `getAll` wallets) |
| 16 | Drift is reported, never silently repaired | DONE | `platform_alerts` `coin_balance_drift`, max 50 alerts/run |
| 17 | Feed page-level author cap | DONE | `MAX_SAME_AUTHOR_PER_PAGE: 2` enforced in `_applyDiversityOptimized` |
| 18 | DND hour clock is 0-23 server-side too | DONE | `hourCycle: 'h23'` + `% 24` in `notificationWriter.isDNDActive` |
| 19 | i18n key integrity | DONE | guard walks `src/**` for literal `t('…')` keys and asserts each exists in `en.json` (0 missing) |
| 20 | New guards registered in CI | DONE | `platformScalePassV3.test.js` in the hard-failing `guards` job |

## Verification

```
NODE_OPTIONS=--experimental-vm-modules npx jest --watchAll=false        # 361 suites, 3609 passed, 5 skipped, exit 0
npx --no-install eslint src/ functions/ --ext .js,.jsx --quiet          # exit 0
npm run build                                                          # exit 0
```

## Home / Sparks / Search quality pass (V4)

Pinned by `src/__tests__/discoveryUxPassV4.test.js` (guards job).

| # | Task | Status | Evidence |
|---|------|--------|----------|
| 21 | Persisted zustand stores are purged on sign-out | DONE | `PERSISTED_STORE_KEYS` (`arvdoul-search-store`, `arvdoul-video-store`) removed by `purgeDeviceLocalContent` — the previous account's search history was readable by the next one |
| 22 | Search history is case/whitespace insensitive | DONE | `addRecent` trims, dedupes case-insensitively, caps at 10 |
| 23 | `removeRecent` matches case-insensitively | DONE | `searchStore.removeRecent` |
| 24 | A Spark resumes after the tab returns | DONE | `VideoCard` tracks `pausedByHide` and resumes the active Spark only |
| 25 | Feed shortcuts never steal a keystroke | DONE | `isTypingTarget` guard in `VideoFeed` (input/textarea/select/contentEditable) + modifier keys ignored |
| 26 | Escape closes the open Sparks sheet | DONE | comments/share/gift/report all close on Escape |
| 27 | Reduced-motion viewers get no autoplay | DONE | `autoPlayVideos && !getDeviceCapabilities().prefersReducedMotion` |
| 28 | New-posts pill is announced | DONE | `aria-live="polite"` + `aria-atomic="true"` on the Home banner |

## Not done in this pass (tracked)

* **Notification aggregation is server-side only.** A notification written by a
  *client* callable (`sendNotification`, social types only) still creates one row per
  event — the callable does not aggregate. Moving it onto `writeNotification` would
  close that, but it changes the client contract (`duplicate: true` handling).
* **Email digests** exist for security mail (`sendgrid` in `notifications.js`) but there
  is no periodic "you missed 5 likes" digest.
* **No push topic subscriptions**: every push fans out per device token. A follower
  broadcast still reads tokens per recipient (bounded), not a topic.
* **Home scroll restoration** — returning from a post does not restore the feed
  scroll position (Instagram does). Needs a `sessionStorage` offset captured per
  feed tab and replayed after the first page paints.
* **A `m` mute shortcut in Sparks** — mute state lives inside `VideoCard`, so a
  feed-level shortcut needs the state lifted to `VideoFeed` first.
* **i18n coverage is 3 of 769 files** — the language setting changes the settings/404/intro
  screens only. The guard pins key integrity, not adoption; a coverage ratchet is the next step.
