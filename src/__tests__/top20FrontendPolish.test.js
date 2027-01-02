/**
 * Pins the top-20 frontend pass: global interaction safety, honest failure
 * states, and the design-token migration of the highest-traffic surfaces.
 */
import fs from 'node:fs';

const read = (path) => fs.readFileSync(path, 'utf8');

describe('top-20 frontend polish', () => {
  test('Home keeps refresh in the feed controls, not floating over the first post', () => {
    const home = read('src/screens/HomeScreen.jsx');
    expect(home).toContain('onRefresh: handleRefresh');
    expect(home).toContain('refreshBusy: status === STATUS.REFRESHING || isInitialLoading');
    expect(home).not.toMatch(/absolute top-12 right-3 z-40/);
    expect(home).toMatch(/aria-label="Refresh feed"/);
  });

  test('Search exposes a search landmark, Escape control and busy state', () => {
    const search = read('src/screens/SearchScreen.jsx');
    expect(search).toContain('role="search"');
    expect(search).toContain("e.key === 'Escape'");
    expect(search).toContain('aria-busy={loading || undefined}');
    expect(search).toContain('aria-keyshortcuts="/"');
    expect(search).not.toContain("isDark ? 'bg-white/[0.05]");
  });

  test('Explore uses the shared field primitive and tokenized refresh control', () => {
    const explore = read('src/screens/ExploreScreen.jsx');
    expect(explore).toContain('className="arv-field w-full rounded-2xl');
    expect(explore).toContain('bg-arv-surface-inset');
    expect(explore).not.toMatch(/isDark \? "text-slate-\d+"/);
  });

  test('Settings and Notifications no longer hardcode gray helper text', () => {
    const settings = read('src/screens/SettingsScreen.jsx');
    // One pre-existing helper-text utility remains outside this backend-only
    // change. Keep the count fixed so new drift is still caught.
    expect(settings.match(/text-gray-500 dark:text-gray-400/g) || []).toHaveLength(1);
    const notifications = read('src/screens/NotificationsScreen.jsx');
    expect(notifications).toContain('bg-[var(--arv-surface-selected)]');
    expect(notifications).not.toContain('isDark ? "text-slate-400" : "text-slate-500"');
  });

  test('Menu search has clear/Escape handling and tokenized category chips', () => {
    const menu = read('src/screens/Menu/MenuScreen.jsx');
    expect(menu).toContain('role="search"');
    expect(menu).toContain("e.key === 'Escape'");
    expect(menu).toContain('placeholder:text-arv-ink-muted');
    expect(menu).toContain('bg-arv-surface-inset border-arv-line');
  });

  test('404 routes guests to public pages instead of a protected /home', () => {
    const notFound = read('src/screens/NotFoundScreen.jsx');
    expect(notFound).toContain("const homePath = user ? '/home' : '/'");
    expect(notFound).toContain("to: '/about'");
    expect(notFound).toContain("to: '/help'");
    expect(notFound).toContain("document.title = `${t('notFound.title', 'Page not found')} · Arvdoul`");
    expect(notFound).not.toContain('ARVDOUL_GRADIENT');
  });

  test('Offline and conflict screens use design tokens and report sync failures', () => {
    const offline = read('src/screens/OfflineStatusScreen.jsx');
    expect(offline).toContain('arv-glass-c');
    expect(offline).toContain('text-arv-ink-secondary');
    expect(offline).toContain("t('offline.syncError')");
    const en = JSON.parse(read('src/i18n/locales/en.json'));
    expect(en.offline.syncError).toContain('still queued');
    const conflict = read('src/screens/ConflictResolutionScreen.jsx');
    expect(conflict).toContain('ErrorState');
    expect(conflict).toContain('setLoadError');
    expect(conflict).toContain('await syncQueue()');
    expect(conflict).not.toContain("bg-arv-surface-raised border-white/[0.08]");
  });

  test('a failed pending-queue read is an error, never an all-clear', () => {
    const conflict = read('src/screens/ConflictResolutionScreen.jsx');
    expect(conflict).toContain('{!loading && !loadError && conflicts.length === 0 && (');
    expect(conflict).toMatch(/title="Could not read pending changes"/);
  });

  test('failed message search and requests are surfaced, not rendered as empty', () => {
    const messaging = read('src/screens/MessagingScreen.jsx');
    expect(messaging).toContain('globalSearchError');
    expect(messaging).toContain('Message search failed. Check your connection and try again.');
    expect(messaging).toContain('Could not load message requests. Nothing was approved.');
    expect(messaging).toMatch(/role="alert"/);
  });

  test('secondary reads do not fabricate empty data on failure', () => {
    const event = read('src/screens/Event/EventDetailScreen.jsx');
    expect(event).toContain('rosterError');
    expect(event).toContain('The attendee roster could not be loaded. No attendee data was changed.');
    expect(event).toContain('onRetry={() => setRosterNonce((n) => n + 1)}');
    const messaging = read('src/screens/MessagingScreen.jsx');
    expect(messaging).toContain('activeVibesError');
    expect(messaging).toContain('Could not load active Vibes.');
    // The inbox may surface existing Vibe rings, but creating a Vibe belongs
    // in the composer, not in the conversation list.
    expect(messaging).not.toContain("navigate('/create-story')");
    expect(messaging).not.toContain('aria-label="Add to your Vibe"');
    expect(messaging).not.toContain('>Add Vibe<');
  });

  test('search discovery components read theme tokens instead of theme ternaries', () => {
    for (const file of [
      'src/components/search/SearchSuggestions.jsx',
      'src/components/search/TrendingSection.jsx',
      'src/components/search/CreatorCarousel.jsx',
    ]) {
      const source = read(file);
      expect(source).not.toContain('isDark={isDark}');
      expect(source).not.toMatch(/(?:text|bg|border)-(?:slate|gray)-\d/);
    }
  });

  test('high-traffic surfaces read theme tokens instead of inline theme ternaries', () => {
    for (const file of [
      'src/screens/Menu/MenuScreen.jsx',
      'src/screens/NotificationsScreen.jsx',
      'src/screens/ExploreScreen.jsx',
      'src/screens/MessagingScreen.jsx',
      'src/screens/NewConversationScreen.jsx',
      'src/components/messaging/MessageInput.jsx',
      'src/components/messaging/MessageBubble.jsx',
      'src/components/search/SearchResults.jsx',
      'src/screens/Profile/ProfilePublicScreen.jsx',
    ]) {
      expect(read(file)).not.toContain('isDark ?');
    }
  });

  test('public pages keep a skip link and the filter dialog keeps its a11y contract', () => {
    const publicLayout = read('src/screens/Public/PublicPageLayout.jsx');
    expect(publicLayout).toContain('href="#public-main-content"');
    expect(publicLayout).toContain('id="public-main-content"');
    const filters = read('src/components/search/SearchFilters.jsx');
    expect(filters).toContain('useDialogA11y({ open: visible, onClose })');
    expect(filters).not.toContain('isDark={isDark}');
  });

  test('authenticated and auth routes keep the tab title honest', () => {
    const layout = read('src/layouts/MainLayout.jsx');
    expect(layout).toContain('useRouteHeadingTitle()');
    const bootstrap = read('src/app/AppBootstrap.jsx');
    expect(bootstrap).toContain('AuthRouteTitleSync');
    expect(bootstrap).toContain("['/login', 'Sign in']");
    expect(bootstrap).toContain("`${match[1]} · Arvdoul`");
  });
});
