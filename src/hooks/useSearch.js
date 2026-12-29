// src/hooks/useSearch.js

import { logger as __log } from '../utils/Logger.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchStore } from '../store/searchStore';
import { useOptionalAuth } from '../context/AuthContextValue.js';
import searchService from '../services/searchService';
import { debounce, normalizeQuery, isValidQuery, parseCategory } from '../lib/searchUtils';
import { readWarmSearch, writeWarmSearch } from '../utils/localContentCache.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

export function useSearch() {
  const auth = useOptionalAuth();
  const viewerId = auth?.user?.uid || null;
  const abortControllerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const suggestionsSeqRef = useRef(0);
  const blurTimerRef = useRef(null);
  const [searchError, setSearchError] = useState(null);
  const [loadingTrending, setLoadingTrending] = useState(false);
  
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
  // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce returns a stable wrapper; the setter is its only dependency
  const debouncedSearchSuggestions = useCallback(
    debounce(async (searchQuery) => {
      const seq = ++suggestionsSeqRef.current;
      if (!isValidQuery(searchQuery)) {
        setSuggestions([]);
        return;
      }

      try {
        const normalized = normalizeQuery(searchQuery);
        const response = await searchService.getSuggestions(normalized, {
          userId: viewerId,
          skipDirectoryScan: true,
        });
        if (seq !== suggestionsSeqRef.current) return;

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
        if (seq !== suggestionsSeqRef.current) return;
        __log.error('[useSearch] Suggestions error:', error);
        setSuggestions([]);
      }
    }, 180),
    [setSuggestions, viewerId]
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
    const effectiveTab = options.tab || selectedTab;
    const category = parseCategory(effectiveTab);
    const allowCategoryBrowse = category !== 'all' || Boolean(options.allowEmpty);

    if (!isValidQuery(normalizedQuery) && !allowCategoryBrowse) {
      setResults([]);
      setLoading(false);
      setIsSearching(false);
      return;
    }

    const effectiveFilters = options.filters || filters;
    const effectiveViewer = options.userId ?? viewerId;
    const warmScopeKey = effectiveViewer || 'public';
    const isInitialPage = (!options.page || options.page === 0) && !options.cursor;
    const hasCustomFilters = Boolean(
      (effectiveFilters?.contentType && effectiveFilters.contentType !== 'all') ||
      effectiveFilters?.verifiedOnly ||
      (effectiveFilters?.sortBy && effectiveFilters.sortBy !== 'relevance')
    );
    const warmScope = isInitialPage && !hasCustomFilters
      ? `q:${category}:${normalizedQuery.slice(0, 60)}`
      : null;

    if (warmScope && !options.background) {
      const warm = readWarmSearch(warmScopeKey, warmScope);
      if (warm && Array.isArray(warm.items) && warm.items.length > 0) {
        setResults(warm.items);
      } else if (isInitialPage && !options.preserveExisting) {
        // Also check the broader 'all' warm snapshot for the same query so
        // switching to a sub-tab renders matching cached items on Frame 1.
        const allWarm = category !== 'all'
          ? readWarmSearch(warmScopeKey, `q:all:${normalizedQuery.slice(0, 60)}`)
          : null;
        if (allWarm && Array.isArray(allWarm.items) && allWarm.items.length > 0) {
          setResults(allWarm.items);
        }
      }
    }

    setLoading(true);
    setIsSearching(true);
    setShowSuggestions(false);
    setSearchError(null);

    try {
      const indices = category === 'all'
        ? ['users', 'posts', 'videos']
        : category === 'hashtags'
          ? ['posts', 'videos']
          : [category];

      const response = await searchService.search(normalizedQuery, {
        indices,
        hitsPerPage: 20,
        signal: controller.signal,
        filters: effectiveFilters,
        sortBy: options.sortBy || effectiveFilters?.sortBy,
        userId: effectiveViewer,
        ...options,
        facetFilters: options.facetFilters || buildFacetFilters(effectiveFilters),
      });

      if (controller.signal.aborted || reqSeq !== requestSeqRef.current || response?.aborted) return;

      if (response.success) {
        const items = response.items || [];
        setResults(items);
        setHasMore(response.hasMore || false);
        setCursor(response.nextCursor || null);
        setSearchError(null);
        if (warmScope && items.length > 0) {
          writeWarmSearch(warmScopeKey, warmScope, {
            items: items.slice(0, 20).map((it) => ({
              id: it.id,
              type: it.type,
              source: it.source,
              score: it.score,
              raw: it.raw ? {
                id: it.raw.id,
                objectID: it.raw.objectID,
                type: it.raw.type,
                title: it.raw.title,
                content: typeof it.raw.content === 'string' ? it.raw.content.slice(0, 220) : '',
                displayName: it.raw.displayName,
                name: it.raw.name,
                username: it.raw.username,
                authorId: it.raw.authorId,
                authorName: it.raw.authorName,
                authorUsername: it.raw.authorUsername,
                authorPhoto: it.raw.authorPhoto,
                photoURL: it.raw.photoURL,
                thumbnailUrl: it.raw.thumbnailUrl,
                location: it.raw.location,
                country: it.raw.country,
                state: it.raw.state,
                city: it.raw.city,
                isVerified: it.raw.isVerified,
                stats: it.raw.stats,
              } : null,
            })),
            savedAt: Date.now(),
          });
        }
        if (normalizedQuery) {
          addRecent(normalizedQuery);
        }
      } else {
        setResults([]);
        setHasMore(false);
        setSearchError('Search could not complete. Please try again.');
      }
    } catch (error) {
      if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
      if (error.name !== 'AbortError') {
        __log.error('[useSearch] Search error:', error);
        setResults([]);
        setSearchError(error?.message || 'Search failed. Please try again.');
      }
    } finally {
      if (reqSeq === requestSeqRef.current) {
        setLoading(false);
        setIsSearching(false);
      }
    }
  }, [query, selectedTab, filters, viewerId, setResults, setLoading, setIsSearching, setHasMore, setCursor, addRecent, setShowSuggestions]);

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

      const rawCursor = useSearchStore.getState().cursor;
      const isFallbackCursor = typeof rawCursor === 'string' && rawCursor.startsWith('fc_');
      const fallbackMeta = isFallbackCursor ? searchService.takeFallbackCursor(rawCursor) : null;
      const resolvedCursorByIndex = fallbackMeta && 'cursorByIndex' in fallbackMeta
        ? fallbackMeta.cursorByIndex
        : fallbackMeta;
      const resolvedPage = isFallbackCursor
        ? (Number.isFinite(fallbackMeta?.nextPage) ? fallbackMeta.nextPage : 0)
        : (Number(rawCursor) || 0);
      const response = await searchService.search(normalizedQuery, {
        indices,
        hitsPerPage: 20,
        signal,
        cursor: rawCursor,
        cursorByIndex: resolvedCursorByIndex || null,
        windowStartPage: Number.isFinite(fallbackMeta?.windowStartPage) ? fallbackMeta.windowStartPage : undefined,
        page: resolvedPage,
        filters,
        sortBy: filters?.sortBy,
        userId: viewerId,
        facetFilters: buildFacetFilters(filters),
        immediate: true,
      });

      if (signal?.aborted || reqSeq !== requestSeqRef.current || response?.aborted) return;

      if (response.success) {
        appendResults(response.items || []);
        setHasMore(response.hasMore || false);
        setCursor(response.nextCursor || null);
      } else {
        setHasMore(false);
        setSearchError('Could not load more results. Please try again.');
      }
    } catch (error) {
      if (signal?.aborted || reqSeq !== requestSeqRef.current) return;
      if (error.name !== 'AbortError') {
        __log.error('[useSearch] Load more error:', error);
        setSearchError(error?.message || 'Could not load more results. Please try again.');
      }
    } finally {
      if (reqSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [loading, hasMore, query, selectedTab, filters, viewerId, appendResults, setHasMore, setCursor, setLoading, setSearchError]);

  // Load trending content
  const loadTrending = useCallback(async () => {
    setLoadingTrending(true);
    try {
      // A provider that never settles must not leave the rails shimmering
      // forever; time out to the last warm/empty rail.
      const [hashtagsResponse, creatorsResponse] = await raceWithTimeout(
        Promise.all([
          searchService.getFacetValues('posts', 'hashtags', '', {
            hitsPerPage: 10,
          }),
          searchService.search('', {
            indices: ['users'],
            hitsPerPage: 8,
            sortBy: 'followers_desc',
            userId: viewerId,
            immediate: true,
            background: true,
          }),
        ]),
        8000,
        { timeoutError: 'Trending search timed out' }
      );

      const normalizedCreators = creatorsResponse?.success && Array.isArray(creatorsResponse.items)
        ? creatorsResponse.items.slice(0, 10).map((item) => (
            item?.raw
              ? {
                  ...item.raw,
                  id: item.id || item.raw.id || item.raw.objectID,
                  uid: item.id || item.raw.uid || item.raw.id || item.raw.objectID,
                  followers: item.raw.followers ?? item.raw.followerCount ?? null,
                }
              : item
          ))
        : [];

      const nextTrending = {
        hashtags: hashtagsResponse?.success ? hashtagsResponse.facetValues.slice(0, 10) : [],
        creators: normalizedCreators,
      };
      setTrending(nextTrending);
      writeWarmSearch(viewerId || 'public', 'trending', nextTrending);
    } catch (error) {
      __log.error('[useSearch] Load trending error:', error);
    } finally {
      setLoadingTrending(false);
    }
  }, [setTrending, viewerId]);

  // Update query and trigger suggestions
  const updateQuery = useCallback((newQuery, opts = {}) => {
    setQuery(newQuery);
    if (opts?.skipSuggestions || !newQuery) {
      suggestionsSeqRef.current += 1;
      setShowSuggestions(false);
      if (!newQuery) setSuggestions([]);
      return;
    }
    setShowSuggestions(newQuery.length > 0);
    debouncedSearchSuggestions(newQuery);
  }, [setQuery, setShowSuggestions, setSuggestions, debouncedSearchSuggestions]);

  // Clear search
  const clearSearch = useCallback(() => {
    suggestionsSeqRef.current += 1;
    requestSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    reset();
    setSuggestions([]);
  }, [reset, setSuggestions]);

  // Handle focus
  const handleFocus = useCallback(() => {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    setIsFocused(true);
    if (query.length > 0) {
      setShowSuggestions(true);
    }
  }, [setIsFocused, query, setShowSuggestions]);

  // Handle blur
  const handleBlur = useCallback(() => {
    setIsFocused(false);
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
    }
    // Delay hiding suggestions to allow clicks
    blurTimerRef.current = setTimeout(() => {
      blurTimerRef.current = null;
      setShowSuggestions(false);
    }, 200);
  }, [setIsFocused, setShowSuggestions]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      suggestionsSeqRef.current += 1;
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // Seed the trending rail from the device cache before the network call so
  // Search paints on frame 1.
  useEffect(() => {
    const scopeKey = viewerId || 'public';
    const cur = useSearchStore.getState().trending;
    const hasTrending = Boolean(cur?.hashtags?.length || cur?.creators?.length);
    if (hasTrending) return;
    const warm = readWarmSearch(scopeKey, 'trending');
    if (warm && (warm.hashtags?.length || warm.creators?.length)) setTrending(warm);
  }, [viewerId, setTrending]);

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
    loadingTrending,
    hasMore,
    selectedTab,
    isSearching,
    showSuggestions,
    searchError,
    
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
