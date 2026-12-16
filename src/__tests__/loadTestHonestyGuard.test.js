import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

/**
 * A "load test" that measures nothing is worse than no load test: it produces
 * percentile tables that look like evidence. `feed-load.js` was an empty
 * `export default function () {}` and the two `*-benchmark.js` scripts simulated
 * network latency with `setTimeout(Math.random() * 3)`, so their numbers
 * described the event loop. `ARVDOUL_STATUS.md` nevertheless listed load
 * benchmarking as COMPLETE.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const loadDir = join(repoRoot, 'tests/load');
const scripts = readdirSync(loadDir).filter((name) => name.endsWith('.js'));

describe('load tests measure something', () => {
  test('there is at least one load script', () => {
    expect(scripts.length).toBeGreaterThan(0);
  });

  test('every load script is a k6 script with a threshold contract', () => {
    for (const name of scripts) {
      const source = readFileSync(join(loadDir, name), 'utf8');
      expect({ name, k6: /from 'k6\/http'|require\('k6\/http'\)/.test(source) })
        .toEqual({ name, k6: true });
      expect({ name, thresholds: /thresholds:\s*\{/.test(source) })
        .toEqual({ name, thresholds: true });
    }
  });

  test('no script fakes network I/O with timers', () => {
    for (const name of scripts) {
      const source = readFileSync(join(loadDir, name), 'utf8');
      expect({ name, fakeIo: /setTimeout\(\s*\(\)\s*=>\s*resolve/.test(source) })
        .toEqual({ name, fakeIo: false });
    }
  });

  test('the load test is runnable from CI', () => {
    expect(existsSync(join(repoRoot, '.github/workflows/load-test.yml'))).toBe(true);
    const workflow = readFileSync(join(repoRoot, '.github/workflows/load-test.yml'), 'utf8');
    expect(workflow).toContain('workflow_dispatch');
    expect(workflow).toContain('BASE_URL');
    expect(workflow).toContain('k6');
  });

  test('the README states what is not measured', () => {
    const readme = readFileSync(join(loadDir, 'README.md'), 'utf8');
    expect(readme).toContain('does not cover');
  });

  test('the status doc no longer calls the removed simulators load benchmarking', () => {
    const status = readFileSync(join(repoRoot, 'ARVDOUL_STATUS.md'), 'utf8');
    expect(status).not.toContain('offline-sync-benchmark.js');
    expect(status).not.toContain('concurrency-stress.js');
  });
});
