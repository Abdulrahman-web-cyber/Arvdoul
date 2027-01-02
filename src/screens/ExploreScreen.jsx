// src/screens/ExploreScreen.jsx

import { logIgnored } from "../utils/logIgnored.js";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Compass,
  Search,
  RefreshCw,
  Users,
  Hash,
  Play,
  Calendar,
  MapPin,
  Globe,
  CheckCircle2,
  UserPlus,
  UserCheck,
  Clock,
  Loader2,
  ChevronRight,
  Sparkles,
  Flame,
  Eye,
  Heart,
} from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { useAdaptiveMaterial } from "../hooks/useAdaptiveMaterial.js";
import searchService from "../services/searchService.js";
import { getUserService } from "../services/userService.js";
import { getStoryService } from "../services/storyService.js";
import { getVideoService } from "../services/videoService.js";
import { getCommunityService } from "../services/communityService.js";
import { getEventService } from "../services/eventService.js";
import {
  resolveActorName,
  pickHandle,
  resolveVerifiedFlag,
} from "../services/profileReadModel.js";
import {
  bumpUserFollowerRecord,
  computeFollowFollowerDelta,
  getRecordUserId,
  readFollowerCount,
} from "../lib/followCountSync.js";
import { formatCount } from "../lib/searchUtils";
import { LazyImage } from "../components/Shared/LazyImage";
import ProfileAvatar from "../components/profile/ProfileAvatar";
import ErrorState from "../design-system/ErrorState.jsx";
import EmptyState from "../design-system/EmptyState.jsx";
import {
  BRAND_GRADIENT,
  brandCanvasBackground,
  brandRgba,
} from "../design-system/tokens.js";
import { cn } from "../lib/utils";
import { readWarmSearch, writeWarmSearch } from "../utils/localContentCache.js";
import { useSearchStore } from "../store/searchStore.js";
import metricsService from "../services/metricsService.js";
import { prefetchRoute } from "../utils/routePrefetcher.js";
import { raceWithTimeout } from "../utils/raceWithTimeout.js";

const EXPLORE_SCOPES = [
  { id: "all", label: "All Discovery", icon: Compass },
  { id: "people", label: "People", icon: Users },
  { id: "sparks", label: "Sparks", icon: Play },
  { id: "tags", label: "Trending Tags", icon: Hash },
  { id: "communities", label: "Communities", icon: Globe },
  { id: "events", label: "Events", icon: Calendar },
];
const EXPLORE_SCOPE_IDS = new Set(EXPLORE_SCOPES.map((item) => item.id));

function formatSnapshotAge(savedAt, now) {
  if (!savedAt) return null;
  const ageMs = Math.max(0, Number(now) - Number(savedAt));
  if (!Number.isFinite(ageMs)) return null;
  const minutes = Math.floor(ageMs / 60000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours}h ago`;
  return `Updated ${Math.floor(hours / 24)}d ago`;
}

function formatShortDate(dateValue) {
  if (!dateValue) return "Upcoming";
  const d = typeof dateValue?.toDate === "function"
    ? dateValue.toDate()
    : new Date(dateValue);
  if (Number.isNaN(d.getTime())) return "Upcoming";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatVideoThumb(video) {
  if (!video) return null;
  if (video.thumbnailUrl) return video.thumbnailUrl;
  if (video.thumbnail) return video.thumbnail;
  if (video.posterUrl) return video.posterUrl;
  if (video.muxPlaybackId) {
    return `https://image.mux.com/${video.muxPlaybackId}/thumbnail.jpg?width=420`;
  }
  return null;
}

const SectionHeader = memo(({ title, subtitle, icon: Icon, actionLabel, onAction }) => (
  <div className="flex items-center justify-between gap-3 mb-3.5">
    <div className="flex items-center gap-3 min-w-0">
      <div
        className="w-9 h-9 rounded-2xl flex items-center justify-center text-onmedia shrink-0 shadow-sm"
        style={{ background: BRAND_GRADIENT }}
      >
        <Icon className="w-4 h-4" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <h2 className={cn("text-base sm:text-lg font-extrabold tracking-tight truncate", "text-arv-ink")}>
          {title}
        </h2>
        {subtitle && (
          <p className={cn("text-xs truncate", "text-arv-ink-muted")}>
            {subtitle}
          </p>
        )}
      </div>
    </div>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className={cn(
          "min-h-[44px] px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1 shrink-0 whitespace-nowrap cursor-pointer transition-colors",
          "text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:bg-[var(--arv-surface-hover)]"
        )}
      >
        <span>{actionLabel}</span>
        <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    )}
  </div>
));

SectionHeader.displayName = "SectionHeader";

