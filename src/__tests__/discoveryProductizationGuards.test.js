/**
 * Guards for the discovery productization pass.
 * @jest-environment node
 */

import fs from 'fs';
import path from 'path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

describe('search URL state', () => {
  test('explicit searches serialize query, tab, date, sort and verified filters', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('function buildSearchUrlStateKey');
    expect(screen).toContain('setSearchParams(nextParams, { replace })');
    expect(screen).toContain("nextParams.set('tab', tab)");
    expect(screen).toContain("nextParams.set('type', nextFilters.contentType)");
    expect(screen).toContain("nextParams.set('date', nextFilters.date)");
    expect(screen).toContain("nextParams.set('sort', nextFilters.sortBy)");
    expect(screen).toContain("nextParams.set('verified', '1')");
  });

  test('URL state is restored without repeating the explicit search', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('lastHandledUrlStateRef.current === urlStateKey');
    expect(screen).toContain('const urlTabParam =');
    expect(screen).toContain('const urlFilters = useMemo');
    expect(screen).toContain('const effectiveFilters = urlHasFilters ? urlFilters : DEFAULT_SEARCH_FILTERS;');
  });
});

describe('saved searches and safe history clearing', () => {
  test('saved searches are persisted and capped', () => {
    const store = read('src/store/searchStore.js');
    expect(store).toContain('saved: [],');
    expect(store).toContain('saveSearch: (query) => set((state) => {');
    expect(store).toContain('.slice(0, 10)');
    expect(store).toContain('saved: state.saved,');
  });

  test('clear-all requires a second intentional action', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('Confirm clear all recent searches');
    expect(screen).toContain("confirmClear ? 'Clear all?' : 'Clear all'");
    expect(screen).toContain('setConfirmClear(true)');
  });

  test('saved searches have a visible section and star controls', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    expect(screen).toContain('Saved searches');
    expect(screen).toContain('aria-pressed={isSaved}');
    expect(screen).toContain('removeSavedSearch');
    expect(screen).toContain('clearSavedSearches');
  });
  test('the current result query can be saved without leaving the result page', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    const results = read('src/components/search/SearchResults.jsx');
    expect(screen).toContain('onToggleSaveSearch');
    expect(screen).toContain('isQuerySaved=');
    expect(results).toContain('aria-pressed={isQuerySaved}');
  });
});

describe('search result controls', () => {
  test('active filters are individually removable', () => {
    const screen = read('src/screens/SearchScreen.jsx');
    const results = read('src/components/search/SearchResults.jsx');
    expect(screen).toContain('activeFilterChips');
    expect(screen).toContain('handleRemoveFilter');
    expect(results).toContain('onClick={() => onRemoveFilter?.(chip.key)}');
  });

  test('result tabs expose real tab semantics and keyboard navigation', () => {
    const results = read('src/components/search/SearchResults.jsx');
    expect(results).toContain('role="tablist"');
    expect(results).toContain('role="tab"');
    expect(results).toContain('role="tabpanel"');
    expect(results).toContain("['ArrowLeft', 'ArrowRight', 'Home', 'End']");
    expect(results).toContain('aria-controls="search-results-panel"');
  });

  test('freshness is reported without claiming a fabricated live index', () => {
    const hook = read('src/hooks/useSearch.js');
    const results = read('src/components/search/SearchResults.jsx');
    expect(hook).toContain('const [resultMeta, setResultMeta] = useState(null);');
    expect(hook).toContain('cached: Boolean(response.cached)');
    expect(results).toContain("resultMeta.cached ? 'Cached'");
    expect(results).toContain("resultMeta.source === 'algolia' ? 'Ranked live' : 'Fresh'");
  });

  test('no-results state offers clear-query and clear-filter recovery', () => {
    const results = read('src/components/search/SearchResults.jsx');
    expect(results).toContain('Clear filters');
    expect(results).toContain('Clear search');
    expect(results).toContain('Open Explore Hub');
  });
});

describe('Explore state and freshness', () => {
  test('scope is a validated URL parameter', () => {
    const screen = read('src/screens/ExploreScreen.jsx');
    expect(screen).toContain('const EXPLORE_SCOPE_IDS = new Set');
    expect(screen).toContain('useSearchParams()');
    expect(screen).toContain('nextParams.set("scope", nextScope)');
    expect(screen).toContain('handleScopeChange(tab.id)');
  });

  test('snapshot age is derived from a real saved timestamp', () => {
    const screen = read('src/screens/ExploreScreen.jsx');
    expect(screen).toContain('function formatSnapshotAge(savedAt, now)');
    expect(screen).toContain('const [snapshotAt, setSnapshotAt] = useState');
    expect(screen).toContain('setSnapshotAt(Date.now())');
    expect(screen).toContain('{snapshotLabel && (');
  });

  test('Explore reuses real recent searches', () => {
    const screen = read('src/screens/ExploreScreen.jsx');
    expect(screen).toContain('useSearchStore((state) => (Array.isArray(state.recent)');
    expect(screen).toContain('recentSearches.slice(0, 4)');
  });
});

describe('telemetry reaches a real sink', () => {
  test('search and Explore emit counters through metricsService', () => {
    const searchScreen = read('src/screens/SearchScreen.jsx');
    const explore = read('src/screens/ExploreScreen.jsx');
    expect(searchScreen).toContain("metricsService.incrementCounter('search_queries_total')");
    expect(searchScreen).toContain("metricsService.incrementCounter('search_result_clicks_total')");
    expect(explore).toContain('metricsService.incrementCounter("explore_refresh_total")');
    expect(explore).toContain('metricsService.incrementCounter("explore_scope_selected_total")');
  });
});
