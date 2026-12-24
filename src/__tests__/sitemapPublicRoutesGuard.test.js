import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import {
  DEFAULT_ORIGIN,
  PROTECTED_PREFIXES,
  PUBLIC_ROUTES,
  renderRobots,
  renderSitemap,
  resolveOrigin,
  rewriteOrigin,
} from '../../scripts/generate-crawler-files.mjs';

const sitemap = fs.readFileSync('public/sitemap.xml', 'utf8');
const robots = fs.readFileSync('public/robots.txt', 'utf8');

function locPaths(xml) {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]).pathname);
}

describe('crawler files list public routes only (N1073/N1116)', () => {
  it('the checked-in crawler files are generated from the same route list', () => {
    expect(sitemap).toBe(renderSitemap(DEFAULT_ORIGIN));
    expect(robots).toBe(renderRobots(DEFAULT_ORIGIN));
  });

  it('every public route is advertised exactly once', () => {
    const paths = locPaths(sitemap);
    expect(paths.sort()).toEqual(PUBLIC_ROUTES.map((route) => route.path).sort());
  });

  it('no public route is also a protected route', () => {
    for (const route of PUBLIC_ROUTES) {
      expect(PROTECTED_PREFIXES.some((prefix) => route.path === prefix || route.path.startsWith(`${prefix}/`))).toBe(false);
    }
  });

  it('robots.txt does not allow a protected route', () => {
    for (const prefix of PROTECTED_PREFIXES) {
      expect(robots).not.toMatch(new RegExp(`^Allow:\\s*${prefix}(?:\\s|$)`, 'm'));
    }
  });

  it('sitemap.xml does not advertise a protected route', () => {
    for (const loc of locPaths(sitemap)) {
      expect(PROTECTED_PREFIXES.some((prefix) => loc === prefix || loc.startsWith(`${prefix}/`))).toBe(false);
    }
  });

  it('a canonical SITE_ORIGIN replaces the Firebase Hosting origin', () => {
    expect(resolveOrigin('https://arvdoul.com/')).toBe('https://arvdoul.com');
    expect(renderSitemap('https://arvdoul.com')).toContain('<loc>https://arvdoul.com/about</loc>');
    expect(renderRobots('https://arvdoul.com')).toContain('Sitemap: https://arvdoul.com/sitemap.xml');
    expect(() => resolveOrigin('javascript:alert(1)')).toThrow('http(s)');
  });

  it('rewrites the document-head origin for a canonical domain', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const rewritten = rewriteOrigin(html, 'https://arvdoul.com/');
    expect(rewritten).toContain('<link rel="canonical" href="https://arvdoul.com/"');
    expect(rewritten).toContain('<meta property="og:url" content="https://arvdoul.com/"');
    expect(rewritten).toContain('content="https://arvdoul.com/icons/icon-512.png"');
    expect(rewritten).toContain('"url": "https://arvdoul.com/"');
    expect(rewritten).not.toContain(DEFAULT_ORIGIN);
  });

  it('every build regenerates the crawler files before Vite runs', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(pkg.scripts.prebuild).toBe('node scripts/generate-crawler-files.mjs');
    expect(pkg.scripts['generate:crawler']).toBe('node scripts/generate-crawler-files.mjs');
  });
});