export default function ExploreScreen() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { user } = useAuth();
  const { motionEnabled, tier: materialTier } = useAdaptiveMaterial();

  const viewerId = user?.uid || null;
  const [searchParams, setSearchParams] = useSearchParams();
  const recentSearches = useSearchStore((state) => (Array.isArray(state.recent) ? state.recent : []));
  const exploreCacheKey = "explore:hub_v1";
  const initialWarmExplore = useMemo(
    () => readWarmSearch(viewerId || "public", exploreCacheKey),
    [viewerId]
  );
  const hasWarmExplore = Boolean(
    initialWarmExplore &&
      (initialWarmExplore.people?.length ||
        initialWarmExplore.hashtags?.length ||
        initialWarmExplore.sparks?.length ||
        initialWarmExplore.communities?.length ||
        initialWarmExplore.events?.length)
  );

  const initialScope = EXPLORE_SCOPE_IDS.has(searchParams.get("scope")) ? searchParams.get("scope") : "all";
  const [scope, setScope] = useState(initialScope);
  const [quickQuery, setQuickQuery] = useState("");
  const [snapshotAt, setSnapshotAt] = useState(() => Number(initialWarmExplore?.savedAt) || null);
  const [snapshotNow, setSnapshotNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(!hasWarmExplore);
  const [refreshing, setRefreshing] = useState(false);
  const [fatalError, setFatalError] = useState(null);

  const [people, setPeople] = useState(() => initialWarmExplore?.people || []);
  const [hashtags, setHashtags] = useState(() => initialWarmExplore?.hashtags || []);
  const [sparks, setSparks] = useState(() => initialWarmExplore?.sparks || []);
  const [communities, setCommunities] = useState(() => initialWarmExplore?.communities || []);
  const [events, setEvents] = useState(() => initialWarmExplore?.events || []);

  const [followStates, setFollowStates] = useState({});
  const followStatesRef = useRef({});
  const [followBusyIds, setFollowBusyIds] = useState(() => new Set());
  const [vibeRingMap, setVibeRingMap] = useState(() => new Map());
  const loadSeqRef = useRef(0);
  const hasExploreContentRef = useRef(hasWarmExplore);
  hasExploreContentRef.current = Boolean(
    people.length || hashtags.length || sparks.length || communities.length || events.length
  );

  const urlScopeParam = searchParams.get("scope") || "all";
  useEffect(() => {
    if (EXPLORE_SCOPE_IDS.has(urlScopeParam) && urlScopeParam !== scope) {
      setScope(urlScopeParam);
    }
  }, [urlScopeParam, scope]);

  useEffect(() => {
    const timer = setInterval(() => setSnapshotNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  const handleScopeChange = useCallback((nextScope) => {
    if (!EXPLORE_SCOPE_IDS.has(nextScope)) return;
    setScope(nextScope);
    const nextParams = new URLSearchParams(searchParams);
    if (nextScope === "all") nextParams.delete("scope");
    else nextParams.set("scope", nextScope);
    setSearchParams(nextParams, { replace: true });
    metricsService.incrementCounter("explore_scope_selected_total");
  }, [searchParams, setSearchParams]);

  const hydratePeopleMeta = useCallback(async (items, activeViewerId) => {
    const ids = items
      .map((item) => item?.id || item?.uid || item?.objectID)
      .filter((id) => Boolean(id) && id !== activeViewerId);
    if (ids.length === 0) return;

    const tasks = [];
    if (activeViewerId) {
      tasks.push(
        getUserService()
          .getFollowStates(activeViewerId, ids)
          .then((states) => {
            if (!(states instanceof Map)) return;
            const next = {};
            for (const id of ids) {
              const s = states.get(id);
              if (!s) continue;
              next[id] = s.isFollowing
                ? "following"
                : s.requestStatus === "pending"
                  ? "requested"
                  : s.isFollower
                    ? "follow_back"
                    : "none";
            }
            followStatesRef.current = { ...followStatesRef.current, ...next };
            setFollowStates((prev) => ({ ...prev, ...next }));
          })
          .catch(logIgnored('src/screens/ExploreScreen.jsx:174'))
      );
    }

    tasks.push(
      getStoryService()
        .getUserVibeRingStates(ids.slice(0, 30), activeViewerId)
        .then((resMap) => {
          if (!(resMap instanceof Map) || resMap.size === 0) return;
          setVibeRingMap((prev) => {
            const next = new Map(prev);
            resMap.forEach((val, k) => next.set(k, val));
            return next;
          });
        })
        .catch(logIgnored('src/screens/ExploreScreen.jsx:189'))
    );

    await Promise.allSettled(tasks);
  }, []);

  const loadDiscovery = useCallback(async ({ force = false } = {}) => {
    const seq = ++loadSeqRef.current;
    if (force) setRefreshing(true);
    else if (!hasExploreContentRef.current) setLoading(true);
    setFatalError(null);
    // A section that fails must keep its last good snapshot. Writing an empty
    // array for the failed source blanked Explore after one cold timeout.
    const priorWarm = readWarmSearch(viewerId || "public", exploreCacheKey) || {};

    const bounded = (p, label) => raceWithTimeout(p, 9000, { timeoutError: `${label} timed out` });
    const [
      peopleRes,
      tagsRes,
      sparksRes,
      communitiesRes,
      eventsRes,
    ] = await Promise.allSettled([
      bounded(searchService.search("", {
        indices: ["users"],
        hitsPerPage: 16,
        sortBy: "followers_desc",
        allowEmpty: true,
        immediate: true,
        background: true,
        userId: viewerId,
      }), "People"),
      bounded(searchService.getFacetValues("posts", "hashtags", "", { hitsPerPage: 12 }), "Topics"),
      bounded(getVideoService().getVideoFeed(viewerId, { feedType: "sparks", limit: 8 }), "Sparks"),
      bounded((async () => {
        const service = getCommunityService();
        if (viewerId) {
          try {
            const recommended = await service.getRecommendedCommunities(viewerId, 8);
            if (Array.isArray(recommended) && recommended.length > 0) {
              return { communities: recommended };
            }
          } catch (error) {
            logIgnored('src/screens/ExploreScreen.jsx:communitiesRecommended')(error);
          }
        }
        return service.listCommunities({
          sortBy: "popular",
          viewerId,
          page: 1,
          forceRefresh: force,
        });
      })(), "Communities"),
      bounded(getEventService().listEvents({
        sortBy: "upcoming",
        notPast: true,
        viewerId,
        page: 1,
        forceRefresh: force,
      }), "Events"),
    ]);

    if (seq !== loadSeqRef.current) return;

    let succeededCount = 0;
    let nextPeople = Array.isArray(priorWarm.people) ? priorWarm.people : [];
    let nextTags = Array.isArray(priorWarm.hashtags) ? priorWarm.hashtags : [];
    let nextSparks = Array.isArray(priorWarm.sparks) ? priorWarm.sparks : [];
    let nextCommunities = Array.isArray(priorWarm.communities) ? priorWarm.communities : [];
    let nextEvents = Array.isArray(priorWarm.events) ? priorWarm.events : [];

    if (peopleRes.status === "fulfilled" && peopleRes.value && peopleRes.value.success !== false) {
      succeededCount += 1;
      const items = (peopleRes.value?.items || [])
        .filter((u) => (u?.id || u?.uid) && (u?.id || u?.uid) !== viewerId)
        .slice(0, 16);
      nextPeople = items;
      setPeople(items);
      hydratePeopleMeta(items, viewerId);
    }

    if (tagsRes.status === "fulfilled" && tagsRes.value && tagsRes.value.success !== false && Array.isArray(tagsRes.value.facetValues)) {
      succeededCount += 1;
      nextTags = tagsRes.value.facetValues
        .map((tag) => ({
          tag: String(tag.value || tag.hashtag || tag.label || tag.name || "").replace(/^#/, "").trim(),
          count: Number(tag.count ?? tag.postCount ?? 0),
        }))
        .filter((t) => Boolean(t.tag))
        .slice(0, 12);
      setHashtags(nextTags);
    }

    if (sparksRes.status === "fulfilled" && Array.isArray(sparksRes.value?.feed)) {
      succeededCount += 1;
      nextSparks = sparksRes.value.feed.slice(0, 8);
      setSparks(nextSparks);
    }

    if (communitiesRes.status === "fulfilled" && Array.isArray(communitiesRes.value?.communities)) {
      succeededCount += 1;
      nextCommunities = communitiesRes.value.communities.slice(0, 8);
      setCommunities(nextCommunities);
    }

    if (eventsRes.status === "fulfilled" && Array.isArray(eventsRes.value?.events)) {
      succeededCount += 1;
      nextEvents = eventsRes.value.events.slice(0, 8);
      setEvents(nextEvents);
    }

    const failedCount = 5 - succeededCount;
    if (succeededCount > 0) {
      setSnapshotAt(Date.now());
      if (failedCount > 0) {
        setFatalError(`${failedCount} discovery ${failedCount === 1 ? "feed" : "feeds"} could not refresh.`);
      }
      writeWarmSearch(viewerId || "public", exploreCacheKey, {
        people: (nextPeople || []).map((p) => ({
          id: p.id || p.uid,
          type: p.type || "user",
          raw: p.raw ? {
            id: p.raw.id || p.raw.objectID,
            displayName: p.raw.displayName,
            name: p.raw.name,
            username: p.raw.username,
            photoURL: p.raw.photoURL,
            isVerified: p.raw.isVerified,
            followerCount: p.raw.followerCount ?? p.raw.followers,
            location: p.raw.location,
            bio: typeof p.raw.bio === "string" ? p.raw.bio.slice(0, 140) : undefined,
          } : undefined,
        })),
        hashtags: nextTags || [],
        sparks: (nextSparks || []).map((v) => ({
          id: v.id || v.videoId,
          title: v.title,
          caption: v.caption,
          thumbnailUrl: formatVideoThumb(v),
          authorName: v.creator?.displayName || v.authorName,
          views: v.stats?.views ?? v.views ?? 0,
          likes: v.stats?.likes ?? v.likes ?? 0,
        })),
        communities: (nextCommunities || []).map((c) => ({
          id: c.id,
          name: c.name,
          description: typeof c.description === "string" ? c.description.slice(0, 120) : undefined,
          avatarUrl: c.avatarUrl || c.coverImage || c.bannerUrl || null,
          memberCount: c.stats?.memberCount ?? c.memberCount ?? 0,
          category: c.category,
        })),
        events: (nextEvents || []).map((ev) => ({
          id: ev.id,
          title: ev.title,
          isOnline: ev.isOnline,
          location: typeof ev.location === "string" ? ev.location : ev.location?.displayName,
          attendeeCount: ev.stats?.attendeeCount ?? ev.attendeeCount ?? 0,
          startDate: typeof ev.startDate === "string" || typeof ev.startDate === "number" ? ev.startDate : undefined,
        })),
        savedAt: Date.now(),
      });
    } else {
      setFatalError("Could not load global discovery feeds right now.");
    }

    setLoading(false);
    setRefreshing(false);
  }, [viewerId, hydratePeopleMeta]);

  useEffect(() => {
    if (initialWarmExplore?.people?.length) {
      hydratePeopleMeta(initialWarmExplore.people, viewerId);
    }
    loadDiscovery({ force: false });
    const t = setTimeout(() => {
      prefetchRoute("/search");
      prefetchRoute("/profile/view");
      prefetchRoute("/sparks");
    }, 200);
    return () => clearTimeout(t);
  }, [loadDiscovery, initialWarmExplore, hydratePeopleMeta, viewerId]);

  const applyFollowTransition = useCallback((targetId, rawNextState, isFollowerFlag) => {
    if (!targetId) return;
    const prevState = followStatesRef.current[targetId] || "none";
    const nextState =
      rawNextState === "none" &&
      typeof isFollowerFlag !== "boolean" &&
      prevState === "follow_back"
        ? "follow_back"
        : rawNextState;

    followStatesRef.current = {
      ...followStatesRef.current,
      [targetId]: nextState,
    };
    setFollowStates((prev) => ({
      ...prev,
      [targetId]: nextState,
    }));

    const delta = computeFollowFollowerDelta(prevState, nextState);
    if (delta !== 0) {
      setPeople((prev) =>
        prev.map((p) => (getRecordUserId(p) === targetId ? bumpUserFollowerRecord(p, delta) : p))
      );
    }
  }, []);

  useEffect(() => {
    const onFollowChanged = (evt) => {
      const detail = evt?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      if (detail.actorUserId && viewerId && detail.actorUserId !== viewerId) return;
      applyFollowTransition(detail.targetUserId, detail.followState, detail.isFollower);
    };
    const onAuthorHidden = (evt) => {
      const targetId = evt?.detail?.targetId;
      const action = evt?.detail?.action;
      if (!targetId) return;
      const hideActions = new Set(["block", "mute", "restrict"]);
      // Legacy dispatch has no action and was a hide.
      if (action && !hideActions.has(action)) {
        // Unblock/unmute/unrestrict should bring the author back rather than
        // leave Explore permanently filtered for this session.
        loadDiscovery({ force: true });
        return;
      }
      setPeople((prev) => prev.filter((p) => (p.id || p.uid) !== targetId));
      setSparks((prev) => prev.filter((v) => (v.authorId || v.creator?.id || v.userId) !== targetId));
      setEvents((prev) => prev.filter((ev) => ev.organizerId !== targetId));
      setCommunities((prev) => prev.filter((c) => (c.ownerId || c.creatorId || c.authorId) !== targetId));
    };
    window.addEventListener("arvdoul:follow-changed", onFollowChanged);
    window.addEventListener("arvdoul:author_hidden", onAuthorHidden);
    return () => {
      window.removeEventListener("arvdoul:follow-changed", onFollowChanged);
      window.removeEventListener("arvdoul:author_hidden", onAuthorHidden);
    };
  }, [viewerId, applyFollowTransition, loadDiscovery]);

  const handleToggleFollow = useCallback(async (targetId) => {
    if (!viewerId) {
      toast.error("Sign in to follow creators");
      return;
    }
    if (!targetId || targetId === viewerId || followBusyIds.has(targetId)) return;

    const currentState = followStatesRef.current[targetId] || followStates[targetId] || "none";
    const wasFollowing = currentState === "following";
    const wasRequested = currentState === "requested";
    const wasFollower = currentState === "follow_back";

    setFollowBusyIds((prev) => new Set(prev).add(targetId));
    applyFollowTransition(
      targetId,
      wasFollowing || wasRequested ? (wasFollower ? "follow_back" : "none") : "following",
      wasFollower
    );

    try {
      let finalState = wasFollower ? "follow_back" : "none";
      if (wasFollowing || wasRequested) {
        if (wasRequested) {
          await getUserService().cancelFollowRequest(viewerId, targetId);
          toast.success("Request withdrawn");
        } else {
          await getUserService().unfollowUser(viewerId, targetId);
          toast.success("Unfollowed");
        }
      } else {
        const res = await getUserService().followUser(viewerId, targetId);
        if (res?.requested || res?.requestStatus === "pending") {
          finalState = "requested";
          toast.success("Follow request sent");
        } else {
          finalState = "following";
          toast.success("Following");
        }
      }
      applyFollowTransition(targetId, finalState, wasFollower);
      window.dispatchEvent(new CustomEvent("arvdoul:follow-changed", {
        detail: {
          actorUserId: viewerId,
          targetUserId: targetId,
          followState: finalState,
          isFollower: wasFollower,
        },
      }));
    } catch (err) {
      applyFollowTransition(targetId, currentState, wasFollower);
      toast.error(err?.message || "Could not update follow");
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  }, [viewerId, followStates, followBusyIds, applyFollowTransition]);

  const handleQuickSearchSubmit = useCallback((e) => {
    e?.preventDefault?.();
    const trimmed = quickQuery.trim();
    metricsService.incrementCounter("explore_queries_total");
    if (trimmed) {
      navigate(`/search?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate("/search");
    }
  }, [quickQuery, navigate]);

  const glassCardClass = "arv-glass-c rounded-3xl transition-all duration-200 hover:border-arvdoul-purple/40";

  const showPeople = scope === "all" || scope === "people";
  const showTags = scope === "all" || scope === "tags";
  const showSparks = scope === "all" || scope === "sparks";
  const showCommunities = scope === "all" || scope === "communities";
  const showEvents = scope === "all" || scope === "events";

  const hasAnyContent =
    people.length > 0 ||
    hashtags.length > 0 ||
    sparks.length > 0 ||
    communities.length > 0 ||
    events.length > 0;

  const scopeContentCount = scope === "people"
    ? people.length
    : scope === "tags"
      ? hashtags.length
      : scope === "sparks"
        ? sparks.length
        : scope === "communities"
          ? communities.length
          : scope === "events"
            ? events.length
            : hasAnyContent ? 1 : 0;
  const scopeEmptyCopy = {
    people: "No people to discover yet.",
    tags: "No trending topics yet.",
    sparks: "No Sparks to watch yet.",
    communities: "No communities to join yet.",
    events: "No upcoming events yet.",
  };
  const snapshotLabel = formatSnapshotAge(snapshotAt, snapshotNow);

  return (
    <div
      data-material-tier={materialTier}
      className={cn(
        "relative min-h-[100dvh] overflow-hidden",
        'arv-page'
      )}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      {/* Ambient Brand Radial Wash */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute -top-24 -right-20 h-72 w-72 rounded-full blur-3xl opacity-35"
          style={{ background: `radial-gradient(circle, ${brandRgba(0.36)} 0%, transparent 72%)` }}
        />
        <div
          className="absolute top-[38%] -left-24 h-72 w-72 rounded-full blur-3xl opacity-20"
          style={{ background: `radial-gradient(circle, ${brandRgba(0.24)} 0%, transparent 72%)` }}
        />
      </div>

      <div className="relative z-10 max-w-5xl mx-auto px-4 pt-4 pb-28 space-y-7">
        {/* Global Discovery Hero & Quick Search */}
        <section
          aria-label="Global Explore Search"
          className="arv-glass-c relative overflow-hidden rounded-3xl p-4 sm:p-5"
        >
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-11 h-11 rounded-2xl flex items-center justify-center text-onmedia shrink-0 shadow-md"
                style={{ background: BRAND_GRADIENT }}
              >
                <Compass className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-black tracking-tight truncate">
                  Explore Arvdoul
                </h1>
                <p className={cn("text-xs sm:text-sm truncate", "text-arv-ink-muted")}>
                  Discover citizens worldwide, trending hashtags, Sparks, communities &amp; events
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                metricsService.incrementCounter("explore_refresh_total");
                loadDiscovery({ force: true });
              }}
              disabled={refreshing}
              aria-label="Refresh discovery feeds"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-arv-line bg-arv-surface-inset px-3 text-xs font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink disabled:opacity-60"
            >
              <RefreshCw className={cn("w-4 h-4", refreshing && "animate-spin")} aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>

          {snapshotLabel && (
            <p role="status" className={cn("mb-2 text-[11px] font-medium tabular-nums", "text-arv-ink-muted")}>
              {snapshotLabel}
            </p>
          )}

          <form onSubmit={handleQuickSearchSubmit} className="flex items-center gap-2">
            <div className="relative flex-1 flex items-center">
              <Search className="absolute left-3.5 w-4 h-4 text-arv-ink-muted pointer-events-none" aria-hidden="true" />
              <input
                type="text"
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                aria-label="Search people, tags, Sparks, and communities globally"
                placeholder="Search any citizen globally, @handle, #hashtag, or topic..."
                className="arv-field w-full rounded-2xl py-2.5 pl-10 pr-4 text-sm font-medium outline-none"
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-4 rounded-2xl text-xs font-bold text-onmedia whitespace-nowrap shrink-0 cursor-pointer shadow-md hover:brightness-105 transition-all"
              style={{ background: BRAND_GRADIENT, boxShadow: 'var(--arv-shadow-md)' }}
            >
              Search
            </button>
          </form>

          {recentSearches.length > 0 && (
            <div className="mt-3 flex items-center gap-2 overflow-x-auto no-scrollbar" aria-label="Recent searches">
              <span className={cn("text-[11px] font-semibold uppercase tracking-wide shrink-0", "text-arv-ink-muted")}>
                Recent
              </span>
              {recentSearches.slice(0, 4).map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => navigate(`/search?q=${encodeURIComponent(term)}`)}
                  className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-arv-line bg-arv-surface-inset px-2.5 py-1 text-[11px] font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Search className="h-3 w-3" aria-hidden="true" />
                  <span className="max-w-[140px] truncate">{term}</span>
                </button>
              ))}
            </div>
          )}

          {/* Scope Rail */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-3.5" role="tablist" aria-label="Explore filters">
            {EXPLORE_SCOPES.map((tab) => {
              const Icon = tab.icon;
              const active = scope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleScopeChange(tab.id)}
                  style={active ? { background: BRAND_GRADIENT, boxShadow: 'var(--arv-shadow-md)' } : undefined}
                  className={cn(
                    "min-h-[44px] px-3.5 py-2 rounded-2xl border text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-all",
                    active
                      ? "text-onmedia border-transparent"
                      : "bg-arv-surface-inset border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                  )}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {fatalError && !hasAnyContent ? (
          <ErrorState
            title="Explore unavailable"
            message={fatalError}
            onRetry={() => loadDiscovery({ force: true })}
          />
        ) : (
          <>
            {!loading && scope !== "all" && scopeContentCount === 0 && (
              <EmptyState
                icon={Compass}
                title="Nothing here yet"
                description={scopeEmptyCopy[scope] || "Try another discovery section or search directly."}
                actionLabel="Search"
                onAction={() => navigate("/search")}
              />
            )}
            {fatalError && hasAnyContent && (
              <div
                role="status"
                className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-sm text-arv-ink"
                style={{
                  borderColor: 'var(--arv-warning)',
                  background: 'color-mix(in srgb, var(--arv-warning) 10%, transparent)',
                }}
              >
                <span>{fatalError} Showing the last good snapshot.</span>
                <button
                  type="button"
                  onClick={() => loadDiscovery({ force: true })}
                  className="min-h-[36px] rounded-lg px-3 text-xs font-semibold text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]"
                >
                  Retry
                </button>
              </div>
            )}
            {/* Global People & Rising Creators */}
            {showPeople && (
              <section aria-label="Citizens and Creators Worldwide">
                <SectionHeader
                  title="Citizens & Creators Worldwide"
                  subtitle="Connect across the global Arvdoul network"
                  icon={Users}
                  actionLabel="Find anyone"
                  onAction={() => navigate("/search")}
                />

                {loading && people.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "p-4 animate-pulse h-[168px]")}>
                        <div className="flex items-center gap-3 mb-3">
                          <div className={cn("w-12 h-12 rounded-full", "bg-arv-surface-inset")} />
                          <div className="flex-1 space-y-2">
                            <div className={cn("h-3.5 w-24 rounded", "bg-arv-surface-inset")} />
                            <div className={cn("h-3 w-16 rounded", "bg-arv-surface-inset")} />
                          </div>
                        </div>
                        <div className={cn("h-10 w-full rounded-full mt-auto", "bg-arv-surface-inset")} />
                      </div>
                    ))}
                  </div>
                ) : people.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm font-medium", "text-arv-ink-muted")}>
                      No global creator suggestions loaded yet. Use Search to look up any citizen by name or @handle.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {people.map((person) => {
                      const raw = person?.raw && typeof person.raw === "object" ? { ...person.raw, ...person } : person;
                      const pid = raw.id || raw.uid || raw.objectID;
                      const displayName = resolveActorName([raw.displayName, raw.name, raw.username], pid);
                      const handle = pickHandle([raw.username, raw.handle]);
                      const isVerified = resolveVerifiedFlag(raw);
                      const followers = readFollowerCount(raw);
                      const ring = pid && vibeRingMap instanceof Map ? vibeRingMap.get(pid) : null;
                      const state = followStates[pid] || "none";
                      const busy = followBusyIds.has(pid);
                      const label = state === "following"
                        ? "Following"
                        : state === "requested"
                          ? "Requested"
                          : state === "follow_back"
                            ? "Follow back"
                            : "Follow";

                      return (
                        <div
                          key={pid}
                          onMouseEnter={() => prefetchRoute(`/profile/${pid}`)}
                          onTouchStart={() => prefetchRoute(`/profile/${pid}`)}
                          className={cn(
                            glassCardClass,
                            "p-4 flex flex-col justify-between gap-3"
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <ProfileAvatar
                              src={raw.photoURL || raw.avatar}
                              name={displayName}
                              userId={pid}
                              size={52}
                              isVerified={isVerified}
                              hasStory={Boolean(ring?.hasStory)}
                              hasUnseen={Boolean(ring?.hasUnseen)}
                              onStoryPress={ring?.hasStory ? () => navigate("/stories", { state: { vibeUserId: pid } }) : undefined}
                              onPress={() => navigate(`/profile/${pid}`)}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                <h3 className={cn("font-bold text-sm truncate", "text-arv-ink")}>
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/profile/${pid}`)}
                                    className="text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded"
                                  >
                                    {displayName}
                                  </button>
                                </h3>
                                {isVerified && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-label="Verified" />
                                )}
                              </div>
                              <p className={cn("text-xs truncate", "text-arv-ink-muted")}>
                                {handle ? `@${handle}` : raw.creatorCategory || '—'}
                              </p>
                              <div className={cn("flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] mt-0.5 tabular-nums", "text-arv-ink-muted")}>
                                <span>{formatCount(followers)} followers</span>
                                {raw.location && (
                                  <span className="inline-flex items-center gap-0.5 truncate max-w-[140px]">
                                    <MapPin className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                    <span className="truncate">{raw.location}</span>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {raw.bio && (
                            <p className={cn("text-xs line-clamp-2", "text-arv-ink-secondary")}>
                              {raw.bio}
                            </p>
                          )}

                          {viewerId && pid !== viewerId && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleFollow(pid);
                              }}
                              className={cn(
                                "w-full min-h-[44px] px-3 py-2 rounded-full text-xs font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-60",
                                state === "following" || state === "requested"
                                  ? "bg-arv-surface-inset border border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                                  : "text-onmedia hover:brightness-105"
                              )}
                              style={
                                state === "none" || state === "follow_back"
                                  ? { background: BRAND_GRADIENT, boxShadow: 'var(--arv-shadow-md)' }
                                  : undefined
                              }
                            >
                              {busy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : state === "following" ? (
                                <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                              ) : state === "requested" ? (
                                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                              ) : (
                                <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              <span>{label}</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Trending Hashtags */}
            {showTags && (
              <section aria-label="Trending Hashtags">
                <SectionHeader
                  title="Trending Topics"
                  subtitle="Active hashtags across public posts"
                  icon={Hash}
                  actionLabel="Search tags"
                  onAction={() => navigate("/search?q=%23")}
                />
                {loading && hashtags.length === 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "h-[74px] animate-pulse")} />
                    ))}
                  </div>
                ) : hashtags.length === 0 ? (
                  <div className={cn(glassCardClass, "p-5 text-center")}>
                    <p className={cn("text-sm", "text-arv-ink-muted")}>
                      No trending hashtags right now.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {hashtags.map((item, idx) => (
                      <button
                        key={item.tag}
                        type="button"
                        onClick={() => navigate(`/search?q=${encodeURIComponent(`#${item.tag}`)}`)}
                        className={cn(
                          glassCardClass,
                          "min-h-[68px] p-3.5 flex items-center justify-between gap-2 text-left cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                        )}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                "text-[11px] font-bold tabular-nums",
                                idx < 3 ? "text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]" : "text-arv-ink-muted"
                              )}
                            >
                              #{idx + 1}
                            </span>
                            <span className={cn("font-bold text-sm truncate", "text-arv-ink")}>
                              #{item.tag}
                            </span>
                          </div>
                          <p className={cn("text-xs mt-0.5 tabular-nums", "text-arv-ink-muted")}>
                            {formatCount(item.count)} posts
                          </p>
                        </div>
                        <Flame className={cn("w-4 h-4 shrink-0", idx < 3 ? "text-[var(--arv-warning)]" : "text-[color-mix(in_srgb,var(--arv-text-muted)_60%,transparent)]")} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Sparks Highlights */}
            {showSparks && (
              <section aria-label="Sparks Short Video Highlights">
                <SectionHeader
                  title="Sparks Highlights"
                  subtitle="Short vertical Sparks from creators"
                  icon={Sparkles}
                  actionLabel="Open Sparks"
                  onAction={() => navigate("/sparks")}
                />
                {loading && sparks.length === 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "aspect-[9/14] animate-pulse")} />
                    ))}
                  </div>
                ) : sparks.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm", "text-arv-ink-muted")}>
                      No Sparks videos available right now.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {sparks.map((video) => {
                      const vid = video.id || video.videoId;
                      const thumb = formatVideoThumb(video);
                      const creatorName = resolveActorName(
                        [video.creator?.displayName, video.authorName],
                        video.creator?.id || video.creatorId || video.authorId
                      );
                      const views = Number(video.stats?.views ?? video.views ?? 0);
                      const likes = Number(video.stats?.likes ?? video.likes ?? 0);
                      return (
                        <button
                          key={vid}
                          type="button"
                          onClick={() => navigate(`/sparks/${vid}`)}
                          className={cn(
                            glassCardClass,
                            "group relative aspect-[9/14] overflow-hidden text-left cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                          )}
                        >
                          {thumb ? (
                            <LazyImage
                              src={thumb}
                              alt={video.title || video.caption || "Spark video"}
                              className={cn(
                                "w-full h-full object-cover",
                                motionEnabled && "transition-transform duration-300 group-hover:scale-105"
                              )}
                            />
                          ) : (
                            <div
                              className="w-full h-full flex items-center justify-center"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              <Play className="w-8 h-8 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]" aria-hidden="true" />
                            </div>
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                          <div className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/50 text-onmedia flex items-center justify-center">
                            <Play className="w-3.5 h-3.5 fill-white" aria-hidden="true" />
                          </div>
                          <div className="absolute bottom-0 inset-x-0 p-3 text-onmedia">
                            <p className="text-xs font-bold line-clamp-2 leading-snug">
                              {video.title || video.caption || video.description || "Spark"}
                            </p>
                            <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] truncate mt-1">
                              {creatorName}
                            </p>
                            <div className="flex items-center gap-2.5 text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] mt-1 tabular-nums">
                              <span className="inline-flex items-center gap-1">
                                <Eye className="w-3 h-3" aria-hidden="true" />
                                {formatCount(views)}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <Heart className="w-3 h-3" aria-hidden="true" />
                                {formatCount(likes)}
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Featured Communities */}
            {showCommunities && (
              <section aria-label="Featured Communities">
                <SectionHeader
                  title="Featured Communities"
                  subtitle="Active civic circles and topic assemblies"
                  icon={Globe}
                  actionLabel="All communities"
                  onAction={() => navigate("/community")}
                />
                {loading && communities.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "h-[100px] animate-pulse")} />
                    ))}
                  </div>
                ) : communities.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm", "text-arv-ink-muted")}>
                      No public communities available right now.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {communities.map((comm) => {
                      const cover = comm.avatarUrl || comm.coverImage || comm.bannerUrl || null;
                      const memberCount = Number(comm.stats?.memberCount ?? comm.memberCount ?? 0);
                      return (
                        <button
                          key={comm.id}
                          type="button"
                          onClick={() => navigate(`/community/${comm.id}`)}
                          className={cn(
                            glassCardClass,
                            "p-4 flex items-center gap-3.5 text-left cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                          )}
                        >
                          {cover ? (
                            <LazyImage
                              src={cover}
                              alt={comm.name || "Community"}
                              className="w-14 h-14 rounded-2xl object-cover shrink-0"
                            />
                          ) : (
                            <div
                              className="w-14 h-14 rounded-2xl flex items-center justify-center text-onmedia shrink-0 font-black text-lg"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              {(comm.name || "C").charAt(0).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <h3 className={cn("font-bold text-sm truncate", "text-arv-ink")}>
                              {comm.name || "Community"}
                            </h3>
                            {comm.description && (
                              <p className={cn("text-xs line-clamp-1 mt-0.5", "text-arv-ink-muted")}>
                                {comm.description}
                              </p>
                            )}
                            <p className={cn("text-[11px] mt-1 font-medium tabular-nums", "text-arv-ink-muted")}>
                              {formatCount(memberCount)} members{comm.category ? ` · ${comm.category}` : ""}
                            </p>
                          </div>
                          <ChevronRight className={cn("w-4 h-4 shrink-0", "text-arv-ink-muted")} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Upcoming Events */}
            {showEvents && (
              <section aria-label="Upcoming Events">
                <SectionHeader
                  title="Upcoming Events"
                  subtitle="Gatherings, creator live sessions & town halls"
                  icon={Calendar}
                  actionLabel="All events"
                  onAction={() => navigate("/event")}
                />
                {loading && events.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[...Array(2)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "h-[104px] animate-pulse")} />
                    ))}
                  </div>
                ) : events.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm", "text-arv-ink-muted")}>
                      No upcoming events scheduled right now.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {events.map((ev) => {
                      const attendees = Number(ev.stats?.attendeeCount ?? ev.attendeeCount ?? 0);
                      const place = ev.isOnline ? "Online Event" : (typeof ev.location === "string" ? ev.location : ev.location?.displayName || "Event Venue");
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => navigate(`/event/${ev.id}`)}
                          className={cn(
                            glassCardClass,
                            "p-4 flex items-center gap-3.5 text-left cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                          )}
                        >
                          <div
                            className="w-14 h-14 rounded-2xl flex flex-col items-center justify-center text-onmedia shrink-0 font-bold text-xs px-1 text-center"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            <Calendar className="w-4 h-4 mb-0.5" aria-hidden="true" />
                            <span className="text-[10px] leading-tight">{formatShortDate(ev.startDate)}</span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <h3 className={cn("font-bold text-sm truncate", "text-arv-ink")}>
                              {ev.title || "Community Event"}
                            </h3>
                            <p className={cn("text-xs truncate mt-0.5 inline-flex items-center gap-1 max-w-full", "text-arv-ink-muted")}>
                              <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                              <span className="truncate">{place}</span>
                            </p>
                            <p className={cn("text-[11px] mt-1 font-medium tabular-nums", "text-arv-ink-muted")}>
                              {formatCount(attendees)} going
                            </p>
                          </div>
                          <ChevronRight className={cn("w-4 h-4 shrink-0", "text-arv-ink-muted")} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {!loading && scope === "all" && !hasAnyContent && (
              <EmptyState
                icon={Compass}
                title="Nothing to explore yet"
                description="Try searching directly for people, hashtags, Sparks, or communities."
                actionLabel="Open Search"
                onAction={() => navigate("/search")}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

export { EXPLORE_SCOPES };
