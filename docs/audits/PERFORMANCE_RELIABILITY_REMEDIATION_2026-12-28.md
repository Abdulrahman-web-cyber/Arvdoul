# Performance and Reliability Remediation — 2026-12-28

This is the evidence ledger for the critical-performance programme. It records what was
observed, what was changed, what the tests prove, and what remains unverified. It does not
claim a production latency improvement: no deployed device trace was available in this
workspace.

## Scope and evidence limits

The reported symptoms were:

- repeated slow `users/{uid}` reads during boot;
- duplicate/overlapping profile work around `AuthContext`;
- edge RPC timeouts (`personalizeFeed`, `votePostPoll`);
- inbox reads taking 30–127 s;
- Vibes loads taking 24–100 s;
- multiple simultaneous Vibes loads;
- a boot milestone showing a 2.5 s profile timeout with a 191 s elapsed value.

The repository does not contain a production trace export, device profile, Firebase
project credentials, or a deployed Supabase gateway. The findings below are therefore
code-path findings plus unit/source guards. A real device run must still confirm the
end-to-end improvement.

## Findings and fixes

| ID | Finding | Root cause | Fix | Guard |
| --- | --- | --- | --- | --- |
| P01 | Boot durations mixed wall-clock and monotonic clocks | `getDevLoadSnapshot` computed active elapsed with `Date.now()`, while spans were started with `performance.now()` relative time; a clock change could make an active span appear to run for minutes | `devLoadDiagnostics` now keeps `startedAtPerf` and computes active elapsed on the monotonic clock; `nowMs` remains the boot-relative display value | `startupAndDataLoadingReliability.test.js` |
| P02 | A profile attach span could remain active for the session | The 2.5 s fallback closed the milestone but not the `Attach realtime profile snapshot` span; a cache snapshot could also be delivered before the span finished | `finishProfileSubSpan` is held in the setup scope and closed by the fallback, first snapshot, listener error, setup error and effect teardown | same |
| P03 | Duplicate profile listeners during boot | `profileSubscriptionUidRef` is set only after `onSnapshot` returns, so concurrent auth callbacks could both pass the uid guard while the first setup was awaiting Firestore | Added `profileSetupInFlightRef`; the guard reuses an in-flight setup, and every success/failure/teardown path clears it | same |
| P04 | `serverProfileSnapshotReceived` could precede `realtimeProfileAttached` | The attach milestone was marked after `onSnapshot`, but a cache snapshot can arrive synchronously | Mark `realtimeProfileAttached` immediately before registering the listener | same |
| P05 | A 2.5 s timeout looked like 191 s in the boot timeline | `elapsedMs` is the absolute boot offset, but the UI renders it as a delta (`+…`) | Milestones now carry `deltaMs` since the previous milestone; `DevLoadInspector` renders that value | same |
| P06 | Coalesced edge spans started at the wrong time | A coalesced read only had the original promise, not its start timestamp | `_inflightReadRpcStarts` records the original start; coalesced spans inherit `startedAtPerf` | same |
| P07 | Sign-out left stale active spans/milestones | `clearDevLoadDiagnostics` cleared recent spans but not active spans, milestones, the tick loop, or the session epoch | It now clears all of them, stops the tick loop and increments `diagnosticsEpoch`; late finishes from the old session cannot mutate the new session | same |
| P08 | `personalizeFeed` retried an unsupported path | The client fallback list included `/rpc/personalizedFeed`, which older deployments never mapped; the second 404 masked the real contract error | Removed the unsupported fallback and kept only the legacy `/rpc/getPersonalizedVibes` alias the gateway has mapped since the migration | `growthFoundation.test.js` + startup contract test |
| P09 | A timed-out Sparks request kept running | `useSparksFeed` raced a 10 s timeout but did not abort the service read; the service's load span stayed active after the UI had failed | The hook owns an `AbortController`, passes `signal`, aborts on timeout/unmount; `trackLoadSpan` closes the span on abort | `startupAndDataLoadingReliability.test.js` |
| P10 | Vibes first paint waited for all discovery legs | `getStoriesFeed` awaited the callable, peer-audience and public discovery legs; the callable/peer budget was 6 s and the public leg was unbounded | First-page optional budget is 1.8 s; the public leg now has the same bounded first-paint treatment and a late-result refresh event; screens abort their request on unmount | `vibesNationwideVisibility.test.js`, `startupAndDataLoadingReliability.test.js` |
| P11 | Inbox last-message hydration ran in serial chunks | `_fetchLastMessages` looped `await getDocs` for each 10-conversation chunk (up to ten sequential round trips for a 100-row inbox) | Chunks are hydrated by four bounded workers; per-request Firestore limit stays 10 and the per-document fallback is preserved | `auditFixesRegression.test.js` |
| P12 | Inbox safety-graph read was unbounded | `_getBlockedPairs` awaited the full blocked-pair scan before rendering anything; a slow graph could hold the inbox for minutes | The authoritative graph read is bounded at 6 s; on timeout the warm both-direction snapshot is used, and without it the inbox fails closed | `startupAndDataLoadingReliability.test.js` |
| P13 | `votePostPoll` waited for notification and XP after the vote committed | The handler awaited notification delivery and XP after the Firestore commit, so the client could hit the 13 s gateway deadline for a vote that had already succeeded | Secondary effects run through `EdgeRuntime.waitUntil` when available; otherwise they are awaited, preserving local runtimes | startup contract test |

