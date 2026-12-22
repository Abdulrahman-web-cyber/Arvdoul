import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const latest = JSON.parse(fs.readFileSync('docs/verification/latest-run.json', 'utf8'));
const format = (value) => value.toLocaleString('en-US');
const suites = `${latest.suites.passed}/${latest.suites.total}`;

describe('verification counts are recorded, not hand-maintained (N1068)', () => {
  it('the recorded run is internally consistent', () => {
    expect(latest.success).toBe(true);
    expect(latest.tests.passed + latest.tests.skipped + latest.tests.failed).toBe(latest.tests.total);
    expect(latest.suites.passed + latest.suites.failed).toBe(latest.suites.total);
  });

  it('README quotes the recorded run', () => {
    const readme = fs.readFileSync('README.md', 'utf8');
    expect(readme).toContain(
      `${format(latest.tests.passed)} unit/integration/a11y tests across ${latest.suites.total} suites`,
    );
  });

  it('ARVDOUL_STATUS quotes the recorded run', () => {
    const status = fs.readFileSync('ARVDOUL_STATUS.md', 'utf8');
    expect(status).toContain(
      `Latest full run: \`${suites}\` suites, \`${format(latest.tests.passed)}\` passed, \`${format(latest.tests.skipped)}\` skipped, \`${format(latest.tests.failed)}\` failed`,
    );
    expect(status).toContain(
      `live tree: **${format(latest.tests.total)} tests / ${latest.suites.total} suites** (${latest.tests.skipped} skipped)`,
    );
    expect(status).toContain(
      `**${latest.suites.total} suites, ${format(latest.tests.total)} tests (${format(latest.tests.passed)} passing, ${latest.tests.skipped} skipped)**`,
    );
  });

  it('the comprehensive audit quotes the recorded run', () => {
    const audit = fs.readFileSync('docs/audits/PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md', 'utf8');
    expect(audit).toMatch(
      new RegExp(`final full Jest run is ${latest.suites.passed}\\/${latest.suites.total} suites \\(${format(latest.tests.passed)} passed,\\s*${format(latest.tests.skipped)} skipped\\)`),
    );
  });
});
