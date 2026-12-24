/**
 * Public discovery hierarchy and glass-surface contracts.
 *
 * These surfaces sit in front of every visitor, so their navigation, material
 * tier and fallback behavior must not silently regress to raw colors.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('public page shell and About hierarchy', () => {
  test('public pages expose a real mobile navigation disclosure', () => {
    const src = read('src/screens/Public/PublicPageLayout.jsx');
    expect(src).toContain('const [mobileNavOpen, setMobileNavOpen] = useState(false)');
    expect(src).toContain('id={mobileNavId}');
    expect(src).toContain('aria-expanded={mobileNavOpen}');
    expect(src).toContain('aria-controls={mobileNavId}');
    expect(src).toContain("event.key === 'Escape'");
    expect(src).toContain('setMobileNavOpen(false)');
    expect(src).toContain('{mobileNavOpen && (');
  });

  test('About uses the plain public shell and a capability-led hero', () => {
    const src = read('src/screens/Public/AboutScreen.jsx');
    expect(src).toContain('plain');
    expect(src).toContain('Four ways to belong');
    expect(src).toContain('CAPABILITIES.map');
    expect(src).toContain('Platform overview');
    expect(src).toContain('arv-glass-f');
    expect(src).toContain('arv-glass-c');
  });
});

describe('discovery surfaces use the shared glass tiers', () => {
  test('Explore owns no raw blur branch', () => {
    const src = read('src/screens/ExploreScreen.jsx');
    expect(src).not.toContain('blurEnabled');
    expect(src).toContain('const glassCardClass = "arv-glass-c');
    expect(src).toContain('"arv-glass-c relative overflow-hidden rounded-3xl p-4 sm:p-5"');
  });

  test('search modal, suggestions and trending cards use the material tokens', () => {
    const filters = read('src/components/search/SearchFilters.jsx');
    const suggestions = read('src/components/search/SearchSuggestions.jsx');
    const trending = read('src/components/search/TrendingSection.jsx');
    const results = read('src/components/search/SearchResults.jsx');

    expect(filters).toContain('arv-glass-f');
    expect(suggestions).toContain('arv-glass-f');
    expect(trending).toContain('arv-glass-c');
    expect(results).toContain('bg-arv-canvas border-arv-line');
    for (const src of [filters, suggestions, trending, results]) {
      expect(src).not.toContain('blurEnabled');
    }
  });

  test('PermissionDenied is themed and uses the shared material', () => {
    const src = read('src/design-system/PermissionDenied.jsx');
    expect(src).toContain('brandCanvasBackground(isDark)');
    expect(src).toContain('arv-glass-f');
    expect(src).not.toContain('bg-gray-950');
  });
});


describe('account and utility surfaces stay on the shared material', () => {
  test('Settings sections and option pills use token surfaces', () => {
    const src = read('src/screens/SettingsScreen.jsx');
    expect(src).toContain('arv-glass-c rounded-3xl p-5 scroll-mt-24');
    expect(src).not.toContain('dark:bg-gray-800');
    expect(src).toContain('divide-[var(--arv-border-subtle)]');
  });

  test('Home feed selector and notifications helper use material tokens', () => {
    const home = read('src/screens/HomeScreen.jsx');
    const notifications = read('src/screens/NotificationsScreen.jsx');
    expect(home).toContain('arv-glass-c p-3 rounded-2xl space-y-2');
    expect(home).not.toContain('bg-white/95 dark:bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)]');
    expect(notifications).toContain('arv-glass-c flex items-center justify-between gap-3 rounded-2xl p-4');
  });

  test('IncomingCallBanner uses the glass material instead of a one-off navy', () => {
    const src = read('src/components/Shared/IncomingCallBanner.jsx');
    expect(src).toContain('arv-glass-f');
    expect(src).not.toContain('bg-[#0b1220]/95');
  });

  test('the consent bar is compact by default and expands only for preferences', () => {
    const src = read('src/components/Consent/ConsentBanner.jsx');
    expect(src).toContain("preferencesOpen ? 'max-w-2xl' : 'max-w-5xl'");
    expect(src).toContain("preferencesOpen ? 'p-4 sm:p-6' : 'p-3.5 sm:p-4'");
    expect(src).toContain('h-5 w-5 shrink-0 accent-arvdoul-purple');
  });
});