## What is not claimed

- **No measured end-to-end latency reduction is claimed.** The changes remove known
  unbounded/serial paths, but the 127 s inbox and 100 s Vibes reports need a deployed trace
  to confirm the remaining network/provider cost.
- **The edge route is still deployment-dependent.** `personalizeFeed` now only retries a
  route the checked-in gateway maps. If the deployed `social-gateway` is older than the
  client bundle, deploy the gateway before judging the feed route; that is an ops step, not
  a code fix.
- **The profile read still has a 12 s mandatory-read bound** (`getUserProfile`). It is
  intentional for cross-region mobile reads, but a device trace should decide whether the
  warm cache is actually reaching the profile surface before the network read.
- **Firestore queries are not cancellable.** `trackLoadSpan` closes the UI span on abort and
  stops downstream work, but the underlying Firestore request may continue to completion.
  Eliminating that requires a transport-level abort or a smaller query.
- **No browser/device benchmark was run.** This workspace has no Firebase/Supabase
  credentials and no deployed app URL.

## Verification

Run from the repository root:

```bash
npm run lint
npm test
npm run check:edge
```

The measured full-suite count is recorded by `npm run test:record` in
`docs/verification/latest-run.json`; this document does not duplicate the count.

## Follow-up findings (second pass, 2026-12-28)

The first pass closed the obvious profile-span paths, but a device trace still had two
different failure modes that the source guards did not catch. This pass fixes the
remaining lifecycle holes and adds provenance to the trace itself.

