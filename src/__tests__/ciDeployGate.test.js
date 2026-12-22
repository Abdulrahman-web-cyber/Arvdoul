/**
 * CI deploy gate (Phase A6).
 *
 * The `guards` job carries the hard-failing invariant suites (architecture,
 * rules compile, cost baseline, dead wiring). Deploy jobs must not ship a
 * build when that job is red.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ci = readFileSync(path.join(__dirname, '../../.github/workflows/ci.yml'), 'utf8');

describe('CI deploy gate', () => {
  it('defines the guards job', () => {
    expect(ci).toMatch(/^ {2}guards:/m);
  });

  it.each(['deploy-staging', 'deploy-production'])(
    '%s waits for build, test and guards',
    (job) => {
      const start = ci.indexOf(`  ${job}:`);
      expect(start).toBeGreaterThanOrEqual(0);
      const slice = ci.slice(start, ci.indexOf('\n  # ==========', start) === -1
        ? undefined
        : ci.indexOf('\n  # ==========', start));
      expect(slice).toMatch(/needs:\s*\[[^\]]*guards[^\]]*\]/);
    }
  );

  it('does not ship a separate Firebase Functions deployment', () => {
    expect(ci).not.toMatch(/^ {2}deploy-functions:/m);
    expect(ci).not.toContain('firebase deploy --only functions');
  });
});
