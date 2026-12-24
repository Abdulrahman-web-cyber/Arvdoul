#!/usr/bin/env node
/**
 * Generate `public/sitemap.xml` and `public/robots.txt` from one public-route
 * list, so a new public page cannot be added without both crawler files
 * agreeing. Set `SITE_ORIGIN` (or `VITE_SITE_ORIGIN`) for a canonical custom
 * domain; the Firebase Hosting origin remains the fallback.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_ORIGIN = 'https://arvdoul-8057b.web.app';

export const PUBLIC_ROUTES = Object.freeze([
  { path: '/', changefreq: 'daily', priority: '1.0' },
  { path: '/intro', changefreq: 'weekly', priority: '0.8' },
  { path: '/about', changefreq: 'weekly', priority: '0.8' },
  { path: '/help', changefreq: 'weekly', priority: '0.7' },
  { path: '/contact', changefreq: 'monthly', priority: '0.6' },
  { path: '/privacy', changefreq: 'monthly', priority: '0.5' },
  { path: '/terms', changefreq: 'monthly', priority: '0.5' },
  { path: '/cookies', changefreq: 'monthly', priority: '0.5' },
]);

export const PROTECTED_PREFIXES = Object.freeze([
  '/admin', '/messages', '/chat', '/call', '/coins', '/wallet', '/subscription',
  '/creator-payout', '/settings', '/explore', '/create', '/profile', '/notifications', '/api',
]);

export function resolveOrigin(value = process.env.SITE_ORIGIN || process.env.VITE_SITE_ORIGIN || DEFAULT_ORIGIN) {
  let parsed;
  try {
    parsed = new URL(String(value || '').trim());
  } catch {
    throw new Error(`SITE_ORIGIN must be an absolute http(s) URL, received: ${value}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`SITE_ORIGIN must use http(s), received: ${value}`);
  }
  return parsed.origin;
}

export function rewriteOrigin(html, origin) {
  const base = resolveOrigin(origin);
  return String(html).split(DEFAULT_ORIGIN).join(base);
}

export function renderSitemap(origin = resolveOrigin()) {
  const base = resolveOrigin(origin);
  const entries = PUBLIC_ROUTES.map((route) => [
    '  <url>',
    `    <loc>${base}${route.path}</loc>`,
    `    <changefreq>${route.changefreq}</changefreq>`,
    `    <priority>${route.priority}</priority>`,
    '  </url>',
  ].join('\n')).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export function renderRobots(origin = resolveOrigin()) {
  const base = resolveOrigin(origin);
  const disallow = PROTECTED_PREFIXES.map((prefix) => `Disallow: ${prefix}`).join('\n');
  return `# Arvdoul robots.txt
User-agent: Mediapartners-Google
Allow: /

User-agent: Googlebot
Allow: /
${PUBLIC_ROUTES.filter((route) => route.path !== '/').map((route) => `Allow: ${route.path}`).join('\n')}
${disallow}

User-agent: *
Allow: /
${disallow}

Sitemap: ${base}/sitemap.xml
`;
}

function writeIfChanged(file, content) {
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false;
  writeFileSync(file, content);
  return true;
}

export function writeCrawlerFiles(origin = resolveOrigin()) {
  const publicDir = join(process.cwd(), 'public');
  return {
    sitemapChanged: writeIfChanged(join(publicDir, 'sitemap.xml'), renderSitemap(origin)),
    robotsChanged: writeIfChanged(join(publicDir, 'robots.txt'), renderRobots(origin)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const origin = resolveOrigin();
  const result = writeCrawlerFiles(origin);
  console.log(`crawler files: ${origin} (sitemap ${result.sitemapChanged ? 'updated' : 'unchanged'}, robots ${result.robotsChanged ? 'updated' : 'unchanged'})`);
}