| ID | Finding | Root cause | Fix | Guard |
| --- | --- | --- | --- | --- |
| P14 | A warm profile could leave the `Attach realtime profile snapshot` span open for the rest of the session (the observed 240 s row) | `resolveWithAuthFallback` returned early when `initialProfileLoaded.current` was already true, so the timeout closed the milestone but not its child span. The separate `generation` early return had the same hole. | Every fallback exit now calls `closeProfileSubSpan` (superseded, warm-resolved, normal timeout, listener error, setup error, teardown). The timeout reason distinguishes "warm identity resolved before listener attach" from a real network timeout. | `startupAndDataLoadingReliability.test.js` checks the warm early return path and the close calls. |
| P15 | Several timeout races left their timer alive after the work won | Bare `Promise.race([work, new Promise(setTimeout)])` in auth/profile, bootstrap, Firestore, search, Storage, Splash, SetupProfile and ad sync. The timer retained its closure until the deadline and could fire after the component or session was gone. | Use the shared `raceWithTimeout` helper, which always clears the timer in `finally`; keep the explicit adaptive/fixed budget at each call site. | The startup suite now checks every migrated module and the helper's `clearTimeout` contract; `adaptiveTimeoutPolicy` and `profileHardeningSession17` keep the budget assertions. |
| P16 | Warm boots still awaited Firestore/IndexedDB initialization before returning from the auth callback | The profile listener setup was `await`ed even when the warm profile had already painted the shell. | Warm boots start the listener setup in the background and log a failure; cold boots still await it. The in-flight/generation guards keep one listener per account. | `startupAndDataLoadingReliability.test.js` pins the `void profileSetup.catch(...)` branch. |
| P17 | Aborting a Sparks load closed the UI span but the service kept reading and formatting the whole page | `activeAbortControllers` existed but the feed never checked the controller signal; the abort listener was also re-added without `once`, and the map entry was never removed. | The feed checks `assertActive()` after cursor resolution, graph resolution and page construction; the inner catch rethrows `AbortError`; the caller signal is bound `{ once: true }`; the controller is deleted in `finally` when it is still the active one. | `startupAndDataLoadingReliability.test.js` pins the checks, the rethrow, the `once` handler and the map cleanup. |
| P18 | A copied trace could not be compared with a trace captured after a fix, and stages were invisible | The snapshot had no schema version and spans had no causal phase marks. | `DIAGNOSTICS_SCHEMA_VERSION = 4`, exported and stamped on every snapshot; copied traces include the schema version and session epoch; spans carry optional `markStage` marks (Firestore init, listener registration, first snapshot) with per-stage deltas. | `startupAndDataLoadingReliability.test.js` checks the version, the stage API and the copied payload fields. |

### Honest limits after the second pass

- **No production trace is in this workspace.** The 240 s row is explained by the warm
  early return and the timer/lifecycle holes above; a deployed trace must still confirm
  the row disappears in the real device profile.
- **Firestore requests are still not transport-cancellable.** The service stops
  downstream formatting and rejects the operation, but the in-flight Firestore read may
  finish on the wire. Treat this as reduced work, not a bandwidth guarantee.
- **The 12 s mandatory profile read remains intentional.** This pass did not replace it
  with an unbounded wait; the warm path is the first paint.

## Third pass: cross-surface hot paths (2026-12-28)

The first two passes concentrated on the boot profile span. A second code review of the
same trace plus the messaging, ads and Vibes paths found several independent request,
billing and data-integrity defects. These are code findings; no production trace or
deployed credential exists in this workspace.

