// src/screens/SearchScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { memo, useCallback, useState, useEffect, useMemo, useRef } from "react";
import { motion } from 'framer-motion';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Video, Users, FileText, Image, Radio, Calendar, BarChart2,
  HelpCircle, Hash, Music, MapPin, Sparkles, Clock, X, Search, SlidersHorizontal, Mic,
  Film, Flame, MessageSquare, Compass
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { getUserService } from '../services/userService';
import { getStoryService } from '../services/storyService.js';
import { toast } from 'sonner';
import { useSearch } from '../hooks/useSearch';
import { useSearchStore } from '../store/searchStore';
import { cn } from '../lib/utils';
import SearchSuggestions from '../components/search/SearchSuggestions';
import SearchResults from '../components/search/SearchResults';
import TrendingSection from '../components/search/TrendingSection';
import CreatorCarousel from '../components/search/CreatorCarousel';
import SearchFilters from '../components/search/SearchFilters';
import SponsoredPostCard from '../components/Ads/SponsoredPostCard';
import { BRAND_GRADIENT, tokens, brandRgba } from '../design-system/tokens.js';
import ErrorState from '../design-system/ErrorState.jsx';
import { useFeatureFlag } from '../hooks/useFeatureFlag.js';

const ARVDOUL_GRADIENT = BRAND_GRADIENT;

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

const DISCOVERY_ITEMS = [
  { id: 'reels', title: 'Reels', subtitle: 'Short-form video', key: 'videos' },
  { id: 'creators', title: 'Creators', subtitle: 'Find people to follow', key: 'people' },
  { id: 'posts', title: 'Posts', subtitle: 'Browse public posts', key: 'posts' },
  { id: 'communities', title: 'Communities', subtitle: 'Join a community', key: 'communities' },
];

/**
 * Search Screen Component - Pixel Perfect ARVDOUL Design
 */
