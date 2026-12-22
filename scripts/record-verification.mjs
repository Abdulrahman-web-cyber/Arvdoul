#!/usr/bin/env node
/**
 * Record the measured Jest run and keep the hand-read status docs in step.
 *
 * `npm run test:record` writes `.jest-summary.json`; this script turns it into
 * `docs/verification/latest-run.json` and updates the exact counts quoted in
 * README / ARVDOUL_STATUS / the comprehensive audit. The docs guard fails when
 * those files disagree with the recorded run, so a stale claim cannot pass CI.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const summaryPath = process.argv[2] || '.jest-summary.json';
const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));

const counts = {
  suites: {
    total: Number(summary.numTotalTestSuites),
    passed: Number(summary.numPassedTestSuites),
    failed: Number(summary.numFailedTestSuites),
  },
  tests: {
    total: Number(summary.numTotalTests),
    passed: Number(summary.numPassedTests),
    skipped: Number(summary.numPendingTests),
    failed: Number(summary.numFailedTests),
  },
  success: Boolean(summary.success),
};

if (Object.values(counts.suites).some((value) => !Number.isFinite(value))) {
  throw new Error(`Invalid suite counts in ${summaryPath}`);
}
if (Object.values(counts.tests).some((value) => !Number.isFinite(value))) {
  throw new Error(`Invalid test counts in ${summaryPath}`);
}
if (!counts.success) {
  throw new Error(`Refusing to record a failed run (${counts.tests.failed} failures).`);
}

const recorded = { generatedAt: new Date().toISOString(), ...counts };
writeFileSync('docs/verification/latest-run.json', `${JSON.stringify(recorded, null, 2)}\n`);

const format = (value) => value.toLocaleString('en-US');
const suites = `${counts.suites.passed}/${counts.suites.total}`;
const update = (file, transform) => {
  const before = readFileSync(file, 'utf8');
  const after = transform(before);
  if (after === before) {
    console.log(`${file} already quotes the recorded run`);
    return;
  }
  writeFileSync(file, after);
};

update('README.md', (text) => text.replace(
  /# \d[\d,]* unit\/integration\/a11y tests across \d+ suites/,
  `# ${format(counts.tests.passed)} unit/integration/a11y tests across ${counts.suites.total} suites`,
));

update('ARVDOUL_STATUS.md', (text) => text
  .replace(
    /Latest full run: `\d+\/\d+` suites, `\d[\d,]*` passed, `\d[\d,]*` skipped, `\d[\d,]*` failed/,
    `Latest full run: \`${suites}\` suites, \`${format(counts.tests.passed)}\` passed, \`${format(counts.tests.skipped)}\` skipped, \`${format(counts.tests.failed)}\` failed`,
  )
  .replace(
    /live tree: \*\*[\d,]+ tests \/ \d+ suites\*\* \(\d+ skipped\)/,
    `live tree: **${format(counts.tests.total)} tests / ${counts.suites.total} suites** (${counts.tests.skipped} skipped)`,
  )
  .replace(
    /\*\*\d+ suites, [\d,]+ tests \([\d,]+ passing, \d+ skipped\)\*\*/,
    `**${counts.suites.total} suites, ${format(counts.tests.total)} tests (${format(counts.tests.passed)} passing, ${counts.tests.skipped} skipped)**`,
  ));

update('docs/audits/PLATFORM_COMPREHENSIVE_AUDIT_2026-12-21.md', (text) => text.replace(
  /final full Jest run is \d+\/\d+ suites \(\d[\d,]* passed,\s*\d[\d,]* skipped\)/,
  `final full Jest run is ${suites} suites (${format(counts.tests.passed)} passed,\n${format(counts.tests.skipped)} skipped)`,
));

console.log(`recorded ${suites} suites, ${format(counts.tests.passed)} passed, ${format(counts.tests.skipped)} skipped`);