| ID | Finding | Root cause | Fix | Guard |
| --- | --- | --- | --- | --- |
| P19 | Every route change tore down and rebuilt the Firebase auth and profile listeners | The auth effect listed `navigate` as a dependency; React Router 7 gives `navigate` a new identity on navigation | `navigateRef` keeps the latest navigate function; the listener effect depends only on `authService` and the store clearer | `platformHotPathRemediation.test.js` |
| P20 | A superseded profile listener could still write milestones and clear retry state | The `onSnapshot` callback checked only its local generation after doing work, and the pre-registration check did not require a mounted provider | The pre-registration and callback guards both check mount + generation; teardown increments the generation and clears retry timers | same |
| P21 | A late token/listener callback could replace a boot milestone with a 100 s+ timestamp | `markAppMilestone` replaced an existing row | Milestones are first-write-wins; later callbacks cannot move the boot row | same |
| P22 | Profile reads paid for an unrelated auth-persistence wait, and a snapshot profile was re-fetched | `userService.initialize` awaited `getAuthInstance()` with no bound; the realtime profile was not primed into the profile cache | Auth initialization is bounded at 1.5 s and the snapshot is primed into the cache; the mandatory profile read has a fixed 12 s bound and the store races it at 15 s | same |
| P23 | The Vibes peer-audience warmer triggered its own request loop | The full scan invalidated the page and dispatched `vibes_updated`; every mounted surface reloaded, invalidated, and scheduled the warmer again | The warmer now only warms its own cache and never dispatches a refresh event; screens reload cached pages on external events | same |
| P24 | Forced Vibes loads defeated coalescing, and the callable ran twice per page | `_inflightRequests` was registered only under `cacheFirst`, and the personalized callable was invoked separately by the peer leg | Every load registers its in-flight promise; one account/page callable promise is shared by both legs, with one cooldown | same |
| P25 | A cached Vibes cursor lost its Firestore id and restarted at page 1 | The cache deep-clones values, stripping a `DocumentSnapshot`'s prototype/id getter | The public page caches `{ id }`; readers resolve the document snapshot by id and return `cursorExpired` when it is gone | same |
| P26 | An aborted Vibes request could still write the page cache | The service never checked the caller's `AbortSignal` before caching | `ensureNotAborted()` runs at entry and before the cache write; the screen rejects aborted work | same |
| P27 | Conversations 61-100 lost unread badges and inbox reads fetched twice the page | `_fetchUnreadCounts` sliced ids to 60; the inbox query read `pageSize * 2` documents | Hydration covers the real 100-row page; inbox queries read `pageSize + 1` for `hasMore` | same |
| P28 | Every paid ad click also recorded a conversion | `recordAdClick` called both `recordAdDeliveryEvent('click')` and `trackAdConversion('click')` | A click records exactly one delivery event; conversion is a separate advertiser action | `adDecisionEngine.test.js` behaviour test |
| P29 | Two failures on one Edge RPC opened the circuit for every RPC in that gateway | The circuit key was only the gateway name | The key is `gateway::rpc`, so a broken export/profile call cannot disable messaging or feed calls | `platformHotPathRemediation.test.js` |
| P30 | A captured referral was lost if signup attribution hit a transient failure | Attribution ran only inside profile creation and the retry window returned early | A boot-time retry runs once per restored account with `force: true`; the server remains idempotent | same |
| P31 | Every provider unread-badge refresh did ten single-document reads | `getTotalUnreadCount` issued one `getDoc` per shard | The user's shard subcollection is read with one bounded `getDocs`; a failed read still throws instead of fabricating a low total | same |

| P32 | AI Co-Pilot streaming/TTS/transcription still targeted relative Express URLs on Firebase Hosting | Only `_callOpenAI` had a callable fallback; `/api/ai/stream`, `/api/ai/chat`, `/api/ai/tts` and `/api/ai/transcribe` are not served by static hosting | Co-Pilot falls back to `generateAIContent`; all AI paths honour `VITE_AI_GATEWAY_URL` as a base, and TTS/transcription return honest unavailable instead of consuming `index.html` | `platformHotPathRemediation.test.js` |

| P33 | Late Vibes legs still invalidated their own warm pages | The public/peer/personalized late-result paths called `_invalidateViewerFeedPages`, so the reload event started the slow leg again; a consistently slow leg kept re-arming itself | Late results invalidate only the composed `feed_` page; public/peer caches stay warm and the callable result is merged into the pull cache before the event | `platformHotPathRemediation.test.js` |

| P34 | AI prompt cache could serve one account's answer to the next account | `_callOpenAI` checked `promptCache` before `_ensureOwnerScope`, so a cache hit skipped the account-switch reset | The owner is resolved before the cache lookup; the cache is cleared on every uid change | `platformHotPathRemediation.test.js` |
| P35 | Spark like/save in-flight locks were keyed only by video id | A pending like from account A blocked the same Spark in account B after an account switch | Locks are keyed `${viewerUid}:${videoId}` | `platformHotPathRemediation.test.js` |

