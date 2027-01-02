/**
 * An installed PWA must not wait for the full network timeout before showing
 * its cached shell. Navigation remains network-first, but a bounded race hands
 * the cached index to the user after 1.2 s while the network response refreshes
 * the cache for the next launch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');

describe('PWA navigation fallback', () => {
  it('bounds the network wait and falls back to the cached shell', () => {
    expect(sw).toContain('NAVIGATION_NETWORK_TIMEOUT_MS = 1200');
    expect(sw).toContain('Promise.race([networkResponse, timeout])');
    expect(sw).toContain("caches.match('/index.html')");
  });

  it('evicts an HTML response already cached under a static asset URL', () => {
    expect(sw).toContain('if (cached && !isHtmlResponseForStatic(cached)) return cached;');
    expect(sw).toContain('await cache.delete(request);');
  });

  it('does not return an unhandled null when the network and cache both fail', () => {
    expect(sw).toContain("new Response('Arvdoul is offline. Reconnect and try again.'");
    expect(sw).toContain('status: 503');
  });
});
