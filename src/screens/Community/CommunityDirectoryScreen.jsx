// src/screens/Community/CommunityDirectoryScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import {
  Search, Plus, Filter, Grid, List, Users, TrendingUp, Clock,
  Lock, Globe, Shield, ChevronRight, X, Sparkles
} from 'lucide-react';
import { getCommunityService } from '../../services/communityService';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { LazyImage } from '../../components/Shared/LazyImage';
import ScreenHeader from '../../components/Shared/ScreenHeader';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { readWarmCommunities } from '../../utils/localContentCache.js';

const CommunityDirectoryScreen = () => {
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const communityService = getCommunityService();

  // State. Paint the last directory page immediately; the service revalidates.
  const [warmSnapshot] = useState(() => readWarmCommunities(user?.uid || null, 'dir_popular_all__p1'));
  const [communities, setCommunities] = useState(Array.isArray(warmSnapshot?.communities) ? warmSnapshot.communities : []);
  const [loading, setLoading] = useState(!warmSnapshot);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState('all'); // all, public, private (secret communities are undiscoverable by design)
  const [sortBy, setSortBy] = useState('popular'); // popular, newest, active
  const [viewMode, setViewMode] = useState('grid'); // grid, list
  const [hasMore, setHasMore] = useState(warmSnapshot ? Boolean(warmSnapshot.hasMore) : true);
  const [myCommunities, setMyCommunities] = useState([]);
  const [showFilters, setShowFilters] = useState(false);
  const nextCursorRef = useRef(warmSnapshot?.nextCursor || null);
  const pageRef = useRef(1);
  const requestIdRef = useRef(0);
  const mountedSearchRef = useRef(false);

  // Load communities. `reset` reloads page 1 (filter/sort/search change or
  // first mount); otherwise it appends the next page via the doc-id cursor.
  // Cursor/page state lives in refs, not render closures: putting `page` in the
  // callback deps made the effect re-fire after every load and fetch forever.
  const loadCommunities = useCallback(async (reset = false) => {
    const requestId = ++requestIdRef.current;
    try {
      setLoading(true);
      const startAfterId = reset ? null : nextCursorRef.current;
      const currentPage = reset ? 1 : pageRef.current;

      const result = await communityService.listCommunities({
        page: currentPage,
        startAfterId,
        sortBy,
        filter: filter === 'all' ? null : filter,
        searchQuery,
        viewerId: user?.uid || null,
      });
      if (requestId !== requestIdRef.current) return;

      if (reset) {
        setCommunities(result.communities);
      } else {
        setCommunities(prev => [...prev, ...result.communities]);
      }
      nextCursorRef.current = result.nextCursor ?? null;
      setHasMore(Boolean(result.hasMore));
      pageRef.current = currentPage + 1;
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      __log.error('Failed to load communities:', error);
      toast.error('Failed to load communities');
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [communityService, sortBy, filter, searchQuery, user?.uid]);
  const loadCommunitiesRef = useRef(loadCommunities);
  loadCommunitiesRef.current = loadCommunities;

  // Load user's communities
  const loadMyCommunities = useCallback(async () => {
    if (!user?.uid) return;

    try {
      const communities = await communityService.getUserCommunities(user.uid);
      setMyCommunities(communities);
    } catch (error) {
      __log.error('Failed to load my communities:', error);
    }
  }, [communityService, user?.uid]);

  // Initial load. The callback is read through a ref so a searchQuery change
  // cannot fire this effect too (the debounce below owns search).
  useEffect(() => {
    loadCommunitiesRef.current(true);
  }, [sortBy, filter]);

  useEffect(() => {
    loadMyCommunities();
  }, [loadMyCommunities]);

  // Search debounce (skip the first mount so page load does not double-fetch).
  useEffect(() => {
    if (!mountedSearchRef.current) {
      mountedSearchRef.current = true;
      return undefined;
    }
    const timer = setTimeout(() => {
      loadCommunitiesRef.current(true);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Load more
  const handleLoadMore = useCallback(() => {
    if (!loading && hasMore) {
      loadCommunities(false);
    }
  }, [loading, hasMore, loadCommunities]);

  // Privacy icon
  const getPrivacyIcon = (privacy) => {
    switch (privacy) {
      case 'public':
        return <Globe className="w-4 h-4 text-[var(--arv-success)]" />;
      case 'private':
        return <Lock className="w-4 h-4 text-[var(--arv-warning)]" />;
      case 'secret':
        return <Shield className="w-4 h-4 text-[var(--arv-brand-violet)]" />;
      default:
        return <Globe className="w-4 h-4" />;
    }
  };

  // Community card component
  const CommunityCard = ({ community, isList = false }) => (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -20 }}
      className={`
        group relative bg-arv-surface-raised rounded-2xl overflow-hidden
        border border-arv-line dark:border-arv-line
        hover:border-[var(--arv-info)] dark:hover:border-[var(--arv-info)]
        transition-all duration-300 cursor-pointer
        ${isList ? 'flex' : ''}
      `}
      onClick={() => navigate(`/community/${community.id}`)}
    >
      {/* Cover Image */}
      <div className={`relative ${isList ? 'w-32 h-32' : 'h-32'}`}>
        {community.cover ? (
          <LazyImage
            src={community.cover}
            alt={community.name}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[var(--arv-info)] to-[var(--arv-brand-violet)]" />
        )}

        {/* Privacy Badge */}
        <div className="absolute top-2 right-2 p-1.5 bg-black/50 backdrop-blur-sm rounded-full">
          {getPrivacyIcon(community.privacy)}
        </div>

        {/* Avatar */}
        <div className="absolute -bottom-8 left-4">
          <div className="w-16 h-16 rounded-full border-4 border-white dark:border-arv-line overflow-hidden bg-white">
            {community.avatar ? (
              <LazyImage
                src={community.avatar}
                alt={community.name}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-[var(--arv-info)] to-[var(--arv-brand-violet)] flex items-center justify-center text-onmedia text-xl font-bold">
                {community.name?.charAt(0)?.toUpperCase()}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className={`p-4 ${isList ? 'flex-1 ml-20' : 'pt-12'}`}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-arv-ink dark:text-onmedia group-hover:text-[var(--arv-info)] dark:group-hover:text-[var(--arv-info)] transition-colors">
              {community.name}
            </h3>
            {community.description && (
              <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary line-clamp-2 mt-1">
                {community.description}
              </p>
            )}
          </div>
          <ChevronRight className="w-5 h-5 text-arv-ink-muted opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0" />
        </div>

        {/* Stats */}
        <div className="flex items-center gap-4 mt-3 text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
          <div className="flex items-center gap-1">
            <Users className="w-4 h-4" />
            <span>{typeof community.stats?.memberCount === 'number' ? community.stats.memberCount.toLocaleString() : '—'}</span>
          </div>
          <div className="flex items-center gap-1">
            <TrendingUp className="w-4 h-4" />
            <span>{typeof community.stats?.activityScore === 'number' ? `${community.stats.activityScore} activity` : '— activity'}</span>
          </div>
        </div>

        {/* Tags */}
        {community.tags && community.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-3">
            {community.tags.slice(0, 3).map((tag, index) => (
              <span
                key={index}
                className="px-2 py-0.5 text-xs bg-arv-surface-inset text-arv-ink-secondary dark:text-arv-ink rounded-full"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>
    </motion.div>
  );

  const createButton = isAuthenticated ? (
    <button
      type="button"
      onClick={() => navigate('/community/create')}
      className="min-h-[44px] flex items-center gap-2 px-4 py-2 bg-arvdoul-gradient hover:opacity-95 text-onmedia rounded-xl text-sm font-medium transition-opacity cursor-pointer shrink-0"
    >
      <Plus className="w-4 h-4" />
      <span>Create</span>
    </button>
  ) : null;

  return (
    <div className="min-h-[100dvh] bg-arv-canvas">
      {/* Header */}
      <ScreenHeader
        title="Communities"
        hideTitle={hasTopAppBar}
        onBack={hasTopAppBar ? undefined : () => navigate(-1)}
        actions={hasTopAppBar ? null : createButton}
      />

      {/* Search & Filters Sub-Toolbar */}
      <div
        data-material-tier={tier}
        className={`border-b ${
          blurEnabled ? 'backdrop-blur' : ''
        } ${
          isDark
            ? blurEnabled
              ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_80%,transparent)] border-arv-line-strong'
              : 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong'
            : blurEnabled
              ? 'bg-white/80 border-arv-line'
              : 'bg-white border-arv-line'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 py-3.5">
          <div className="flex flex-col sm:flex-row gap-3">
            {/* Search */}
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-arv-ink-muted" />
              <input aria-label="Search communities"
                type="text"
                placeholder="Search communities..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-arv-surface-inset border-0 rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted focus:ring-2 focus:ring-arvdoul-purple"
              />
              {searchQuery && (
                <button type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-accent)] rounded-full"
                >
                  <X className="w-4 h-4 text-arv-ink-secondary" />
                </button>
              )}
            </div>

            {/* Filter Toggle */}
            <button type="button"
              onClick={() => setShowFilters(!showFilters)}
              className={`
                flex items-center gap-2 px-4 py-3 rounded-xl border transition-colors
                ${showFilters
                  ? 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] border-[var(--arv-info)] dark:border-[var(--arv-info)] text-[var(--arv-info)] dark:text-[var(--arv-info)]'
                  : 'bg-arv-surface-inset border-transparent text-arv-ink dark:text-arv-ink'}
              `}
            >
              <Filter className="w-5 h-5" />
              <span>Filters</span>
            </button>

            {/* View Toggle */}
            <div className="flex items-center bg-arv-surface-inset rounded-xl p-1">
              <button type="button"
                aria-label="Grid view"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
                className={`p-2 rounded-lg transition-colors ${viewMode === 'grid' ? 'bg-arv-surface-raised shadow-sm' : ''}`}
              >
                <Grid className="w-5 h-5 text-arv-ink dark:text-arv-ink" />
              </button>
              <button type="button"
                aria-label="List view"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={`p-2 rounded-lg transition-colors ${viewMode === 'list' ? 'bg-arv-surface-raised shadow-sm' : ''}`}
              >
                <List className="w-5 h-5 text-arv-ink dark:text-arv-ink" />
              </button>
            </div>

            {hasTopAppBar && createButton}
          </div>

          {/* Filter Panel */}
          <AnimatePresence>
            {showFilters && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="pt-4 pb-2 flex flex-wrap gap-4">
                  {/* Sort */}
                  <div>
                    <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                      Sort by
                    </label>
                    <div className="flex gap-2">
                      {[
                        { value: 'popular', label: 'Popular', icon: TrendingUp },
                        { value: 'newest', label: 'Newest', icon: Clock },
                        { value: 'active', label: 'Active', icon: Sparkles }
                      ].map(({ value, label, icon: Icon }) => (
                        <button type="button"
                          key={value}
                          onClick={() => setSortBy(value)}
                          className={`
                            flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors
                            ${sortBy === value
                              ? 'bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_50%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)]'
                              : 'bg-arv-surface-inset text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-accent)]'}
                          `}
                        >
                          <Icon className="w-4 h-4" />
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Privacy Filter */}
                  <div>
                    <label className="block text-sm font-medium text-arv-ink dark:text-arv-ink mb-2">
                      Privacy
                    </label>
                    <div className="flex gap-2">
                      {[
                        { value: 'all', label: 'All', icon: Globe },
                        { value: 'public', label: 'Public', icon: Globe },
                        { value: 'private', label: 'Private', icon: Lock }
                      ].map(({ value, label, icon: Icon }) => (
                        <button type="button"
                          key={value}
                          onClick={() => setFilter(value)}
                          className={`
                            flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors
                            ${filter === value
                              ? 'bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_50%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)]'
                              : 'bg-arv-surface-inset text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-accent)]'}
                          `}
                        >
                          <Icon className="w-4 h-4" />
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-7xl mx-auto px-4 py-6">
        {/* My Communities */}
        {myCommunities.length > 0 && (
          <div className="mb-8">
            <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-4">
              Your Communities
            </h2>
            <div className={`grid gap-4 ${viewMode === 'grid' ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4' : ''}`}>
              {myCommunities.slice(0, 4).map(community => (
                <CommunityCard
                  key={community.id}
                  community={community}
                  isList={viewMode === 'list'}
                />
              ))}
            </div>
          </div>
        )}

        {/* All Communities */}
        <div>
          <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-4">
            {searchQuery ? `Results for "${searchQuery}"` : 'Discover Communities'}
          </h2>

          {loading && communities.length === 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-busy="true" aria-label="Loading communities">
              {[0, 1, 2, 3].map((i) => (
                <div key={`community-skeleton-${i}`} className="rounded-2xl border border-arv-line dark:border-white/10 bg-white dark:bg-arv-surface-raised overflow-hidden animate-pulse">
                  <div className="h-28 bg-arv-surface-secondary dark:bg-white/[0.07]" />
                  <div className="p-4 space-y-3">
                    <div className="h-4 w-2/3 rounded bg-arv-surface-secondary dark:bg-white/10" />
                    <div className="h-3 w-full rounded bg-arv-surface-inset dark:bg-white/[0.06]" />
                    <div className="h-3 w-4/5 rounded bg-arv-surface-inset dark:bg-white/[0.06]" />
                    <div className="h-8 w-28 rounded-full bg-arv-surface-inset dark:bg-white/[0.06]" />
                  </div>
                </div>
              ))}
            </div>
          ) : communities.length === 0 ? (
            <div className="text-center py-16">
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-arv-surface-inset flex items-center justify-center">
                <Users className="w-8 h-8 text-arv-ink-muted" />
              </div>
              <h3 className="text-lg font-medium text-arv-ink dark:text-onmedia mb-2">
                No communities found
              </h3>
              <p className="text-arv-ink-secondary dark:text-arv-ink-secondary mb-6">
                {searchQuery
                  ? 'Try adjusting your search or filters'
                  : 'Be the first to create a community!'}
              </p>
              {isAuthenticated && (
                <button type="button"
                  onClick={() => navigate('/community/create')}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-[var(--arv-info)] hover:bg-[var(--arv-info)] text-onmedia rounded-xl font-medium transition-colors"
                >
                  <Plus className="w-5 h-5" />
                  Create Community
                </button>
              )}
            </div>
          ) : (
            <>
              <div className={`grid gap-4 ${viewMode === 'grid' ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4' : ''}`}>
                <AnimatePresence mode="popLayout">
                  {communities.map(community => (
                    <CommunityCard
                      key={community.id}
                      community={community}
                      isList={viewMode === 'list'}
                    />
                  ))}
                </AnimatePresence>
              </div>

              {/* Load More */}
              {hasMore && (
                <div className="mt-8 text-center">
                  <button type="button"
                    onClick={handleLoadMore}
                    disabled={loading}
                    className="px-8 py-3 bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-glass)] text-arv-ink dark:text-arv-ink rounded-xl font-medium transition-colors disabled:opacity-50"
                  >
                    {loading ? 'Loading...' : 'Load More'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default CommunityDirectoryScreen;
