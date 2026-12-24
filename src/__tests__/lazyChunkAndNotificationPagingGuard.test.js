import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('lazy chunk recovery', () => {
  test('optional banners use the retry helper and cannot crash the app shell', () => {
    const bootstrap = read('src/app/AppBootstrap.jsx');
    expect(bootstrap).toContain("lazyWithRetry(() => import('../components/Shared/IncomingCallBanner.jsx')");
    expect(bootstrap).toContain('<OptionalChunkBoundary>');
    expect(bootstrap).not.toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\.\/components\/Shared\/IncomingCallBanner/);
  });

  test('bootstrap imports feature flags statically instead of an ineffective dynamic import', () => {
    const bootstrap = read('src/app/AppBootstrap.jsx');
    expect(bootstrap).toContain("import { featureFlagService } from '../services/featureFlagService.js';");
    expect(bootstrap).not.toContain("import('../services/featureFlagService.js')");
  });

  test('stale chunks reload once and then purge the service worker cache', () => {
    const helper = read('src/utils/lazyWithRetry.js');
    expect(helper).toContain('isDynamicImportError');
    expect(helper).toContain('window.location.reload()');
    expect(helper).toContain('purgeServiceWorkerState');
    expect(helper).toContain('registration.unregister()');
    expect(helper).toContain('caches.delete');
  });
});

describe('notification inbox paging', () => {
  test('the realtime subscription reports a cursor from the raw page', () => {
    const service = read('src/services/notificationsService.js');
    expect(service).toContain('nextCursor: lastDoc?.id || null');
    expect(service).toContain('hasMore: snapshot.size === NOTIFICATIONS_CONFIG.PERFORMANCE.PAGE_LIMIT');
  });

  test('the screen can append older pages instead of stopping at 50', () => {
    const screen = read('src/screens/NotificationsScreen.jsx');
    expect(screen).toContain('const loadOlderNotifications = useCallback');
    expect(screen).toContain('cursor: olderCursor');
    expect(screen).toContain('Load older notifications');
  });
});
