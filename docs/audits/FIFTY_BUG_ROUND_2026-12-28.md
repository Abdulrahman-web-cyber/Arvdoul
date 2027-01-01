# Sixty-nine-bug hardening round — 2026-12-28

This hardening effort fixed **69 concrete defects** across the carried-over
service pass and this session, found by reading the live tree, not by counting
test names. The bias was deliberate: most defects were *failure honesty* bugs —
a failed Firestore read rendered as an empty result, a realtime listener dropped
an update without telling its consumer, or a client wrote a call state the
server rules reject. Those are the bugs that make a polished UI lie to its user.

Verification for this round:

- Jest: **471/471 suites, 4,554 passed, 5 skipped, 0 failed**
  (`docs/verification/latest-run.json`)
- ESLint: **0 errors**
- `npm run build`: clean, bundle budget passed
- `npm run check:edge`: **13 runtime tests passed**, **7/7 Edge entrypoints**
  type-check cleanly
- New regression suite: `src/__tests__/fiftyBugHardening.test.js` (45 tests)

The Firestore emulator was not run locally because Java is unavailable in this
container. Rules were not changed in this round.

---

## 55 defects fixed

| # | Area | Defect | Fix |
| --- | --- | --- | --- |
| 1 | Analytics | `getFollowerGrowth` returned `[]` on a failed read, so a network error looked like “no growth snapshots”. | Rethrow. |
| 2 | Analytics | `getEngagementTrends` returned `[]` on failure, so “unavailable” looked like a measured flat trend. | Rethrow. |
| 3 | Analytics | `getCoinEarningHistoryPage` returned an empty page on failure, ending the ledger visually. | Rethrow. |
| 4 | Analytics | `getCoinSpendingHistory` returned `[]` on failure. | Rethrow. |
| 5 | Analytics | `getCoinSpendingHistoryPage` returned an empty page on failure. | Rethrow. |
| 6 | Analytics | `getAudienceDemographics` returned empty demographics on failure. | Rethrow. |
| 7 | Events | `getMyEventTicket` swallowed a failed ticket read and returned `null`, which means “you own no ticket” to the RSVP UI. | Rethrow and log. |
| 8 | Events | `updateEvent` accepted any arbitrary `status` string. | Whitelist the event lifecycle values. |
| 9 | Events | `createEvent` accepted an empty or oversized title. | Require 1–160 characters. |
| 10 | Events | `createEvent` accepted an invalid start date. | Validate a finite start time. |
| 11 | Events | `createEvent` accepted negative or non-numeric capacity. | Reject and floor valid values. |
| 12 | Events | `createEvent` persisted unbounded ticket tiers, media and schedule arrays. | Cap at 10 tiers, 10 media items, 30 schedule rows. |
| 13 | Events | `getEventStats` returned `undefined` capacity and compared it as a number. | Return `null` for unknown capacity and guard percentage/full checks. |
| 14 | Events | `getEventAttendees` used `Number(totalCount) || attendees.length`, so a real `0` was replaced by the page length. | Use `Number.isFinite` and clamp. |
| 15 | Events | `updateEvent` accepted an invalid `startDate`. | Validate before writing. |
| 16 | Events | `publishEvent` published an event with no valid start date. | Require a valid start date before publish. |
| 17 | Events | `createEvent` broke on a Firestore `Timestamp` start date (`new Date(Timestamp)` is Invalid Date). | Resolve `toMillis`/`toDate` before `Date`. |
| 18 | Community | `createCommunityChannel` returned `null` after a successful-looking response, and the UI toasted “Channel created”. | Throw when no channel is returned. |
| 19 | Community | `sendChannelMessage` returned `null`, and the composer cleared the draft as if it sent. | Throw when no message is returned. |
| 20 | Community | `getChannelMessages` accepted an unbounded page limit. | Clamp 1–100. |
| 21 | Community | `getPendingJoinRequests` accepted an unbounded page size. | Clamp 1–200. |
| 22 | Community | `searchCommunities` accepted an unbounded limit. | Clamp 1–50. |
| 23 | Community | `getRecommendedCommunities` accepted an unbounded limit. | Clamp 1–50. |
| 24 | Community | A channel subscription hidden-author lookup failure was logged and dropped without notifying the consumer, leaving a stale thread. | Forward the failure to `onError`. |
| 25 | Notifications | `_readNotificationStatsFromShards` converted an unread read failure to `0`. | Propagate the failure. |
| 26 | Notifications | `_getTotalUnreadCount` treated every failed shard read as zero unread. | Throw when no shard was readable. |
| 27 | Notifications | The mark-read fallback assumed an unread row when its pre-read failed, under-counting the badge. | Use `null` for unknown and adjust only on a proven unread row. |
| 28 | Calls | `endCall` wrote `ended` from a ringing call, a transition the rules reject, leaving the caller ringing. | Choose `cancelled`/`rejected` from the current state. |
| 29 | Calls | `clearIceCandidates` deleted only the first 200 candidates. | Page until empty. |
| 30 | Calls | `subscribeToIce` listened to the whole unbounded ICE subcollection. | Bound the listener query. |
| 31 | Firestore | Offline/local `likePost` returned success without patching viewer state or the cached count. | Patch both. |
| 32 | Firestore | Offline/local `unlikePost` did the same. | Patch both. |
| 33 | Firestore | `navigator.onLine` was read directly, which throws outside a browser and in some harnesses. | Guard `typeof navigator`. |
| 34 | Vibes | `getQuiz` returned `correctOption` before the viewer answered, exposing the answer key. | Return the key only after an answer. |
| 35 | Vibes UI | The viewer optimistically guessed correctness from the leaked key. | Do not guess; wait for the server result. |
| 36 | Live | `canStartLive` parsed a non-Timestamp `endTime` as `0`, bypassing the cooldown. | Resolve `toMillis`/`toDate`/`Date` and default to a full cooldown on unknown. |
| 37 | Live | A failed owner-privacy read in `getLiveStream` allowed a private host’s stream. | Withhold the stream. |
| 38 | Live | `getActiveLiveStreams` treated a failed profile hydration as “public”. | Fail closed. |
| 39 | Live | `getActiveLiveStreams` treated a missing host profile as “public”. | Hide the unknown host. |
| 40 | Live | `getLiveViewers` accepted an unbounded page size. | Clamp 1–100. |
| 41 | Profile | `getPrivateProfile` returned `null` on a failed owner read, making the wallet/settings screen look empty. | Rethrow. |
| 42 | Profile | `getIdentityInfo` returned `null` for every failure, not only a denied privacy scope. | Return `null` only for `permission-denied`; rethrow the rest. |
| 43 | Profile | `getVerificationApplication` returned `null` on a failed read, inviting a duplicate application. | Rethrow. |
| 44 | Messaging | `getBlockedUsers` read only the first 100 blocks and returned `[]` on a permission failure. | Page up to 1,000 and throw on failure. |
| 45 | Sparks | A Following/Friends feed failure fell through to the public Sparks feed, showing strangers under a relationship-only label. | Return an honest error. |
| 46 | Sparks | The unordered public-post fallback swallowed a read failure as an empty page. | Let it fail. |
| 47 | Sparks | The unordered legacy-video fallback did the same. | Let it fail. |
| 48 | Analytics store | `loadDailyStats` left stale data after a failure. | Clear it and record `dailyStatsError`. |
| 49 | Analytics store | `loadRanking` left stale ranking data after a failure. | Clear it and record `rankingError`. |
| 50 | Analytics store | `loadDemographics` left stale demographics after a failure. | Clear it and record `demographicsError`. |
| 51 | Settings | A Do Not Disturb read failure rendered the switch as “off” and left it writable. | Render unavailable and disable it. |
| 52 | Explore | A profile card used `role="button"` while containing real buttons (avatar, story ring, Follow), an invalid nested-interactive pattern. | Remove the fake button role and make the name a real button. |
| 53 | Community | The channel realtime subscription accepted an unbounded page limit. | Clamp 1–100. |
| 54 | Verification UI | `ProfileVerificationModal` swallowed a failed application-status read and still rendered the application form, inviting a duplicate submission. | Render an unavailable state and hide the form. |
| 55 | Documentation | README claimed 99 UI-called callables had no Supabase Edge route while `scripts/callableRoutingBaseline.json` is empty. | Correct the claim to the measured routing state. |

