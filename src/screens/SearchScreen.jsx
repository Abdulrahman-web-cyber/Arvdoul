// src/screens/SearchScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { memo, useCallback, useState, useEffect, useMemo, useRef } from "react";
import { motion } from 'framer-motion';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Video, Users, FileText, Image, Radio, Calendar, BarChart2,
  HelpCircle, Hash, Music, MapPin, Clock, X, Search, SlidersHorizontal, Mic,
  Film, Flame, MessageSquare, Compass, ArrowUpRight, Star
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { getUserService } from '../services/userService';
import { getStoryService } from '../services/storyService.js';
import { toast } from 'sonner';
import { useSearch } from '../hooks/useSearch';
import { useSearchStore, DEFAULT_FILTERS as DEFAULT_SEARCH_FILTERS } from '../store/searchStore';
import {
  applyFollowerDeltaToSearchResults,
  bumpUserFollowerRecord,
  computeFollowFollowerDelta,
} from '../lib/followCountSync.js';
import { cn } from '../lib/utils';
import SearchSuggestions from '../components/search/SearchSuggestions';
import SearchResults from '../components/search/SearchResults';
import TrendingSection from '../components/search/TrendingSection';
import CreatorCarousel from '../components/search/CreatorCarousel';
import SearchFilters from '../components/search/SearchFilters';
import SponsoredPostCard from '../components/Ads/SponsoredPostCard';
import { BRAND_GRADIENT, brandRgba } from '../design-system/tokens.js';
import ErrorState from '../design-system/ErrorState.jsx';
import { useFeatureFlag } from '../hooks/useFeatureFlag.js';
import { prefetchRoute } from '../utils/routePrefetcher.js';
import metricsService from '../services/metricsService.js';

const CATEGORIES = [
  { id: 'videos', label: 'Videos', icon: Video },
  { id: 'people', label: 'People', icon: Users },
  { id: 'posts', label: 'Posts', icon: FileText },
  { id: 'images', label: 'Images', icon: Image },
  { id: 'communities', label: 'Communities', icon: Users },
  { id: 'live', label: 'Live', icon: Radio },
  { id: 'events', label: 'Events', icon: Calendar },
  { id: 'polls', label: 'Polls', icon: BarChart2 },
  { id: 'questions', label: 'Questions', icon: HelpCircle },
  { id: 'hashtags', label: 'Hashtags', icon: Hash },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'places', label: 'Places', icon: MapPin },
];

const VALID_SEARCH_TABS = new Set(['all', ...CATEGORIES.map((c) => c.id)]);
const VALID_CONTENT_TYPES = new Set(['all', 'people', 'posts', 'videos', 'images', 'communities', 'live', 'events', 'polls', 'questions', 'hashtags']);
const VALID_DATE_FILTERS = new Set(['any', 'today', 'week', 'month', 'year']);
const VALID_SORT_ORDERS = new Set(['relevance', 'newest', 'oldest', 'popular', 'viewed', 'commented']);

function buildSearchUrlStateKey(q, tab, filters) {
  return JSON.stringify({
    q: String(q || '').trim(),
    tab: tab && tab !== 'all' ? tab : '',
    contentType: filters?.contentType && filters.contentType !== 'all' ? filters.contentType : '',
    date: filters?.date && filters.date !== 'any' ? filters.date : '',
    sortBy: filters?.sortBy && filters.sortBy !== 'relevance' ? filters.sortBy : '',
    verifiedOnly: Boolean(filters?.verifiedOnly),
  });
}

const DISCOVERY_ITEMS = [
  { id: 'reels', title: 'Sparks', subtitle: 'Short-form vertical video', key: 'videos' },
  { id: 'creators', title: 'People', subtitle: 'Global citizens & creators', key: 'people' },
  { id: 'posts', title: 'Public Posts', subtitle: 'Discussions & moments', key: 'posts' },
  { id: 'communities', title: 'Communities', subtitle: 'Shared interest hubs', key: 'communities' },
];

/**
 * Search Screen Component - Spotlight & Liquid Glass Discovery
 */
