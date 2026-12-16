import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

/**
 * Deterministic secret scan. The CI "Check for secrets" step used to install
 * trufflehog and never run it (`# truffleHog ... || true`), so it was theatre.
 * This replaces it with a check that runs offline and actually fails.
 *
 * Only high-signal, provider-specific patterns are used: Firebase web API keys
 * are public by design (`firebase-applet-config.json`) and are deliberately not
 * matched. Test/sandbox prefixes (`sk_test_`, `pk_test_`) are allowed.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', '.firebase', 'functions/node_modules']);
const TEXT_EXT = /\.(js|jsx|cjs|mjs|ts|tsx|json|md|yml|yaml|html|css|rules|env|example|sh|txt)$/i;

const PATTERNS = [
  { name: 'Stripe live secret key', re: /\bsk_live_[0-9a-zA-Z]{20,}/ },
  { name: 'Stripe live restricted key', re: /\brk_live_[0-9a-zA-Z]{20,}/ },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub personal access token', re: /\bghp_[0-9A-Za-z]{36}\b/ },
  { name: 'GitHub fine-grained token', re: /\bgithub_pat_[0-9A-Za-z_]{50,}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/ },
  { name: 'PEM private key', re: /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'Google service-account private key', re: /"type"\s*:\s*"service_account"[\s\S]{0,400}"private_key"/ },
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
    } else if (TEXT_EXT.test(entry.name)) {
      const full = join(dir, entry.name);
      if (statSync(full).size < 2 * 1024 * 1024) out.push(full);
    }
  }
  return out;
}

describe('no credentials are committed', () => {
  const files = walk(repoRoot);

  test('the scan covers the repository (sanity)', () => {
    expect(files.length).toBeGreaterThan(300);
  });

  test.each(PATTERNS)('no $name in tracked sources', ({ re }) => {
    const hits = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (re.test(text)) hits.push(relative(repoRoot, file));
    }
    expect(hits).toEqual([]);
  });

  test('no Vite env file is tracked', () => {
    const offenders = files
      .map((f) => relative(repoRoot, f))
      .filter((rel) => /(^|\/)\.env(\.|$)/.test(rel) && !rel.endsWith('.env.example'));
    expect(offenders).toEqual([]);
  });
});