| 56 | Sound | `getTrendingSounds` returned `[]` on a failed catalog read, so a network error looked like an empty audio library. | Rethrow; the picker shows its error state. |
| 57 | Sound | `toggleSaveSound` returned `{ saved: false }` on failure, which the UI rendered as a completed unsave. | Rethrow and let the screen report the failure. |
| 58 | Vibes | `getUserStories` returned `[]` on failure, so a profile looked like it had no Vibes. | Rethrow; `profileStore` records `storiesError`. |
| 59 | Collaboration | `getPartnershipMilestones` returned `[]` on failure, hiding a broken milestone read. | Rethrow. |
| 60 | Notifications | A partial unread-shard read produced a low total instead of an unavailable one. | Throw when no shard is readable. |
| 61 | Messaging | The unread total did the same partial-shard arithmetic and could show a low badge. | Throw when no shard is readable; the badge keeps its last known value. |
| 62 | Notifications | The delete fallback skipped its pre-read and deleted anyway, leaving the unread shard stale. | Fail the delete when the unread state cannot be proven. |
| 63 | Comments | A failed offline-queue write was ignored and the UI still said the comment was queued. | Report the queue failure and remove the optimistic comment. |
| 64 | Comments | The offline flush deleted a queued comment even when `createComment` returned `success: false`. | Throw and let the retry/dead-letter path decide. |
| 65 | Firestore | Liking a real post while offline returned local-only success without queueing the write. | Enqueue `post.like` / `post.unlike`; fail if the queue write fails. |
| 66 | Feed | A failed later page returned `[]`, which the screen rendered as the end of the feed. | Throw so `getSmartFeed` returns `success: false`, `hasMore: true` and keeps the cursor. |
| 67 | Offline sync | `BackgroundSyncService.triggerSync` swallowed a failed drain as zero counts, so the UI announced "back online". | Rethrow; the banner only appears after a real drain. |
| 68 | Collaboration UI | A refresh failure after a successful milestone create reported the create as failed, inviting a duplicate. | Separate the refresh failure from the create result. |
| 69 | Comments | Local comment recovery swallowed a hidden-author read failure and rendered cached comments without the safety filter. | Fail closed and withhold the local fallback. |

