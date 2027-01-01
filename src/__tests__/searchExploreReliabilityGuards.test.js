/**
 * Guards for the discovery/search reliability pass.
 * @jest-environment node
 */

import fs from 'fs';
import path from 'path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

describe('search privacy and pagination', () => {
  test('suggestions are cached per viewer, not per query', () => {
    const svc = read('src/services/searchService.js');
    expect(svc).toContain('const viewerScope = this._resolveViewerId(options) || \'public\';');
    expect(svc).toContain('const suggestionKey = `${viewerScope}:${normalized}`;');
    expect(svc).toContain('this._suggestionCache.set(suggestionKey');
    expect(svc).not.toContain('this._suggestionCache.get(normalized)');
  });

  test('invalid and failed searches cannot keep an old cursor', () => {
    const hook = read('src/hooks/useSearch.js');
    expect(hook).toMatch(/setResults\(\[\]\);\s*setHasMore\(false\);\s*setCursor\(null\);\s*setSearchError\(null\);/);
    expect(hook).toMatch(/setResults\(\[\]\);\s*setHasMore\(false\);\s*setCursor\(null\);\s*setSearchError\(/);
  });

  test('voice search settles when recognition ends without a result', () => {
    const hook = read('src/hooks/useSearch.js');
    expect(hook).toContain("rec.onend = () => finish(reject, new Error('No speech detected.'));");
    expect(hook).toContain("Voice search timed out.");
    expect(hook).not.toContain('qrScan');
  });

  test('facet read failures are not cached as empty trending data', () => {
    const svc = read('src/services/searchService.js');
    expect(svc).toContain('throw error;\n    }\n  }\n\n  async getFacetValues');
    expect(svc).toContain("return { success: false, facetValues: [], error:");
  });
});

describe('discovery safety and partial refresh', () => {
  test('hidden-author set includes restricts and warm restricts', () => {
    const graph = read('src/services/socialGraphService.js');
    expect(graph).toContain('new Set([...blocked.ids, ...blockedBy.ids, ...muted.ids, ...restricted.ids])');
    expect(graph).toContain('restrictedIds: restricted.ids');
    expect(graph).toContain('Array.isArray(warmSafety.restrictedIds) ? warmSafety.restrictedIds : []');
  });

  test('restrict dispatches a hide event and invalidates warm feeds', () => {
    const user = read('src/services/userService.js');
    expect(user).toMatch(/async restrictUser[\s\S]*invalidateWarmFeedsForAuthor\(restricterId, restrictedId\);[\s\S]*action: 'restrict'/);
    expect(user).toMatch(/async unrestrictUser[\s\S]*invalidateWarmFeedsForAuthor\(restricterId, restrictedId\);[\s\S]*action: 'unrestrict'/);
  });

  test('restrict routes new direct messages to a request instead of the inbox', () => {
    const messaging = read('src/services/messagesService.js');
    expect(messaging).toContain('const restricted = await userService.isRestricted(recipientId, senderId);');
    expect(messaging).toContain("err.privacyReason = 'restricted';");
  });

  test('Explore preserves failed sections and handles hide/unhide actions', () => {
    const screen = read('src/screens/ExploreScreen.jsx');
    expect(screen).toContain('const priorWarm = readWarmSearch(viewerId || "public", exploreCacheKey) || {};');
    expect(screen).toContain('let nextPeople = Array.isArray(priorWarm.people) ? priorWarm.people : [];');
    expect(screen).toContain('const hideActions = new Set(["block", "mute", "restrict"]);');
    expect(screen).toContain('loadDiscovery({ force: true });');
    expect(screen).toContain('setCommunities((prev) => prev.filter((c) => (c.ownerId || c.creatorId || c.authorId) !== targetId));');
    expect(screen).toContain('{fatalError} Showing the last good snapshot.');
  });

  test('bare /search clears a previous query instead of reusing it', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('const hasUrlState = Boolean(urlQueryParam || urlTabParam || urlHasFilters);');
    expect(screen).toContain('if (!hasUrlState) {');
    expect(screen).toContain('clearSearch();');
    expect(screen).toContain('setHasSearched(false);');
  });

  test('search combobox exposes expanded/controls state', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('role="combobox"');
    expect(screen).toContain('aria-expanded={showSuggestions}');
    expect(screen).toContain("aria-controls={showSuggestions ? 'search-suggestions' : undefined}");
  });

  test('Explore has a per-scope empty state', () => {
    const screen = read('src/screens/ExploreScreen.jsx');
    expect(screen).toContain('const scopeContentCount = scope === "people"');
    expect(screen).toContain('Nothing here yet');
  });

  test('filter reset applies defaults instead of leaving stale results', () => {
    const filters = read('src/components/search/SearchFilters.jsx');
    expect(filters).toContain('onApply?.(DEFAULT_FILTER_STATE);');
  });

  test('suggestions dropdown is reachable and does not render an empty box', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('{showSuggestions && (');
    expect(screen).not.toContain('{query && showSuggestions && !hasSearched && (');
    const suggestions = read('src/components/search/SearchSuggestions.jsx');
    expect(suggestions).toContain('if (!query && visibleRecent.length === 0 && suggestions.length === 0 && !loading) return null;');
  });
});

describe('search store supports functional setters', () => {
  test('setTrending/setResults/setSuggestions accept an updater', async () => {
    const { useSearchStore } = await import('../store/searchStore.js');
    useSearchStore.getState().setTrending({ hashtags: [{ value: 'a' }], creators: [] });
    useSearchStore.getState().setTrending((prev) => ({ ...prev, creators: [{ id: 'u1' }] }));
    expect(useSearchStore.getState().trending.creators).toEqual([{ id: 'u1' }]);

    useSearchStore.getState().setResults([{ id: 'p1' }]);
    useSearchStore.getState().setResults((prev) => [...prev, { id: 'p2' }]);
    expect(useSearchStore.getState().results.map((r) => r.id)).toEqual(['p1', 'p2']);
  });
});