| P36 | The production Edge AI route had no daily spend bound | `handleGenerateAIContent` enforced 20 requests/minute but never a daily budget; the Firebase gateway's `AI_DAILY_BUDGET_USD` was unreachable once client callables moved to Supabase | The Edge route adds a per-user `AI_DAILY_REQUEST_CAP` (default 200) 24-hour limiter; the env matrix documents it | `npm run check:edge` (type-check) |

| P37 | The Edge AI callable ignored the `ai.studio` kill switch | The feature flag is default-off and the UI hides AI Studio, but a direct callable reached the provider whenever the key existed | The handler reads `feature_flags/ai.studio` (override wins, registry default off) and fails closed with `failed-precondition` | `platformHotPathRemediation.test.js` |

| P38 | Callable AI responses had zero recorded usage, so the client daily budget never advanced | The callable does not return token metadata; `_recordUsage` stored `totalTokens: 0` and `estimatedCost: 0` for every call | A clearly-labelled length-based estimate is used only when the transport omits usage | `platformHotPathRemediation.test.js` |

| P39 | The audio-library cache ignored the requested page size | A 10-track first read was replayed for a later 50-track request (and vice versa) | Cache key includes `maxTracks` | `platformHotPathRemediation.test.js` |

| P40 | AI usage logs survived sign-out on a shared device | `aiStudioService` writes `arvdoul_ai_usage_logs_{uid}` but the device purge list did not include that prefix | The prefix is in `UID_SCOPED_LOCAL_PREFIXES`, so account switch removes it | `platformHotPathRemediation.test.js` |

| P41 | Recent chat reactions survived sign-out | `arvdoul:chat:recent_reactions:{uid}` is account data but only `recent_emojis` was in the purge list | Both prefixes are purged on account switch | `platformHotPathRemediation.test.js` |

| P42 | Decoded audio blobs stayed in IndexedDB after sign-out | `AudioCard`'s `ArvdoulAudioCache` had no session-clear handler, so a shared device kept the previous account's audio bytes | The cache clears on `arvdoul:session-clear` | `platformHotPathRemediation.test.js` |

### Honest limits after the third pass

- **No production trace or device profile is available.** The self-sustaining Vibes
  loop is proven by the code path; the initial user-visible request storm could still
  involve deployment-specific callable latency.
- **Vibes first paint still waits up to 1.2 s for optional discovery legs.** The budget
  is bounded and late results remain in cache, but it is not an instant first paint.
  A true split-render (core page first, optional legs appended) is a product/API change
  and was not attempted here.
- **The peer-audience full scan is now a cache warmer only.** It can fill the cache for
  the next load, but an already-mounted surface will not repaint from that scan until
  it reloads. That is deliberate: repainting from the warmer caused the loop.
- **The App Check, Supabase and Firebase credentials are not present here.** No deployed
  smoke test, load test or end-to-end device run is claimed.

### Verification

`npm test -- --runInBand` is the full measurement. `npm run lint` and `npm run check:edge`
remain the static gates; this pass did not change edge TypeScript.


## Fourth pass: trace provenance and span lifecycle (2026-12-28)

The January 2 trace also contained active spans with `startedAtPerf: 0` and
identical multi-minute elapsed values. That is not a measurement of those
operations; it is a broken monotonic origin inherited by coalesced work. The
same pass found that an aborted span was reported as a successful `coalesced`
operation and that a leaked span could remain active indefinitely.

