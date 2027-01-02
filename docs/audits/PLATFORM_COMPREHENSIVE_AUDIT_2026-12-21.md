# Arvdoul — Comprehensive Platform Audit

Date: 2026-12-21
Baseline: `main` working tree (pre-audit commit `52334c9`; no production deploy)
Scope: frontend, Cloud Functions, Supabase edge functions and migrations, Firestore/Storage/RTDB rules, Stripe/Paystack, background jobs, caching, user journeys, tests and build.

## 1. Executive verdict

Arvdoul is a large, feature-rich application with a real test culture, but it is **not launch-ready for real money or public scale**. The strongest areas are Firestore/Storage rule breadth, account-security hardening, notification idempotency, social-graph consolidation and the guard-suite discipline. The weakest areas are the Supabase money path, cross-backend accounting, read amplification on hot screens, and provider/deployment state that source code cannot prove.

This pass confirmed that multiple paid flows could not succeed at all, not merely degrade:

- three coin-spend paths wrote ledger `entry_type` values the database `CHECK` rejects, so pay-per-view, marketplace purchase and post boost returned HTTP 500;
- the coin-purchase idempotency record used a provider value the schema rejects, and the error was swallowed;
- ad-impression recording selected a column that does not exist, so internal ad metrics stayed at zero;
- a Stripe webhook accepted a client-supplied `metadata.coins` count without checking the charged amount or package price;
- creator tax status could be self-declared as `verified`;
- account deletion kept the Firebase Auth credential by default, allowing the same uid to sign in and recreate the profile.

Thirteen confirmed defects were repaired in this phase. The remaining critical items are mostly accounting policy, provider configuration, rules that require a data migration to tighten without breaking live queries, and the creator-share basis. They are listed with explicit status below.

**Bottom line:** core social journeys are credible; the paid-product path needs a dedicated financial release gate; the platform needs a measured cost/latency pass before growth; and production claims must be limited to what the emulator, tests and provider dashboards actually prove.

## 2. System inventory

| Subsystem | Evidence in repository | Current assessment |
| --- | --- | --- |
| Web client | Vite + React, 306 `.jsx` files, route-level lazy loading | Broad coverage; hot-path read amplification and large editor vendors |
| Services | `src/services/*`, ~58k lines | Real business logic, but several per-item read loops and cache-scope traps |
| Cloud Functions | `functions/*`, ~37k lines, CommonJS | Mature auth/audit/notification patterns; Firebase callable path is the current default |
| Supabase backend | 4 SQL migrations, `commerce-gateway`, `notify-gateway`, `media-lifecycle`, `outbox-worker`, shared handlers | Real schema and RLS, but several schema-contract mismatches |
| Firestore rules | `firestore.rules`, 3,755 lines | Broad and adversarial-tested; a subcollection catch-all bypassed profile limits |
| Storage rules | Owner-path and participant-path rules | Strong alignment guards; `temp/` has an unenforced retention claim |
| Realtime | Firestore `live_rooms` signaling, optional WebSocket transport | Default path is deployable; WebSocket path requires `VITE_REALTIME_WS_URL` |
| Payments | Stripe PaymentIntents/Connect in Firebase and Supabase paths | Two implementations with different idempotency stores and payout rails |
| Paystack | No code references | Not implemented; do not claim Paystack support |
| Background work | Pub/Sub sweeps, cursor aggregators, push queue, retention | Several jobs are bounded; two retention sweeps previously matched nothing |
| Tests | Jest, rules emulator, guard suites | 300+ suites; strong static guards, thinner coverage on money/live services |

## 3. Measured baseline

- Production build: exit 0, 511 emitted assets, 10.84 MB uncompressed JavaScript and 292 KB CSS across all chunks.
- Largest chunks: `ImageEditor` 731 KB (189 KB gzip), `hls-vendor` 579 KB, `firebase-firestore` 514 KB, `tiptap-vendor` 433 KB, main `index` 400 KB.
- Build emits four `INEFFECTIVE_DYNAMIC_IMPORT` warnings: `CountersManager`, `settingsService`, `messagingContracts` and `BackgroundSyncService` are both statically and dynamically imported.
- Firebase cost analyzer before this phase: zero unbounded `getDocs`; 31 `onSnapshot` registrations across 16 files; 59 runtime dependencies frozen in the baseline.
- Rules emulator: ruleset compiled and adversarial journeys passed with a local Java 21 Firestore emulator.
- Source size: ~58k lines in `src/services`, ~37k lines in `functions`, 3,755 lines of Firestore rules.