const SearchScreen = memo(() => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const lastHandledUrlStateRef = useRef(null);
  const { user } = useAuth();
  const { hasTopAppBar } = useLayoutChrome();
  const { motionEnabled } = useAdaptiveMaterial();
  const searchAdsEnabled = useFeatureFlag('search.sponsored_ads');
  const adDeliveryEnabled = useFeatureFlag('ads.campaign_delivery');

  const {
    query,
    results,
    suggestions,
    trending,
    setTrending,
    recent,
    filters,
    loading,
    loadingTrending,
    hasMore,
    selectedTab,
    showSuggestions,
    searchError,
    resultMeta,
    search,
    loadMore,
    updateQuery,
    setFilters,
    resetFilters,
    clearSearch,
    setTab,
    clearRecent,
    removeRecent,
    handleFocus,
    handleBlur,
    voiceSearch,
  } = useSearch();
  const savedSearches = useSearchStore((state) => (Array.isArray(state.saved) ? state.saved : []));
  const saveSearch = useSearchStore((state) => state.saveSearch);
  const removeSavedSearch = useSearchStore((state) => state.removeSavedSearch);
  const clearSavedSearches = useSearchStore((state) => state.clearSavedSearches);

  const [showFilters, setShowFilters] = useState(false);
  const searchInputRef = useRef(null);
  const [hasSearched, setHasSearched] = useState(() =>
    Boolean((searchParams.get('q') || '').trim() || (results?.length > 0 && (query?.trim() || selectedTab !== 'all')))
  );
  const [isListening, setIsListening] = useState(false);
  const [followBusyIds, setFollowBusyIds] = useState(() => new Set());
  const [followStateByUserId, setFollowStateByUserId] = useState({});
  const followStateRef = useRef({});
  const trendingCreatorsRef = useRef([]);
  trendingCreatorsRef.current = Array.isArray(trending?.creators) ? trending.creators : [];
  const [vibeRingMap, setVibeRingMap] = useState(() => new Map());
  const vibeRingCheckedRef = useRef(new Set());

  const handleOpenVibe = useCallback((vibeUserId) => {
    if (vibeUserId) {
      navigate('/stories', { state: { vibeUserId } });
    }
  }, [navigate]);

  const showingResults = Boolean(hasSearched && (query.trim() || selectedTab !== 'all' || activeFilterCount > 0));

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters?.contentType && filters.contentType !== 'all') count++;
    if (filters?.date && filters.date !== 'any') count++;
    if (filters?.sortBy && filters.sortBy !== 'relevance') count++;
    if (filters?.verifiedOnly) count++;
    return count;
  }, [filters]);

  const activeFilterChips = useMemo(() => {
    const chips = [];
    if (filters?.contentType && filters.contentType !== 'all') {
      const label = CATEGORIES.find((c) => c.id === filters.contentType)?.label || filters.contentType;
      chips.push({ key: 'contentType', label: `Type: ${label}` });
    }
    if (filters?.date && filters.date !== 'any') {
      const labels = { today: 'Today', week: 'This week', month: 'This month', year: 'This year' };
      chips.push({ key: 'date', label: labels[filters.date] || filters.date });
    }
    if (filters?.sortBy && filters.sortBy !== 'relevance') {
      const labels = { newest: 'Newest', oldest: 'Oldest', popular: 'Most liked', viewed: 'Most viewed', commented: 'Most commented' };
      chips.push({ key: 'sortBy', label: labels[filters.sortBy] || filters.sortBy });
    }
    if (filters?.verifiedOnly) chips.push({ key: 'verifiedOnly', label: 'Verified only' });
    return chips;
  }, [filters]);

  const urlQueryParam = (searchParams.get('q') || '').trim();
  const urlTabParam = (searchParams.get('tab') || '').trim();
  const urlFilters = useMemo(() => {
    const contentType = searchParams.get('type');
    const date = searchParams.get('date');
    const sortBy = searchParams.get('sort');
    const verified = searchParams.get('verified');
    return {
      contentType: VALID_CONTENT_TYPES.has(contentType) ? contentType : 'all',
      date: VALID_DATE_FILTERS.has(date) ? date : 'any',
      sortBy: VALID_SORT_ORDERS.has(sortBy) ? sortBy : 'relevance',
      verifiedOnly: verified === '1' || verified === 'true',
    };
  }, [searchParams]);
  const urlHasFilters = Boolean(urlFilters.contentType !== 'all' || urlFilters.date !== 'any'
    || urlFilters.sortBy !== 'relevance' || urlFilters.verifiedOnly);
  const urlStateKey = useMemo(
    () => buildSearchUrlStateKey(urlQueryParam, urlTabParam, urlFilters),
    [urlQueryParam, urlTabParam, urlFilters]
  );

  const writeUrlState = useCallback(({
    q = query,
    tab = selectedTab,
    filters: nextFilters = filters,
    replace = true,
  } = {}) => {
    const nextParams = new URLSearchParams();
    const trimmed = String(q || '').trim();
    if (trimmed) nextParams.set('q', trimmed);
    if (tab && tab !== 'all') nextParams.set('tab', tab);
    if (nextFilters?.contentType && nextFilters.contentType !== 'all') nextParams.set('type', nextFilters.contentType);
    if (nextFilters?.date && nextFilters.date !== 'any') nextParams.set('date', nextFilters.date);
    if (nextFilters?.sortBy && nextFilters.sortBy !== 'relevance') nextParams.set('sort', nextFilters.sortBy);
    if (nextFilters?.verifiedOnly) nextParams.set('verified', '1');
    lastHandledUrlStateRef.current = buildSearchUrlStateKey(trimmed, tab, nextFilters);
    setSearchParams(nextParams, { replace });
  }, [query, selectedTab, filters, setSearchParams]);

  useEffect(() => {
    if (lastHandledUrlStateRef.current === urlStateKey) return;
    lastHandledUrlStateRef.current = urlStateKey;
    const hasUrlState = Boolean(urlQueryParam || urlTabParam || urlHasFilters);
    if (!hasUrlState) {
      // Navigating to bare /search must not reuse the previous query/results
      // from the persisted store.
      clearSearch();
      setHasSearched(false);
      return;
    }
    const nextTab = VALID_SEARCH_TABS.has(urlTabParam)
      ? urlTabParam
      : (urlFilters.contentType !== 'all'
        ? urlFilters.contentType
        : (urlQueryParam.startsWith('#') ? 'hashtags' : 'all'));
    const effectiveFilters = urlHasFilters ? urlFilters : DEFAULT_SEARCH_FILTERS;
    setTab(nextTab);
    setFilters(effectiveFilters);
    updateQuery(urlQueryParam);
    search(urlQueryParam, {
      tab: nextTab,
      filters: effectiveFilters,
      immediate: true,
      allowEmpty: Boolean(urlTabParam || urlHasFilters),
      userId: user?.uid,
    });
    setHasSearched(true);
    if (urlQueryParam) {
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: urlQueryParam }));
    }
  }, [urlStateKey, urlQueryParam, urlTabParam, urlHasFilters, urlFilters, updateQuery, setTab, setFilters, search, user?.uid, clearSearch]);

  const handleRemoveFilter = useCallback((key) => {
    const defaults = { contentType: 'all', date: 'any', sortBy: 'relevance', verifiedOnly: false };
    if (!(key in defaults)) return;
    const nextFilters = { ...filters, [key]: defaults[key] };
    setFilters(nextFilters);
    const nextTab = nextFilters.contentType !== 'all' ? nextFilters.contentType : selectedTab;
    if (nextFilters.contentType !== selectedTab) setTab(nextTab);
    writeUrlState({ q: query, tab: nextTab, filters: nextFilters });
    if (query.trim() || nextTab !== 'all') {
      search(query, {
        tab: nextTab,
        filters: nextFilters,
        immediate: true,
        allowEmpty: nextTab !== 'all',
        userId: user?.uid,
      });
      setHasSearched(true);
    }
  }, [filters, selectedTab, query, setFilters, setTab, writeUrlState, search, user?.uid]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const searchFnRef = useRef(search);
  searchFnRef.current = search;
  const updateQueryRef = useRef(updateQuery);
  updateQueryRef.current = updateQuery;
  const userIdRef = useRef(user?.uid || null);
  userIdRef.current = user?.uid || null;
  const selectedTabRef = useRef(selectedTab);
  selectedTabRef.current = selectedTab;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const writeUrlStateRef = useRef(writeUrlState);
  writeUrlStateRef.current = writeUrlState;
  const handleFocusRef = useRef(handleFocus);
  handleFocusRef.current = handleFocus;
  const handleBlurRef = useRef(handleBlur);
  handleBlurRef.current = handleBlur;

  useEffect(() => {
    const handleQueryChange = (e) => {
      const newQ = e.detail ?? '';
      const trimmed = String(newQ).trim();
      const valid = trimmed.startsWith('@') || trimmed.startsWith('#')
        ? trimmed.slice(1).trim().length >= 1
        : trimmed.length >= 2;
      updateQueryRef.current(newQ, { skipSuggestions: valid });
      if (valid) {
        searchFnRef.current(newQ, { debounce: true, userId: userIdRef.current });
        setHasSearched(true);
      } else {
        setHasSearched(false);
      }
    };

    const handleSearchSubmit = (e) => {
      const q = e.detail || queryRef.current;
      if (q && String(q).trim()) {
        searchFnRef.current(q, { immediate: true, allowEmpty: true, userId: userIdRef.current });
        setHasSearched(true);
        writeUrlStateRef.current({ q, tab: selectedTabRef.current, filters: filtersRef.current });
        metricsService.incrementCounter('search_queries_total');
      }
    };

    const handleToggleFilters = () => {
      setShowFilters((prev) => !prev);
    };

    const onTopBarFocus = () => handleFocusRef.current?.();
    const onTopBarBlur = () => handleBlurRef.current?.();

    window.addEventListener('arvdoul:search_query', handleQueryChange);
    window.addEventListener('arvdoul:search_submit', handleSearchSubmit);
    window.addEventListener('arvdoul:toggle_search_filters', handleToggleFilters);
    window.addEventListener('arvdoul:search_input_focus', onTopBarFocus);
    window.addEventListener('arvdoul:search_input_blur', onTopBarBlur);

    return () => {
      window.removeEventListener('arvdoul:search_query', handleQueryChange);
      window.removeEventListener('arvdoul:search_submit', handleSearchSubmit);
      window.removeEventListener('arvdoul:toggle_search_filters', handleToggleFilters);
      window.removeEventListener('arvdoul:search_input_focus', onTopBarFocus);
      window.removeEventListener('arvdoul:search_input_blur', onTopBarBlur);
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      prefetchRoute('/explore');
      prefetchRoute('/profile/view');
      prefetchRoute('/post/view');
    }, 150);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('arvdoul:search_header_state', {
        detail: {
          filtersActive: showFilters || activeFilterCount > 0,
          activeFilterCount,
        },
      })
    );
  }, [showFilters, activeFilterCount]);

  // Batch-hydrate follow status for trending creators
  const trendingCreatorIds = Array.isArray(trending?.creators)
    ? trending.creators.map((c) => c.id || c.uid).filter(Boolean).join(',')
    : '';
  useEffect(() => {
    if (!user?.uid || !trendingCreatorIds) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const ids = trendingCreatorIds.split(',');
        const states = await getUserService().getFollowStates(user.uid, ids);
        if (cancelled) return;
        setTrending((prev) => {
          if (!prev || !Array.isArray(prev.creators)) return prev;
          return {
            ...prev,
            creators: prev.creators.map((c) => {
              const state = states.get(c.id || c.uid);
              return {
                ...c,
                isFollowing: Boolean(state?.isFollowing),
                isFollower: Boolean(state?.isFollower),
                requestStatus: state?.requestStatus ?? null,
              };
            }),
          };
        });
      } catch (err) {
        __log.warn('[SearchScreen] follow-state hydration failed', err?.message);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.uid, trendingCreatorIds, setTrending]);

  // Batch-hydrate follow status for user search results
  const searchResultUserIds = useMemo(() => {
    if (!Array.isArray(results)) return '';
    return results
      .filter((r) => {
        const t = String(r?.type || r?.raw?.type || '').toLowerCase();
        return t === 'user' || t === 'users' || t === 'people' || t === 'citizen' || t === 'profile';
      })
      .map((r) => r.id || r.raw?.id || r.raw?.objectID)
      .filter((id) => id && id !== user?.uid)
      .join(',');
  }, [results, user?.uid]);

  useEffect(() => {
    if (!user?.uid || !searchResultUserIds) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const ids = [...new Set(searchResultUserIds.split(',').filter(Boolean))];
        const states = await getUserService().getFollowStates(user.uid, ids);
        if (cancelled) return;
        const mapped = {};
        for (const id of ids) {
          const s = states.get(id);
          if (!s) continue;
          mapped[id] = s.isFollowing
            ? 'following'
            : s.requestStatus === 'pending'
              ? 'requested'
              : s.isFollower
                ? 'follow_back'
                : 'none';
        }
        followStateRef.current = { ...followStateRef.current, ...mapped };
        setFollowStateByUserId((prev) => ({ ...prev, ...mapped }));
      } catch (err) {
        __log.warn('[SearchScreen] result follow-state hydration failed', err?.message);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.uid, searchResultUserIds]);

  const resultAuthorIds = useMemo(() => {
    if (!Array.isArray(results)) return '';
    return results
      .map((r) => r?.authorId || r?.userId || r?.raw?.authorId || r?.raw?.userId)
      .filter(Boolean)
      .join(',');
  }, [results]);

  useEffect(() => {
    vibeRingCheckedRef.current = new Set();
    setVibeRingMap(new Map());
  }, [user?.uid]);

  useEffect(() => {
    const candidateIds = new Set();
    trendingCreatorIds.split(',').filter(Boolean).forEach((id) => candidateIds.add(id));
    searchResultUserIds.split(',').filter(Boolean).forEach((id) => candidateIds.add(id));
    resultAuthorIds.split(',').filter(Boolean).forEach((id) => candidateIds.add(id));
    const pendingIds = Array.from(candidateIds).filter((id) => !vibeRingCheckedRef.current.has(id)).slice(0, 40);
    if (pendingIds.length === 0) return undefined;

    let cancelled = false;
    pendingIds.forEach((id) => vibeRingCheckedRef.current.add(id));
    getStoryService()
      .getUserVibeRingStates(pendingIds, user?.uid || null)
      .then((resMap) => {
        if (cancelled || !(resMap instanceof Map) || resMap.size === 0) return;
        setVibeRingMap((prev) => {
          const next = new Map(prev);
          resMap.forEach((val, k) => next.set(k, val));
          return next;
        });
      })
      .catch(() => {
        pendingIds.forEach((id) => vibeRingCheckedRef.current.delete(id));
      });
    return () => { cancelled = true; };
  }, [user?.uid, trendingCreatorIds, searchResultUserIds, resultAuthorIds]);

  const applySearchFollowTransition = useCallback((targetUserId, rawNextState, isFollowerFlag) => {
    if (!targetUserId || !rawNextState) return;
    let prevState = followStateRef.current?.[targetUserId];
    if (!prevState) {
      const existingCreator = trendingCreatorsRef.current.find((c) => (c.id || c.uid) === targetUserId);
      if (existingCreator) {
        prevState = existingCreator.isFollowing
          ? 'following'
          : existingCreator.requestStatus === 'pending'
            ? 'requested'
            : existingCreator.isFollower
              ? 'follow_back'
              : 'none';
      } else {
        prevState = 'none';
      }
    }

    const nextState =
      rawNextState === 'none' &&
      typeof isFollowerFlag !== 'boolean' &&
      prevState === 'follow_back'
        ? 'follow_back'
        : rawNextState;

    const delta = computeFollowFollowerDelta(prevState, nextState);
    const isFollowing = nextState === 'following';
    const requestStatus = nextState === 'requested' ? 'pending' : null;

    followStateRef.current = {
      ...followStateRef.current,
      [targetUserId]: nextState,
    };
    setFollowStateByUserId((prev) => ({
      ...prev,
      [targetUserId]: nextState,
    }));

    setTrending((prev) => {
      if (!prev || !Array.isArray(prev.creators)) return prev;
      let touched = false;
      const nextCreators = prev.creators.map((c) => {
        if ((c.id || c.uid) !== targetUserId) return c;
        touched = true;
        const base = delta !== 0 ? bumpUserFollowerRecord(c, delta) : c;
        return {
          ...base,
          isFollowing,
          requestStatus,
          ...(typeof isFollowerFlag === 'boolean' ? { isFollower: isFollowerFlag } : {}),
        };
      });
      return touched ? { ...prev, creators: nextCreators } : prev;
    });

    if (delta !== 0) {
      const store = useSearchStore.getState();
      const updatedResults = applyFollowerDeltaToSearchResults(store.results, targetUserId, delta);
      if (updatedResults !== store.results) {
        store.setResults(updatedResults);
      }
    }
  }, [setTrending]);

  useEffect(() => {
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      if (detail.actorUserId && user?.uid && detail.actorUserId !== user.uid) return;
      applySearchFollowTransition(detail.targetUserId, detail.followState, detail.isFollower);
    };
    const onAuthorHidden = (evt) => {
      const detail = evt?.detail || {};
      const hiddenId = detail.targetId;
      if (!hiddenId) return;
      const unhideActions = new Set(['unblock', 'unmute', 'unrestrict']);
      if (unhideActions.has(detail.action)) {
        // The result page was filtered locally; refresh it so the now-visible
        // author can return without a manual re-search.
        if (query.trim() && hasSearched) search(query, { immediate: true, userId: user?.uid });
        return;
      }
      if (detail.action === 'block' || detail.action === 'mute' || detail.action === 'restrict') {
        setTrending((prev) => {
          if (!prev || !Array.isArray(prev.creators)) return prev;
          return {
            ...prev,
            creators: prev.creators.filter((c) => (c.id || c.uid) !== hiddenId),
          };
        });
        const store = useSearchStore.getState();
        const belongsToHidden = (item) => {
          if (!item) return false;
          const raw = item.raw || {};
          const owner = item.authorId || item.userId || item.creator?.id || item.uid
            || raw.authorId || raw.ownerId || raw.userId || raw.creatorId || raw.uid
            || ((item.type === 'user' || item.type === 'people') ? item.id : null);
          return owner === hiddenId;
        };
        store.setResults(store.results.filter((item) => !belongsToHidden(item)));
        store.setSuggestions(store.suggestions.filter((item) => !belongsToHidden(item)));
      }
    };
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    window.addEventListener('arvdoul:author_hidden', onAuthorHidden);
    return () => {
      window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
      window.removeEventListener('arvdoul:author_hidden', onAuthorHidden);
    };
  }, [setTrending, user?.uid, applySearchFollowTransition, query, hasSearched, search]);

  const handleSearch = useCallback((searchQuery = query) => {
    if (searchQuery.trim() || selectedTab !== 'all') {
      search(searchQuery, { immediate: true, userId: user?.uid });
      setHasSearched(true);
      writeUrlState({ q: searchQuery, tab: selectedTab, filters });
      metricsService.incrementCounter('search_queries_total');
      handleBlur();
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: searchQuery }));
    }
  }, [query, selectedTab, search, user?.uid, handleBlur, writeUrlState, filters]);

  const handleClearSearch = useCallback(() => {
    clearSearch();
    setHasSearched(false);
    writeUrlState({ q: '', tab: 'all', filters: DEFAULT_SEARCH_FILTERS });
    window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: '' }));
  }, [clearSearch, writeUrlState]);

  const handleClearFilters = useCallback(() => {
    resetFilters();
    const cleared = { contentType: 'all', date: 'any', sortBy: 'relevance', verifiedOnly: false };
    writeUrlState({ q: query, tab: selectedTab, filters: cleared });
    if (query.trim() || selectedTab !== 'all') {
      search(query, {
        tab: selectedTab,
        filters: cleared,
        immediate: true,
        allowEmpty: selectedTab !== 'all',
        userId: user?.uid,
      });
    }
  }, [resetFilters, query, selectedTab, search, user?.uid, writeUrlState]);

  useEffect(() => {
    const onShortcut = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== '/') return;
      const tag = String(event.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || event.target?.isContentEditable) return;
      const input = searchInputRef.current || document.getElementById('arvdoul-topbar-search-input');
      if (!input) return;
      event.preventDefault();
      input.focus();
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);

  const handleSuggestionSelect = useCallback((text, isEscape) => {
    if (isEscape) {
      handleBlur();
      return;
    }
    if (text) {
      const nextTab = String(text).trim().startsWith('#') ? 'hashtags' : 'all';
      setTab(nextTab);
      updateQuery(text);
      search(text, { tab: nextTab, immediate: true, userId: user?.uid });
      setHasSearched(true);
      writeUrlState({ q: text, tab: nextTab, filters });
      metricsService.incrementCounter('search_queries_total');
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: text }));
    }
    handleBlur();
  }, [updateQuery, search, setTab, handleBlur, user?.uid, writeUrlState, filters]);

  const handleCategoryClick = useCallback((categoryId) => {
    setTab(categoryId);
    search(query, { tab: categoryId, immediate: true, allowEmpty: true, userId: user?.uid });
    setHasSearched(true);
    writeUrlState({ q: query, tab: categoryId, filters });
    metricsService.incrementCounter('search_tab_selected_total');
  }, [query, setTab, search, user?.uid, writeUrlState, filters]);

  const handleTabChange = useCallback((nextTab) => {
    setTab(nextTab);
    search(query, { tab: nextTab, immediate: true, allowEmpty: nextTab !== 'all', userId: user?.uid });
    setHasSearched(true);
    writeUrlState({ q: query, tab: nextTab, filters });
    metricsService.incrementCounter('search_tab_selected_total');
  }, [query, setTab, search, user?.uid, writeUrlState, filters]);

  const handleApplyFilters = useCallback((nextFilters) => {
    setFilters(nextFilters);
    const nextTab = nextFilters?.contentType || selectedTab;
    if (nextFilters?.contentType && nextFilters.contentType !== selectedTab) {
      setTab(nextFilters.contentType);
    }
    writeUrlState({ q: query, tab: nextTab, filters: nextFilters });
    metricsService.incrementCounter('search_filters_applied_total');
    if (hasSearched || query.trim() || nextTab !== 'all') {
      search(query, {
        tab: nextTab,
        filters: nextFilters,
        immediate: true,
        allowEmpty: nextTab !== 'all',
        userId: user?.uid,
      });
      setHasSearched(true);
    }
  }, [setFilters, setTab, hasSearched, query, selectedTab, search, user?.uid, writeUrlState]);

  const handleVoiceSearch = useCallback(async () => {
    if (isListening) return;
    setIsListening(true);
    try {
      const transcript = await voiceSearch();
      const text = String(transcript || '').trim();
      if (text) {
        updateQuery(text);
        search(text, { immediate: true, userId: user?.uid });
        setHasSearched(true);
        writeUrlState({ q: text, tab: selectedTab, filters });
        metricsService.incrementCounter('search_voice_queries_total');
        window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: text }));
      }
    } catch (err) {
      toast.error(err?.message || 'Voice search is unavailable.');
    } finally {
      setIsListening(false);
    }
  }, [isListening, voiceSearch, updateQuery, search, user?.uid, writeUrlState, selectedTab, filters]);

  const handleResultClick = useCallback((result) => {
    const item = result?.raw && typeof result.raw === 'object' ? { ...result.raw, ...result } : result;
    if (!item) return;
    metricsService.incrementCounter('search_result_clicks_total');
    const targetId = item.canonicalPostId || item.id || item.objectID;
    const type = String(item.type || '').toLowerCase();
    switch (type) {
      case 'user':
      case 'users':
      case 'people':
      case 'citizen':
      case 'profile':
        if (targetId) navigate(`/profile/${targetId}`);
        break;
      case 'video':
      case 'videos':
      case 'spark':
      case 'sparks':
      case 'reel':
      case 'reels':
        if (targetId) navigate(`/sparks/${targetId}`);
        break;
      case 'community':
      case 'communities':
      case 'group':
        if (targetId) navigate(`/community/${targetId}`);
        break;
      case 'event':
      case 'events':
        if (item._isPostEvent || item.authorId) {
          if (targetId) navigate(`/post/${targetId}`);
        } else if (targetId) {
          navigate(`/event/${targetId}`);
        }
        break;
      case 'live':
        navigate(targetId ? `/live?stream=${encodeURIComponent(targetId)}` : '/live');
        break;
      case 'hashtag': {
        const tag = String(item.hashtag || item.value || item.label || '').replace(/^#/, '').trim();
        if (tag) handleSuggestionSelect(`#${tag}`);
        break;
      }
      default:
        if (targetId) navigate(`/post/${targetId}`);
        break;
    }
  }, [navigate, handleSuggestionSelect]);

  const handleCreatorClick = useCallback((creator) => {
    const targetId = creator?.id || creator?.uid;
    if (targetId) navigate(`/profile/${targetId}`);
  }, [navigate]);

  const handleFollow = useCallback(async (creatorId) => {
    if (!user?.uid) {
      toast.error('Sign in to follow creators');
      return;
    }
    if (!creatorId || creatorId === user.uid || followBusyIds.has(creatorId)) return;

    const creators = Array.isArray(trending?.creators) ? trending.creators : [];
    const targetCreator = creators.find((c) => (c.id || c.uid) === creatorId);
    const currentSearchFollow =
      followStateRef.current?.[creatorId] ||
      followStateByUserId?.[creatorId] ||
      (targetCreator?.isFollowing
        ? 'following'
        : targetCreator?.requestStatus === 'pending'
          ? 'requested'
          : targetCreator?.isFollower
            ? 'follow_back'
            : 'none');

    const wasFollowing = currentSearchFollow === 'following';
    const wasRequested = currentSearchFollow === 'requested';
    const wasFollower = Boolean(targetCreator?.isFollower || currentSearchFollow === 'follow_back');

    setFollowBusyIds((prev) => new Set(prev).add(creatorId));
    applySearchFollowTransition(
      creatorId,
      wasFollowing || wasRequested ? (wasFollower ? 'follow_back' : 'none') : 'following',
      wasFollower
    );
    try {
      let finalFollowState = wasFollower ? 'follow_back' : 'none';
      if (wasFollowing || wasRequested) {
        if (wasRequested) await getUserService().cancelFollowRequest(user.uid, creatorId);
        else await getUserService().unfollowUser(user.uid, creatorId);
        finalFollowState = wasFollower ? 'follow_back' : 'none';
        applySearchFollowTransition(creatorId, finalFollowState, wasFollower);
        toast.success(wasRequested ? 'Request withdrawn' : 'Unfollowed');
      } else {
        const res = await getUserService().followUser(user.uid, creatorId);
        if (res?.requested || res?.requestStatus === 'pending') {
          finalFollowState = 'requested';
          applySearchFollowTransition(creatorId, 'requested', wasFollower);
          toast.success('Follow request sent');
        } else {
          finalFollowState = 'following';
          applySearchFollowTransition(creatorId, 'following', wasFollower);
          toast.success('Following');
        }
      }
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: {
          actorUserId: user.uid,
          targetUserId: creatorId,
          followState: finalFollowState,
          isFollower: wasFollower,
        },
      }));
    } catch (err) {
      applySearchFollowTransition(creatorId, currentSearchFollow, wasFollower);
      toast.error(err?.message || 'Could not update follow');
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(creatorId);
        return next;
      });
    }
  }, [user?.uid, trending?.creators, followStateByUserId, followBusyIds, applySearchFollowTransition]);

  const renderContent = () => {
    if (showingResults) {
      if (searchError) {
        return (
          <div className="max-w-3xl mx-auto">
            <ErrorState
              title="Search unavailable"
              message={searchError}
              onRetry={() => search(query, { immediate: true, userId: user?.uid })}
            />
          </div>
        );
      }
      return (
        <SearchResults
          results={results}
          loading={loading}
          hasMore={hasMore}
          selectedTab={selectedTab}
          onTabChange={handleTabChange}
          onLoadMore={loadMore}
          onResultClick={handleResultClick}
          query={query}
          currentUserId={user?.uid}
          followStateByUserId={followStateByUserId}
          followBusyIds={followBusyIds}
          onFollowUser={handleFollow}
          activeFilterCount={activeFilterCount}
          activeFilterChips={activeFilterChips}
          onRemoveFilter={handleRemoveFilter}
          onClearFilters={handleClearFilters}
          resultMeta={resultMeta}
          onClearSearch={handleClearSearch}
          onOpenFilters={() => setShowFilters(true)}
          isQuerySaved={Boolean(query.trim()) && savedSearches.some((item) => item.toLowerCase() === query.trim().toLowerCase())}
          onToggleSaveSearch={() => {
            const trimmed = query.trim();
            if (!trimmed) return;
            if (savedSearches.some((item) => item.toLowerCase() === trimmed.toLowerCase())) removeSavedSearch(trimmed);
            else saveSearch(trimmed);
          }}
          onExploreClick={() => navigate('/explore')}
          vibeRingMap={vibeRingMap}
          onStoryPress={handleOpenVibe}
        />
      );
    }

    return (
      <motion.div
        initial={motionEnabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={motionEnabled ? { duration: 0.2 } : { duration: 0 }}
        className="max-w-5xl mx-auto space-y-6 pb-8"
      >
        {(recent.length > 0 || savedSearches.length > 0) && (
          <RecentSearches
            recent={recent}
            saved={savedSearches}
            onSelect={handleSuggestionSelect}
            onRemove={removeRecent}
            onSave={saveSearch}
            onUnsave={removeSavedSearch}
            onClear={clearRecent}
            onClearSaved={clearSavedSearches}
          />
        )}

        <SpotlightHubs onSelect={handleCategoryClick} motionEnabled={motionEnabled} />

        {searchAdsEnabled && adDeliveryEnabled && (
          <div>
            <SponsoredPostCard placement="search" />
          </div>
        )}

        <TrendingSection
          type="hashtags"
          title="Trending Now"
          items={Array.isArray(trending) ? trending : (trending?.hashtags || [])}
          loading={loadingTrending}
          onItemClick={(item) => {
            const tag = String(item?.hashtag || item?.value || item?.label || item?.name || '').replace(/^#/, '').trim();
            if (tag) handleSuggestionSelect(`#${tag}`);
          }}
          vibeRingMap={vibeRingMap}
          onStoryPress={handleOpenVibe}
        />

        <CreatorCarousel
          creators={Array.isArray(trending?.creators) ? trending.creators : []}
          loading={loadingTrending}
          onFollow={handleFollow}
          onCreatorClick={handleCreatorClick}
          followBusyIds={followBusyIds}
          vibeRingMap={vibeRingMap}
          onStoryPress={handleOpenVibe}
        />
      </motion.div>
    );
  };

  return (
    <div className="arv-page relative min-h-[100dvh] overflow-x-hidden">
      <div aria-hidden="true" className="arv-ambient-wash pointer-events-none absolute inset-0" />

      {/* Search Header Controls & Browse Strip */}
      <div className="relative z-10 max-w-5xl mx-auto px-4 pt-2 pb-2 space-y-2.5">
        <div role="search" className={cn('relative flex items-center gap-2', hasTopAppBar && 'justify-between')}>
          {hasTopAppBar ? (
            <div className="hidden sm:flex items-center gap-2 text-xs font-medium min-w-0">
              <span className="text-arv-ink-muted">
                Global discovery across citizens, posts, and Sparks
              </span>
            </div>
          ) : (
            <div className="relative flex-1 flex items-center">
              <Search className="absolute left-3.5 w-4 h-4 text-arv-ink-muted pointer-events-none" aria-hidden="true" />
              <input
                ref={searchInputRef}
                aria-label="Search people globally, cities, countries, tags, videos..."
                aria-keyshortcuts="/"
                autoComplete="off"
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={showSuggestions}
                aria-controls={showSuggestions ? 'search-suggestions' : undefined}
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  const trimmed = String(val).trim();
                  const valid = trimmed.startsWith('@') || trimmed.startsWith('#')
                    ? trimmed.slice(1).trim().length >= 1
                    : trimmed.length >= 2;
                  updateQuery(val);
                  window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: val }));
                  if (valid) {
                    search(val, { debounce: true, keepSuggestions: true, userId: user?.uid });
                    setHasSearched(true);
                  } else {
                    setHasSearched(false);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSearch();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    if (query) handleClearSearch();
                    else e.currentTarget.blur();
                  }
                }}
                onFocus={handleFocus}
                onBlur={handleBlur}
                placeholder="Search people globally, cities, countries, tags..."
                className="arv-field w-full rounded-2xl py-2.5 pl-10 pr-10 text-sm font-medium outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                  className="absolute right-1 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-onmedia cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          <div className={cn('flex items-center gap-2 shrink-0', hasTopAppBar && 'ml-auto')}>
            <button
              type="button"
              onClick={handleVoiceSearch}
              disabled={isListening}
              className={cn(
                'min-h-[44px] min-w-[44px] px-3.5 rounded-xl border transition-all flex items-center gap-1.5 justify-center shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isListening
                  ? 'text-onmedia border-transparent animate-pulse'
                  : 'arv-glass-c text-arv-ink-secondary hover:text-arv-ink'
              )}
              style={isListening ? { background: BRAND_GRADIENT } : undefined}
              title={isListening ? 'Listening…' : 'Voice search'}
              aria-label="Search by voice"
            >
              <Mic className="w-4 h-4" aria-hidden="true" />
              <span className="text-xs font-semibold">Voice</span>
            </button>

            {!hasTopAppBar && (
              <button
                type="button"
                onClick={() => setShowFilters((prev) => !prev)}
                className={cn(
                  'min-h-[44px] min-w-[44px] px-3.5 rounded-xl border transition-all flex items-center gap-1.5 justify-center shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  showFilters || activeFilterCount > 0
                    ? 'text-onmedia border-transparent shadow-sm'
                    : 'arv-glass-c text-arv-ink-secondary hover:text-arv-ink'
                )}
                style={showFilters || activeFilterCount > 0 ? { background: BRAND_GRADIENT } : undefined}
                title="Search Filters"
                aria-label="Search Filters"
              >
                <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                <span className="text-xs font-semibold hidden sm:inline">Filters</span>
                {activeFilterCount > 0 && (
                  <span className="text-[11px] font-bold tabular-nums opacity-90">
                    ({activeFilterCount})
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => navigate('/explore')}
              onMouseEnter={() => prefetchRoute('/explore')}
              onTouchStart={() => prefetchRoute('/explore')}
              className={cn(
                'min-h-[44px] px-3.5 rounded-xl border transition-all flex items-center gap-1.5 justify-center shrink-0 whitespace-nowrap cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'arv-glass-c text-arv-ink-secondary hover:text-arv-ink'
              )}
              title="Open Explore Hub"
              aria-label="Open Explore Hub"
            >
              <Compass className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
              <span className="text-xs font-semibold">Explore</span>
            </button>
          </div>
        </div>

        {/* Discovery Browse Strip */}
        {!showingResults && (
          <nav aria-label="Browse categories" className="flex flex-wrap items-center gap-1.5 py-0.5">
            {CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              const isSelected = selectedTab === cat.id;
              return (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => handleCategoryClick(cat.id)}
                  aria-pressed={isSelected}
                  style={isSelected ? { background: BRAND_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.45)}` } : undefined}
                  className={cn(
                    "min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all shrink-0 cursor-pointer border focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isSelected
                      ? "text-onmedia border-transparent"
                      : "bg-arv-surface-inset border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                  )}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </nav>
        )}

        {activeFilterCount > 0 && !showingResults && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-arvdoul-purple/25 bg-arvdoul-purple/[0.08] px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Active search filters">
              <span className="text-xs font-semibold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]">
                {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'} active
              </span>
              {activeFilterChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => handleRemoveFilter(chip.key)}
                  aria-label={`Remove ${chip.label} filter`}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-arvdoul-purple/25 bg-arv-canvas/60 px-2.5 py-1 text-[11px] font-semibold text-arvdoul-purple transition-colors hover:bg-arvdoul-purple/[0.14] focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]"
                >
                  <span>{chip.label}</span>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleClearFilters}
              className={cn(
                'min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer',
                'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
              )}
            >
              Clear filters
            </button>
          </div>
        )}

        {/* Suggestions Dropdown */}
        {showSuggestions && (
          <div className="relative mt-1">
            <SearchSuggestions
              query={query}
              suggestions={suggestions}
              recentSearches={(recent || []).slice(0, 5).map((q) => ({ id: q, text: q, type: 'recent' }))}
              onSelect={handleSuggestionSelect}
              onRemoveRecent={removeRecent}
              visible={true}
              loading={loading}
            />
          </div>
        )}
      </div>

      {/* Main Content */}
      <div className="relative z-10 px-4" aria-busy={loading || undefined}>
        <span className="sr-only" role="status" aria-live="polite">
          {loading
            ? 'Searching'
            : showingResults
              ? `${results.length}${hasMore ? ' or more' : ''} results for ${query || selectedTab}`
              : ''}
        </span>
        {renderContent()}
      </div>

      {/* Filters Modal */}
      <SearchFilters
        visible={showFilters}
        onClose={() => setShowFilters(false)}
        onApply={handleApplyFilters}
        filters={filters}
        onReset={resetFilters}
      />
    </div>
  );
});

SearchScreen.displayName = 'SearchScreen';

const RecentSearches = memo(({
  recent = [],
  saved = [],
  onSelect,
  onRemove,
  onSave,
  onUnsave,
  onClear,
  onClearSaved,
}) => {
  const [confirmClear, setConfirmClear] = useState(false);
  const savedKeys = useMemo(() => new Set(saved.map((q) => String(q).toLowerCase())), [saved]);

  useEffect(() => {
    if (!confirmClear) return undefined;
    const timer = setTimeout(() => setConfirmClear(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  useEffect(() => {
    if (recent.length === 0) setConfirmClear(false);
  }, [recent.length]);

  return (
    <section aria-label="Recent and saved searches" className="mb-4 space-y-3">
      {recent.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-2.5">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-arv-ink-muted" aria-hidden="true" />
              <span className="font-semibold text-sm text-arv-ink">Recent searches</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (confirmClear) {
                  onClear?.();
                  setConfirmClear(false);
                } else {
                  setConfirmClear(true);
                }
              }}
              aria-label={confirmClear ? 'Confirm clear all recent searches' : 'Clear all recent searches'}
              className={cn(
                'min-h-[44px] text-xs font-semibold px-3 rounded-xl cursor-pointer transition-colors',
                confirmClear
                  ? 'text-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]'
                  : 'text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] hover:bg-[var(--arv-surface-hover)]'
              )}
            >
              {confirmClear ? 'Clear all?' : 'Clear all'}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {recent.slice(0, 8).map((item) => {
              const isSaved = savedKeys.has(String(item).toLowerCase());
              return (
                <div
                  key={item}
                  className="arv-glass-c min-h-[44px] rounded-xl inline-flex items-center overflow-hidden text-arv-ink transition-colors hover:border-arvdoul-purple/30 dark:text-arv-ink"
                >
                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    className="min-h-[44px] pl-3 pr-1.5 flex items-center gap-2 text-xs sm:text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Search className="w-3.5 h-3.5 text-arv-ink-muted shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[180px]">{item}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => (isSaved ? onUnsave?.(item) : onSave?.(item))}
                    aria-label={isSaved ? `Remove saved search ${item}` : `Save search ${item}`}
                    aria-pressed={isSaved}
                    className={cn(
                      'min-w-[40px] min-h-[44px] flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      isSaved ? 'text-[var(--arv-warning)]' : 'text-arv-ink-muted hover:text-arv-ink'
                    )}
                  >
                    <Star className="w-3.5 h-3.5" fill={isSaved ? 'currentColor' : 'none'} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(item)}
                    aria-label={`Remove recent search ${item}`}
                    className="min-w-[40px] min-h-[44px] flex items-center justify-center text-arv-ink-muted hover:text-[var(--arv-error)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {saved.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-2.5">
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
              <span className="font-semibold text-sm text-arv-ink">Saved searches</span>
            </div>
            <button
              type="button"
              onClick={onClearSaved}
              className="min-h-[44px] text-xs font-semibold px-3 rounded-xl cursor-pointer text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] hover:bg-[var(--arv-surface-hover)]"
            >
              Clear saved
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {saved.slice(0, 10).map((item) => (
              <div key={item} className="arv-glass-c min-h-[44px] rounded-xl inline-flex items-center overflow-hidden">
                <button
                  type="button"
                  onClick={() => onSelect(item)}
                  className="min-h-[44px] pl-3 pr-1.5 flex items-center gap-2 text-xs sm:text-sm font-medium text-arv-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Star className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" fill="currentColor" aria-hidden="true" />
                  <span className="truncate max-w-[180px]">{item}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onUnsave?.(item)}
                  aria-label={`Remove saved search ${item}`}
                  className="min-w-[40px] min-h-[44px] flex items-center justify-center text-arv-ink-muted hover:text-[var(--arv-error)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
});

RecentSearches.displayName = 'RecentSearches';

const SpotlightHubs = memo(({ onSelect, motionEnabled }) => {
  const iconForKey = (key) => {
    if (key === 'videos') return Film;
    if (key === 'people') return Users;
    if (key === 'posts') return Flame;
    return MessageSquare;
  };

  return (
    <section aria-label="Discover hubs">
      <div className="flex items-center justify-between mb-3 px-0.5">
        <h2 className="text-base sm:text-lg font-bold tracking-tight text-arv-ink">
          Browse Arvdoul
        </h2>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {DISCOVERY_ITEMS.map((item, index) => {
          const Icon = iconForKey(item.key);
          const isPrimaryTile = index === 0;
          return (
            <motion.button
              key={item.id}
              type="button"
              onClick={() => onSelect?.(item.key)}
              aria-label={`${item.title} — ${item.subtitle}`}
              initial={motionEnabled ? { opacity: 0, y: 8 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={motionEnabled ? { delay: index * 0.04 } : { duration: 0 }}
              whileHover={motionEnabled ? { y: -2 } : undefined}
              whileTap={motionEnabled ? { scale: 0.98 } : undefined}
              className={cn(
                'relative overflow-hidden rounded-2xl p-4 text-left border transition-all cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                !isPrimaryTile && 'arv-glass-c hover:border-arvdoul-purple/30',
                isPrimaryTile ? 'text-onmedia border-transparent' : 'text-arv-ink'
              )}
              style={
                isPrimaryTile
                  ? { background: BRAND_GRADIENT, boxShadow: `0 16px 36px -14px ${brandRgba(0.45)}` }
                  : { boxShadow: `0 16px 40px -22px ${brandRgba(0.18)}` }
              }
            >
              <div className="flex items-start justify-between gap-2 mb-5">
                <div
                  className={cn(
                    'w-10 h-10 rounded-xl flex items-center justify-center shrink-0',
                    isPrimaryTile
                      ? 'bg-white/20 text-onmedia'
                      : 'bg-arv-surface-inset text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]'
                  )}
                >
                  <Icon className="w-5 h-5" aria-hidden="true" />
                </div>
                <ArrowUpRight
                  className={cn(
                    'w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5',
                    isPrimaryTile ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink-muted'
                  )}
                  aria-hidden="true"
                />
              </div>
              <h3 className={cn('font-bold text-sm sm:text-base leading-snug', isPrimaryTile ? 'text-onmedia' : 'text-arv-ink')}>
                {item.title}
              </h3>
              <p className={cn('text-xs mt-0.5 truncate', isPrimaryTile ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'text-arv-ink-muted')}>
                {item.subtitle}
              </p>
            </motion.button>
          );
        })}
      </div>
    </section>
  );
});

SpotlightHubs.displayName = 'SpotlightHubs';

export default SearchScreen;