| ID | Finding | Root cause | Fix | Guard |
| --- | --- | --- | --- | --- |
| P43 | Active spans could all report the same 3+ minute duration | `startLoadSpan` accepted a caller `startedAtPerf` of `0`/negative/future, and accepted a caller `startedAtRel` that did not match the monotonic origin | `resolveSpanStart` rejects unusable origins, derives `startedAtRel` from `performance.now()` and `BOOT_T0`, and is exported for unit testing | `devLoadDiagnosticsSpanOrigin.test.js` |
| P44 | An aborted operation was reported as a successful coalesced request | The abort catch set `cacheStatus: 'coalesced'` and left status to the duration classifier | Aborted work keeps its real cache status, reports `status: 'cancelled'` and reason `Cancelled by caller`; the inspector renders CANCELLED | same |
| P45 | A leaked promise could remain in `activeSpans` forever | There was no upper bound on active span age | At snapshot time, a span older than 120 s is removed from active state and emitted as `status: 'stale'` with an explicit "never called finish" hint; this is evidence of a leak, not a successful completion | same |
| P46 | `reactMount` was measured before React rendered anything | The entry file marked `reactMount` immediately before `root.render()`, which only requests a render; the trace therefore reported a request time as a commit time | The entry marks `reactRootRenderRequested` before `root.render()`; `AppBootstrap` marks `reactMount` from its first post-commit effect, and `markAppMilestone` keeps the first write | `devLoadDiagnosticsSpanOrigin.test.js` |

### Android/native evidence gap

There is **no Android project or APK in this checkout**. Verified by searching for
`AndroidManifest.xml`, `capacitor.config.*`, `build.gradle*`, Java/Kotlin sources,
`*.apk` and `*.aab`; `package.json` declares no Capacitor or Cordova dependency.
Runtime code checks `window.Capacitor` (AdMob/AdSense eligibility), but that is a
defensive browser check, not an installed native wrapper. Therefore this workspace
cannot measure native process start, Activity first draw, splash hand-off, WebView
creation, APK size or native memory, and no Android change is claimed. The prior
premium UX audit already records native Capacitor profiling as unverified. Providing
the actual Android project/APK (or authorising a packaging decision) is an external
blocker for that part of the programme.

### Contract-route observation

The trace's `/rpc/searchGlobalUsers`, `/rpc/getReferralCode` and
`/rpc/getReferralSummary` failures do **not** reproduce against the checked-in
contract: `social-gateway/index.ts` dispatches all three and
`supabaseGatewayDispatchCoverage.test.js` covers gateway dispatch. A deployed
gateway older than the client bundle would produce exactly the observed 404s.
Deploy the matching gateway and capture a new trace before treating these as code
defects; do not add a second route or a silent fallback to hide the mismatch.

## Fifth pass: delivery cache, profile init and abort truth (2026-12-28)

This pass audited the code path between the browser cache and the app shell, plus the
remaining startup/read cancellation gaps. The first item is the highest-impact delivery
defect: production was serving the entire hashed bundle as `no-cache` because of header
ordering, not because of the asset rules.

