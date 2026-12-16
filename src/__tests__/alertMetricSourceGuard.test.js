import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

/**
 * An alert rule that references a series nothing emits can never fire. The
 * previous rule set alerted on five metric names that existed nowhere
 * (`arvdoul_error_count`, `arvdoul_api_latency_ms`, `arvdoul_rum_lcp`,
 * `arvdoul_rum_cls`, `arvdoul_gcp_daily_accumulated_cost_dollars`), so every
 * rule was permanently silent (N866). This keeps the rules and the emitter in
 * step in both directions.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rawAlerts = readFileSync(join(repoRoot, 'ops/prometheus/alerts.yml'), 'utf8');
const emitter = readFileSync(join(repoRoot, 'functions/observability.js'), 'utf8');
const METRIC_NAME = /arvdoul_[a-z0-9_]+/g;

// Comments are documentation, not rules: a retired name may be explained in a
// comment without being referenced by an expression.
const alerts = rawAlerts
  .split('\n')
  .map((line) => line.replace(/(^|\s)#.*$/, ''))
  .join('\n');

// Only `expr:` lines decide which series a rule actually reads.
const exprs = alerts
  .split('\n')
  .filter((line) => /^\s*expr:/.test(line))
  .join('\n');

describe('prometheus alerts reference metrics that exist', () => {
  const referenced = [...new Set(exprs.match(METRIC_NAME) || [])];
  // Only series the endpoint actually writes count as emitted; the module's
  // header comment names the retired metrics it replaced.
  const emitted = new Set([...emitter.matchAll(/promLine\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1]));

  test('the rule file references at least one metric', () => {
    expect(referenced.length).toBeGreaterThan(0);
  });

  test('every referenced metric is emitted by functions/observability.js', () => {
    const missing = referenced.filter((name) => !emitted.has(name));
    expect(missing).toEqual([]);
  });

  test('every emitted metric is used by a rule (no dead telemetry)', () => {
    const unused = [...emitted].filter((name) => !exprs.includes(name));
    expect(unused).toEqual([]);
  });

  test('no rule expression references the retired fabricated metric names', () => {
    for (const name of [
      'arvdoul_error_count',
      'arvdoul_api_latency_ms',
      'arvdoul_rum_lcp',
      'arvdoul_rum_cls',
      'arvdoul_gcp_daily_accumulated_cost_dollars',
    ]) {
      expect(exprs).not.toContain(name);
    }
  });

  test('the metrics endpoint is token-gated and fails closed without a token', () => {
    expect(emitter).toContain('METRICS_TOKEN');
    expect(emitter).toContain('metrics token not configured');
    expect(emitter).toContain('timingSafeEqual');
  });
});
