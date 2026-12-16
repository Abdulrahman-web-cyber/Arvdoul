// tests/load/k6-health.js — real HTTP load test for the platform endpoints.
//
// Replaces three "load tests" that measured nothing: `feed-load.js` was an
// empty `export default function () {}`, and the two "benchmark" scripts
// simulated network I/O with `setTimeout(Math.random() * 3)`, so the latency
// percentiles they printed described the event loop, not Arvdoul.
//
// What this measures: the liveness probe (`healthCheck`) and, when a token is
// supplied, the Prometheus scrape endpoint (`systemMetrics`) under concurrent
// load — the two endpoints that a monitor, an uptime service and a dashboard
// hit continuously. It does NOT measure feed reads: those need a signed-in
// user's ID token, which this script deliberately does not fabricate.
//
// Run:
//   BASE_URL=https://<region>-<project>.cloudfunctions.net \
//   METRICS_TOKEN=... \
//   k6 run tests/load/k6-health.js
//
// Thresholds are the pass/fail contract; a run that breaches them exits 1.

import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
if (!BASE_URL) {
  throw new Error('BASE_URL is required, e.g. BASE_URL=https://us-central1-prod.cloudfunctions.net');
}
const METRICS_TOKEN = __ENV.METRICS_TOKEN || '';

// A degraded probe answers 503 by design; that is a successful measurement, not
// a failed request.
http.setResponseCallback(http.expectedStatuses(200, 503));

const healthOk = new Rate('health_probe_answered');

export const options = {
  scenarios: {
    health: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: 10 },
        { duration: '1m', target: 20 },
        { duration: '30s', target: 0 },
      ],
      exec: 'health',
    },
    ...(METRICS_TOKEN
      ? {
          metrics: {
            executor: 'constant-vus',
            vus: 1,
            duration: '1m',
            startTime: '10s',
            exec: 'metrics',
          },
        }
      : {}),
  },
  thresholds: {
    'http_req_duration{scenario:health}': ['p(95)<800', 'p(99)<2000'],
    'http_req_failed{scenario:health}': ['rate<0.01'],
    health_probe_answered: ['rate>0.99'],
    ...(METRICS_TOKEN ? { 'http_req_failed{scenario:metrics}': ['rate<0.01'] } : {}),
  },
};

export function health() {
  const res = http.get(`${BASE_URL}/healthCheck`, { tags: { endpoint: 'health' } });
  const ok = check(res, {
    'health probe answers': (r) => r.status === 200 || r.status === 503,
    'health body reports a status': (r) => {
      try {
        return ['ok', 'degraded'].includes(JSON.parse(r.body).status);
      } catch {
        return false;
      }
    },
  });
  healthOk.add(ok);
}

export function metrics() {
  const res = http.get(`${BASE_URL}/systemMetrics`, {
    headers: { Authorization: `Bearer ${METRICS_TOKEN}` },
    tags: { endpoint: 'metrics' },
  });
  check(res, {
    'metrics scrape succeeds': (r) => r.status === 200,
    'metrics body is prometheus text': (r) => typeof r.body === 'string' && r.body.includes('arvdoul_up'),
  });
}