Measurement limits: the analyzer counts unbounded `getDocs` and listeners, not point-read fan-out. A function that issues 70 `getDoc` reads per post is invisible to it. This is why the largest cost finding is a read-amplification problem, not an analyzer failure.

## 4. Confirmed findings

Severity is user/business impact, not ease of fix. Status is one of Fixed, Unresolved, Blocked or Verify-on-provider.

### 4.1 Payments, monetization and payouts

| ID | Severity | Status | Finding |
| --- | --- | --- | --- |
| N960 | Critical | Fixed | PPV, marketplace and boost passed invalid ledger entry types (`purchase`, `post_boost`), violating the SQL `CHECK`; every paid call returned 500. They now use `coin_spend` / `marketplace_purchase`. |
| N961 | High | Fixed | Coin-purchase idempotency used `provider = 'stripe_rpc'`, rejected by the schema and swallowed by `.catch()`, so the cache never worked. It now uses `stripe`. |
| N962 | Critical | Fixed | Ad-impression recording selected non-existent `ad_campaigns.moderation_status`; PostgREST returned 42703 and internal ad analytics never recorded. The select and guard now use real columns. |
| N963 | Critical | Fixed | The Supabase webhook credited `metadata.coins` or any package without matching the charged amount. It now requires a known package, USD currency and exact package price. |
| N964 | High | Fixed | An approved ad dispute refunded spend but never reduced `total_spent_minor`, so repeating a dispute could mint prepaid balance. Refunded spend is now consumed. |
| N965 | High | Fixed | A replayed boost ledger key granted a free boost because value was gated on `ledgerId` rather than `applied`. The boost is now granted only on a real debit. |
| N966 | High | Fixed | Creators could set their own `taxFormStatus` to `verified`. The client path now accepts only a declaration; verification is provider/admin-owned. |
| N967 | High | Fixed | New ad accounts funded through `arvdoul_apply_ad_deposit` were inserted as `verified`, and suspended accounts could still be funded. The function now inserts `unverified` and rejects non-active accounts. Re-applied in `20261221000002_platform_audit_phase1.sql` for projects that already ran the first migration. |
| N968 | High | Fixed | An advertiser could reactivate an edited campaign with unreviewed creative because `paused`/`approved` status bypassed the review check. Activation now requires `reviewStatus === 'approved'`. |
| N969 | Critical | Fixed | Creator cash is now credited from the purchased allocation value (`grossMinor: ledger.valueMinor`), not coin face value. Every coin-consuming creator path uses the same allocation-backed net. |
| N970 | Critical | Partially fixed | Gateway coin spends now decrement the matching mirrored Firestore `coin_allocations` rows through one idempotent `coin_spend_syncs` commit. The legacy Firebase spend path still does not decrement the SQL allocation, so the reverse direction remains open until spending is converged on one rail. |
| N971 | Critical | Fixed | Every gateway coin credit writes a `payment_orders` row keyed on the payment id and the gateway webhook reverses through `arvdoul_reverse_coin_purchase`, so a chargeback can resolve the purchase. |
| N972 | High | Fixed | The Supabase webhook handles `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed`, including payout holds and coin/cash reversal. |
| N973 | High | Fixed | `_applyStripeReversal` resolves a missing uid from `payment_orders` / `coin_allocations` by PaymentIntent, so a dispute no longer skips every uid-scoped action. |
| N974 | High | Fixed | `arvdoul_apply_ad_deposit` checks the PaymentIntent key before insert and catches `unique_violation`, returning `applied = false` instead of aborting. |
| N975 | High | Fixed | `enforceRateLimit` now fails closed by default; every money path also passes `true` explicitly. |
| N976 | High | Fixed | Ad delivery billing now runs in the `arvdoul_charge_ad_delivery` SQL transaction: account balance, campaign counters, the billed event, the spend ledger and the platform revenue row move together with row locks. |
| N977 | Medium | Fixed | `creditPurchasedCoinPackage` writes a `coin_sale` `platform_revenue_entries` row with the real gross, fee, reserve and coin liability. |
| N978 | Medium | Fixed | `invoice.payment_succeeded` patches the subscription active outside the amount/grant branch, so a credit-covered renewal stays active. |
| N979 | Medium | Fixed | Every grantable paid subscription invoice is booked as revenue outside the coin-grant branch, including proration adjustments. |
| N980 | Medium | Fixed | The first subscription month uses a server-derived `sub_first_<invoice|subscription>` key, so a client retry cannot mint a second grant. |
| N981 | Medium | Fixed | `creatorEarningsRelease.ts` promotes due Supabase `creator_earnings_ledger` rows pending→available in the outbox worker without the Firebase scheduler. |
| N982 | Medium | Fixed | Both payout paths now use `stripe.transfers.create`; the legacy `payouts.create` rail was removed. |
| N983 | Medium | Fixed | Creator cash follows the purchased allocation value and one shared cash-economics helper; no second coin redemption rate remains on the creator path. |
| N984 | Medium | Fixed | The gateway projects every applied coin credit/debit to Firestore `coin_transactions` and `system/coin_supply` from the same ledger result. |

