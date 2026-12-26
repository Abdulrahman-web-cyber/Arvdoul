import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('app shell navigation and scroll contracts', () => {
  test('legacy profile URLs redirect to the canonical profile route', () => {
    const src = read('src/routes/AppRoutes.jsx');
    expect(src).toContain('function LegacyProfileAlias()');
    expect(src).toContain('path="/user/:userId/*"');
    expect(src).toContain('path="/u/:userId/*"');
    expect(src).toContain('to={`/profile/${encodeURIComponent(userId)}${suffix}`}');
  });

  test('bottom navigation has no dead product destinations and highlights canonical profile routes', () => {
    const src = read('src/components/Shared/BottomNav.jsx');
    const navIds = [...src.matchAll(/\bid:\s*"([^"]+)"/g)].map((match) => match[1]);
    expect(navIds).toEqual(['home', 'sparks', 'chat', 'create', 'profile', 'vibes', 'alerts']);
    expect(src).toContain('"/user/*"');
    expect(src).toContain('"/profile/*"');
  });

  test('phone notification header still exposes filter, mark-all and settings', () => {
    const src = read('src/screens/NotificationsScreen.jsx');
    expect(src).toContain('hasTopAppBar && "sm:hidden"');
    expect(src).toContain('aria-label="Filter notifications"');
    expect(src).toContain('aria-label="Mark all as read"');
    expect(src).toContain('aria-label="Notification settings"');
  });

  test('the crash surface uses a real icon and reports failures instead of hiding them', () => {
    const src = read('src/app/GlobalErrorBoundary.jsx');
    expect(src).not.toContain('💥');
    expect(src).toContain('ShieldAlert');
    expect(src).toContain('GlobalErrorBoundary.jsx:crash-reporter');
    expect(src).toContain('GlobalErrorBoundary.jsx:handleRecover');
  });

  test('scroll restoration owns one saved offset per history entry', () => {
    const shell = read('src/layouts/MainLayout.jsx');
    expect(shell).toContain('useNavigationType');
    expect(shell).toContain('scrollPositionsRef');
    const home = read('src/screens/HomeScreen.jsx');
    expect(home).toContain('HOME_SCROLL_POSITIONS');
    expect(home).toContain("navigationType !== 'POP'");
  });
});