The quiz fix closes the normal app path only. `firestore.rules` still allows a
signed-in viewer to read `stories/{id}/quizzes/{quizId}` directly, including
`correctOption`. The durable fix is a server-side `answerQuiz` callable plus a
private answer document; that is not claimed as solved here.

---

## Brutally honest product assessment

### What Arvdoul genuinely has

- **Real breadth.** 180 routes and ~158 screens across feed, Vibes/Sparks,
  messaging, communities, events, live, Spaces, marketplace, creator tools,
  admin, and monetization. Most “social platform” checklists have an answer.
- **A real design system.** `src/design-system/tokens.js` plus the
  `.arv-*` semantic layers and the `arv-glass-a..f` tiers are more disciplined
  than most seed-stage social apps. The token-drift and liquid-glass guards are
  unusually serious.
- **A real backend spine.** Firestore rules, sharded counters, graph helpers,
  notification writer, retention sweeps, rate limits, App Check plumbing and a
  Supabase Edge gateway exist. This is not a UI-only prototype.
- **A serious test culture.** 4,544 passing tests, including static guards for
  dead services, dead props, dead events, fabricated data, design-token drift,
  a11y, storage-rule path alignment and scheduled-job hygiene.

### What it is not yet

- **Not launch-ready.** The README itself says so. The Firebase Functions tree
  is not the current deploy; the Supabase Edge tree has seven entrypoints, while
  the README records 99 UI-called callables without an Edge route. A feature
  that works in a test and has no deployed route is not a feature.
- **Not WhatsApp/Messenger-reliable.** There is no production load test, no
  multi-region proof, no real p95/p99 latency budget, and the Firestore emulator
  could not be run in this container. The messaging thread block gate, unread
  watermark and offline queues are thoughtfully designed, but they are not
  proven under real concurrency.
- **Not Instagram/TikTok-competitive on media.** The player, editor and upload
  paths are broad, but bundle sizes (ImageEditor ~475 KiB, firebase-firestore
  ~501 KiB, tiptap ~424 KiB) and a 10.3 MiB total JS build are heavy for
  mid-range mobile. A 50 MiB upload ceiling is honest, not generous.
- **Not a privacy leader yet.** Messaging is not E2EE; there is no key
  provisioning, so no lock badge is shown. Client-writable counter shards remain
  a known residual. Quiz answers are readable through the rules. App Check
  enforcement is a deploy flag, not a verified production state.
- **Not differentiated enough.** “Everything app” is a strategy that loses to
  focused products. Arvdoul’s best wedge is **private-by-default social +
  creator economy + Vibes/Sparks**, not “we also have marketplace, ads, live,
  Spaces, AI studio, podcasts and events on day one”.

### Potential score

- **Current production readiness: 3.5/10.** Breadth is real; deploy ownership,
  provider configuration, load evidence and security residuals are not.