### 4.2 Security and privacy

| ID | Severity | Status | Finding |
| --- | --- | --- | --- |
| N985 | Critical | Fixed | The `profile_info` catch-all bypass is closed and the scoped limits are enforced. |
| N986 | High | Fixed | Comment reaction totals are delta-bounded and arrays are capped. |
| N987 | Critical | Fixed | Account deletion removes the auth credential by default and reports pending auth deletion honestly. |
| N988 | High | Fixed | Account deletion pages Firebase Storage, queues Supabase media and removes the sender’s messages before media cleanup. |
| N989 | High | Fixed | The stories list rule applies the same active/visibility/privacy/block checks as `get`. |
| N990 | High | Fixed | Mention notifications verify the stored message, caller and stored mention list before delivery. |
| N991 | High | Unresolved | App Check is inert without `VITE_FIREBASE_APPCHECK_SITE_KEY`, and only a minority of callables use `callableOptions()`. Enabling enforcement today would be partial. |
| N992 | High | Fixed | `safeFetch` re-validates every redirect hop and pins the validated DNS address. |
| N993 | Medium | Fixed | `purgeTempStorage` sweeps Firebase and Supabase `temp/` objects every six hours. |
| N994 | Medium | Unresolved | RTDB `typing` is scoped only by `auth != null` and a conversation-shaped id, not by current participants. |
| N995 | Medium | Fixed | `message_dedupe` create/update requires the stored sender and the read is owner-scoped. |
| N996 | Medium | Fixed | Shared-secret checks use constant-time comparison and the cron secret has no service-role fallback. |

### 4.3 Performance and cost

| ID | Severity | Status | Finding |
| --- | --- | --- | --- |
| N997 | Critical | Fixed | Author standing hydrates without follower-count shards; people-list methods opt in explicitly. |
| N998 | Critical | Partially fixed | Feed counter overlays now run only on the served page, not every discarded candidate. A post still costs 10 shard reads per field while the mirror is not trusted for rendering; a server-read batch remains the next reduction. |
| N999 | High | Unresolved | Each inbox snapshot runs one unread query per conversation, plus presence and participant hydration, on every message/read event. |
| N1000 | High | Fixed | Public Vibe discovery uses one viewer-scoped warm page and derives each surface’s slice/cursor; peer audience discovery is keyed by viewer, not page size. |
| N1001 | High | Fixed | Story progress commits at most ten times per second and on completion. |
| N1002 | High | Fixed | The only `PostCard` call sites are Home (batched viewer/follow state) and PostDetails (one detail post), so no list performs per-card hydration. |
| N1003 | Medium | Fixed | Counter overlays moved from every fetched source to the final served page. |
| N1004 | Medium | Fixed | The per-message reaction polling fallback was removed; only the indexed collection-group query runs. |
| N1005 | Medium | Fixed | Cached profile and tagged-post lists resolve one relationship edge per distinct author. |
| N1006 | Medium | Fixed | Retention sweeps for `push_queue` and `system_load_shards` queried `expireAt`, but writers never stamped it, so completed pushes and per-second rate shards grew forever. Writers now stamp the field. |
| N1007 | Medium | Fixed | `rate_limits` cleanup deleted parent documents only; Firestore does not cascade to the `shards` subcollection. Cleanup now deletes children with the parent. |
| N1008 | High | Partially fixed | All ineffective dynamic-import warnings were removed by making the shared modules static; editor/transport vendors remain large but are still route-loaded. Vendor splitting remains a P3 performance task. |

