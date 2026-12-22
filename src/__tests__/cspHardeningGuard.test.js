/**
 * The CSP must name the origins the app actually uses, not a blanket `https:`.
 *
 * A bare `https:` in default-src/connect-src lets any host receive a fetch or
 * frame content, which defeats the policy. This guard also keeps the meta tag
 * and the Hosting response header byte-identical, because a deploy can only
 * enforce one of them if they drift.
 */

import fs from 'node:fs';

const firebase = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
const globalHeaders = firebase.hosting.headers.find((h) => h.source === '**').headers;
const headerCsp = globalHeaders.find((h) => h.key === 'Content-Security-Policy')?.value || '';
const html = fs.readFileSync('index.html', 'utf8');
const metaCsp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1] || '';

const directive = (csp, name) => (csp.match(new RegExp(`${name} ([^;]*)`)) || [])[1] || '';

describe('CSP hardening', () => {
  test('the meta tag and the Hosting header are identical', () => {
    expect(metaCsp).toBe(headerCsp);
  });

  test('default-src does not allow a blanket https: origin', () => {
    expect(directive(headerCsp, 'default-src')).toBe("'self'");
  });

  test('connect-src names the real backends, not every https host', () => {
    const connect = directive(headerCsp, 'connect-src');
    expect(connect).not.toMatch(/(^|\s)https:(\s|$)/);
    expect(connect).toContain('https://*.googleapis.com');
    expect(connect).toContain('https://*.supabase.co');
    expect(connect).toContain('wss://*.supabase.co');
  });

  test('script-src keeps eval out and external scripts explicit', () => {
    const script = directive(headerCsp, 'script-src');
    expect(script).not.toContain("'unsafe-eval'");
    expect(script).not.toMatch(/(^|\s)https:(\s|$)/);
    expect(script).toContain('https://apis.google.com');
    expect(script).toContain('https://js.stripe.com');
  });

  test('frame-src names the embed providers', () => {
    const frame = directive(headerCsp, 'frame-src');
    expect(frame).toContain('https://www.youtube-nocookie.com');
    expect(frame).toContain('https://player.vimeo.com');
    expect(frame).toContain('https://accounts.google.com');
  });
});
