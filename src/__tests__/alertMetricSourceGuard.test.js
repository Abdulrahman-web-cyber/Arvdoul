import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const RETIRED = ['arvdoul_error_count', 'arvdoul_api_latency_ms', 'arvdoul_rum_lcp', 'arvdoul_rum_cls', 'arvdoul_gcp_daily_accumulated_cost_dollars'];

describe('every alert names a metric something emits', () => {
  const rules = read('ops/prometheus/alerts.yml')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  const observability = read('functions/observability.js');

  test('each referenced arvdoul_* series is emitted by observability.js', () => {
    const referenced = [...new Set(rules.match(/arvdoul_[a-z_]+/g) || [])];
    expect(referenced.length).toBeGreaterThan(0);
    for (const metric of referenced) {
      expect(observability).toContain(metric);
    }
  });

  test('retired series cannot come back', () => {
    for (const metric of RETIRED) {
      expect(rules).not.toContain(metric);
    }
  });

  test('the scrape endpoint is token-gated and fails closed without a token', () => {
    expect(observability).toMatch(/METRICS_TOKEN/);
    expect(observability).toMatch(/status\(503\)/);
    expect(observability).toMatch(/status\(401\)/);
    expect(observability).toMatch(/constantTimeTokenMatch/);
  });
});
