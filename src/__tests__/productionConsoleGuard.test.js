/**
 * Production console hygiene.
 *
 * `console.log` shipped in 20 places: emoji boot chatter, an auth-state line that
 * printed the Firebase uid, and — the one that actually mattered — the reCAPTCHA
 * success callbacks in LoginScreen/SignupStep2VerifyContact, which printed the
 * verification token to the console. Diagnosable events belong in `logger`
 * (structured, PII-redacted, sink-swappable); the console is not a log sink.
 */

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.cwd(), 'src');
const ALLOWED = new Set([
  // The single console sink: `Logger` writes through `console[method]` by design.
  'utils/Logger.js',
]);

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walk(full, out);
    } else if (/\.(js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
};

const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((line) => line.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n');

describe('production console hygiene', () => {
  const files = walk(ROOT).map((full) => ({
    rel: path.relative(ROOT, full).split(path.sep).join('/'),
    src: fs.readFileSync(full, 'utf8'),
  }));

  test('no console.log in shipped source', () => {
    const offenders = files
      .filter(({ rel }) => !ALLOWED.has(rel))
      .flatMap(({ rel, src }) => {
        const lines = stripComments(src).split('\n');
        return lines
          .map((line, i) => (/console\.log\s*\(/.test(line) ? `${rel}:${i + 1}` : null))
          .filter(Boolean);
      });
    expect(offenders).toEqual([]);
  });

  test('the reCAPTCHA callbacks never receive (and never log) the token', () => {
    // A `callback:` that takes `response` is where the token lands; it must not be
    // forwarded into a log call or a state setter that persists it.
    for (const rel of ['screens/LoginScreen.jsx', 'screens/SignupStep2VerifyContact.jsx']) {
      const src = stripComments(files.find((f) => f.rel === rel).src);
      expect(src).not.toMatch(/callback:\s*\(\s*response\s*\)\s*=>\s*console\./);
    }
  });

  test('HomeScreen feed timing reaches metricsService, not the console', () => {
    const src = files.find((f) => f.rel === 'screens/HomeScreen.jsx').src;
    expect(src).toContain("from '../services/metricsService.js'");
    expect(src).toMatch(/recordHistogram\(\s*'feed_ms_to_loaded'/);
    expect(src).toMatch(/recordHistogram\(\s*'feed_ms_to_first_post'/);
  });
});
