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
