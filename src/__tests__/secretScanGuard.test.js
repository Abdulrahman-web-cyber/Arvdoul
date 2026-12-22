import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();

const PATTERNS = [
  { name: 'PEM private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Stripe live key', re: /\bsk_live_[0-9A-Za-z]{16,}\b/ },
  { name: 'GitHub token', re: /\bghp_[0-9A-Za-z]{30,}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: 'service-account private_key', re: /"private_key"\s*:\s*"-----BEGIN/ },
];

function scanText(text) {
  return PATTERNS.filter((pattern) => pattern.re.test(text)).map((pattern) => pattern.name);
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|cjs|json|yml|yaml|md|env|example)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('no committed credentials', () => {
  test('the scanner detects a live-shaped key (positive control)', () => {
    // Build the fixtures so this test does not itself look like a committed key
    // to the repository scanner (`scripts/scan-secrets.mjs`).
    expect(scanText(`const key = "${'sk_' + 'live_'}abcdefghijklmnop1234";`)).toContain('Stripe live key');
    expect(scanText(`const key = "${'AKIA' + 'ABCDEFGHIJKLMNOP'}";`)).toContain('AWS access key');
    expect(scanText(`const key = "${'-----BEGIN ' + 'RSA PRIVATE KEY-----'}";`)).toContain('PEM private key');
  });

  test('no source or config file contains a live credential', () => {
    const files = [
      ...walk(path.join(ROOT, 'src')),
      ...walk(path.join(ROOT, 'functions')),
      ...walk(path.join(ROOT, 'scripts')),
      ...walk(path.join(ROOT, 'ops')),
      ...walk(path.join(ROOT, '.github')),
    ].filter((file) => !file.includes(`${path.sep}__tests__${path.sep}`));

    const offenders = [];
    for (const file of files) {
      const findings = scanText(fs.readFileSync(file, 'utf8'));
      if (findings.length) offenders.push(`${path.relative(ROOT, file)}: ${findings.join(', ')}`);
    }
    expect(offenders).toEqual([]);
  });

  test('no Vite env file is tracked by git', () => {
    const tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    const envFiles = tracked.filter((file) => /(^|\/)\.env(\.|$)/.test(file) && !file.endsWith('.env.example'));
    expect(envFiles).toEqual([]);
  });
});
