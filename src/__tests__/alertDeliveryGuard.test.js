import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

/**
 * A Prometheus rule that evaluates but is never routed anywhere is the same
 * dead control as a rule on a metric nobody emits. The stack previously had
 * `rule_files` and no `alerting:` block at all, so every alert was evaluated
 * and dropped. This pins the delivery path: Prometheus → Alertmanager →
 * a severity-routed receiver.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

const prometheus = read('ops/prometheus/prometheus.yml');
const alerts = read('ops/prometheus/alerts.yml');
const compose = read('ops/docker-compose.observability.yml');
const alertmanagerPath = join(repoRoot, 'ops/alertmanager/alertmanager.yml');

describe('alert delivery path', () => {
  test('prometheus routes its rules to an alertmanager', () => {
    expect(prometheus).toContain('alerting:');
    expect(prometheus).toMatch(/alertmanagers:/);
    expect(prometheus).toContain('alertmanager:9093');
    expect(prometheus).toContain('/etc/prometheus/alerts.yml');
  });

  test('the alertmanager is part of the local stack', () => {
    expect(compose).toContain('alertmanager:');
    expect(compose).toContain('prom/alertmanager');
    expect(compose).toContain('--config.expand-env');
    // An empty receiver URL makes Alertmanager refuse to start, so the default
    // must be a real URL.
    expect(compose).toMatch(/ALERT_WEBHOOK_URL=\$\{ALERT_WEBHOOK_URL:-http/);
  });

  test('the alertmanager config exists and routes critical separately', () => {
    expect(existsSync(alertmanagerPath)).toBe(true);
    const config = read('ops/alertmanager/alertmanager.yml');
    expect(config).toContain('receivers:');
    expect(config).toContain('webhook_configs:');
    expect(config).toMatch(/severity="critical"/);
    expect(config).toContain('${ALERT_WEBHOOK_URL}');
    expect(config).toContain('send_resolved: true');
  });

  test('every severity used by a rule has a receiver', () => {
    const config = read('ops/alertmanager/alertmanager.yml');
    const severities = [...new Set([...alerts.matchAll(/severity:\s*(\w+)/g)].map((m) => m[1]))];
    expect(severities.length).toBeGreaterThan(0);
    for (const severity of severities) {
      // critical has its own route; everything else lands on the default route.
      const routed = severity === 'critical'
        ? config.includes('severity="critical"')
        : /route:\s*\n\s*receiver:\s*\w+/.test(config);
      expect({ severity, routed }).toEqual({ severity, routed: true });
    }
  });
});