### 4.4 Reliability and architecture

| ID | Severity | Status | Finding |
| --- | --- | --- | --- |
| N1009 | High | Fixed | Gateway PaymentIntents are marked and the legacy receiver skips them; the two stores cannot credit the same purchase. |
| N1010 | High | Verify-on-provider | Webhook payload field shapes depend on the endpoint's Stripe API version. `invoice.subscription` and `subscription.current_period_end` moved in recent versions; a mismatch silently stops renewals. |
| N1011 | High | Fixed | `watchAd` incremented campaign spend from client-reported watch duration without debiting the prepaid account. It now records the rewarded view only; `recordAdDeliveryEvent` is the single billing writer and charges atomically from the prepaid balance. |
| N1039 | Medium | Fixed | The campaign builder collected locations, interests and a minimum age that the Supabase feed path did not apply. Those controls were removed; search keywords remain because the server uses them. |
| N1040 | Medium | Fixed | The ad billing screen summed `totalDepositedCents` and `totalRefundedCents` from the visible 50-100 invoice page and presented them as lifetime totals. They now come from `ad_accounts` aggregates maintained by the reversal/restoration RPC. |
| N1041 | High | Fixed | If Stripe created the subscription but the handler failed before granting the first month or writing the local document, a retry found the active Stripe subscription and returned success without any coins. The retry path now grants under the same `sub_first_*` idempotency key before returning. |
| N1042 | High | Fixed | Spark tips were the only coin-tip path that did not call `assertRecipientGiftPolicy`, so a creator who set `whoCanSendGifts` to `none` or `friends` could still be tipped from a Spark. The policy now lives in `giftPolicyServer.ts` and is enforced by the Spark tip path too. |
| N1043 | High | Fixed | The N1032 invoice lookup was incomplete: `charge.refunded` built rows from `refund.payment_intent` first, so subscription refunds still used the PaymentIntent and missed the invoice-keyed order. The invoice now takes precedence whenever the charge has one. |
| N1044 | Medium | Fixed | Refunds and chargebacks reversed wallet coins but left the original `platform_revenue_entries` row untouched, so the financial report kept counting refunded gross and margin. The webhook now writes idempotent `revenue_refund_*` / `revenue_restore_*` entries and the totals RPC subtracts them. |
| N1045 | Medium | Fixed | `AdvertisingDashboardScreen` sent `bidCapCents` and `dailyFrequencyCap` in `updateAdCampaign`, but the handler ignored both, so the edit modal reported success without changing delivery settings. The server now validates and persists them. |
| N1046 | Medium | Fixed | Campaign analytics computed `reach` from the newest 5000 delivery events and rendered it as a total. It now asks PostgreSQL for `COUNT(DISTINCT viewer_uid)`, so the number no longer shrinks as the event history grows. |
| N1047 | Medium | Fixed | A campaign paused between the handler read and the billing RPC could still be charged, and a suspended/restricted ad account was not re-checked under the row locks. `arvdoul_charge_ad_delivery` now zeroes the charge for an inactive campaign or restricted account, and serving/activation skip restricted accounts. |
| N1048 | High | Fixed | `arvdoul_resolve_ad_dispute` capped each refund at lifetime campaign spend, which a refund does not reduce, so repeated approved disputes could refund the same spend. The cap now subtracts prior campaign refunds. |
| N1049 | Medium | Fixed | A newly blocked advertiser's creative remained in the viewer-scoped ad feed cache for up to 60 s. `userService._invalidateUserCache` now clears the ad feed cache on every graph mutation. |
| N1050 | Medium | Fixed | The commerce-gateway debit helper used by gifts, tips and boosts moved the SQL allocation but did not decrement the mirrored Firestore `coin_allocations`, so allocation displays drifted. It now reuses the same idempotent allocation projection as the other gateway debit path. |
| N1051 | Medium | Fixed | Post gifts in the commerce gateway incremented `posts.stats.gifts`/`stats.giftValue` directly. Every post reader overlays the sharded counters instead, so the gift was invisible (and the scheduled mirror could reset the direct value). The handler now writes the same `counter_shards` layout as the Firebase path. |
| N1012 | Medium | Fixed | The per-process AI rate map prunes the current key and evicts expired/oldest entries to its cap. |
| N1013 | Medium | Fixed | The Supabase rate limiter now fails closed on RPC errors by default. |
| N1014 | Medium | Unresolved | Two android/web push enqueue paths and the notification writer are consistent, but completed/dead-letter queue rows now rely on the 7-day expire field; the sweep should be observed after deploy. |
| N1015 | Low | Partially fixed | This pass added real static and behavioural guards for creator earnings release, allocation-backed spends, ad billing atomicity and page-size cache keys; the lowest-covered money/messaging services still need deeper tests. |

