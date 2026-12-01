// src/hooks/useSearch.js

import { useCallback, useEffect, useRef } from 'react';
import { useSearchStore } from '../store/searchStore';
import searchService from '../services/searchService';
import { debounce, normalizeQuery, isValidQuery, parseCategory } from '../lib/searchUtils';

export function useSearch() {
  const abortControllerRef = useRef(null);
  const requestSeqRef = useRef(0);
  
  const {
    query,
    results,
    suggestions,
    trending,
    recent,
    filters,
    loading,
    hasMore,
    selectedTab,
    isSearching,
    showSuggestions,
    setQuery,
    setResults,
    appendResults,
    setSuggestions,
    setTrending,
    addRecent,
    removeRecent,
    clearRecent,
    setFilters,
    resetFilters,
    setLoading,
    setHasMore,
    setCursor,
    setSelectedTab,
    setIsSearching,
    setIsFocused,
    setShowSuggestions,
    reset,
  } = useSearchStore();

  // Debounced search for suggestions
  const debouncedSearchSuggestions = useCallback(
    debounce(async (searchQuery) => {
      if (!isValidQuery(searchQuery)) {
        setSuggestions([]);
        return;
      }

      try {
        const normalized = normalizeQuery(searchQuery);
        const response = await searchService.getSuggestions(normalized);
        
        if (response.success) {
          setSuggestions(
            response.suggestions.map((text, index) => ({
              id: `suggestion-${index}`,
              text,
              type: 'suggestion',
            }))
          );
        }
      } catch (error) {
        console.error('[useSearch] Suggestions error:', error);
        setSuggestions([]);
      }
    }, 300),
    [setSuggestions]
  );

  // Main search function
  const search = useCallback(async (searchQuery = query, options = {}) => {
    // Cancel previous request and bump sequence token
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const reqSeq = ++requestSeqRef.current;

    const normalizedQuery = normalizeQuery(searchQuery);
    
    if (!isValidQuery(normalizedQuery)) {
      setResults([]);
      setLoading(false);
      setIsSearching(false);
      return;
    }

    setLoading(true);
    setIsSearching(true);
    setShowSuggestions(false);

    try {
      const category = parseCategory(selectedTab);
      const indices = category === 'all'
        ? ['users', 'posts', 'videos']
        : category === 'hashtags'
          ? ['posts', 'videos']
          : [category];

      const response = await searchService.search(normalizedQuery, {
        indices,
        hitsPerPage: 20,
        signal: controller.signal,
        ...options,
        facetFilters: options.facetFilters || buildFacetFilters(filters),
      });

      if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;

      if (response.success) {
        setResults(response.items || []);
        // `searchService.search` returns `hasMore`/`nextCursor` (not
        // `hasNextPage`/`cursor`). Reading the wrong keys left `hasMore` pinned
        // to `false`, so `SearchScreen`'s load-more never fired and `loadMore`
        // always passed a null cursor.
        setHasMore(response.hasMore || false);
        setCursor(response.nextCursor || null);
        addRecent(normalizedQuery);
      } else {
        setResults([]);
        setHasMore(false);
      }
    } catch (error) {
      if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
      if (error.name !== 'AbortError') {
        console.error('[useSearch] Search error:', error);
        setResults([]);
      }
    } finally {
      if (reqSeq === requestSeqRef.current) {
        setLoading(false);
        setIsSearching(false);
      }
    }
  }, [query, selectedTab, filters, setResults, setLoading, setIsSearching, setHasMore, setCursor, addRecent, setShowSuggestions]);

  // Load more results
  const loadMore = useCallback(async () => {
    if (loading || !hasMore) return;

    const reqSeq = ++requestSeqRef.current;
    const signal = abortControllerRef.current?.signal;
    setLoading(true);

    try {
      const normalizedQuery = normalizeQuery(query);
      const category = parseCategory(selectedTab);
      const indices = category === 'all'
        ? ['users', 'posts', 'videos']
        : category === 'hashtags'
          ? ['posts', 'videos']
          : [category];

      const response = await searchService.search(normalizedQuery, {
        indices,
        hitsPerPage: 20,
        signal,
        cursor: useSearchStore.getState().cursor,
        facetFilters: buildFacetFilters(filters),
      });

      if (signal?.aborted || reqSeq !== requestSeqRef.current) return;

      if (response.success) {
        appendResults(response.items || []);
        setHasMore(response.hasMore || false);
        setCursor(response.nextCursor || null);
      } else {
        setHasMore(false);
      }
    } catch (error) {
      if (signal?.aborted || reqSeq !== requestSeqRef.current) return;
      if (error.name !== 'AbortError') {
        console.error('[useSearch] Load more error:', error);
      }
    } finally {
      if (reqSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [loading, hasMore, query, selectedTab, filters, appendResults, setHasMore, setCursor, setLoading]);

  // Load trending content
  const loadTrending = useCallback(async () => {
    try {
      // Fetch trending hashtags
      const hashtagsResponse = await searchService.getFacetValues('posts', 'hashtags', '', {
        hitsPerPage: 10,
      });
      
      // Fetch trending creators
      const creatorsResponse = await searchService.search('', {
        indices: ['users'],
        hitsPerPage: 5,
        sortBy: 'followers_desc',
        facetFilters: ['isVerified:true'],
      });

      setTrending({
        hashtags: hashtagsResponse.success ? hashtagsResponse.facetValues.slice(0, 10) : [],
        creators: creatorsResponse.success ? creatorsResponse.items.slice(0, 10) : [],
      });
    } catch (error) {
      console.error('[useSearch] Load trending error:', error);
    }
  }, [setTrending]);

  // Update query and trigger suggestions
  const updateQuery = useCallback((newQuery) => {
    setQuery(newQuery);
    setShowSuggestions(newQuery.length > 0);
    debouncedSearchSuggestions(newQuery);
  }, [setQuery, setShowSuggestions, debouncedSearchSuggestions]);

  // Clear search
  const clearSearch = useCallback(() => {
    reset();
    setSuggestions([]);
  }, [reset, setSuggestions]);

  // Handle focus
  const handleFocus = useCallback(() => {
    setIsFocused(true);
    if (query.length > 0) {
      setShowSuggestions(true);
    }
  }, [setIsFocused, query, setShowSuggestions]);

  // Handle blur
  const handleBlur = useCallback(() => {
    setIsFocused(false);
    // Delay hiding suggestions to allow clicks
    setTimeout(() => setShowSuggestions(false), 200);
  }, [setIsFocused, setShowSuggestions]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // Load trending on mount only when trending store has no cached data yet
  useEffect(() => {
    const cur = useSearchStore.getState().trending;
    const hasTrending = Boolean(cur?.hashtags?.length || cur?.creators?.length);
    if (!hasTrending) {
      loadTrending();
    }
  }, [loadTrending]);

  return {
    // State
    query,
    results,
    suggestions,
    trending,
    recent,
    filters,
    loading,
    hasMore,
    selectedTab,
    isSearching,
    showSuggestions,
    
    // Actions
    search,
    loadMore,
    updateQuery,
    setQuery,
    setFilters,
    resetFilters,
    clearSearch,
    setTab: setSelectedTab,
    clearRecent,
    removeRecent,
    
    // Suggestions
    handleFocus,
    handleBlur,
    
    // Trending
    loadTrending,
    setTrending,
    
    // Voice search — real Web Speech API (where supported).
    voiceSearch: () => {
      return new Promise((resolve, reject) => {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { reject(new Error('Voice search is not supported in this browser.')); return; }
        const rec = new SR();
        rec.lang = 'en-US';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.onresult = (e) => resolve(e.results[0][0].transcript);
        rec.onerror = (e) => reject(new Error(e.error || 'Voice search failed.'));
        rec.onend = () => rec.abort && rec.abort();
        rec.start();
      });
    },
    // QR scan — real BarcodeDetector API (where supported).
    qrScan: async () => {
      if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
        throw new Error('QR scanning is not supported in this browser.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      try {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const video = document.createElement('video');
        video.srcObject = stream;
        await video.play();
        // Give the camera a moment to expose a frame.
        await new Promise((r) => setTimeout(r, 600));
        const codes = await detector.detect(video);
        stream.getTracks().forEach((t) => t.stop());
        if (!codes.length) throw new Error('No QR code found.');
        return codes[0].rawValue;
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop());
        throw err;
      }
    },
  };
}

// Build facet filters from filter state
function buildFacetFilters(filters) {
  const facetFilters = [];
  
  if (filters.contentType && filters.contentType !== 'all') {
    facetFilters.push(`type:${filters.contentType}`);
  }
  
  if (filters.verifiedOnly) {
    facetFilters.push('isVerified:true');
  }
  
  return facetFilters;
}

export default useSearch;
