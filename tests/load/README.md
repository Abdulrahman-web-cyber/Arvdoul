# Load tests

`k6-health.js` is the only load test in this directory. It exercises the two
endpoints that monitoring hits continuously:

- `GET /healthCheck` — ramping 0 → 20 VUs, p95 < 800 ms, p99 < 2 s, failure
  rate < 1 %.
- `GET /systemMetrics` — one VU, only when `METRICS_TOKEN` is set.

```bash
BASE_URL=https://<region>-<project>.cloudfunctions.net \
METRICS_TOKEN=<token> \
k6 run tests/load/k6-health.js
```

or from the Actions tab: **Load Test** (`workflow_dispatch`).

## What this does not cover

Feed reads, posting, messaging and payments need a signed-in user. Load testing
those means minting real ID tokens for a test tenant, which is a separate
security decision (test credentials in CI). Until that exists, this script does
not claim to measure them.

The previous `feed-load.js` (an empty default export) and the two
`*-benchmark.js` simulators (`setTimeout`-based fake network I/O) were removed:
they printed percentile tables that described the event loop, not the platform.