### 4.5 Post-audit repairs (N1016-N1051)
| ID | Severity | Status | Finding |
| --- | --- | --- | --- |
| N1016 | High | Fixed | A gateway coin credit could reset `coin_allocations.remainingCoins` on a webhook replay, making already-spent purchased coins spendable again. The allocation is now seeded only when the ledger reports `applied = true`. |
| N1017 | High | Fixed | Supabase `creator_balances.pendingMinor` is promoted to `availableMinor` by `creatorEarningsRelease.ts`, which the outbox worker calls on every drain. |
| N1018 | High | Fixed | A deleted account left every message it had sent in recipients' threads (sender name/photo included). `deleteUserData` now pages `collectionGroup('messages')` by `senderId` and queues attached Supabase media first. |
| N1019 | Medium | Fixed | Chat message media stored under the participant-scoped `messages/{conversationId}/{messageId}` path was never queued for deletion. `storageCleanup` now accepts explicit `{bucket, key}` paths and the deletion collector extracts them from message documents. |
| N1020 | Medium | Fixed | `hydrateProfiles` defaulted to follower/following shard hydration for every caller. Counts are now opt-in for people lists only (see N997). |
| N1021 | Medium | Fixed | `StoriesScreen` re-rendered at animation-frame rate (N1001); progress state is throttled to 10 Hz. |
| N1022 | Medium | Fixed | Chat reaction reads had a per-message fallback that multiplied every 15 s poll by 30 reads when the index was missing (N1004). |
| N1023 | Medium | Fixed | Cached profile post visibility resolved a relationship per post (N1005); it now resolves one edge per author. |
| N1024 | Medium | Fixed | Rewarded ad views no longer bill a campaign at all; delivery billing is the atomic prepaid path (N1011). |
| N1025 | Medium | Fixed | `server.ts` AI rate windows were unbounded under live-account bursts (N1012); the map is now capped. |
| N1026 | Medium | Fixed | Temporary uploads under `temp/` were promised 24-hour retention with no sweeper (N993); `purgeTempStorage` now runs every six hours. |
| N1027 | High | Fixed | The legacy Firebase `payment_intent.succeeded` receiver now skips gateway-owned PaymentIntents, closing the other half of the double-credit risk in N1009. |
| N1028 | High | Fixed | `ProfileQRScannerModal` could leave the camera running when it closed during a permission prompt, and an in-flight `BarcodeDetector.detect` frame could reschedule the scan loop after teardown. Request/scan generations now invalidate late async results, and the post-scan navigation timer is cleared on unmount. |
| N1029 | High | Fixed | Admin ad-dispute approval read `ad_accounts.balance_minor`, added the refund in JavaScript and wrote an absolute balance, so a delivery charge between the read and write was lost. Claiming the dispute, inserting the refund ledger row, and moving balance/total-spend now happen in one `arvdoul_resolve_ad_dispute` transaction. |
| N1030 | High | Fixed | A paid boost debited the wallet, then wrote Firestore outside that transaction. If the write failed, the retry returned `applied: false` and skipped the projection, so the user paid for a boost that never appeared. The projection now runs whenever the ledger id exists and is made idempotent by a `boost_effects/{key}` marker created in the same commit. |
| N1031 | Medium | Fixed | Updating a daily ad campaign compared the proposed **daily** budget against **lifetime** spend, so a legitimate daily budget was rejected as soon as total spend exceeded one day. Validation now compares the projected lifetime total (`daily × duration`) and writes that total. |
| N1032 | Critical | Fixed | Subscription coin grants are stored in `payment_orders` under the **invoice** id, but refund and dispute events carry the PaymentIntent or charge id. The reversal lookup therefore returned `PAYMENT_ORDER_NOT_FOUND` and was ignored, letting monthly subscription coins survive a refund or chargeback. Refund handling now prefers the charge invoice id, and disputes resolve the charge’s invoice through Stripe before reversing. |
| N1033 | Critical | Fixed | Ad-account deposits are stored in `ad_billing_ledger`, not `payment_orders`. The refund/dispute path therefore found no coin order, ignored `PAYMENT_ORDER_NOT_FOUND`, and left the deposited ad balance spendable. `arvdoul_reverse_ad_deposit` now reverses the remaining balance atomically, records any already-spent shortfall and restricts the account. Every reversal gets a durable `ad_deposit_reversals` row, so a zero-balance reversal still cannot claw a later deposit on event retry. |
| N1034 | High | Fixed | A won ad-deposit chargeback now restores the clawed balance through `arvdoul_restore_ad_deposit_reversal`. Before, only the coin reversal was restored, so the advertiser remained restricted and lost the remaining balance despite winning. Reactivation only happens when no other ad dispute is open. |
| N1035 | High | Fixed | `charge.dispute.closed` was gated on `firebaseUid`, but the webhook only resolved a uid from a PaymentIntent-keyed coin order. Subscription orders are keyed by invoice and ad deposits are not coin orders, so those disputes skipped restoration and payout holds entirely. The webhook now resolves invoice-keyed orders and ad-deposit owners before handling the event. |
| N1036 | Medium | Fixed | A subscription invoice was recorded twice in `platform_revenue_entries`: once as `sub_inv_*` subscription margin and once as a `coin_sale` entry carrying the same `gross_minor`. The admin financial report sums gross blindly, so subscription revenue was doubled. The coin-liability entry for a subscription grant now carries zero cash. |
| N1037 | High | Fixed | The advertiser-facing `dailyFrequencyCap` was never enforced, and the server dedupe key was minute-bucketed. One viewer could therefore generate (and be billed for) an impression every minute and a click every minute for the campaign’s whole life. The server now counts the viewer’s events for the UTC day, enforces the cap, and bills at most one click per viewer/campaign/day. |
| N1038 | High | Fixed | `ad_campaigns.budget_daily_minor` was set by the advertiser UI but never read by the charge transaction, so a $10/day campaign could spend its entire lifetime budget immediately. The server now sums the campaign’s settled spend for the UTC day under the campaign row lock and refuses a charge past the daily budget. |

