import fs from 'node:fs';
import { fallbackRouteTitle, deriveDocumentTitle } from '../hooks/useRouteHeadingTitle.js';

describe('route document title', () => {
  test('a rendered heading wins and gets the product suffix once', () => {
    expect(deriveDocumentTitle('Settings & Preferences', '/settings')).toBe('Settings & Preferences · Arvdoul');
    expect(deriveDocumentTitle('Arvdoul', '/home')).toBe('Arvdoul');
    expect(deriveDocumentTitle('  Feed\n  highlights ', '/home')).toBe('Feed highlights · Arvdoul');
  });

  test('fallbacks cover app routes without turning unknown paths into Home', () => {
    expect(fallbackRouteTitle('/home')).toBe('Home');
    expect(fallbackRouteTitle('/')).toBe('Home');
    expect(fallbackRouteTitle('/messages/abc123')).toBe('Messages');
    expect(fallbackRouteTitle('/profile/abc123')).toBe('Profile');
    expect(fallbackRouteTitle('/admin/users')).toBe('Admin');
    expect(fallbackRouteTitle('/not-a-real-route')).toBe('Arvdoul');
  });

  test('the app shell wires the hook and announces route changes', () => {
    const layout = fs.readFileSync('src/layouts/MainLayout.jsx', 'utf8');
    expect(layout).toContain('useRouteHeadingTitle()');
    expect(layout).toContain('aria-live="polite"');
    expect(layout).toContain('{routeAnnouncement}');
  });
});
