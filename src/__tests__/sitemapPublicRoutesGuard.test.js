import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const PROTECTED_PREFIXES = [
  '/admin', '/messages', '/chat', '/call', '/coins', '/wallet', '/subscription',
  '/creator-payout', '/settings', '/explore', '/create', '/profile', '/notifications',
];

describe('crawler files list public routes only (N1073)', () => {
  it('robots.txt does not allow a protected route', () => {
    const robots = fs.readFileSync('public/robots.txt', 'utf8');
    for (const prefix of PROTECTED_PREFIXES) {
      expect(robots).not.toMatch(new RegExp(`^Allow:\\s*${prefix}(?:\\s|$)`, 'm'));
    }
  });

  it('sitemap.xml does not advertise a protected route', () => {
    const sitemap = fs.readFileSync('public/sitemap.xml', 'utf8');
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
    for (const loc of locs) {
      expect(PROTECTED_PREFIXES.some((prefix) => loc === prefix || loc.startsWith(`${prefix}/`))).toBe(false);
    }
  });
});