## 5. Confirmed healthy areas

- Firestore default-deny tail; no wildcard can match a wider grant than its explicit siblings after the `profile_info` fix.
- Storage ownership derived from `{namespace}/{ownerUid}` paths, with conversation-participant media as the documented exception.
- Stripe webhook HMAC verification, timestamp tolerance and constant-time comparison in both receivers.
- Notification writer aggregation, deterministic ids, unread-shard transactionality and allowlisted client notification types.
- Social-graph edge queries use actor-field equality plus an `in` list, not point reads of possibly-absent safety edges.
- Cursor aggregators reset on short pages and isolate per-document failures.
- Account deletion offloads work past the direct budget and has a scheduled drain.
- The build succeeds, the full Jest suite was green before this phase, and the ruleset compiles in the emulator.

## 6. Phase 1 repairs

Implemented and tested in this pass:

1. Invalid Supabase ledger entry types corrected (N960).
2. Coin-purchase idempotency provider corrected (N961).
3. Ad-impression column mismatch corrected (N962).
4. Webhook arbitrary coin-credit fallback removed (N963).
5. Ad refund now consumes refunded spend (N964).
6. Boost grants only on an applied debit (N965).
7. Tax status self-certification removed (N966).
8. Ad accounts start unverified; suspended accounts cannot be funded (N967).
9. Ad activation requires current approval (N968).
10. `profile_info` catch-all bypass closed (N985).
11. Comment reaction totals delta-bounded (N986).
12. Account deletion removes the auth credential by default (N987).
13. Author-badge hydration skips follower-count shards (N997).
14. Retention writers stamp `expireAt` (N1006).
15. Rate-limit cleanup deletes shard children (N1007).
16. Creator cash follows allocation value (N969).
17. Gateway spends decrement mirrored Firestore allocations once (N970, one direction).
18. Ad deposits are idempotent on both unique keys (N974); ad delivery is one SQL transaction (N976).
19. Gateway refunds/disputes claw back coins and cash; Firestore reversal resolves the uid from the payment id (N971-N973).
20. Money rate limits fail closed by default (N975/N1013).
21. Supabase creator earnings promote pending→available in the outbox worker (N981/N1017).
22. Public Vibe discovery shares one warm viewer page and peer discovery is viewer-keyed (N1000).
23. Feed counters overlay the served page only (N1003).
24. All ineffective dynamic imports were removed (N1008).