| ID | Finding | Root cause | Fix | Guard |
| --- | --- | --- | --- | --- |
| P47 | The production hosting config made every hashed asset revalidate on every launch | Firebase Hosting applies all matching header rules in file order and the **last** match wins. The catch-all `**` rule was last and carried `Cache-Control: no-cache`, silently overriding the earlier `/assets/**` immutable rule. | The catch-all security/header rule is now first; `/assets/**` (and the other specific rules) follow and override only `Cache-Control`. A non-hashed `/assets/default-profile.png` gets a 24 h override instead of a one-year immutable cache. | `hostingCacheOrderGuard.test.js` resolves the last matching `Cache-Control` for an asset, the service worker, the manifest and an SPA route. |
| P48 | A replaced unhashed public asset could stay in the service-worker cache forever | The build stamp hashed only the asset **filenames**, so replacing `/assets/default-profile.png` in place did not change `CACHE_NAME`; a service-worker-only change also left the namespace unchanged. | The stamp hashes the document, every emitted asset's bytes, `manifest.json` and the service-worker source. | `npm run build` + `hostingCacheOrderGuard.test.js`; the stamp is visible in `dist/sw.js`. |
| P49 | An installed PWA could wait for the full network timeout before showing its shell | Navigation used an unbounded `fetch(request)` and only fell back on rejection, not on a hanging connection. | Navigation is still network-first, but a 1.2 s race hands the cached `index.html` to the user; the network response refreshes the cache for the next launch, and a missing cache/network returns an explicit 503 instead of `undefined`. | `pwaNavigationFallbackGuard.test.js`. |
| P50 | The profile listener waited for Auth IndexedDB persistence before Firestore | `userService.initialize()` awaited `getAuthInstance()` (up to the 1.5 s persistence budget) before attaching the profile `onSnapshot`, even though the listener only needs Firestore. | The listener path uses `ensureFirestoreReady()`; service methods still initialize Auth through `initialize()` and only the auth-dependent method pays that cost. | `userServiceFirestoreInit.test.js`. |
| P51 | The Home feed ignored its abort signal | `HomeScreen` passed `signal` into `getSmartFeed`, but the service never read it; a torn-down or re-selected feed continued the read and could fall back to a stale page. | `getSmartFeed`, the latest branch and `_generateFeed` read the signal; the service checks it before work, after initialization and at the latest-feed boundary; `AbortError` is rethrown instead of becoming a fallback page. | `startupAndDataLoadingReliability.test.js` + `devLoadDiagnosticsLifecycle.test.js`. |
| P52 | A contract 404 could not be distinguished from a missing local route in a trace | `supabaseEdgeClient` built a generic `functions/not-found` error and discarded the exact deployed endpoint. | Errors now carry `endpoint`, `gatewayFunction` and `contractMismatch`; this is diagnostic metadata, not a fallback. | `startupAndDataLoadingReliability.test.js` source contract; route coverage remains `supabaseGatewayDispatchCoverage.test.js`. |
| P53 | The span lifecycle was only tested through source strings | `IS_DEV` is false under Jest, so the real tracker was never exercised; the cancellation/stale fixes had no executable regression test. | A test-only opt-in loads the real diagnostics module and exercises active/done, cancelled (not a network miss, not slow) and cache-hit/coalesced outcomes. | `devLoadDiagnosticsLifecycle.test.js` (hard-failing `guards` job). |

### Preview deployment evidence

The PR preview deployment (`arvdoul-8057b--pr103-perf-delivery-cache-vqhkro2s.web.app`)
was checked with real HTTP responses on 2026-12-28:

- `/assets/index-DHimjhXv.js` and `/assets/index-lRFqyWni.css` return
  `Cache-Control: public, max-age=31536000, immutable` and the correct JavaScript/CSS
  content type.
- `/assets/default-profile.png` returns `public, max-age=86400`.
- `/sw.js` returns `no-cache, max-age=0`; `/manifest.json` returns `max-age=3600`;
  `/` and `/profile/someone` return `no-cache`.
- `/icons/icon-192.png` and `/icons/icon-512.png` return `200 image/png`.
- The deployed service worker contains `CACHE_NAME = 'arvdoul-v8-717ef56e'` and
  `NAVIGATION_NETWORK_TIMEOUT_MS = 1200`.

A missing hashed asset (`/assets/does-not-exist-abc123.js`) still receives the SPA
`index.html` with `200 text/html` and the asset immutable cache header. That is Firebase
Hosting's rewrite behaviour, not the header-order bug; it is recorded as a residual
stale-chunk risk rather than claimed as fixed.

### What this pass does not claim

- The hosting header fix is verified against the preview, but it is not a measured
  production-device latency number.
  latency number. Repeat visits should avoid re-downloading the ~10.4 MiB JS bundle, but
  that must be confirmed against a deployed Hosting response (`Cache-Control` on a real
  `/assets/*.js`).
- The service worker still cannot make a Firestore query abort at the transport layer;
  P51 stops downstream work and reports the cancellation, as documented above.
- The profile listener no longer waits for Auth persistence, but the profile snapshot
  itself still has the 2.5 s fallback and the 12 s mandatory-read bound. A cold account
  with no warm cache still pays a network round trip.
- The `/rpc/searchGlobalUsers`, `/rpc/getReferralCode` and `/rpc/getReferralSummary` 404s
  remain deployment-dependent. P52 makes the deployed endpoint visible in the error; it
  does not make an old gateway new.
