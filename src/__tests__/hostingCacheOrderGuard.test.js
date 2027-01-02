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

function matches(source, urlPath) {
  if (source === '**') return true;
  if (source.endsWith('/**')) return urlPath.startsWith(source.slice(0, -3));
  return source === urlPath;
}

function cacheControl(urlPath) {
  let value = null;
  for (const rule of rules) {
    if (!matches(rule.source, urlPath)) continue;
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
    expect(cacheControl('/assets/index-abc123.js')).toContain('immutable');
    expect(cacheControl('/assets/index-abc123.js')).not.toContain('no-cache');
    // Not content-hashed: a one-year immutable cache would pin a replaced
    // default avatar forever.
    expect(cacheControl('/assets/default-profile.png')).toBe('public, max-age=86400');
  });

  it('keeps the service worker, manifest and shell revalidating', () => {
    expect(cacheControl('/sw.js')).toContain('no-cache');
    expect(cacheControl('/manifest.json')).toContain('max-age=3600');
    expect(cacheControl('/profile/someone')).toContain('no-cache');
  });
});