Each repair has a static guard or emulator-backed assertion. The rules repairs were exercised on a real Firestore emulator with three authenticated identities.

## 7. Required before any paid launch

1. Converge the last spend direction: legacy Firebase spends still do not decrement the SQL allocation (N970). Gateway spends now consume both ledgers.
2. Verify both Stripe endpoints receive disjoint event sets or run one receiver (N1009 is code-complete; subscription configuration is a provider fact).
3. Chargeback/refund clawback now resolves the uid from the payment id and runs in both receivers (N971-N973).
4. Ad delivery is atomic in SQL, and rewarded views no longer bill separately (N976 and N1011 fixed).
5. Coin purchase and proration revenue rows are written by the gateway (N977/N979).
6. Verify the Stripe endpoint API version and the Connect `transfers` capability (N1010/N982).
7. Verify `releaseCreatorEarnings` is deployed before accepting gateway creator earnings (N981).
8. Ship the App Check site key and route every callable through `callableOptions()` before flipping enforcement (N991).
9. Purge Storage and Supabase media on account deletion (N988).
10. Run the discovery/search and post-privacy backfills; run load and cost measurement against the real project.

## 8. Roadmap

### P0 — financial release gate
N970 (legacy→SQL allocation direction) remains. N969, N971-N973, N976-N977, N1009-N1011 and N1039 are code-complete; provider configuration and the one remaining spend direction are the blockers.

### P1 — privacy and cost gate
N988-N991, N997-N1002, N1008. Purge deleted media, verify mention sources, close the DNS-rebinding window, reduce feed/inbox shard reads, and move playback progress out of React state.

### P2 — scale and operability
N974-N975, N978-N984, N992-N996, N1003-N1005, N1012-N1014. Atomic ad billing, revenue completeness, reconciliation scoping, retention observability, rate-limit fail-closed, and remaining rules.

### P3 — architecture cleanup
Converge on one payout rail and one coin-redemption model. Retire duplicate money paths rather than maintaining two. Split editor/transport vendors and remove ineffective dynamic imports.

## 9. Explicit unknowns

Source inspection cannot prove:

- which Stripe events each webhook endpoint subscribes to;
- the Stripe API version configured on each endpoint;
- whether `releaseCreatorEarnings` is deployed and running;
- whether App Check is configured in the Firebase project;
- whether the tested rules and indexes are deployed;
- whether legacy accounts have been backfilled with search tokens and `authorIsPrivate`;
- whether the Supabase migrations have been applied to the target project.

These are deployment facts, not code facts. Do not convert any of them into a "verified" claim without checking the provider/project.

## 10. Verification log

- `npm run build`: exit 0 (511 assets).
- Firestore emulator: ruleset compiled; `firestoreRulesCompile` and `twoAccountJourneys` passed (64 tests at the time of the rules run).
- New phase-1 guards: `platformAuditPhase1.test.js` passed (13 tests).
- Targeted impacted suites: 141 tests passed across financial integrity, author standing, social graph, rules compile, zero-trust, phase-A rules and comment counter guards.
- Full Jest with the Firestore emulator: **390/390 suites, 3831 passed, 5 skipped, 3836 total**.
- `npm run lint`: exit 0, 0 errors, 12 pre-existing warnings.
- `npm run build`: exit 0.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- No production deploy, migration, data change, provider configuration change or load test was performed.

---

## Addendum — 2026-12-22 product/engineering/deployment assessment (N1052–N1073)

A second, deployment-focused pass was completed after this audit. It is recorded in
`docs/audits/PRODUCT_ENGINEERING_SECURITY_ASSESSMENT_2026-12-21.md` and the `Batch 12`
section of `docs/audits/ARVDOUL_DEFECT_REGISTER.md`.

New open findings (all **Open**, no production change):

