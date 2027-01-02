/**
 * Firebase Hosting applies every matching header rule in file order and the
 * LAST match wins. The catch-all `**` rule must therefore come first; when it
 * came last its `Cache-Control: no-cache` silently overrode the immutable
 * hashed-asset cache, forcing a revalidation of the whole 10 MiB bundle on
 * every launch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
const rules = config.hosting.headers;
const rewrites = config.hosting.rewrites;

function matches(rule, urlPath) {
  if (rule.regex) return new RegExp(rule.regex).test(urlPath);
  const source = rule.source;
  if (source === '**') return true;
  if (source.endsWith('/**')) return urlPath.startsWith(source.slice(0, -3));
  return source === urlPath;
}

function cacheControl(urlPath) {
  let value = null;
  for (const rule of rules) {
    if (!matches(rule, urlPath)) continue;
    const header = rule.headers.find((entry) => entry.key === 'Cache-Control');
    if (header) value = header.value;
  }
  return value;
}

describe('Firebase Hosting cache-header precedence', () => {
  it('keeps the catch-all rule first so specific cache rules win', () => {
    expect(rules[0].source).toBe('**');
  });

  it('serves hashed assets as immutable, not no-cache', () => {
    expect(cacheControl('/assets/index-abc12345.js')).toContain('immutable');
    // Vite/Rollup hashes are base64url-ish and can contain `_`/`-`; a regex
    // limited to alphanumerics left those real chunks on the 1-day rule.
    expect(cacheControl('/assets/react-vendor-BM306Zi_.js')).toContain('immutable');
    expect(cacheControl('/assets/preload-helper-C_TS3VOc.js')).toContain('immutable');
    expect(cacheControl('/assets/index-abc12345.js')).not.toContain('no-cache');
    // A 404 for a missing asset must not inherit the one-year immutable rule.
    expect(cacheControl('/assets/__missing_asset__.js')).toContain('max-age=86400');
    // Not content-hashed: a one-year immutable cache would pin a replaced
    // default avatar forever.
    expect(cacheControl('/assets/default-profile.png')).toBe('public, max-age=86400');
    // Font filenames are not content-hashed, so they must not be immutable.
    expect(cacheControl('/fonts/inter-latin.woff2')).toBe('public, max-age=86400');
  });

  it('keeps the service worker, manifest and shell revalidating', () => {
    expect(cacheControl('/sw.js')).toContain('no-cache');
    expect(cacheControl('/manifest.json')).toContain('max-age=3600');
    expect(cacheControl('/profile/someone')).toContain('no-cache');
  });

  it('verifies the deployed preview delivery contract in the PR workflow', () => {
    const workflow = fs.readFileSync(
      path.join(root, '.github/workflows/firebase-hosting-pull-request.yml'),
      'utf8',
    );
    expect(fs.existsSync(path.join(root, 'scripts/verify-preview-assets.mjs'))).toBe(true);
    expect(workflow).toContain('id: preview');
    expect(workflow).toContain('steps.preview.outputs.urls');
    expect(workflow).toContain('node scripts/verify-preview-assets.mjs');
    const verifier = fs.readFileSync(path.join(root, 'scripts/verify-preview-assets.mjs'), 'utf8');
    // The Hosting action emits `urls` as a JSON array; treating it as bare
    // whitespace made the step exit before checking anything (PR #104).
    expect(verifier).toContain('JSON.parse(trimmed)');
  });

  it('does not rewrite static asset extensions to the SPA shell', () => {
    expect(rewrites).toHaveLength(1);
    const source = rewrites[0].source;
    expect(source).not.toBe('**');
    expect(source.startsWith('!/**/*.@(')).toBe(true);
    for (const extension of ['js', 'mjs', 'css', 'png', 'woff2']) {
      expect(source).toContain(extension);
    }
    expect(rewrites[0].destination).toBe('/index.html');
  });
});