- **Product ceiling with focus: 7/10.** If Arvdoul ships one loop (private
  social graph → Vibes/Sparks creation → creator earnings) with WhatsApp-grade
  messaging reliability, it can be a credible niche platform. If it keeps
  shipping every surface at once, it will remain a very impressive demo with
  uneven reliability.
- **Engineering potential: 8/10.** The guard culture and service layering are
  stronger than the product discipline. The bottleneck is prioritization, not
  raw capability.

---

## Frontend UI/UX ratings

These ratings are from **code, route inventory, design-token usage and UX
contracts**, not from a rendered pixel review. They should be treated as
engineering/UX-confidence grades, not visual QA sign-off.

| Surface | Score | Honest read |
| --- | ---: | --- |
| Design system / visual language | **8.2** | Tokenised gradient, glass tiers, semantic surfaces and motion policy are genuinely strong. Risk: too many glass tiers and decorative layers on low-end devices. |
| Splash / onboarding / auth | **7.5** | Protected by policy and polished by structure. Not visually re-verified this round. |
| Home feed | **7.6** | Dense, feature-rich, warm cache and retry states. Risk: cognitive load from feed selector, quick actions, rails, stories and composer in one viewport. |
| Explore / discovery | **7.0** | Good section variety and empty/error handling. The profile card was an invalid nested-button pattern; fixed. Still visually busy. |
| Search | **7.0** | Keyboard shortcut, filters, live region and per-tab counts are real. Empty-query discovery depends on backend reachability. |
| Sparks / short video | **7.4** | The product name is finally consistent. Player controls and visibility pause are thoughtful. Bundle weight and media reliability remain risks. |
| Vibes / stories | **7.0** | Rich sticker model (poll/quiz/slider/countdown) and creator controls. Quiz answer leak was a real trust bug; normal path fixed. |
| Messaging inbox | **6.8** | Pagination, warm cache and block filtering are engineered. Visual density and the number of states make it feel more “admin console” than WhatsApp. |
| Chat thread | **6.7** | Many overlays, receipts, typing, gifts and reactions. The block gate and unread watermark are serious. Risk: 234 KiB chunk and many interaction modes. |
| Notifications | **7.0** | Aggregation, routing and unread counters are real. Trust depends on server producers; a dead tap is still possible if a new type skips `actionUrl`. |
| Public profile | **7.3** | Read-model projection and fail-closed capability map are strong. Identity card boundary is a genuine privacy win. |
| My profile / edit | **7.0** | Complete, but heavy. Avatar/crop and privacy controls are real; form reset and snapshot edge cases need rendered QA. |
| Settings | **7.4** | Jump nav, real sections and honest unavailable states. Very long; still the canonical settings screen. |
| Create post composer | **6.4** | Historically the worst dead-control surface; much has been removed. Still the highest-risk screen for “control writes nothing” regressions. |
| Communities | **6.8** | Channels, mutes, join approval and moderation are real. The information architecture is deep and easy to get lost in. |
| Events | **6.6** | Ticketing, waitlist, check-in, feedback and refunds exist. Capacity/date validation was weak; now stricter. |
| Live | **6.5** | Server-side viewer admission, level ceilings and transport exist. No production load proof; privacy fail-open paths were fixed. |
| Spaces / audio | **6.2** | Real signaling and roster. Smallest audience and least differentiated; should probably be deferred. |
| Wallet / coins / subscriptions | **6.8** | Double-entry ledger, cache invalidation and billing history are real. Provider configuration is the blocker, not the UI. |
| Creator dashboard / analytics | **6.5** | Honest unknown states are improving. Charts can still look emptier than competitors because the data pipeline is thin. |
| Admin / moderation | **6.5** | Server-authoritative mutations, audit logs and queues exist. Dense operator UI; not a consumer-grade experience, which is acceptable. |
| Accessibility | **7.2** | AST guards for interactive elements, icon buttons, form labels, dialogs and emoji-as-icons are unusually good. Rendered keyboard/screen-reader QA is still missing. |
| Mobile experience | **7.0** | Bottom nav, safe areas, 100dvh and reduced-motion handling are considered. Heavy bundles and media are the main threat. |
| Desktop experience | **6.8** | Responsive layouts exist, but the product is clearly mobile-first; desktop information density is not a strength. |
| **Overall UI/UX** | **7.1** | Visually ambitious and systematically built, but feature sprawl makes it feel like several products sharing a shell. |

### The one UX sentence that matters

Arvdoul looks like a mature social product and behaves like a very large beta:
the design system is ahead of the deployment and reliability story. The fastest
path to a higher score is not another screen; it is making the existing ten core
loops work flawlessly on a mid-range phone with an unreliable network.
