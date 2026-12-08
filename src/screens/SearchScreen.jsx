// src/screens/SearchScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { memo, useCallback, useState, useEffect, useRef } from "react";
import { motion } from 'framer-motion';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { 
  Video, Users, FileText, Image, Radio, Calendar, BarChart2, 
  HelpCircle, Hash, Music, MapPin, Sparkles, Clock, X, Search, SlidersHorizontal, Mic,
  Film, Flame, MessageSquare
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { getUserService } from '../services/userService';
import { toast } from 'sonner';
import { useSearch } from '../hooks/useSearch';
import { cn } from '../lib/utils';
import SearchSuggestions from '../components/search/SearchSuggestions';
import SearchResults from '../components/search/SearchResults';
import TrendingSection from '../components/search/TrendingSection';
import CreatorCarousel from '../components/search/CreatorCarousel';
import SearchFilters from '../components/search/SearchFilters';
import SponsoredPostCard from '../components/Ads/SponsoredPostCard';
import { BRAND_GRADIENT, tokens, brandRgba} from '../design-system/tokens.js';
import ErrorState from '../design-system/ErrorState.jsx';

/**
 * ARVDOUL Design Tokens — the brand gradient comes from the design system so
 * this screen cannot drift from the canonical value (N104).
 */
const ARVDOUL_GRADIENT = BRAND_GRADIENT;

/**
 * Category definitions
 */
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

/**
 * Discovery cards data
 */
// Discovery shortcuts. These are navigation entries into real search tabs /
// routes — not a ranking claim: no trending score is computed for them, so the
// copy describes the destination rather than asserting "most viewed/shared".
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
  
  const {
    query,
    results,
    suggestions,
    trending,
    setTrending,
    recent,
    filters,
    loading,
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
  const [hasSearched, setHasSearched] = useState(() =>
    Boolean((searchParams.get('q') || '').trim() || (results?.length > 0 && (query?.trim() || selectedTab !== 'all')))
  );
  const [isListening, setIsListening] = useState(false);
  const [followBusyIds, setFollowBusyIds] = useState(() => new Set());

  // Execute search automatically when arriving via /search?q=... (e.g. clicking a #hashtag)
  const urlQueryParam = (searchParams.get('q') || '').trim();
  useEffect(() => {
    if (!urlQueryParam || lastHandledUrlQueryRef.current === urlQueryParam) return;
    lastHandledUrlQueryRef.current = urlQueryParam;
    updateQuery(urlQueryParam);
    const nextTab = urlQueryParam.startsWith('#') ? 'hashtags' : selectedTab;
    if (urlQueryParam.startsWith('#')) {
      setTab('hashtags');
    }
    search(urlQueryParam, { tab: nextTab, immediate: true });
    setHasSearched(true);
    window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: urlQueryParam }));
  }, [urlQueryParam, updateQuery, setTab, search, selectedTab]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const searchFnRef = useRef(search);
  searchFnRef.current = search;
  const updateQueryRef = useRef(updateQuery);
  updateQueryRef.current = updateQuery;

  // Listen for search events from unified TopAppBar
  useEffect(() => {
    const handleQueryChange = (e) => {
      const newQ = e.detail ?? '';
      updateQueryRef.current(newQ);
      const trimmed = String(newQ).trim();
      const valid = trimmed.startsWith('@') || trimmed.startsWith('#')
        ? trimmed.slice(1).trim().length >= 1
        : trimmed.length >= 2;
      if (valid) {
        searchFnRef.current(newQ);
        setHasSearched(true);
      } else {
        setHasSearched(false);
      }
    };

    const handleSearchSubmit = (e) => {
      const q = e.detail || queryRef.current;
      if (q && String(q).trim()) {
        searchFnRef.current(q, { immediate: true, allowEmpty: true });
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
        detail: { filtersActive: showFilters },
      })
    );
  }, [showFilters]);

  // Resolve the viewer's real follow state for the trending creators. The
  // search index does not carry a per-viewer `isFollowing` flag, so a card that
  // read `creator.isFollowing` always showed "Follow" for a creator the viewer
  // already followed (and tapping it then called followUser again). Batched
  // per-pair edge read, never a scan of the viewer's follow graph.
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

  useEffect(() => {
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      const isFollowing = detail.followState === 'following';
      const requestStatus = detail.followState === 'requested' ? 'pending' : null;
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
      }
    };
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    window.addEventListener('arvdoul:author_hidden', onAuthorHidden);
    return () => {
      window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
      window.removeEventListener('arvdoul:author_hidden', onAuthorHidden);
    };
  }, [setTrending]);

  // Handle search submission
  const handleSearch = useCallback((searchQuery = query) => {
    if (searchQuery.trim() || selectedTab !== 'all') {
      search(searchQuery, { immediate: true });
      setHasSearched(true);
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: searchQuery }));
    }
  }, [query, selectedTab, search]);

  // Handle suggestion selection
  const handleSuggestionSelect = useCallback((text, isEscape) => {
    if (isEscape) {
      handleBlur();
      return;
    }
    if (text) {
      const nextTab = String(text).trim().startsWith('#') ? 'hashtags' : 'all';
      setTab(nextTab);
      updateQuery(text);
      search(text, { tab: nextTab, immediate: true });
      setHasSearched(true);
      window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: text }));
    }
    handleBlur();
  }, [updateQuery, search, setTab, handleBlur]);

  // Handle category click — browse that category without overwriting the user's text query
  const handleCategoryClick = useCallback((categoryId) => {
    setTab(categoryId);
    search(query, { tab: categoryId, immediate: true, allowEmpty: true });
    setHasSearched(true);
  }, [query, setTab, search]);

  const handleTabChange = useCallback((nextTab) => {
    setTab(nextTab);
    search(query, { tab: nextTab, immediate: true, allowEmpty: nextTab !== 'all' });
    setHasSearched(true);
  }, [query, setTab, search]);

  const handleApplyFilters = useCallback((nextFilters) => {
    setFilters(nextFilters);
    if (hasSearched || query.trim() || selectedTab !== 'all') {
      search(query, { filters: nextFilters, immediate: true, allowEmpty: selectedTab !== 'all' });
    }
  }, [setFilters, hasSearched, query, selectedTab, search]);

  // Voice search — real Web Speech API through the hook; the transcript fills
  // the query and runs a search. A browser without support gets an honest error
  // rather than a control that silently does nothing.
  const handleVoiceSearch = useCallback(async () => {
    if (isListening) return;
    setIsListening(true);
    try {
      const transcript = await voiceSearch();
      const text = String(transcript || '').trim();
      if (text) {
        updateQuery(text);
        search(text, { immediate: true });
        setHasSearched(true);
        window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: text }));
      }
    } catch (err) {
      toast.error(err?.message || 'Voice search is unavailable.');
    } finally {
      setIsListening(false);
    }
  }, [isListening, voiceSearch, updateQuery, search]);

  // Handle result click
  const handleResultClick = useCallback((result) => {
    const item = result?.raw && typeof result.raw === 'object' ? { ...result.raw, ...result } : result;
    if (!item) return;
    const targetId = item.canonicalPostId || item.id || item.objectID;
    const type = String(item.type || '').toLowerCase();
    switch (type) {
      case 'user':
      case 'users':
      case 'people':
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
      case 'hashtag':
        handleSuggestionSelect(`#${item.hashtag || item.value || item.label || ''}`);
        break;
      case 'post':
      case 'posts':
      case 'image':
      case 'images':
      case 'poll':
      case 'polls':
      case 'question':
      case 'questions':
      case 'audio':
      case 'place':
      case 'places':
      case 'article':
        if (targetId) navigate(`/post/${targetId}`);
        break;
      default:
        if (targetId) navigate(`/post/${targetId}`);
        break;
    }
  }, [navigate, handleSuggestionSelect]);

  // Handle creator click
  const handleCreatorClick = useCallback((creator) => {
    navigate(`/profile/${creator.id || creator.uid}`);
  }, [navigate]);

  // Handle follow — the CreatorCarousel button emitted to a console.log no-op,
  // so "Follow" on a recommended creator did nothing. Route it to the canonical
  // follow service (the same one Reels/PostCard use) and reflect the new state
  // in the carousel, rolling back on failure.
  const handleFollow = useCallback(async (creatorId) => {
    if (!user?.uid) {
      toast.error('Sign in to follow creators');
      return;
    }
    if (!creatorId || creatorId === user.uid || followBusyIds.has(creatorId)) return;
    const creators = Array.isArray(trending?.creators) ? trending.creators : [];
    const target = creators.find((c) => (c.id || c.uid) === creatorId);
    const wasFollowing = Boolean(target?.isFollowing);
    const wasRequested = Boolean(target?.requestStatus === 'pending');
    const applyState = (following, requestStatus = null) => {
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
    // Optimistic: a private target becomes a *pending request*, not a follow.
    applyState(!wasFollowing && !wasRequested, null);
    try {
      let finalFollowState = 'none';
      if (wasFollowing || wasRequested) {
        if (wasRequested) await getUserService().cancelFollowRequest(user.uid, creatorId);
        else await getUserService().unfollowUser(user.uid, creatorId);
        applyState(false, null);
        finalFollowState = 'none';
        toast.success(wasRequested ? 'Request withdrawn' : 'Unfollowed');
      } else {
        const res = await getUserService().followUser(user.uid, creatorId);
        // A private account yields `{requested:true}` and creates no edge; show
        // "Requested" rather than claiming a completed follow.
        if (res?.requested || res?.requestStatus === 'pending') {
          applyState(false, 'pending');
          finalFollowState = 'requested';
          toast.success('Follow request sent');
        } else {
          applyState(true, null);
          finalFollowState = 'following';
          toast.success('Following');
        }
      }
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: { targetUserId: creatorId, followState: finalFollowState },
      }));
    } catch (err) {
      applyState(wasFollowing, wasRequested ? 'pending' : null);
      toast.error(err?.message || 'Could not update follow');
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(creatorId);
        return next;
      });
    }
  }, [user?.uid, trending?.creators, followBusyIds, setTrending]);

  // Show search results or home content
  const renderContent = () => {
    if (hasSearched && (query.trim() || selectedTab !== 'all')) {
      if (searchError) {
        return (
          <ErrorState
            title="Search unavailable"
            message={searchError}
            onRetry={() => search(query, { immediate: true })}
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
        />
      );
    }

    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3 }}
        className="space-y-6"
      >
        {/* Recent Searches */}
        {recent.length > 0 && (
          <RecentSearches
            recent={recent}
            onSelect={handleSuggestionSelect}
            onRemove={removeRecent}
            onClear={clearRecent}
            isDark={isDark}
          />
        )}

        {/* For You Section */}
        <ForYouSection isDark={isDark} onSelect={handleCategoryClick} />

        {/* Explore Categories */}
        <ExploreCategories
          onCategoryClick={handleCategoryClick}
          isDark={isDark}
        />

        {/* Sponsored Spotlight & Monetization */}
        <div className="my-3">
          <SponsoredPostCard placement="search" />
        </div>

        {/* Trending Now */}
        <TrendingSection
          type="hashtags"
          title="Trending Now"
          items={Array.isArray(trending) ? trending : (trending?.hashtags || [])}
          onItemClick={(item) => handleSuggestionSelect(`#${item.hashtag || item.label}`)}
        />

        {/* Recommended Creators */}
        <CreatorCarousel
          creators={Array.isArray(trending?.creators) ? trending.creators : []}
          onFollow={handleFollow}
          onCreatorClick={handleCreatorClick}
          followBusyIds={followBusyIds}
        />

        {/* Bottom Spacer for Navigation */}
        <div className="h-8" />
      </motion.div>
    );
  };

  return (
    <div 
      className={cn(
        'min-h-screen',
        isDark 
          ? 'bg-[#03071B] text-white' 
          : 'bg-[#F6F8FC] text-slate-900'
      )}
    >
      {/* Search Header Bar with Input (only when TopAppBar absent) & Category Pills */}
      <div className="px-4 pt-2 pb-3 space-y-3">
        {/* In-Page Quick Search Input (hidden when TopAppBar owns global search) + Voice & Filters */}
        <div className={cn('relative flex items-center gap-2', hasTopAppBar && 'justify-end')}>
          {!hasTopAppBar && (
            <div className="relative flex-1 flex items-center">
              <Search className="absolute left-3.5 w-4 h-4 text-slate-400 pointer-events-none" />
              <input
                aria-label="Search people, tags, videos, and posts..."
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
                placeholder="Search people, tags, videos, and posts..."
                className={cn(
                  'w-full pl-10 pr-9 py-2.5 rounded-2xl text-sm font-medium transition-all outline-none',
                  isDark
                    ? 'bg-white/[0.06] border border-white/10 text-white placeholder-slate-400 focus:bg-white/[0.10] focus:border-purple-500/50'
                    : 'bg-white border border-slate-200 text-slate-900 placeholder-slate-400 shadow-sm focus:border-purple-500'
                )}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    clearSearch();
                    setHasSearched(false);
                    window.dispatchEvent(new CustomEvent('arvdoul:set_search_query', { detail: '' }));
                  }}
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
              'min-h-[44px] min-w-[44px] px-3 rounded-2xl border transition-all flex items-center gap-1.5 justify-center shrink-0 cursor-pointer',
              isListening
                ? 'bg-purple-600 text-white border-purple-500 animate-pulse'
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
              'min-h-[44px] min-w-[44px] px-3 rounded-2xl border transition-all flex items-center gap-1.5 justify-center shrink-0 cursor-pointer',
              showFilters
                ? 'bg-purple-600 text-white border-purple-500 shadow-md shadow-purple-500/25'
                : isDark
                ? 'bg-white/[0.06] border-white/10 text-slate-200 hover:bg-white/[0.10]'
                : 'bg-white border-slate-200 text-slate-700 shadow-sm hover:bg-slate-50'
            )}
            title="Search Filters"
            aria-label="Search Filters"
          >
            <SlidersHorizontal className="w-4 h-4" />
            {hasTopAppBar && <span className="text-xs font-semibold hidden sm:inline">Filters</span>}
          </button>
        </div>

        {/* Category Filter Bar */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const isSelected = selectedTab === cat.id;
            return (
              <button
                type="button"
                key={cat.id}
                onClick={() => handleCategoryClick(cat.id)}
                className={cn(
                  "min-h-[44px] sm:min-h-[40px] flex items-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-semibold whitespace-nowrap transition-all shrink-0 cursor-pointer border",
                  isSelected
                    ? "bg-gradient-to-r from-arvdoul-purple to-arvdoul-blue text-white border-transparent shadow-md shadow-purple-500/20"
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
      <div className="px-4">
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

/**
 * Recent Searches Component
 */
const RecentSearches = memo(({ recent, onSelect, onRemove, onClear, isDark }) => (
  <motion.div
    initial={{ opacity: 0, y: 10 }}
    animate={{ opacity: 1, y: 0 }}
    className="mb-6"
  >
    <div className="flex items-center justify-between mb-3">
      <div className="flex items-center gap-2">
        <div className={cn(
          'w-8 h-8 rounded-xl flex items-center justify-center',
          'bg-gradient-to-r from-arvdoul-purple to-arvdoul-blue'
        )}>
          <Clock className="w-4 h-4 text-white" />
        </div>
        <span className={cn(
          'font-bold text-sm',
          isDark ? 'text-white' : 'text-gray-900'
        )}>
          Recent Searches
        </span>
      </div>
      <button
        type="button"
        onClick={onClear}
        className={cn(
          'min-h-[44px] sm:min-h-[38px] text-xs font-semibold px-3.5 py-2 rounded-xl cursor-pointer',
          'bg-gradient-to-r from-arvdoul-purple/10 to-arvdoul-blue/10',
          'hover:from-arvdoul-purple/20 hover:to-arvdoul-blue/20',
          isDark ? 'text-purple-300' : 'text-arvdoul-indigo',
          'transition-all duration-200'
        )}
      >
        Clear all
      </button>
    </div>
    <div className="flex flex-wrap gap-2">
      {recent.slice(0, 8).map((item, index) => (
        <motion.div
          key={item}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: index * 0.04 }}
          className={cn(
            'min-h-[44px] rounded-2xl',
            'inline-flex items-center overflow-hidden',
            'backdrop-blur-xl border',
            isDark
              ? 'bg-white/[0.05] border-white/10 text-gray-200 hover:bg-white/[0.09]'
              : 'bg-white border-slate-200/80 text-slate-700 hover:bg-slate-50 shadow-sm',
            'transition-all duration-200'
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
            className="min-w-[40px] min-h-[44px] pr-1.5 flex items-center justify-center text-slate-400 hover:text-rose-400 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </motion.div>
      ))}
    </div>
  </motion.div>
));

RecentSearches.displayName = 'RecentSearches';

/**
 * For You Section
 */
const ForYouSection = memo(({ isDark, onSelect }) => (
  <motion.div
    initial={{ opacity: 0, y: 20 }}
    animate={{ opacity: 1, y: 0 }}
    className="mb-6"
  >
    <div className="flex items-center gap-2 mb-4">
      <Sparkles className="w-5 h-5" style={{ color: tokens.color.brand.violet }} />
      <h2 className={cn(
        'text-lg font-bold',
        isDark ? 'text-white' : 'text-gray-900'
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
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: index * 0.1 }}
          whileHover={{ scale: 1.05, y: -5 }}
          whileTap={{ scale: 0.98 }}
          className={cn(
            'flex-shrink-0 w-[180px] h-[150px] rounded-2xl overflow-hidden text-left border border-white/15',
            'cursor-pointer relative group'
          )}
          style={{
            boxShadow: isDark
              ? `0 10px 28px -12px ${brandRgba(0.45)}`
              : `0 10px 24px -12px ${brandRgba(0.28)}`,
          }}
        >
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent z-10" />
          <div
            className={cn(
              "absolute inset-0 transition-transform duration-300 group-hover:scale-110",
              item.key === 'people' && "bg-gradient-to-br from-cyan-600/85 to-blue-700/85",
              item.key === 'posts' && "bg-gradient-to-br from-amber-600/85 to-orange-600/85",
              item.key === 'communities' && "bg-gradient-to-br from-emerald-600/85 to-teal-700/85"
            )}
            style={item.key === 'videos' ? { background: ARVDOUL_GRADIENT } : undefined}
          />
          <div className="absolute inset-0 flex items-center justify-center z-10">
            <div className="w-12 h-12 rounded-2xl bg-white/15 backdrop-blur-md border border-white/20 flex items-center justify-center text-white shadow-lg">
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
            <p className="text-white/70 text-xs mt-0.5">{item.subtitle}</p>
          </div>
          {/* Gradient overlay on hover */}
          <div className="absolute inset-0 bg-gradient-to-t from-arvdoul-purple/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 z-10" />
        </motion.button>
      ))}
    </div>
  </motion.div>
));

ForYouSection.displayName = 'ForYouSection';

/**
 * Explore Categories Grid
 */
const ExploreCategories = memo(({ onCategoryClick, isDark }) => (
  <motion.div
    initial={{ opacity: 0, y: 20 }}
    animate={{ opacity: 1, y: 0 }}
    className="mb-6"
  >
    <h2 className={cn(
      'text-lg font-bold mb-4',
      isDark ? 'text-white' : 'text-gray-900'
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
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: index * 0.04 }}
            whileTap={{ scale: 0.96 }}
            onClick={() => onCategoryClick(category.id)}
            className={cn(
              'min-h-[104px] flex flex-col items-center justify-center p-3.5 rounded-2xl border cursor-pointer',
              'backdrop-blur-xl transition-all duration-200',
              'focus:outline-none focus:ring-2 focus:ring-arvdoul-purple/50',
              isDark
                ? 'bg-[#080F2E]/85 border-white/10 hover:bg-[#0D163E]'
                : 'bg-white border-slate-200/80 hover:bg-slate-50 shadow-sm'
            )}
          >
            <div
              className="w-11 h-11 rounded-xl mb-2 flex items-center justify-center shadow-md"
              style={{ background: ARVDOUL_GRADIENT }}
            >
              <Icon className="w-5 h-5 text-white" />
            </div>
            <span className={cn(
              'text-xs font-semibold text-center leading-tight',
              isDark ? 'text-gray-200' : 'text-slate-700'
            )}>
              {category.label}
            </span>
          </motion.button>
        );
      })}
    </div>
  </motion.div>
));

ExploreCategories.displayName = 'ExploreCategories';

export default SearchScreen;
