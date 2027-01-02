#!/usr/bin/env node
/**
 * Verify the deployed Hosting delivery contract after a preview deploy.
 *
 * The catch-all SPA rewrite must not turn a missing static asset into a 200
 * index.html response. This script checks a real asset, missing assets of each
 * critical type, the SPA fallback, the manifest and the service worker.
 *
 * Usage:
 *   node scripts/verify-preview-assets.mjs https://example.web.app
 *   PREVIEW_URL=https://example.web.app node scripts/verify-preview-assets.mjs
 */

const rawUrl = process.argv[2] || process.env.PREVIEW_URL || '';

function extractTarget(raw) {
  const trimmed = String(raw || '').trim();
  let values = null;
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) values = parsed.map(String);
    } catch (error) {
      // The action has also emitted bare URLs; fall through to whitespace.
    }
  }
  if (!values) values = trimmed.split(/\s+/);
  return values
    .map((value) => value.trim().replace(/^['"]|['"]$/g, ''))
    .find((value) => /^https?:\/\//i.test(value));
}

const target = extractTarget(rawUrl);

if (!target) {
  console.error('No preview URL supplied (argument or PREVIEW_URL).');
  process.exit(1);
}

const base = target.replace(/\/$/, '');
const failures = [];

async function request(path) {
  try {
    return await fetch(`${base}${path}`, {
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      headers: { 'Cache-Control': 'no-cache' },
    });
  } catch (error) {
    failures.push(`${path}: request failed (${error?.message || error})`);
    return null;
  }
}

function expect(condition, message) {
  if (!condition) failures.push(message);
}

const shell = await request('/');
expect(shell?.status === 200, `/ expected 200, got ${shell?.status}`);
const shellType = shell?.headers.get('content-type') || '';
expect(shellType.includes('text/html'), `/ expected HTML, got ${shellType}`);
const shellBody = shell ? await shell.text() : '';
const scriptSrc = shellBody.match(/<script[^>]+src=["']([^"']+\.js)["']/i)?.[1] || '';

const referencedAssets = new Set();
if (scriptSrc) {
  referencedAssets.add(scriptSrc.startsWith('http') ? new URL(scriptSrc).pathname : scriptSrc);
}
for (const match of shellBody.matchAll(/<link\b[^>]*(?:rel=["'](?:modulepreload|stylesheet)["'])[^>]*href=["']([^"']+)["']/gi)) {
  const href = match[1];
  if (href.startsWith('/')) referencedAssets.add(href);
}
for (const match of shellBody.matchAll(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["'](?:modulepreload|stylesheet)["']/gi)) {
  const href = match[1];
  if (href.startsWith('/')) referencedAssets.add(href);
}

for (const assetPath of [...referencedAssets].filter((path) => path.includes('/assets/')).slice(0, 40)) {
  const asset = await request(assetPath);
  expect(asset?.status === 200, `${assetPath} expected 200, got ${asset?.status}`);
  expect(
    !/text\/html/i.test(asset?.headers.get('content-type') || ''),
    `${assetPath} must not be served as HTML`,
  );
  expect(
    (asset?.headers.get('cache-control') || '').includes('immutable'),
    `${assetPath} expected immutable cache, got ${asset?.headers.get('cache-control')}`,
  );
}

for (const path of [
  '/assets/__arvdoul_missing_probe__.js',
  '/assets/__arvdoul_missing_probe__.css',
  '/icons/__arvdoul_missing_probe__.png',
  '/fonts/__arvdoul_missing_probe__.woff2',
  '/__arvdoul_missing_probe__.js',
]) {
  const response = await request(path);
  expect(response?.status === 404, `${path} expected 404, got ${response?.status}`);
  expect(
    !(response?.headers.get('content-type') || '').includes('javascript'),
    `${path} must not be served with a JavaScript content type`,
  );
  expect(
    !(response?.headers.get('cache-control') || '').includes('immutable'),
    `${path} must not be cached as an immutable asset`,
  );
}

for (const route of ['/profile/__arvdoul_missing_route__', '/profile/user.name', '/community/abc?tab=channels']) {
  const fallback = await request(route);
  expect(fallback?.status === 200, `SPA deep link ${route} expected 200`);
  expect(
    (fallback?.headers.get('content-type') || '').includes('text/html'),
    `SPA deep link ${route} expected HTML`,
  );
}

const manifest = await request('/manifest.json');
expect(manifest?.status === 200, '/manifest.json expected 200');
expect(
  (manifest?.headers.get('content-type') || '').includes('json'),
  `/manifest.json expected JSON, got ${manifest?.headers.get('content-type')}`,
);

const worker = await request('/sw.js');
expect(worker?.status === 200, '/sw.js expected 200');
expect(
  (worker?.headers.get('cache-control') || '').includes('no-cache'),
  '/sw.js expected no-cache',
);

if (failures.length > 0) {
  console.error(`Preview delivery verification failed for ${base}:`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log(`Preview delivery verification passed for ${base}.`);
