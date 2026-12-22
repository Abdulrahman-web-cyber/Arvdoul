/**
 * Real load test for the two operational HTTP endpoints.
 *
 * Run: BASE_URL=https://<region>-<project>.cloudfunctions.net k6 run tests/load/k6-health.js
 *      BASE_URL=... METRICS_TOKEN=... k6 run tests/load/k6-health.js
 *
 * It measures only unauthenticated health and (optionally) the token-gated
 * scrape. It does not measure signed-in user journeys, Firestore read latency
 * from the client, or media delivery; do not cite it for those.
 */
import http from 'k6/http';
import { check } from 'k6';

export const options = {
  scenarios: {
    health: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 10),
      duration: __ENV.DURATION || '1m',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
  },
};

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/+$/, '');

export default function () {
  if (!BASE_URL) throw new Error('BASE_URL is required');
  const health = http.get(`${BASE_URL}/healthCheck`);
  check(health, {
    'healthCheck answers 200': (res) => res.status === 200,
    'healthCheck reports ok': (res) => {
      try { return JSON.parse(res.body).status === 'ok'; } catch { return false; }
    },
  });

  if (__ENV.METRICS_TOKEN) {
    const metrics = http.get(`${BASE_URL}/systemMetrics`, {
      headers: { Authorization: `Bearer ${__ENV.METRICS_TOKEN}` },
    });
    check(metrics, { 'systemMetrics answers 200': (res) => res.status === 200 });
  }
}