- **N1052** Critical — ambiguous Edge→Firebase financial fallback can double debit/credit.
- **N1053** Critical — production CI build omits required Supabase/Stripe/VAPID/AppCheck/Algolia/media env vars.
- **N1054** High — duplicate ungated production hosting deploy bypasses CI.
- **N1055** High — rules deploy can silently skip; Storage rules never deployed.
- **N1056** High — 223 composite indexes exceed the 200 no-billing quota.
- **N1057** High — Supabase bucket/storage RLS provisioning is outside migrations/CI.
- **N1058–N1060** High — comments/gifts/reposts/shares creator controls are client-only.
- **N1061** High — Supabase Edge functions have no runtime tests/smoke.
- **N1062** High — `node server.ts` + devDependency `firebase-admin` runtime mismatch.
- **N1063–N1073** Medium/Low — App Check inert, bare lazy chunks, ad-funding IDOR, static TURN, Jest handle leak, stale docs, dead manifest shortcut, broad CSP, bundle/functions/SEO debt.

Do not treat this addendum as a re-verification of the findings above; the full report lists what was and was not verified.

---

## Batch 13 verification (2026-12-21)

The N1052–N1073 remediation status is recorded in
`docs/audits/ARVDOUL_DEFECT_REGISTER.md` Batch 13. Fixed in-repo: N1053, N1054, N1055,
N1057, N1058, N1059, N1060, N1062, N1064, N1065, N1066, N1069. Partial: N1056, N1061,
N1063, N1068, N1070, N1071, N1073. Open: N1067 (Jest worker exit) and N1072 (Functions
latency/cost). No production deploy, migration, provider change or load test was run.

---

## Addendum — call, gift, group-consent and settings hardening (N1074–N1098)

This pass is recorded in `docs/audits/ARVDOUL_DEFECT_REGISTER.md` Batch 14. It found
four critical/high-impact controls that were enforced on one backend but not the other:

- the `calls` collection accepted a client-created document, bypassing `whoCanCall`, blocks, the participant cap and the initiation rate limit;
- the Edge gift policy let a stale legacy `user_settings.privacy` copy override the
  current `users/{uid}.settings.privacy` copy;
- the Edge call state machine only role-checked `cancel`, so any participant could
  accept, reject, miss or time out a call for another participant, and the Firestore
  rules allowed any participant to write any `status`;
- the Edge group routes added arbitrary users without `whoCanAddToGroups`, a block
  check, the 250-member cap or the canonical `approvalRequired` queue.

Also fixed: `'followers'` policies were checking the reverse follow edge; a caller
could force a timeout before the ring deadline; explicit missed calls produced no
notification on the Edge path; legacy creator tips deep-linked the sender's profile;
the coin screen sold a creator cash tip as spendable coins; settings updates rewrote
the whole cached map; and gift notifications had no deterministic id (plus Vibe gifts
opened `/stories` instead of the Vibe).

Follow-up batch closed N1090 (Edge call-log mirror), N1091 (media safety queries
now fail closed when Admin Firestore is unavailable), N1092 (missing uploader profile
is denied), N1093 (wallet reads the real creator cash balance), N1094 (invite join
uses an atomic conditional commit) and N1095 (only pending join requests consume the
queue cap).

Verification: targeted suites pass; final full Jest run is 487/487 suites (4,715 passed,
5 skipped), ESLint has 0 errors, `npm run build` passes, `npx tsc --noEmit` passes,
and `npm run check:edge` type-checks all 7 Supabase Edge entrypoints. No
emulator-backed rules run or deployment was possible in this container.

---

## 2026-12-22 follow-up

Batch 15 (`docs/audits/ARVDOUL_DEFECT_REGISTER.md` N1099–N1118) and
`docs/PRODUCTION_READINESS_2026-12-22.md` supersede the open items in this
assessment where they overlap:

- N1070 (broad CSP) is fixed for blanket `https:` sources; `'unsafe-inline'`
  remains, so it is still partial.
- N1056 (223 indexes) remains open as N1109.
- N1063 (App Check) remains open as N1106; Edge verification is now default-on in code, but live attestation still requires the deployed site key and `ENFORCE_APP_CHECK=true`.
- N1105 is the new critical item: 99 UI-called callables have no Edge route and
  the CI deploy does not deploy Firebase Functions.
- N1102 turns every unconfigured provider-dependent feature off by default.