const SearchScreen = memo(() => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const lastHandledUrlQueryRef = useRef(null);
  const { isDark } = useTheme();
  const { user } = useAuth();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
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

  const [showFilters, setShowFilters] = useState(false);
  const searchInputRef = useRef(null);
  const [hasSearched, setHasSearched] = useState(() =>
    Boolean((searchParams.get('q') || '').trim() || (results?.length > 0 && (query?.trim() || selectedTab !== 'all')))
  );
  const [isListening, setIsListening] = useState(false);
  const [followBusyIds, setFollowBusyIds] = useState(() => new Set());
  const [followStateByUserId, setFollowStateByUserId] = useState({});
  const [vibeRingMap, setVibeRingMap] = useState(() => new Map());
  const vibeRingCheckedRef = useRef(new Set());

  const handleOpenVibe = useCallback((vibeUserId) => {
    if (vibeUserId) {
      navigate('/stories', { state: { vibeUserId } });
    }
  }, [navigate]);

  const showingResults = Boolean(hasSearched && (query.trim() || selectedTab !== 'all'));

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters?.contentType && filters.contentType !== 'all') count++;
    if (filters?.date && filters.date !== 'any') count++;
    if (filters?.sortBy && filters.sortBy !== 'relevance') count++;
    if (filters?.verifiedOnly) count++;
    return count;
  }, [filters]);

  const urlQueryParam = (searchParams.get('q') || '').trim();
  useEffect(() => {
    if (!urlQueryParam || lastHandledUrlQueryRef.current === urlQueryParam) return;
    lastHandledUrlQueryRef.current = urlQueryParam;
    updateQuery(urlQueryParam);
    const nextTab = urlQueryParam.startsWith('#') ? 'hashtags' : selectedTab;
    if (urlQueryParam.startsWith('#')) {
      setTab('hashtags');
    }
    search(urlQueryParam, { tab: nextTab, immediate: true, userId: user?.uid });
    setHasSearched(true);
    window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: urlQueryParam }));
  }, [urlQueryParam, updateQuery, setTab, search, selectedTab, user?.uid]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const searchFnRef = useRef(search);
  searchFnRef.current = search;
  const updateQueryRef = useRef(updateQuery);
  updateQueryRef.current = updateQuery;
  const userIdRef = useRef(user?.uid || null);
  userIdRef.current = user?.uid || null;

  useEffect(() => {
    const handleQueryChange = (e) => {
      const newQ = e.detail ?? '';
      updateQueryRef.current(newQ);
      const trimmed = String(newQ).trim();
      const valid = trimmed.startsWith('@') || trimmed.startsWith('#')
        ? trimmed.slice(1).trim().length >= 1
        : trimmed.length >= 2;
      if (valid) {
        searchFnRef.current(newQ, { userId: userIdRef.current });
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
      }
    };

    const handleToggleFilters = () => {
      setShowFilters((prev) => !prev);
    };

    window.addEventListener('arvdoul:search_query', handleQueryChange);
    window.addEventListener('arvdoul:search_submit', handleSearchSubmit);
    window.addEventListener('arvdoul:toggle_search_filters', handleToggleFilters);

    return () => {
      window.removeEventListener('arvdoul:search_query', handleQueryChange);
      window.removeEventListener('arvdoul:search_submit', handleSearchSubmit);
      window.removeEventListener('arvdoul:toggle_search_filters', handleToggleFilters);
    };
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

  useEffect(() => {
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      const isFollowing = detail.followState === 'following';
      const requestStatus = detail.followState === 'requested' ? 'pending' : null;
      setFollowStateByUserId((prev) => ({
        ...prev,
        [detail.targetUserId]: detail.followState,
      }));
      setTrending((prev) => {
        if (!prev || !Array.isArray(prev.creators)) return prev;
        let touched = false;
        const nextCreators = prev.creators.map((c) => {
          if ((c.id || c.uid) !== detail.targetUserId) return c;
          touched = true;
          return { ...c, isFollowing, requestStatus };
        });
        return touched ? { ...prev, creators: nextCreators } : prev;
      });
    };
    const onAuthorHidden = (evt) => {
      const detail = evt?.detail || {};
      const hiddenId = detail.targetId;
      if (!hiddenId) return;
      if (detail.action === 'block' || detail.action === 'mute') {
        setTrending((prev) => {
          if (!prev || !Array.isArray(prev.creators)) return prev;
          return {
            ...prev,
            creators: prev.creators.filter((c) => (c.id || c.uid) !== hiddenId),
          };
        });
        // The loaded result page and suggestions are separate state. Filtering
        // only the trending rail left the blocked/muted author visible in the
        // main results until the next search.
        const store = useSearchStore.getState();
        const belongsToHidden = (item) => {
          if (!item) return false;
          const owner = item.authorId || item.userId || item.creator?.id || item.uid
            || (item.type === 'user' || item.type === 'people' ? item.id : null);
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
  }, [setTrending]);

  const handleSearch = useCallback((searchQuery = query) => {
    if (searchQuery.trim() || selectedTab !== 'all') {
      search(searchQuery, { immediate: true, userId: user?.uid });
      setHasSearched(true);
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: searchQuery }));
    }
  }, [query, selectedTab, search, user?.uid]);

  const handleClearSearch = useCallback(() => {
    clearSearch();
    setHasSearched(false);
    window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: '' }));
  }, [clearSearch]);

  const handleClearFilters = useCallback(() => {
    resetFilters();
    const cleared = { contentType: 'all', date: 'any', sortBy: 'relevance', verifiedOnly: false };
    if (query.trim() || selectedTab !== 'all') {
      search(query, {
        tab: selectedTab,
        filters: cleared,
        immediate: true,
        allowEmpty: selectedTab !== 'all',
        userId: user?.uid,
      });
    }
  }, [resetFilters, query, selectedTab, search, user?.uid]);

  useEffect(() => {
    const onShortcut = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== '/') return;
      const tag = String(event.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || event.target?.isContentEditable) return;
      const input = searchInputRef.current;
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
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: text }));
    }
    handleBlur();
  }, [updateQuery, search, setTab, handleBlur, user?.uid]);

  const handleCategoryClick = useCallback((categoryId) => {
    setTab(categoryId);
    search(query, { tab: categoryId, immediate: true, allowEmpty: true, userId: user?.uid });
    setHasSearched(true);
  }, [query, setTab, search, user?.uid]);

  const handleTabChange = useCallback((nextTab) => {
    setTab(nextTab);
    search(query, { tab: nextTab, immediate: true, allowEmpty: nextTab !== 'all', userId: user?.uid });
    setHasSearched(true);
  }, [query, setTab, search, user?.uid]);

  const handleApplyFilters = useCallback((nextFilters) => {
    setFilters(nextFilters);
    const nextTab = nextFilters?.contentType || selectedTab;
    if (nextFilters?.contentType && nextFilters.contentType !== selectedTab) {
      setTab(nextFilters.contentType);
    }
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
  }, [setFilters, setTab, hasSearched, query, selectedTab, search, user?.uid]);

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
        window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: text }));
      }
    } catch (err) {
      toast.error(err?.message || 'Voice search is unavailable.');
    } finally {
      setIsListening(false);
    }
  }, [isListening, voiceSearch, updateQuery, search, user?.uid]);

  const handleResultClick = useCallback((result) => {
    const item = result?.raw && typeof result.raw === 'object' ? { ...result.raw, ...result } : result;
    if (!item) return;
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
        navigate('/live');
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
    navigate(`/profile/${creator.id || creator.uid}`);
  }, [navigate]);

  const handleFollow = useCallback(async (creatorId) => {
    if (!user?.uid) {
      toast.error('Sign in to follow creators');
      return;
    }
    if (!creatorId || creatorId === user.uid || followBusyIds.has(creatorId)) return;

    const creators = Array.isArray(trending?.creators) ? trending.creators : [];
    const targetCreator = creators.find((c) => (c.id || c.uid) === creatorId);
    const currentSearchFollow = followStateByUserId?.[creatorId];

    const wasFollowing = targetCreator
      ? Boolean(targetCreator.isFollowing)
      : currentSearchFollow === 'following';
    const wasRequested = targetCreator
      ? Boolean(targetCreator.requestStatus === 'pending')
      : currentSearchFollow === 'requested';
    const wasFollower = Boolean(targetCreator?.isFollower || currentSearchFollow === 'follow_back');

    const applyState = (following, requestStatus = null, explicitFollowState = null) => {
      const nextFollowStr = explicitFollowState || (following ? 'following' : requestStatus === 'pending' ? 'requested' : wasFollower ? 'follow_back' : 'none');
      setFollowStateByUserId((prev) => ({
        ...prev,
        [creatorId]: nextFollowStr,
      }));
      setTrending((prev) => {
        if (!prev || !Array.isArray(prev.creators)) return prev;
        return {
          ...prev,
          creators: prev.creators.map((c) => ((c.id || c.uid) === creatorId
            ? { ...c, isFollowing: following, requestStatus }
            : c)),
        };
      });
    };

    setFollowBusyIds((prev) => new Set(prev).add(creatorId));
    applyState(!wasFollowing && !wasRequested, null);
    try {
      let finalFollowState = wasFollower ? 'follow_back' : 'none';
      if (wasFollowing || wasRequested) {
        if (wasRequested) await getUserService().cancelFollowRequest(user.uid, creatorId);
        else await getUserService().unfollowUser(user.uid, creatorId);
        finalFollowState = wasFollower ? 'follow_back' : 'none';
        applyState(false, null, finalFollowState);
        toast.success(wasRequested ? 'Request withdrawn' : 'Unfollowed');
      } else {
        const res = await getUserService().followUser(user.uid, creatorId);
        if (res?.requested || res?.requestStatus === 'pending') {
          finalFollowState = 'requested';
          applyState(false, 'pending', 'requested');
          toast.success('Follow request sent');
        } else {
          finalFollowState = 'following';
          applyState(true, null, 'following');
          toast.success('Following');
        }
      }
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: { targetUserId: creatorId, followState: finalFollowState },
      }));
    } catch (err) {
      applyState(wasFollowing, wasRequested ? 'pending' : null, currentSearchFollow);
      toast.error(err?.message || 'Could not update follow');
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(creatorId);
        return next;
      });
    }
  }, [user?.uid, trending?.creators, followStateByUserId, followBusyIds, setTrending]);

  const renderContent = () => {
    if (showingResults) {
      if (searchError) {
        return (
          <ErrorState
            title="Search unavailable"
            message={searchError}
            onRetry={() => search(query, { immediate: true, userId: user?.uid })}
          />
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
          onClearSearch={handleClearSearch}
          onOpenFilters={() => setShowFilters(true)}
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
        transition={motionEnabled ? { duration: 0.25 } : { duration: 0 }}
        className="space-y-6"
      >
        {recent.length > 0 && (
          <RecentSearches
            recent={recent}
            onSelect={handleSuggestionSelect}
            onRemove={removeRecent}
            onClear={clearRecent}
            isDark={isDark}
            blurEnabled={blurEnabled}
          />
        )}

        <ForYouSection isDark={isDark} onSelect={handleCategoryClick} />

        <ExploreCategories
          onCategoryClick={handleCategoryClick}
          isDark={isDark}
          blurEnabled={blurEnabled}
          motionEnabled={motionEnabled}
        />

        {searchAdsEnabled && adDeliveryEnabled && (
          <div className="my-3">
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

        <div className="h-8" />
      </motion.div>
    );
  };

  return (
    <div
      className={cn(
        'relative min-h-screen overflow-hidden',
        isDark ? 'bg-[#03071B] text-white' : 'bg-[#F6F8FC] text-slate-900'
      )}
    >
      {/* Ambient liquid-glass wash. Decorative only. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute -top-24 -right-16 h-64 w-64 rounded-full blur-3xl opacity-40"
          style={{ background: `radial-gradient(circle, ${brandRgba(0.34)} 0%, transparent 70%)` }}
        />
        <div
          className="absolute top-1/3 -left-24 h-72 w-72 rounded-full blur-3xl opacity-25"
          style={{ background: `radial-gradient(circle, ${brandRgba(0.22)} 0%, transparent 72%)` }}
        />
      </div>

      {/* Search Header Bar */}
      <div className="relative z-10 px-4 pt-2 pb-2 space-y-3">
        <div className={cn('relative flex items-center gap-2', hasTopAppBar && 'justify-end')}>
          {!hasTopAppBar && (
            <div className="relative flex-1 flex items-center">
              <Search className="absolute left-3.5 w-4 h-4 text-slate-400 pointer-events-none" />
              <input
                ref={searchInputRef}
                aria-label="Search people globally, cities, countries, tags, videos..."
                aria-keyshortcuts="/"
                autoComplete="off"
                type="text"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  updateQuery(val);
                  window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: val }));
                  if (!val.trim()) setHasSearched(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSearch();
                  }
                }}
                onFocus={handleFocus}
                onBlur={handleBlur}
                placeholder="Search people globally, cities, countries, tags..."
                className={cn(
                  'w-full min-h-[44px] pl-10 pr-10 py-2.5 rounded-2xl text-sm font-medium transition-all outline-none',
                  isDark
                    ? 'bg-white/[0.06] border border-white/10 text-white placeholder-slate-400 focus:bg-white/[0.10] focus:border-arvdoul-purple'
                    : 'bg-white border border-slate-200 text-slate-900 placeholder-slate-400 shadow-sm focus:border-arvdoul-purple'
                )}
              />
              {query && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                  className="absolute right-1 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={handleVoiceSearch}
            disabled={isListening}
            className={cn(
              'min-h-[44px] min-w-[44px] px-3 rounded-2xl border transition-all flex items-center gap-1.5 justify-center shrink-0 cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
              isListening
                ? 'bg-arvdoul-gradient text-white border-transparent animate-pulse'
                : isDark
                  ? 'bg-white/[0.06] border-white/10 text-slate-200 hover:bg-white/[0.10]'
                  : 'bg-white border-slate-200 text-slate-700 shadow-sm hover:bg-slate-50'
            )}
            title={isListening ? 'Listening…' : 'Voice search'}
            aria-label="Search by voice"
          >
            <Mic className="w-4 h-4" />
            {hasTopAppBar && <span className="text-xs font-semibold hidden sm:inline">Voice</span>}
          </button>
          <button
            type="button"
            onClick={() => setShowFilters((prev) => !prev)}
            className={cn(
              'min-h-[44px] min-w-[44px] px-3 rounded-2xl border transition-all flex items-center gap-1.5 justify-center shrink-0 cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
              showFilters || activeFilterCount > 0
                ? 'bg-arvdoul-gradient text-white border-transparent shadow-md'
                : isDark
                  ? 'bg-white/[0.06] border-white/10 text-slate-200 hover:bg-white/[0.10]'
                  : 'bg-white border-slate-200 text-slate-700 shadow-sm hover:bg-slate-50'
            )}
            title="Search Filters"
            aria-label="Search Filters"
          >
            <SlidersHorizontal className="w-4 h-4" />
            {hasTopAppBar && <span className="text-xs font-semibold hidden sm:inline">Filters</span>}
            {activeFilterCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-white/25 text-[11px] font-bold tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => navigate('/explore')}
            className={cn(
              'min-h-[44px] min-w-[44px] px-3.5 rounded-2xl border transition-all flex items-center gap-1.5 justify-center shrink-0 whitespace-nowrap cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
              isDark
                ? 'bg-white/[0.06] border-white/10 text-slate-200 hover:bg-white/[0.12]'
                : 'bg-white border-slate-200 text-slate-700 shadow-sm hover:bg-slate-50'
            )}
            title="Open Explore Hub"
            aria-label="Open Explore Hub"
          >
            <Compass className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
            <span className="text-xs font-semibold hidden sm:inline">Explore</span>
          </button>
        </div>

        {/* Discovery Category Strip (hidden once SearchResults takes over with its sticky TABS bar) */}
        {!showingResults && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
            {CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              const isSelected = selectedTab === cat.id;
              return (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => handleCategoryClick(cat.id)}
                  style={isSelected ? { background: ARVDOUL_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.45)}` } : undefined}
                  className={cn(
                    "min-h-[44px] flex items-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-semibold whitespace-nowrap transition-all shrink-0 cursor-pointer border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                    isSelected
                      ? "text-white border-transparent"
                      : isDark
                        ? "bg-white/[0.06] border-white/[0.08] text-white/75 hover:bg-white/[0.12] hover:text-white"
                        : "bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 hover:text-slate-900 shadow-sm"
                  )}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {activeFilterCount > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-arvdoul-purple/25 bg-arvdoul-purple/[0.08] px-3 py-1.5">
            <span className={cn('text-[11px] font-semibold', isDark ? 'text-purple-200' : 'text-arvdoul-purple')}>
              {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'} active
            </span>
            <button
              type="button"
              onClick={handleClearFilters}
              className={cn(
                'min-h-[36px] px-3 rounded-xl text-[11px] font-bold cursor-pointer',
                isDark ? 'text-white/80 hover:bg-white/10' : 'text-slate-700 hover:bg-white/70'
              )}
            >
              Clear filters
            </button>
          </div>
        )}

        {/* Suggestions Dropdown */}
        {query && showSuggestions && !hasSearched && (
          <div className="relative mt-2">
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
      <div className="relative z-10 px-4">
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

const RecentSearches = memo(({ recent, onSelect, onRemove, onClear, isDark, blurEnabled }) => (
  <div className="mb-6">
    <div className="flex items-center justify-between mb-3">
      <div className="flex items-center gap-2">
        <div
          className="w-8 h-8 rounded-xl flex items-center justify-center text-white"
          style={{ background: ARVDOUL_GRADIENT }}
        >
          <Clock className="w-4 h-4" />
        </div>
        <span className={cn(
          'font-bold text-sm',
          isDark ? 'text-white' : 'text-slate-900'
        )}>
          Recent Searches
        </span>
      </div>
      <button
        type="button"
        onClick={onClear}
        className={cn(
          'min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl cursor-pointer transition-colors',
          isDark ? 'bg-white/[0.06] hover:bg-white/[0.12] text-purple-300' : 'bg-white border border-slate-200 hover:bg-slate-100 text-arvdoul-indigo shadow-sm'
        )}
      >
        Clear all
      </button>
    </div>
    <div className="flex flex-wrap gap-2">
      {recent.slice(0, 8).map((item) => (
        <div
          key={item}
          className={cn(
            'min-h-[44px] rounded-2xl inline-flex items-center overflow-hidden border transition-all duration-200',
            blurEnabled && 'backdrop-blur-xl',
            isDark
              ? 'bg-white/[0.05] border-white/10 text-slate-200 hover:bg-white/[0.09]'
              : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 shadow-sm'
          )}
        >
          <button
            type="button"
            onClick={() => onSelect(item)}
            className="min-h-[44px] pl-3.5 pr-1.5 flex items-center gap-2 text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            <span className="truncate max-w-[180px]">{item}</span>
          </button>
          <button
            type="button"
            onClick={() => onRemove(item)}
            aria-label={`Remove recent search ${item}`}
            className="min-w-[44px] min-h-[44px] pr-1.5 flex items-center justify-center text-slate-400 hover:text-rose-400 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  </div>
));

RecentSearches.displayName = 'RecentSearches';

const ForYouSection = memo(({ isDark, onSelect }) => {
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  return (
  <div className="mb-6">
    <div className="flex items-center gap-2 mb-4">
      <Sparkles className="w-5 h-5" style={{ color: tokens.color.brand.violet }} />
      <h2 className={cn(
        'text-lg font-bold',
        isDark ? 'text-white' : 'text-slate-900'
      )}>
        For You
      </h2>
    </div>
    <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide">
      {DISCOVERY_ITEMS.map((item, index) => (
        <motion.button
          key={item.id}
          type="button"
          onClick={() => onSelect?.(item.key)}
          aria-label={`${item.title} — ${item.subtitle}`}
          initial={motionEnabled ? { opacity: 0, x: 16 } : false}
          animate={{ opacity: 1, x: 0 }}
          transition={motionEnabled ? { delay: index * 0.06 } : { duration: 0 }}
          whileHover={motionEnabled ? { scale: 1.03, y: -3 } : undefined}
          whileTap={motionEnabled ? { scale: 0.98 } : undefined}
          className="flex-shrink-0 w-[180px] h-[150px] rounded-2xl overflow-hidden text-left border border-white/15 cursor-pointer relative group focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
          style={{
            boxShadow: isDark
              ? `0 12px 30px -14px ${brandRgba(0.42)}`
              : `0 10px 24px -12px ${brandRgba(0.24)}`,
          }}
        >
          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent z-10" />
          <div
            className={cn(
              "absolute inset-0 transition-transform duration-300 group-hover:scale-105",
              item.key === 'people' && "bg-gradient-to-br from-cyan-600/85 to-blue-700/85",
              item.key === 'posts' && "bg-gradient-to-br from-amber-600/85 to-orange-600/85",
              item.key === 'communities' && "bg-gradient-to-br from-emerald-600/85 to-teal-700/85"
            )}
            style={item.key === 'videos' ? { background: ARVDOUL_GRADIENT } : undefined}
          />
          <div className="absolute inset-0 flex items-center justify-center z-10">
            <div className={cn(
              'w-12 h-12 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center text-white shadow-lg',
              blurEnabled && 'backdrop-blur-md'
            )}>
              {item.key === 'videos' ? (
                <Film className="w-6 h-6" aria-hidden="true" />
              ) : item.key === 'people' ? (
                <Users className="w-6 h-6" aria-hidden="true" />
              ) : item.key === 'posts' ? (
                <Flame className="w-6 h-6" aria-hidden="true" />
              ) : (
                <MessageSquare className="w-6 h-6" aria-hidden="true" />
              )}
            </div>
          </div>
          <div className="absolute bottom-0 left-0 right-0 p-3 z-20">
            <h3 className="text-white font-bold text-sm">{item.title}</h3>
            <p className="text-white/75 text-xs mt-0.5">{item.subtitle}</p>
          </div>
        </motion.button>
      ))}
    </div>
  </div>
  );
});

ForYouSection.displayName = 'ForYouSection';

const ExploreCategories = memo(({ onCategoryClick, isDark, blurEnabled, motionEnabled }) => (
  <div className="mb-6">
    <h2 className={cn(
      'text-lg font-bold mb-4',
      isDark ? 'text-white' : 'text-slate-900'
    )}>
      Explore Categories
    </h2>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {CATEGORIES.map((category, index) => {
        const Icon = category.icon;
        return (
          <motion.button
            type="button"
            key={category.id}
            initial={motionEnabled ? { opacity: 0, scale: 0.96 } : false}
            animate={{ opacity: 1, scale: 1 }}
            transition={motionEnabled ? { delay: index * 0.03 } : { duration: 0 }}
            whileTap={motionEnabled ? { scale: 0.96 } : undefined}
            onClick={() => onCategoryClick(category.id)}
            className={cn(
              'min-h-[104px] flex flex-col items-center justify-center p-3.5 rounded-3xl border cursor-pointer transition-all duration-200',
              blurEnabled && 'backdrop-blur-2xl',
              'focus:outline-none focus:ring-2 focus:ring-arvdoul-purple/50',
              isDark
                ? (blurEnabled
                    ? 'bg-white/[0.05] border-white/12 hover:bg-white/[0.09] hover:border-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'bg-[#09102E] border-white/12 hover:bg-[#0D163E]')
                : 'bg-white border-slate-200/80 hover:bg-slate-50 shadow-sm hover:shadow-md'
            )}
          >
            <div
              className="w-11 h-11 rounded-2xl mb-2 flex items-center justify-center shadow-md"
              style={{ background: ARVDOUL_GRADIENT, boxShadow: `0 8px 18px -6px ${brandRgba(0.45)}` }}
            >
              <Icon className="w-5 h-5 text-white" />
            </div>
            <span className={cn(
              'text-xs font-semibold text-center leading-tight',
              isDark ? 'text-slate-200' : 'text-slate-700'
            )}>
              {category.label}
            </span>
          </motion.button>
        );
      })}
    </div>
  </div>
));

ExploreCategories.displayName = 'ExploreCategories';

export default SearchScreen;
