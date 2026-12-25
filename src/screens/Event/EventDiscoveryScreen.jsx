// src/screens/Event/EventDiscoveryScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { 
  Search, Plus, Calendar, MapPin, Users, Filter, 
  Clock, ChevronRight, X, Video, Globe, Ticket,
  Sparkles, TrendingUp, Grid, List
} from 'lucide-react';
import { getEventService } from '../../services/eventService';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { format } from 'date-fns';
import { LazyImage } from '../../components/Shared/LazyImage';
import ScreenHeader from '../../components/Shared/ScreenHeader';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { readWarmEvents } from '../../utils/localContentCache.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const toValidEventDate = (value) => {
  if (!value) return null;
  const d = value?.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

const EventDiscoveryScreen = () => {
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const eventService = getEventService();

  // State. The warm discovery page paints immediately; the service revalidates.
  const [warmSnapshot] = useState(() => readWarmEvents(user?.uid || null, 'ev_upcoming_default_all_all_all__p1'));
  const [events, setEvents] = useState(Array.isArray(warmSnapshot?.events) ? warmSnapshot.events : []);
  const [loading, setLoading] = useState(!warmSnapshot);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState('all'); // all, upcoming, live, past
  const [type, setType] = useState('all'); // all, digital, physical, hybrid
  const [sortBy, setSortBy] = useState('upcoming');
  const [viewMode, setViewMode] = useState('grid');
  const [hasMore, setHasMore] = useState(warmSnapshot ? Boolean(warmSnapshot.hasMore) : true);
  const [myEvents, setMyEvents] = useState([]);
  const [showFilters, setShowFilters] = useState(false);
  const nextCursorRef = useRef(warmSnapshot?.nextCursor || null);
  const pageRef = useRef(1);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const mountedSearchRef = useRef(false);

  // Load events. `reset` reloads page 1 (filter/sort/type/search change or
  // first mount); otherwise it appends the next page via the doc-id cursor.
  // Pagination & search live in refs so loadEvents identity never cycles on
  // setPage() and causes duplicate/looping fetches.
  const loadEvents = useCallback(async (reset = false) => {
    try {
      setLoading(true);
      const currentPage = reset ? 1 : pageRef.current;
      const startAfterId = reset ? null : nextCursorRef.current;

      const options = {
        page: currentPage,
        startAfterId,
        sortBy,
        viewerId: user?.uid
      };

      const trimmedSearch = searchQueryRef.current.trim();
      if (trimmedSearch) {
        options.searchQuery = trimmedSearch;
      }

      if (type !== 'all') {
        options.type = type;
      }

      const now = new Date();
      // No writer flips events to 'live'/'ended', so discovery derives both
      // from the start/end window. Past events must not sort to the top.
      if (filter === 'upcoming') {
        options.status = ['published', 'open'];
        options.startFrom = now;
        options.notPast = true;
      } else if (filter === 'live') {
        options.status = ['published', 'open', 'live'];
        options.liveOnly = true;
      } else if (filter === 'past') {
        options.startBefore = now;
        options.pastOnly = true;
      } else {
        options.startFrom = now;
        options.notPast = true;
      }

      const result = await raceWithTimeout(eventService.listEvents(options), 10000);
      const batch = Array.isArray(result?.events) ? result.events : [];

      if (reset) {
        setEvents(batch);
      } else {
        setEvents((prev) => {
          const merged = new Map(prev.map((ev) => [ev.id, ev]));
          for (const ev of batch) merged.set(ev.id, ev);
          return Array.from(merged.values());
        });
      }
      nextCursorRef.current = result?.nextCursor ?? null;
      setHasMore(Boolean(result?.hasMore));
      pageRef.current = currentPage + 1;
    } catch (error) {
      __log.error('Failed to load events:', error);
      toast.error('Failed to load events');
    } finally {
      setLoading(false);
    }
  }, [eventService, sortBy, type, filter, user?.uid]);

  // Load user's events (deduped so organizer+attendee does not render twice)
  const loadMyEvents = useCallback(async () => {
    if (!user?.uid) {
      setMyEvents([]);
      return;
    }

    try {
      const [registrations, organized] = await Promise.all([
        eventService.getUserRegistrations(),
        eventService.getOrganizedEvents(user.uid),
      ]);
      const deduped = new Map();
      for (const ev of Array.isArray(registrations) ? registrations : []) {
        if (ev?.id) deduped.set(ev.id, ev);
      }
      for (const ev of Array.isArray(organized) ? organized : []) {
        if (ev?.id) deduped.set(ev.id, ev);
      }
      setMyEvents(Array.from(deduped.values()));
    } catch (error) {
      __log.error('Failed to load my events:', error);
    }
  }, [eventService, user?.uid]);

  // Initial load & filter changes
  useEffect(() => {
    loadEvents(true);
  }, [loadEvents]);

  useEffect(() => {
    loadMyEvents();
  }, [loadMyEvents]);

  // Search debounce (skip initial mount so page load doesn't double-fetch)
  useEffect(() => {
    if (!mountedSearchRef.current) {
      mountedSearchRef.current = true;
      return undefined;
    }
    const timer = setTimeout(() => {
      loadEvents(true);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, loadEvents]);

  // Load more
  const handleLoadMore = useCallback(() => {
    if (!loading && hasMore) {
      loadEvents(false);
    }
  }, [loading, hasMore, loadEvents]);

  // Get event type icon
  const getTypeIcon = (eventType) => {
    switch (eventType) {
      case 'digital':
        return <Video className="w-4 h-4 text-[var(--arv-info)]" />;
      case 'physical':
        return <MapPin className="w-4 h-4 text-[var(--arv-success)]" />;
      case 'hybrid':
        return <Globe className="w-4 h-4 text-[var(--arv-brand-violet)]" />;
      default:
        return <Calendar className="w-4 h-4 text-arv-ink-muted" />;
    }
  };

  // Event status badge
  const getStatusBadge = (event) => {
    if (event.status === 'cancelled') {
      return { text: 'Cancelled', className: 'bg-[var(--arv-error)] text-onmedia' };
    }
    if (event.status === 'ended') {
      return { text: 'Ended', className: 'bg-[var(--arv-bg-dark-accent)] text-onmedia' };
    }
    const now = new Date();
    const start = toValidEventDate(event.startDate);
    const end = toValidEventDate(event.endDate);

    if (event.status === 'live' || (start && now >= start && (!end || now <= end))) {
      return { text: 'Live Now', className: 'bg-[var(--arv-error)] text-onmedia' };
    }
    if (end && now > end) {
      return { text: 'Ended', className: 'bg-[var(--arv-bg-dark-accent)] text-onmedia' };
    }
    if (event.capacity > 0 && event.stats?.attendeeCount >= event.capacity) {
      return { text: 'Sold Out', className: 'bg-[var(--arv-warning)] text-onmedia' };
    }
    return null;
  };

  // Event card component
  const EventCard = ({ event, isList = false }) => {
    const statusBadge = getStatusBadge(event);
    const startDate = toValidEventDate(event.startDate);

    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        className={`
          group relative rounded-2xl overflow-hidden border transition-all duration-200 cursor-pointer
          bg-white dark:bg-arv-surface-inset border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] dark:border-white/[0.08]
          hover:border-arvdoul-purple/50 shadow-sm
          ${isList ? 'flex flex-col sm:flex-row' : ''}
        `}
        onClick={() => navigate(`/event/${event.id}`)}
      >
        {/* Cover Image */}
        <div className={`relative shrink-0 ${isList ? 'w-full sm:w-48 h-36 sm:h-auto' : 'h-44'}`}>
          {event.coverImage ? (
            <LazyImage
              src={event.coverImage}
              alt={event.title}
              className="w-full h-full object-cover"
            />
          ) : (
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ background: BRAND_GRADIENT }}
            >
              <Calendar className="w-11 h-11 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]" />
            </div>
          )}

          {/* Status Badge */}
          {statusBadge && (
            <div className={`absolute top-2.5 left-2.5 px-2.5 py-1 text-xs font-semibold rounded-full shadow-sm ${statusBadge.className}`}>
              {statusBadge.text}
            </div>
          )}

          {/* Type Badge */}
          <div className={`absolute top-2.5 right-2.5 p-1.5 rounded-full bg-black/55 ${blurEnabled ? 'backdrop-blur-sm' : ''}`}>
            {getTypeIcon(event.type)}
          </div>
        </div>

        {/* Content */}
        <div className={`p-4 ${isList ? 'flex-1 min-w-0' : ''}`}>
          {/* Date */}
          {startDate && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] mb-1.5 tabular-nums">
              <Calendar className="w-3.5 h-3.5 shrink-0" />
              <span>{format(startDate, 'EEE, MMM d, yyyy')}</span>
              <span aria-hidden="true">·</span>
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{format(startDate, 'h:mm a')}</span>
            </div>
          )}

          {/* Title */}
          <h3 className="font-bold text-arv-ink dark:text-onmedia group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors line-clamp-2 pr-6">
            {event.title}
          </h3>

          {/* Location */}
          {event.location && (
            <div className="flex items-center gap-1.5 mt-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{event.location}</span>
            </div>
          )}

          {/* Stats */}
          <div className="flex items-center gap-4 mt-3 text-xs font-medium text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
            <div className="flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              <span>
                {typeof event.stats?.attendeeCount === 'number' ? event.stats.attendeeCount : '—'}
                {event.capacity > 0 && ` / ${event.capacity}`}
              </span>
            </div>
            {event.tickets?.isFree === false && (
              <div className="flex items-center gap-1">
                <Ticket className="w-3.5 h-3.5" />
                <span>Paid</span>
              </div>
            )}
          </div>

          {/* Arrow */}
          <ChevronRight className="absolute bottom-4 right-4 w-5 h-5 text-arv-ink-muted opacity-0 group-hover:opacity-100 transition-opacity" />
        </div>
      </motion.div>
    );
  };

  const createButton = isAuthenticated ? (
    <button
      type="button"
      onClick={() => navigate('/event/create')}
      style={{ background: BRAND_GRADIENT }}
      className="min-h-[44px] flex items-center gap-2 px-4 py-2 text-onmedia rounded-xl text-sm font-semibold shadow-sm hover:brightness-105 transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
    >
      <Plus className="w-4 h-4" />
      <span>Create Event</span>
    </button>
  ) : null;

  return (
    <div className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas">
      {/* Header */}
      <ScreenHeader
        title="Events"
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
              ? 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] border-white/[0.08]'
              : 'bg-arv-surface-inset border-white/[0.08]'
            : blurEnabled
              ? 'bg-white/85 border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
              : 'bg-white border-arv-line'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 py-3.5">
          <div className="flex flex-col sm:flex-row gap-3">
            {/* Search */}
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-arv-ink-muted" />
              <input
                aria-label="Search events"
                type="text"
                placeholder="Search events..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full min-h-[44px] pl-11 pr-11 py-2.5 bg-arv-surface-inset dark:bg-white/[0.06] border border-transparent focus:border-arvdoul-purple/50 rounded-xl text-arv-ink dark:text-onmedia placeholder:text-arv-ink-muted dark:placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)] dark:hover:bg-white/10 rounded-xl transition-colors"
                >
                  <X className="w-4 h-4 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Filter Toggle */}
              <button
                type="button"
                onClick={() => setShowFilters(!showFilters)}
                className={`
                  min-h-[44px] flex items-center gap-2 px-4 py-2 rounded-xl border transition-colors text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                  ${showFilters
                    ? 'bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border-[var(--arv-brand-violet)] dark:border-[color-mix(in_srgb,var(--arv-brand-soft-violet)_50%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                    : 'bg-arv-surface-inset dark:bg-white/[0.06] border-transparent text-arv-ink dark:text-arv-ink hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)] dark:hover:bg-white/10'}
                `}
              >
                <Filter className="w-4 h-4" />
                <span>Filters</span>
              </button>

              {/* View Toggle */}
              <div className="flex items-center bg-arv-surface-inset dark:bg-white/[0.06] rounded-xl p-1">
                <button
                  type="button"
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => setViewMode('grid')}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors ${viewMode === 'grid' ? 'bg-white dark:bg-arv-canvas shadow-sm text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]' : 'text-arv-ink-secondary dark:text-arv-ink'}`}
                >
                  <Grid className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="List view"
                  aria-pressed={viewMode === 'list'}
                  onClick={() => setViewMode('list')}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors ${viewMode === 'list' ? 'bg-white dark:bg-arv-canvas shadow-sm text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]' : 'text-arv-ink-secondary dark:text-arv-ink'}`}
                >
                  <List className="w-4 h-4" />
                </button>
              </div>
              {hasTopAppBar && createButton}
            </div>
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
                  {/* Filter */}
                  <div>
                    <label className="block text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-2">
                      Time
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { value: 'all', label: 'All', icon: Sparkles },
                        { value: 'upcoming', label: 'Upcoming', icon: Calendar },
                        { value: 'live', label: 'Live', icon: TrendingUp }
                      ].map(({ value, label, icon: Icon }) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setFilter(value)}
                          className={`
                            min-h-[44px] flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors
                            ${filter === value
                              ? 'bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] border border-[var(--arv-brand-violet)] dark:border-[color-mix(in_srgb,var(--arv-brand-soft-violet)_50%,transparent)]'
                              : 'bg-arv-surface-inset dark:bg-white/[0.06] text-arv-ink dark:text-arv-ink border border-transparent hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10'}
                          `}
                        >
                          <Icon className="w-4 h-4" />
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Type */}
                  <div>
                    <label className="block text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-2">
                      Type
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { value: 'all', label: 'All' },
                        { value: 'digital', label: 'Digital' },
                        { value: 'physical', label: 'Physical' },
                        { value: 'hybrid', label: 'Hybrid' }
                      ].map(({ value, label }) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setType(value)}
                          className={`
                            min-h-[44px] px-3.5 py-2 rounded-xl text-sm font-medium transition-colors
                            ${type === value
                              ? 'bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] border border-[var(--arv-brand-violet)] dark:border-[color-mix(in_srgb,var(--arv-brand-soft-violet)_50%,transparent)]'
                              : 'bg-arv-surface-inset dark:bg-white/[0.06] text-arv-ink dark:text-arv-ink border border-transparent hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10'}
                          `}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Sort */}
                  <div>
                    <label className="block text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink mb-2">
                      Sort by
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { value: 'upcoming', label: 'Soonest' },
                        { value: 'popular', label: 'Popular' },
                        { value: 'recent', label: 'Recently Added' }
                      ].map(({ value, label }) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setSortBy(value)}
                          className={`
                            min-h-[44px] px-3.5 py-2 rounded-xl text-sm font-medium transition-colors
                            ${sortBy === value
                              ? 'bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] border border-[var(--arv-brand-violet)] dark:border-[color-mix(in_srgb,var(--arv-brand-soft-violet)_50%,transparent)]'
                              : 'bg-arv-surface-inset dark:bg-white/[0.06] text-arv-ink dark:text-arv-ink border border-transparent hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10'}
                          `}
                        >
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
        {/* My Events */}
        {myEvents.length > 0 && (
          <div className="mb-8">
            <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-4">
              Your Events
            </h2>
            <div className={`grid gap-4 ${viewMode === 'grid' ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4' : ''}`}>
              {myEvents.slice(0, 4).map(event => (
                <EventCard 
                  key={event.id} 
                  event={event} 
                  isList={viewMode === 'list'}
                />
              ))}
            </div>
          </div>
        )}

        {/* All Events */}
        <div>
          <h2 className="text-lg font-bold text-arv-ink dark:text-onmedia mb-4">
            {searchQuery ? `Results for "${searchQuery}"` : 'Discover Events'}
          </h2>
          
          {loading && events.length === 0 ? (
            <div className={`grid gap-4 ${viewMode === 'grid' ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4' : ''}`} aria-busy="true" aria-label="Loading events">
              {[0, 1, 2, 3].map((i) => (
                <div key={`event-skeleton-${i}`} className="rounded-2xl border border-arv-line dark:border-white/10 bg-white dark:bg-arv-surface-raised overflow-hidden animate-pulse">
                  <div className="h-32 bg-arv-surface-secondary dark:bg-white/[0.07]" />
                  <div className="p-4 space-y-3">
                    <div className="h-3 w-24 rounded bg-arv-surface-secondary dark:bg-white/10" />
                    <div className="h-4 w-3/4 rounded bg-arv-surface-secondary dark:bg-white/10" />
                    <div className="h-3 w-full rounded bg-arv-surface-inset dark:bg-white/[0.06]" />
                    <div className="h-8 w-32 rounded-full bg-arv-surface-inset dark:bg-white/[0.06]" />
                  </div>
                </div>
              ))}
            </div>
          ) : events.length === 0 ? (
            <div className="text-center py-16">
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-arv-surface-inset flex items-center justify-center">
                <Calendar className="w-8 h-8 text-arv-ink-muted" />
              </div>
              <h3 className="text-lg font-medium text-arv-ink dark:text-onmedia mb-2">
                No events found
              </h3>
              <p className="text-arv-ink-secondary dark:text-arv-ink-secondary mb-6">
                {searchQuery 
                  ? 'Try adjusting your search or filters'
                  : 'Be the first to create an event!'}
              </p>
              {isAuthenticated && (
                <button
                  type="button"
                  onClick={() => navigate('/event/create')}
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] inline-flex items-center gap-2 px-6 py-3 text-onmedia rounded-xl font-semibold shadow-sm hover:brightness-105 transition-all"
                >
                  <Plus className="w-5 h-5" />
                  Create Event
                </button>
              )}
            </div>
          ) : (
            <>
              <div className={`grid gap-4 ${viewMode === 'grid' ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4' : ''}`}>
                <AnimatePresence mode="popLayout">
                  {events.map(event => (
                    <EventCard
                      key={event.id}
                      event={event}
                      isList={viewMode === 'list'}
                    />
                  ))}
                </AnimatePresence>
              </div>

              {/* Load More */}
              {hasMore && (
                <div className="mt-8 text-center">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={loading}
                    className="min-h-[44px] px-8 py-3 bg-white dark:bg-arv-surface-inset border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 text-arv-ink dark:text-arv-ink rounded-xl font-semibold transition-colors disabled:opacity-50"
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

export default EventDiscoveryScreen;
