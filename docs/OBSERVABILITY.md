# 📡 Arvdoul Observability

Arvdoul ships a real, runnable observability stack — not stubs.

## Components

| Piece | Where | Status |
|---|---|---|
| Metrics collector | `src/services/metricsService.js` | ✅ counters, gauges, histograms, percentiles, Prometheus text export, CRLF-injection-safe names |
| RUM (Core Web Vitals) | `src/services/rumService.js` | ✅ LCP, CLS, INP, TTFB, long tasks, route timings, `attachToMetrics()` |
| Dev scrape endpoint | Vite plugin in `vite.config.js` | ✅ `GET /metrics` on the dev server |
| Prometheus + alerts | `ops/prometheus/` | ✅ scrape config + SLO/error/cost alert rules |
| Grafana dashboard | `ops/grafana/` | ✅ provisioned "Arvdoul Overview" dashboard |
| Local stack | `ops/docker-compose.observability.yml` | ✅ one-command local observability |

## Local run (dev/dogfood)

```bash
# terminal 1 - the app (serves /metrics)
npm run dev

# terminal 2 - the stack
docker compose -f ops/docker-compose.observability.yml up -d

# verify
curl -s localhost:3000/metrics | head            # app metrics
open http://localhost:9090                       # Prometheus
open http://localhost:3001                       # Grafana (admin/admin - change it)
```

Grafana auto-provisions the datasource and the **Arvdoul Overview**
dashboard (latency percentiles, error rate, RUM vitals, GCP cost, long tasks).

## Metrics available

- `arvdoul_<counter>` — API counts, error counts, event totals
- `arvdoul_<gauge>` — active users, memory, RUM vitals (`rum_lcp`, `rum_cls`, `rum_inp`, `rum_ttfb`, `rum_long_tasks`)
- `arvdoul_<histogram>_percentiles{quantile="0.50|0.90|0.95|0.99"}` — latency percentiles
- `arvdoul_gcp_daily_accumulated_cost_dollars` — daily Firestore/CDN cost (alert at $120, cap $150)

## Alerting rules (`ops/prometheus/alerts.yml`)

- **ArvdoulErrorRateHigh** — per-API error rate > 1% for 5m (critical)
- **ArvdoulLatencySLOBreach** — p95 > 1.5s for 10m (warning)
- **ArvdoulRumLcpPoor / ArvdoulRumClsHigh** — Core Web Vitals degradation (warning)
- **ArvdoulBillingCapApproaching** — daily GCP spend > $120 (critical)

## Server-side endpoints

`functions/observability.js` (merged into `index.js`) owns both:

| Endpoint | Auth | Answer |
|---|---|---|
| `GET /healthCheck` (`healthCheck`) | none | `{ status: 'ok' \| 'degraded', checks: { firestore: 'ok' \| 'error' }, version, uptimeSeconds }`. `200` when healthy, `503` when the datastore round-trip fails. |
| `GET /systemMetrics` (`systemMetrics`) | `Authorization: Bearer $METRICS_TOKEN` | Prometheus text: `arvdoul_up`, `arvdoul_snapshot_age_seconds`, `arvdoul_snapshot_degraded`, plus the queue depths from the last snapshot. `503` when `METRICS_TOKEN` is unset (a scrape endpoint without a token is an open port), `401` on a wrong token. |

`systemHealthSnapshot` (pubsub, every 5 minutes) writes
`system_metrics/current` with `push_queue.pending`, `push_queue.deadLetter`,
`reports.pending`, `callables.errors` and `degraded`. The scrape endpoint reads
that one document, so a scrape costs one read instead of a collection scan.

### Deploying with the token

```bash
# one-time, per project (never commit the value)
firebase functions:secrets:set METRICS_TOKEN
firebase deploy --only functions
```

Without the secret the endpoint answers `503` by design; `healthCheck` and every
other function are unaffected. `system_metrics/*` is `allow read, write: if
false` in `firestore.rules`, so the snapshot is server-only.

## Alert delivery

Prometheus routes to the Alertmanager in
`ops/docker-compose.observability.yml`; `ops/alertmanager/alertmanager.yml`
sends `critical` alerts on a 1 h repeat and everything else on a 4 h repeat to
`ALERT_WEBHOOK_URL` (Slack-compatible relay, PagerDuty Events, or an internal
bridge). With no webhook configured the process stays healthy and alerts remain
visible at `http://localhost:9093`, but nothing is paged — set the variable in
production. `alertMetricSourceGuard.test.js` pins every alert expression to a
metric something actually emits, and `alertDeliveryGuard.test.js` pins the
routing.

## Production

Client-side metrics are best-effort telemetry; the source of truth in
production is the Cloud Functions layer. To finish the production wiring:

1. `firebase functions:secrets:set METRICS_TOKEN` and deploy.
2. Uncomment the `arvdoul-functions` job in `ops/prometheus/prometheus.yml` and
   put the token in `/etc/prometheus/metrics_token`.
3. Set `ALERT_WEBHOOK_URL` for the Alertmanager.
4. Push client metrics to a **Prometheus pushgateway** or **OTLP collector** if
   you want the browser histograms in the same store (the client service
   exposes Prometheus text only; nothing ships it off-device today).

## Correlation IDs

`src/utils/Logger.js` emits structured JSON with `correlationId`; pass the
same id through client → Cloud Function → Firestore writes to trace a
request end-to-end. Server-side telemetry is Cloud Logging + Cloud Monitoring.
