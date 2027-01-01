// src/store/searchStore.js

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const DEFAULT_FILTERS = {
  contentType: 'all',
  date: 'any',
  sortBy: 'relevance',
  verifiedOnly: false,
};

export const useSearchStore = create(
  persist(
    (set, _get) => ({
      // Search state
      query: '',
      results: [],
      suggestions: [],
      trending: { hashtags: [], creators: [] },
      recent: [],
      saved: [],
      filters: DEFAULT_FILTERS,
      loading: false,
      hasMore: true,
      cursor: null,
      selectedTab: 'all',

      // UI state
      isSearching: false,
      isFocused: false,
      showSuggestions: false,

      // Actions
      setQuery: (query) => set({ query }),
      
      setResults: (results) => set((state) => ({
        results: typeof results === 'function' ? results(state.results) : results,
      })),
      
      appendResults: (newResults) => set((state) => {
        const seen = new Set(
          state.results.map((r) => `${r?.type || 'item'}:${r?.id || r?.objectID || ''}`)
        );
        const unique = (Array.isArray(newResults) ? newResults : []).filter((r) => {
          const key = `${r?.type || 'item'}:${r?.id || r?.objectID || ''}`;
          if (!r?.id && !r?.objectID) return true;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return { results: [...state.results, ...unique] };
      }),
      
      setSuggestions: (suggestions) => set((state) => ({
        suggestions: typeof suggestions === 'function' ? suggestions(state.suggestions) : suggestions,
      })),
      
      setTrending: (trending) => set((state) => ({
        trending: typeof trending === 'function' ? trending(state.trending) : trending,
      })),
      
      addRecent: (query) => set((state) => {
        const entry = typeof query === 'string' ? query.trim() : '';
        if (!entry) return { recent: state.recent };
        // Case-insensitive: "Cats" after "cats" is the same search, not a second row.
        const needle = entry.toLowerCase();
        const filtered = state.recent.filter((q) => q.toLowerCase() !== needle);
        return { recent: [entry, ...filtered].slice(0, 10) };
      }),
      
      removeRecent: (query) => set((state) => ({
        recent: state.recent.filter((q) => q.toLowerCase() !== String(query || '').trim().toLowerCase())
      })),
      
      clearRecent: () => set({ recent: [] }),

      saveSearch: (query) => set((state) => {
        const entry = typeof query === 'string' ? query.trim() : '';
        if (!entry) return { saved: state.saved };
        const needle = entry.toLowerCase();
        if (state.saved.some((q) => q.toLowerCase() === needle)) return { saved: state.saved };
        return { saved: [entry, ...state.saved].slice(0, 10) };
      }),

      removeSavedSearch: (query) => set((state) => ({
        saved: state.saved.filter((q) => q.toLowerCase() !== String(query || '').trim().toLowerCase())
      })),

      clearSavedSearches: () => set({ saved: [] }),
      
      setFilters: (filters) => set((state) => ({
        filters: { ...state.filters, ...filters }
      })),
      
      resetFilters: () => set({ filters: DEFAULT_FILTERS }),
      
      setLoading: (loading) => set({ loading }),
      
      setHasMore: (hasMore) => set({ hasMore }),
      
      setCursor: (cursor) => set({ cursor }),
      
      setSelectedTab: (tab) => set({ selectedTab: tab }),
      
      setIsSearching: (isSearching) => set({ isSearching }),
      
      setIsFocused: (isFocused) => set({ isFocused }),
      
      setShowSuggestions: (showSuggestions) => set({ showSuggestions }),
      
      reset: () => set({
        query: '',
        results: [],
        suggestions: [],
        loading: false,
        hasMore: true,
        cursor: null,
        selectedTab: 'all',
        isSearching: false,
        showSuggestions: false,
        filters: DEFAULT_FILTERS,
      }),

      clearSession: () => set({
        query: '',
        results: [],
        suggestions: [],
        trending: { hashtags: [], creators: [] },
        recent: [],
        saved: [],
        filters: DEFAULT_FILTERS,
        loading: false,
        hasMore: true,
        cursor: null,
        selectedTab: 'all',
        isSearching: false,
        isFocused: false,
        showSuggestions: false,
      }),
    }),
    {
      name: 'arvdoul-search-store',
      partialize: (state) => ({
        recent: state.recent,
        saved: state.saved,
        filters: state.filters,
      }),
    }
  )
);

export default useSearchStore;
