import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('alerts are routed to a receiver', () => {
  const prometheus = read('ops/prometheus/prometheus.yml');
  const compose = read('ops/docker-compose.observability.yml');
  const alertmanager = read('ops/alertmanager/alertmanager.yml');
  const rules = read('ops/prometheus/alerts.yml');

  test('prometheus has an alerting block aimed at alertmanager', () => {
    expect(prometheus).toMatch(/^alerting:/m);
    expect(prometheus).toMatch(/alertmanager:9093/);
  });

  test('the local stack actually runs alertmanager with its config mounted', () => {
    expect(compose).toMatch(/^ {2}alertmanager:/m);
    expect(compose).toMatch(/prom\/alertmanager/);
    expect(compose).toMatch(/\.\/alertmanager:\/etc\/alertmanager:ro/);
    expect(compose).toMatch(/--config\.expand-env/);
  });

  test('every severity used by a rule has a route and a receiver', () => {
    const severities = [...new Set((rules.match(/severity:\s*([a-z]+)/g) || []).map((line) => line.split(':')[1].trim()))];
    expect(severities.length).toBeGreaterThan(0);
    for (const severity of severities) {
      expect(alertmanager).toContain(`severity="${severity}"`);
      expect(alertmanager).toMatch(new RegExp(`name: ${severity}`));
    }
  });

  test('the receiver URL is expandable, not committed', () => {
    expect(alertmanager).toContain('${ALERT_WEBHOOK_URL}');
    expect(alertmanager).not.toMatch(/https:\/\/hooks\.slack\.com/);
  });
});
